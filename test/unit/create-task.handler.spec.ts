/**
 * `CreateTaskHandler` — o nascimento de um agregado event-sourced.
 *
 * Protege a ORDEM, que aqui é regra de negócio: `assertOwner → append → publish`. Autorização antes de qualquer
 * efeito (o Event Store é append-only: um evento indevido nunca mais sai — OWASP A01) e publicação só depois de
 * persistir. Também prova: zero efeitos quando o projeto não é do usuário, evento GRAVADO = evento PUBLICADO
 * (eram montados separadamente e divergiam), a prioridade/prazo atravessando o fluxo e a outbox ligada (o
 * `TaskCreated` grava fora do repositório, então seria fácil ele ficar fora do Kafka — Módulo 13.2).
 */
import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { CreateTaskHandler } from '../../src/modules/tasks/commands/create-task.handler';
import { CreateTaskCommand } from '../../src/modules/tasks/commands/create-task.command';
import {
  ConcurrencyConflictError,
  EventStoreService,
} from '../../src/events/event-store.service';
import { IdempotencyKeyReusedError } from '../../src/common/idempotency/idempotency-key';
import { IdempotencyStore } from '../../src/common/idempotency/idempotency.store';
import { TaskCreatedEvent } from '../../src/modules/tasks/events/task.events';
import { ProjectsService } from '../../src/modules/projects/projects.service';

