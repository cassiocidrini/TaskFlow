import type { Logger } from '@nestjs/common';
import { KafkaJS } from '@confluentinc/kafka-javascript';

/** De quanto em quanto tempo um aviso ou erro IGUAL volta a ser registrado. */
export const REPEAT_WINDOW_MS = 30_000;
/** Teto de mensagens distintas lembradas por logger: um texto com parte variável não faz a memória crescer. */
export const MAX_TRACKED_MESSAGES = 200;

/**
 * Logs da librdkafka pelo Logger do Nest (pino nos processos do relay e dos consumers). O logger padrão do cliente faz
 * `console.warn({ ...objeto })`: um objeto multilinha fora do JSON, que um agregador de logs quebraria em vários
 * registros soltos. Aqui sai uma linha JSON por evento, com os campos da librdkafka em `kafka`.
 *
 * **Avisos e erros repetidos são resumidos.** Com o broker fora, a librdkafka registra cada tentativa de reconexão:
 * medido, mais de 8.300 linhas em ~4 min nos três processos. O primeiro sai na hora; os iguais, no máximo um a cada
 * {@link REPEAT_WINDOW_MS}, com `repeated` dizendo quantos foram omitidos e desde quando. A contagem sai na ocorrência
 * seguinte (sem timer): se o erro parar, os últimos omitidos não são relatados, e o 1º já mostrou o problema.
 *
 * Compartilhado pelo relay (produtor) e pelos consumers do Kafka.
 */
export function toKafkaLogger(
  logger: Logger,
  initial = KafkaJS.logLevel.WARN,
): KafkaJS.Logger {
  let level = initial;
  const entry = (message: string, extra?: object) => ({
    msg: message,
    kafka: extra,
  });
  const lastSeen = new Map<string, { loggedAt: number; omitted: number }>();

  /** A linha a registrar, ou `null` se uma igual saiu há menos de {@link REPEAT_WINDOW_MS}. */
  const throttled = (severity: string, message: string, extra?: object) => {
    // Só a duração varia entre duas tentativas iguais ("after 0ms"); o endereço fica, para distinguir os brokers
    const key = `${severity}:${message.replace(/after \d+ms/g, 'after')}`;
    const now = Date.now();
    const previous = lastSeen.get(key);
    if (previous && now - previous.loggedAt < REPEAT_WINDOW_MS) {
      previous.omitted += 1;
      return null;
    }
    if (!previous && lastSeen.size >= MAX_TRACKED_MESSAGES) lastSeen.clear();
    lastSeen.set(key, { loggedAt: now, omitted: 0 });
    if (!previous?.omitted) return entry(message, extra);
    return {
      ...entry(message, extra),
      repeated: {
        count: previous.omitted,
        since: new Date(previous.loggedAt).toISOString(),
      },
    };
  };

  const adapter: KafkaJS.Logger = {
    error: (message, extra) => {
      if (level < KafkaJS.logLevel.ERROR) return;
      const line = throttled('error', message, extra);
      if (line) logger.error(line);
    },
    warn: (message, extra) => {
      if (level < KafkaJS.logLevel.WARN) return;
      const line = throttled('warn', message, extra);
      if (line) logger.warn(line);
    },
    info: (message, extra) => {
      if (level >= KafkaJS.logLevel.INFO) logger.log(entry(message, extra));
    },
    debug: (message, extra) => {
      if (level >= KafkaJS.logLevel.DEBUG) logger.debug(entry(message, extra));
    },
    namespace: () => adapter,
    setLogLevel: (newLevel) => {
      level = newLevel;
    },
  };
  return adapter;
}
