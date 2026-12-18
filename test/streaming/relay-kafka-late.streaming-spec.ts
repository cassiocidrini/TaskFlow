/**
 * O relay que sobe ANTES do Kafka, com o cliente e o broker REAIS (Módulo 13, problema 45).
 *
 * Protege a recuperação sem reinício: a primeira conexão falha DE VEZ (o cliente esgota as tentativas e inutiliza o
 * produtor), o Kafka aparece depois, e o mesmo publisher precisa entregar a mensagem. É um caminho diferente do "Kafka
 * cai com o relay conectado", que a librdkafka resolve sozinha, e só o cliente real prova que um produtor não conecta
 * duas vezes.
 *
 * Com o padrão do cliente (6 tentativas), a primeira falha leva ~80 s. O teste usa 2 tentativas: o caminho é o mesmo.
 */
import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { ConfigService } from '@nestjs/config';
import type { RelayEnv } from '../../src/config/relay-env.schema';
import { KafkaMessagePublisher } from '../../src/outbox-relay/kafka-message-publisher';
import {
  freePort,
  startTestKafka,
  type TestKafka,
} from './support/kafka-container';

const TOPIC = 'taskflow.late-broker.v1';
const batch = [{ topic: TOPIC, key: 'task-1', value: '{}', headers: {} }];

class TwoAttemptsPublisher extends KafkaMessagePublisher {
  producersCreated = 0;
  protected override createProducer(): KafkaJS.Producer {
    this.producersCreated += 1;
    return super.createProducer({ retry: { retries: 1 } });
  }
}

describe('Relay no ar antes do Kafka (streaming)', () => {
  let kafka: TestKafka | undefined;
  let publisher: TwoAttemptsPublisher;

  afterAll(async () => {
    await publisher?.beforeApplicationShutdown();
    await kafka?.stop();
  });

  it('a 1ª conexão falha de vez; o Kafka sobe; o MESMO publisher publica', async () => {
    const port = await freePort();
    publisher = new TwoAttemptsPublisher({
      get: () => [`localhost:${port}`],
    } as unknown as ConfigService<RelayEnv, true>);

    // Rodadas até o cliente desistir do 1º produtor e o publisher criar o 2º
    const deadline = Date.now() + 60_000;
    while (publisher.producersCreated < 2) {
      if (Date.now() > deadline) throw new Error('a 1ª conexão não falhou');
      await expect(publisher.publish(batch)).rejects.toThrow();
    }

    kafka = await startTestKafka(port);
    const admin = new KafkaJS.Kafka({
      kafkaJS: { brokers: kafka.brokers, logLevel: KafkaJS.logLevel.ERROR },
    }).admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic: TOPIC, numPartitions: 1 }] });

    // Como o laço do relay: tenta de novo até dar certo
    const recoverBy = Date.now() + 60_000;
    for (;;) {
      try {
        await publisher.publish(batch);
        break;
      } catch (error) {
        if (Date.now() > recoverBy) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }

    const [partition] = await admin.fetchTopicOffsets(TOPIC);
    await admin.disconnect();
    expect(partition.high).toBe('1');
  }, 180_000);
});