describe('CreateTaskHandler', () => {
  let handler: CreateTaskHandler;
  let eventStore: { append: jest.Mock };
  let eventBus: { publish: jest.Mock };
  let projects: { assertOwner: jest.Mock };
  let idempotency: {
    find: jest.Mock;
    replay: jest.Mock;
    writes: jest.Mock;
    count: jest.Mock;
  };

  const userId = 'user-dono';
  const recordedAt = new Date('2026-01-15T12:00:00.123Z');

  beforeEach(async () => {
    // Arrange: mocks (por padrão, o usuário É dono do projeto)
    eventStore = { append: jest.fn().mockResolvedValue({ recordedAt }) };
    eventBus = { publish: jest.fn() };
    projects = { assertOwner: jest.fn().mockResolvedValue(undefined) };
    // Por padrão, nenhuma chave registrada; replay devolve a resposta guardada (a regra do 422 é testada no store)
    idempotency = {
      find: jest.fn().mockResolvedValue(null),
      replay: jest.fn((stored: { status: number; body: unknown }) => ({
        status: stored.status,
        body: stored.body,
      })),
      writes: jest.fn().mockReturnValue(['<insert da chave>']),
      count: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreateTaskHandler,
        { provide: EventStoreService, useValue: eventStore },
        { provide: EventBus, useValue: eventBus },
        { provide: ProjectsService, useValue: projects },
        { provide: IdempotencyStore, useValue: idempotency },
      ],
    }).compile();

    handler = module.get<CreateTaskHandler>(CreateTaskHandler);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('deve persistir um TaskCreated no Event Store', async () => {
    // Arrange
    const command = new CreateTaskCommand(userId, 'p1', 'Minha tarefa', 'u1');

    // Act
    const { taskId } = await handler.execute(command);

    // Assert
    expect(eventStore.append).toHaveBeenCalledTimes(1);
    expect(eventStore.append).toHaveBeenCalledWith(
      {
        aggregateId: taskId,
        aggregateType: 'Task',
        eventType: 'TaskCreated',
        payload: {
          taskId,
          projectId: 'p1',
          title: 'Minha tarefa',
          assigneeId: 'u1',
          priority: 'MEDIUM',
        },
        schemaVersion: 2, // TaskCreated v2 (Módulo 14.4)
      },
      0,
      { actorId: userId },
      { toOutbox: expect.any(Function) },
    ); // versão 0 (agregado novo); autor = userId do JWT
  });

  it('deve ligar a outbox: o TaskCreated vira evento de integração no tópico, com chave = taskId', async () => {
    const { taskId } = await handler.execute(
      new CreateTaskCommand(userId, 'p1', 'Minha tarefa'),
    );

    // Simula o Event Store chamando o mapper depois de montar o envelope
    const [stored, , , options] = eventStore.append.mock.calls[0];
    const message = options.toOutbox({
      event: stored,
      metadata: { eventId: 'ev-1', actorId: userId, schemaVersion: 1 },
      aggregateVersion: 1,
      recordedAt: new Date('2026-11-10T12:00:00.000Z'),
    });

    expect(message).toEqual({
      topic: 'taskflow.task-events.v1',
      key: taskId,
      eventType: 'TaskCreated',
      payload: expect.objectContaining({
        eventId: 'ev-1',
        aggregateId: taskId,
        projectId: 'p1',
        aggregateVersion: 1,
      }),
    });
  });

  it('deve publicar um TaskCreatedEvent no EventBus', async () => {
    // Arrange
    const command = new CreateTaskCommand(userId, 'p1', 'Minha tarefa');

    // Act
    const { taskId } = await handler.execute(command);

    // Assert
    expect(eventBus.publish).toHaveBeenCalledTimes(1);
    expect(eventBus.publish).toHaveBeenCalledWith(expect.any(TaskCreatedEvent));

    const publishedEvent = eventBus.publish.mock
      .calls[0][0] as TaskCreatedEvent;
    expect(publishedEvent.taskId).toBe(taskId);
    expect(publishedEvent.projectId).toBe('p1');
    expect(publishedEvent.title).toBe('Minha tarefa');
    expect(publishedEvent.recordedAt).toBe(recordedAt); // o instante que o Event Store gravou
  });

  it('deve gerar um taskId (UUID) único', async () => {
    // Arrange
    const command = new CreateTaskCommand(userId, 'p1', 'Tarefa');

    // Act
    const { taskId: taskId1 } = await handler.execute(command);
    const { taskId: taskId2 } = await handler.execute(command);

    // Assert
    expect(taskId1).not.toBe(taskId2);
    expect(taskId1).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('deve persistir o evento ANTES de publicar no EventBus', async () => {
    // Arrange
    const ordem: string[] = [];
    eventStore.append.mockImplementation(async () => {
      ordem.push('append');
      return { recordedAt };
    });
    eventBus.publish.mockImplementation(() => {
      ordem.push('publish');
    });

    // Act
    await handler.execute(new CreateTaskCommand(userId, 'p1', 'Tarefa'));

    // Assert: a ordem correta é append → publish
    expect(ordem).toEqual(['append', 'publish']);
  });

  it('NÃO deve publicar no EventBus se o Event Store falhar', async () => {
    // Arrange
    eventStore.append.mockRejectedValue(new Error('DB fora do ar'));

    // Act + Assert
    await expect(
      handler.execute(new CreateTaskCommand(userId, 'p1', 'Tarefa')),
    ).rejects.toThrow('DB fora do ar');

    expect(eventBus.publish).not.toHaveBeenCalled();
  });

  it('deve aceitar command sem assigneeId', async () => {
    // Arrange
    const command = new CreateTaskCommand(userId, 'p1', 'Tarefa sem assignee');

    // Act
    const { taskId } = await handler.execute(command);

    // Assert
    const appendCall = eventStore.append.mock.calls[0][0];
    expect(appendCall.payload.assigneeId).toBeUndefined();
    expect(taskId).toBeDefined();
  });

  // ============================================================
  // Prioridade e prazo atravessando o fluxo (antes eram descartados)
  // ============================================================
  describe('priority e prazo (due)', () => {
    // Entrada com offset -03:00: o evento guarda o instante em UTC + o fuso (Módulo 14.4)
    const due = {
      at: new Date('2026-12-31T23:59:59-03:00'),
      timezone: 'America/Sao_Paulo',
    };

    it('deve gravar o prazo como { at em UTC, timezone } no payload v2 do Event Store', async () => {
      await handler.execute(
        new CreateTaskCommand(userId, 'p1', 'Tarefa', undefined, due),
      );

      const [stored] = eventStore.append.mock.calls[0];
      expect(stored.payload.due).toEqual({
        at: '2027-01-01T02:59:59.000Z',
        timezone: 'America/Sao_Paulo',
      });
      expect(stored.payload).not.toHaveProperty('dueDate'); // o formato antigo não é mais gravado
      expect(stored.schemaVersion).toBe(2);
    });

    it('deve publicar priority e due no TaskCreatedEvent (chegam ao Read Model)', async () => {
      await handler.execute(
        new CreateTaskCommand(
          userId,
          'p1',
          'Corrigir bug urgente',
          undefined,
          due,
        ),
      );

      const published = eventBus.publish.mock.calls[0][0] as TaskCreatedEvent;
      expect(published.priority).toBe('HIGH'); // "bug" e "urgente" → KeywordPriorityStrategy
      expect(published.due).toEqual({
        at: '2027-01-01T02:59:59.000Z',
        timezone: 'America/Sao_Paulo',
      });
    });

    it('evento GRAVADO e evento PUBLICADO devem carregar exatamente os mesmos dados', async () => {
      await handler.execute(
        new CreateTaskCommand(userId, 'p1', 'Tarefa', 'u1', due),
      );

      const [stored] = eventStore.append.mock.calls[0];
      const published = eventBus.publish.mock.calls[0][0] as TaskCreatedEvent;
      // Só o instante da gravação sobra: ele é a coluna `created_at`, e não parte do payload
      expect(published).toEqual({ ...stored.payload, recordedAt });
    });
  });

  // ============================================================
  // Autorização (OWASP A01)
  // ============================================================
  describe('autorização', () => {
    it('deve verificar a posse do projeto com o userId do command', async () => {
      await handler.execute(new CreateTaskCommand(userId, 'p1', 'Tarefa'));

      expect(projects.assertOwner).toHaveBeenCalledWith('p1', userId);
    });

    it('deve verificar a posse ANTES de gravar no Event Store (append-only!)', async () => {
      const ordem: string[] = [];
      projects.assertOwner.mockImplementation(async () => {
        ordem.push('assertOwner');
      });
      eventStore.append.mockImplementation(async () => {
        ordem.push('append');
        return { recordedAt };
      });

      await handler.execute(new CreateTaskCommand(userId, 'p1', 'Tarefa'));

      expect(ordem).toEqual(['assertOwner', 'append']);
    });

    it('NÃO deve gravar nem publicar nada se o projeto não for do usuário', async () => {
      projects.assertOwner.mockRejectedValue(
        new NotFoundException('Projeto não encontrado'),
      );

      await expect(
        handler.execute(new CreateTaskCommand('intruso', 'p1', 'Tarefa')),
      ).rejects.toThrow(NotFoundException);

      expect(eventStore.append).not.toHaveBeenCalled();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // Idempotency-Key (Módulo 14.5)
  // ============================================================
  describe('Idempotency-Key', () => {
    const withKey = () =>
      new CreateTaskCommand(
        userId,
        'p1',
        'Pagar boleto',
        undefined,
        undefined,
        { key: 'k-1', requestHash: 'h-1' },
      );
    const stored = {
      status: 201,
      body: { taskId: 'tarefa-original' },
      requestHash: 'h-1',
    };

    it('chave nova: a chave vai NA MESMA transação do evento (alsoWrite), e a resposta é a da criação', async () => {
      const result = await handler.execute(withKey());

      expect(idempotency.writes).toHaveBeenCalledWith(
        { userId, key: 'k-1', requestHash: 'h-1' },
        { status: 201, body: { taskId: result.taskId } },
      );
      const [, , , options] = eventStore.append.mock.calls[0];
      expect(options.alsoWrite).toEqual(['<insert da chave>']);
      expect(result.replayed).toBe(false);
      expect(idempotency.count).toHaveBeenCalledWith('created');
    });

    it('chave já usada: devolve a resposta guardada, SEM gravar nem publicar nada', async () => {
      idempotency.find.mockResolvedValue(stored);

      const result = await handler.execute(withKey());

      expect(result).toEqual({ taskId: 'tarefa-original', replayed: true });
      expect(eventStore.append).not.toHaveBeenCalled();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });

    it('chave de outro pedido: o 422 do store sobe, sem gravar nada', async () => {
      idempotency.find.mockResolvedValue({ ...stored, requestHash: 'outro' });
      idempotency.replay.mockImplementation(() => {
        throw new IdempotencyKeyReusedError();
      });

      await expect(handler.execute(withKey())).rejects.toBeInstanceOf(
        IdempotencyKeyReusedError,
      );
      expect(eventStore.append).not.toHaveBeenCalled();
    });

    it('duas tentativas simultâneas: a que perdeu a chave primária devolve a resposta da vencedora, sem publicar', async () => {
      idempotency.find
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(stored); // antes do append / depois do conflito
      eventStore.append.mockRejectedValue(new ConcurrencyConflictError());

      const result = await handler.execute(withKey());

      expect(result).toEqual({ taskId: 'tarefa-original', replayed: true });
      expect(eventBus.publish).not.toHaveBeenCalled(); // a transação desta foi desfeita: o evento dela não existe
    });

    it('conflito SEM chave registrada (conflito de versão de verdade): o erro sobe', async () => {
      eventStore.append.mockRejectedValue(new ConcurrencyConflictError());

      await expect(handler.execute(withKey())).rejects.toBeInstanceOf(
        ConcurrencyConflictError,
      );
    });

    it('sem chave: nada de idempotência (nem busca, nem escrita extra)', async () => {
      await handler.execute(new CreateTaskCommand(userId, 'p1', 'Sem chave'));

      expect(idempotency.find).not.toHaveBeenCalled();
      const [, , , options] = eventStore.append.mock.calls[0];
      expect(options.alsoWrite).toBeUndefined();
    });

    it('autorização ANTES da chave: projeto de outro usuário dá 404 mesmo com uma chave já usada', async () => {
      projects.assertOwner.mockRejectedValue(new NotFoundException());
      idempotency.find.mockResolvedValue(stored);

      await expect(handler.execute(withKey())).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(idempotency.find).not.toHaveBeenCalled();
    });
  });
});
