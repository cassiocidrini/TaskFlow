/**
 * `KafkaMessagePublisher` — a conexão do relay com o Kafka, com um produtor FALSO (Módulo 13, problema 45).
 *
 * Protege o relay que sobe com o Kafka fora do ar:
 * - o produtor do cliente só aceita UM `connect`; depois da falha, o lote seguinte precisa de um produtor novo, senão
 *   o relay fica preso até ser reiniciado, mesmo com o Kafka de volta;
 * - a rodada espera a conexão por no máximo `CONNECT_WAIT_MS` (a transação do relay está aberta), e a tentativa em
 *   andamento é reaproveitada pela rodada seguinte, em vez de abrir outra;
 * - o encerramento não espera uma conexão que ainda não fechou.
 *
 * O produtor falso imita a regra do cliente real (o 2º `connect` na mesma instância é recusado). Que o cliente real se
 * comporta assim está no teste de streaming (`relay-kafka-late.streaming-spec.ts`).
 */
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import type { ConfigService } from '@nestjs/config';
import type { RelayEnv } from '../../src/config/relay-env.schema';
import {
  CONNECT_WAIT_MS,
  KafkaMessagePublisher,
  SEND_TIMEOUT_MS,
} from '../../src/outbox-relay/kafka-message-publisher';
import { RELAY_TRANSACTION_TIMEOUT_MS } from '../../src/outbox-relay/outbox.store';

class FakeProducer {
  private called = false;
  succeed!: () => void;
  fail!: (error: Error) => void;
  readonly sendBatch = jest.fn(async () => []);
  readonly disconnect = jest.fn(async () => undefined);

  connect(): Promise<void> {
    if (this.called) {
      return Promise.reject(
        new Error('Connect has already been called elsewhere.'),
      );
    }
    this.called = true;
    return new Promise((resolve, reject) => {
      this.succeed = resolve;
      this.fail = reject;
    });
  }
}

class TestPublisher extends KafkaMessagePublisher {
  readonly producers: FakeProducer[] = [];
  protected override createProducer(): KafkaJS.Producer {
    const producer = new FakeProducer();
    this.producers.push(producer);
    return producer as unknown as KafkaJS.Producer;
  }
}

const config = {
  get: () => ['localhost:9092'],
} as unknown as ConfigService<RelayEnv, true>;
const batch = [{ topic: 't', key: 'k', value: '{}', headers: {} }];

describe('KafkaMessagePublisher: conexão', () => {
  let publisher: TestPublisher;

  beforeEach(() => {
    jest.useFakeTimers();
    publisher = new TestPublisher(config);
  });
  afterEach(() => jest.useRealTimers());

  it('conexão que falhou: o próximo lote usa um produtor NOVO e publica', async () => {
    const first = publisher.publish(batch);
    publisher.producers[0].fail(new Error('broker transport failure'));
    await expect(first).rejects.toThrow('broker transport failure');

    const second = publisher.publish(batch);
    expect(publisher.producers).toHaveLength(2);
    publisher.producers[1].succeed();
    await second;

    expect(publisher.producers[0].sendBatch).not.toHaveBeenCalled();
    expect(publisher.producers[1].sendBatch).toHaveBeenCalledTimes(1);
  });

  it('conexão lenta: a rodada desiste no prazo, e a seguinte reaproveita a MESMA tentativa', async () => {
    const first = expect(publisher.publish(batch)).rejects.toThrow(
      'Kafka inalcançável',
    );
    await jest.advanceTimersByTimeAsync(CONNECT_WAIT_MS);
    await first;

    const second = publisher.publish(batch);
    publisher.producers[0].succeed();
    await second;

    expect(publisher.producers).toHaveLength(1);
    expect(publisher.producers[0].sendBatch).toHaveBeenCalledTimes(1);
  });

  it('conexão que falha ENTRE duas rodadas, sem ninguém esperando: o próximo lote recomeça com outro produtor', async () => {
    const first = expect(publisher.publish(batch)).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(CONNECT_WAIT_MS);
    await first;
    publisher.producers[0].fail(new Error('broker transport failure'));
    await jest.advanceTimersByTimeAsync(0);

    const second = publisher.publish(batch);
    expect(publisher.producers).toHaveLength(2);
    publisher.producers[1].succeed();
    await second;
  });

  it('conectado: os lotes seguintes usam o mesmo produtor, e o encerramento o desconecta', async () => {
    const first = publisher.publish(batch);
    publisher.producers[0].succeed();
    await first;
    await publisher.publish(batch);
    await publisher.beforeApplicationShutdown();

    expect(publisher.producers).toHaveLength(1);
    expect(publisher.producers[0].sendBatch).toHaveBeenCalledTimes(2);
    expect(publisher.producers[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it('encerramento com a conexão em andamento: não espera por ela', async () => {
    const first = expect(publisher.publish(batch)).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(CONNECT_WAIT_MS);
    await first;

    await publisher.beforeApplicationShutdown();

    expect(publisher.producers[0].disconnect).not.toHaveBeenCalled();
  });

  it('esperar a conexão e enviar cabem na transação do relay', () => {
    expect(CONNECT_WAIT_MS + SEND_TIMEOUT_MS).toBeLessThan(
      RELAY_TRANSACTION_TIMEOUT_MS,
    );
  });
});
