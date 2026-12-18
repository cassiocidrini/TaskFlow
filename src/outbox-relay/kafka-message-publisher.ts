import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { RelayEnv } from '../config/relay-env.schema';
import { toKafkaLogger } from '../common/messaging/kafka-logger';
import { MessagePublisher, type OutgoingMessage } from './message-publisher';

/**
 * Prazo para o broker confirmar uma mensagem (`message.timeout.ms` da librdkafka). O padrão é 5 minutos: com o Kafka
 * fora do ar, o `send` ficaria pendurado esse tempo todo, segurando a transação (e o lock) do relay. Precisa ser
 * menor que o `RELAY_TRANSACTION_TIMEOUT_MS`.
 */
export const SEND_TIMEOUT_MS = 10_000;

/**
 * Quanto uma rodada do relay espera pela conexão. Com o Kafka fora, o `connect` do cliente leva ~80 s para desistir
 * (medido: 6 tentativas internas de ~12 s), muito além da transação do relay (20 s) e do prazo do encerramento (8 s
 * por padrão). Passado este prazo, a rodada falha e a conexão segue em segundo plano: a próxima rodada a reaproveita.
 * Somado ao `SEND_TIMEOUT_MS`, precisa caber no `RELAY_TRANSACTION_TIMEOUT_MS`.
 */
export const CONNECT_WAIT_MS = 5_000;

/** Um produtor e a única conexão que ele pode tentar. `ready` rejeita quando o cliente desiste. */
interface Connection {
  producer: KafkaJS.Producer;
  ready: Promise<void>;
  connected: boolean;
}

/**
 * Adapter Kafka da porta {@link MessagePublisher}, sobre `@confluentinc/kafka-javascript` (API compatível com
 * KafkaJS, núcleo librdkafka).
 *
 * Produtor IDEMPOTENTE (`acks=all` + número de sequência por partição): se a librdkafka reenviar uma mensagem por
 * timeout de rede, o broker descarta a cópia, e a ordem dentro da partição se mantém mesmo com retries. O que ele
 * NÃO cobre: o relay cair depois do ack e antes do COMMIT da outbox. O processo novo é outro produtor e republica
 * o lote; quem resolve essa duplicata é o consumer, pelo `eventId` (13.4).
 *
 * Conexão preguiçosa: o relay sobe mesmo com o Kafka fora do ar, e cada lote espera a conexão por no máximo
 * {@link CONNECT_WAIT_MS} (com o backoff do relay entre eles). Derrubar o processo no boot só trocaria "fila
 * acumulando" por "processo reiniciando em loop".
 *
 * **Um produtor só conecta uma vez:** depois que o `connect` falha de vez, o cliente recusa qualquer outro na mesma
 * instância ("Connect has already been called elsewhere"), mesmo com o Kafka de volta. Por isso a falha descarta o
 * produtor, e o próximo lote cria outro (Módulo 13, problema 45). Se o Kafka cai DEPOIS de conectado, nada disto
 * entra em cena: a librdkafka reconecta sozinha.
 */
@Injectable()
export class KafkaMessagePublisher
  extends MessagePublisher
  implements BeforeApplicationShutdown
{
  private readonly logger = new Logger(KafkaMessagePublisher.name);
  private readonly kafka: KafkaJS.Kafka;
  private connection?: Connection;

  constructor(config: ConfigService<RelayEnv, true>) {
    super();
    this.kafka = new KafkaJS.Kafka({
      kafkaJS: {
        brokers: config.get('KAFKA_BROKERS', { infer: true }),
        clientId: 'taskflow-outbox-relay',
        logLevel: KafkaJS.logLevel.WARN,
        logger: toKafkaLogger(this.logger),
      },
    });
  }

  async publish(messages: readonly OutgoingMessage[]): Promise<void> {
    if (messages.length === 0) {
      return;
    }
    const producer = await this.connectedProducer();

    // Agrupa por tópico preservando a ordem do lote dentro de cada tópico (a ordem que importa é por chave)
    const byTopic = new Map<string, KafkaJS.Message[]>();
    for (const message of messages) {
      const list = byTopic.get(message.topic) ?? [];
      list.push({
        key: message.key,
        value: message.value,
        headers: message.headers,
      });
      byTopic.set(message.topic, list);
    }

    // Resolve só quando TODAS foram confirmadas pelo broker (acks=all); qualquer falha rejeita o lote inteiro
    await producer.sendBatch({
      topicMessages: [...byTopic].map(([topic, topicMessages]) => ({
        topic,
        messages: topicMessages,
      })),
    });
  }

  /**
   * Descarrega o que estiver no buffer do produtor ANTES de o Prisma e o OTel fecharem (ordem do Nest). Conexão ainda
   * em andamento não é esperada: nada foi enviado por ela, e abortá-la leva ~11 s, mais que o prazo do encerramento.
   */
  async beforeApplicationShutdown(): Promise<void> {
    if (!this.connection?.connected) {
      return;
    }
    try {
      await this.connection.producer.disconnect();
      this.logger.log('Produtor Kafka desconectado');
    } catch (error) {
      this.logger.warn(
        `Erro ao desconectar o produtor Kafka: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Um produtor novo a cada conexão. Método próprio para os testes trocarem o produtor ou encurtarem as tentativas. */
  protected createProducer(
    options: KafkaJS.ProducerConfig = {},
  ): KafkaJS.Producer {
    return this.kafka.producer({
      'message.timeout.ms': SEND_TIMEOUT_MS,
      kafkaJS: { ...options, idempotent: true },
    });
  }

  private async connectedProducer(): Promise<KafkaJS.Producer> {
    const connection = (this.connection ??= this.connect());
    await waitAtMost(CONNECT_WAIT_MS, connection.ready);
    return connection.producer;
  }

  private connect(): Connection {
    const producer = this.createProducer();
    const connection: Connection = {
      producer,
      connected: false,
      ready: producer.connect().then(
        () => {
          connection.connected = true;
        },
        (error: unknown) => {
          this.connection = undefined; // produtor inutilizado: o próximo lote cria outro
          throw error;
        },
      ),
    };
    return connection;
  }
}

/**
 * Espera `promise` por até `ms`. Estourar o prazo não a cancela: ela continua, e a próxima chamada volta a esperá-la.
 * Se ela rejeitar depois do prazo, não vira `unhandledRejection`: o `Promise.race` já a deixou com tratamento.
 */
async function waitAtMost(ms: number, promise: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `Kafka inalcançável: sem conexão após ${ms} ms (a tentativa continua em segundo plano)`,
          ),
        ),
      ms,
    );
  });
  try {
    await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
