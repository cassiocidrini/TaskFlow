import { Logger } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';
import { TaskCreatedEvent } from './task.events';
import { PrismaService } from '../../../prisma/prisma.service';

/**
 * Projeção: insere a nova tarefa no Read Model `tasks_read` quando um `TaskCreated` é publicado (Observer).
 *
 * Roda DEPOIS da resposta HTTP (o `publish` do EventBus é fire-and-forget) — a origem da consistência eventual
 * da listagem.
 *
 * **Idempotência:** eventos são entregues *at-least-once* (retry, replay, brokers como SQS). A segunda entrega
 * do mesmo evento precisa ser inofensiva. `createMany({ skipDuplicates: true })` gera exatamente
 * `INSERT … ON CONFLICT DO NOTHING` — atômico, sem race entre entregas simultâneas (o `upsert` do Prisma pode
 * virar SELECT + INSERT). Provado contra o Postgres real em `test/integration/projections.spec.ts`.
 */
@EventsHandler(TaskCreatedEvent)
export class TaskCreatedHandler implements IEventHandler<TaskCreatedEvent> {
  private readonly logger = new Logger(TaskCreatedHandler.name);

  constructor(private readonly prisma: PrismaService) {}

  async handle(event: TaskCreatedEvent): Promise<void> {
    try {
      // Projeção IDEMPOTENTE: INSERT ... ON CONFLICT DO NOTHING.
      // Eventos podem ser entregues mais de uma vez (retry, replay) — a 2ª entrega vira no-op.
      await this.prisma.taskRead.createMany({
        data: [
          {
            id: event.taskId,
            projectId: event.projectId,
            title: event.title,
            assigneeId: event.assigneeId,
            status: 'PENDING',
            priority: event.priority,
            // O prazo do expand/contract do Módulo 14.4 (a antiga `due_date` saiu na 14.4c)
            dueAt: event.due ? new Date(event.due.at) : null,
            dueTimezone: event.due?.timezone ?? null,
            // A data do EVENTO, e não o `now()` do banco: reconstruir a projeção não muda quando a tarefa nasceu
            createdAt: event.recordedAt,
          },
        ],
        skipDuplicates: true,
      });
    } catch (error) {
      // O publish() do EventBus é fire-and-forget: o cliente já recebeu 201.
      // Sem este log, uma falha de projeção seria INVISÍVEL (tarefa some do GET sem rastro).
      this.logger.error(
        `Falha ao projetar TaskCreated (taskId=${event.taskId}) em tasks_read`,
        error instanceof Error ? error.stack : String(error),
      );
      throw error;
    }
  }
}
