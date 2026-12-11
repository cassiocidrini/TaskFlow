import type { Logger } from '@nestjs/common';
import {
  MAX_TRACKED_MESSAGES,
  REPEAT_WINDOW_MS,
  toKafkaLogger,
} from '../../src/common/messaging/kafka-logger';

/** Texto real da librdkafka com o broker fora (só a duração muda de uma tentativa para a outra). */
const refused = (ms: number, broker = 'localhost:9092') =>
  `[thrd:${broker}/bootstrap]: Connect to ipv4#127.0.0.1:9092 failed: Connection refused (after ${ms}ms in state CONNECT)`;

describe('toKafkaLogger: erros repetidos da librdkafka', () => {
  const nest = { error: jest.fn(), warn: jest.fn() };
  const create = () => toKafkaLogger(nest as unknown as Logger);

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-11T03:40:00Z') });
    jest.clearAllMocks();
  });
  afterEach(() => jest.useRealTimers());

  it('registra o primeiro na hora e omite os iguais dentro da janela, mesmo com duração diferente', () => {
    const logger = create();
    logger.error(refused(0), { fac: 'FAIL' });
    jest.advanceTimersByTime(REPEAT_WINDOW_MS - 1);
    logger.error(refused(3));

    expect(nest.error).toHaveBeenCalledTimes(1);
    expect(nest.error).toHaveBeenCalledWith({
      msg: refused(0),
      kafka: { fac: 'FAIL' },
    });
  });

  it('passada a janela, registra de novo com a quantidade omitida e desde quando', () => {
    const logger = create();
    for (let i = 0; i < 4; i += 1) logger.error(refused(i));
    jest.advanceTimersByTime(REPEAT_WINDOW_MS);
    logger.error(refused(0));

    expect(nest.error).toHaveBeenCalledTimes(2);
    expect(nest.error).toHaveBeenLastCalledWith(
      expect.objectContaining({
        repeated: { count: 3, since: '2026-12-11T03:40:00.000Z' },
      }),
    );
    // A contagem recomeça: a janela seguinte, sem omissões, não a repete
    jest.advanceTimersByTime(REPEAT_WINDOW_MS);
    logger.error(refused(0));
    expect(nest.error.mock.calls[2][0]).not.toHaveProperty('repeated');
  });

  it('não omite mensagem diferente, de outro broker ou de outra severidade', () => {
    const logger = create();
    logger.error(refused(0));
    logger.error('Error: all broker connections are down');
    logger.error(refused(0, 'localhost:9094'));
    logger.warn(refused(0));

    expect(nest.error).toHaveBeenCalledTimes(3);
    expect(nest.warn).toHaveBeenCalledTimes(1);
  });

  it('limita as mensagens lembradas: esquece as antigas em vez de crescer sem fim', () => {
    const logger = create();
    logger.error('primeira');
    for (let i = 1; i <= MAX_TRACKED_MESSAGES; i += 1) logger.error(`m${i}`);
    nest.error.mockClear();

    logger.error('primeira');
    expect(nest.error).toHaveBeenCalledTimes(1);
  });
});
