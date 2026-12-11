/**
 * Observabilidade com OpenTelemetry: traces → Jaeger, métricas → Prometheus (Módulo 01).
 *
 * Chamado ANTES do NestJS existir, pelo arquivo de bootstrap de cada processo (`src/tracing.ts` para a API,
 * `src/relay-tracing.ts` para o relay da outbox). A auto-instrumentação aplica *patches* em `http`, `express` e
 * `pg` no momento em que essas bibliotecas são carregadas — se elas viessem antes, ficariam de fora, sem nenhum
 * erro visível. Por isso este arquivo só importa OpenTelemetry, zod e módulos sem dependências.
 *
 * Uma função parametrizada, e não um arquivo por processo copiado: API e relay rodam no mesmo host em
 * desenvolvimento, então cada um precisa do SEU `service.name` (para o Jaeger separá-los) e da SUA porta de
 * métricas (duas instâncias na 9464 = o segundo processo não sobe o exporter).
 *
 * Padrão vendor-agnostic: trocar Jaeger por Datadog, Grafana Cloud ou X-Ray é trocar o exporter, sem mexer
 * no código instrumentado.
 */
import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { AggregationType } from '@opentelemetry/sdk-metrics';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { registerTelemetryShutdown } from '../lifecycle/telemetry-registry';
import { isHealthCheck } from '../../health/health-paths';
import { envSchema } from '../../config/env.schema';

/**
 * Limites (em segundos) das faixas do histograma de latência HTTP.
 *
 * O Prometheus não guarda cada tempo, só quantas respostas caíram em cada faixa, e estima o percentil DENTRO dela. Na
 * lista padrão do OTel, uma faixa vai de 100 a 250 ms: respostas de ~108 ms viravam um p95 de 242 ms no painel, contra
 * 117 ms medidos pelo k6 (problema 30 do Módulo 01). Aqui as faixas são estreitas entre 100 e 500 ms.
 *
 * O 0,5 não pode sair: é o limite do alerta `ApiHighLatency`, que só é exato se ele for a borda de uma faixa. Cada
 * valor a mais é uma série por rota, método e status, então a lista não cresce sem motivo.
 */
const HTTP_DURATION_BOUNDARIES = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.125, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5,
  0.75, 1, 2.5, 5, 10,
];

export interface TelemetryOptions {
  /** Nome do processo no Jaeger e no label `job`/`service_name` das métricas */
  serviceName: string;
  /** Porta do endpoint `/metrics` que o Prometheus coleta */
  metricsPort: number;
}

export function startTelemetry({
  serviceName,
  metricsPort,
}: TelemetryOptions): void {
  // Ainda não existe ConfigService (o Nest não subiu). Reaproveitamos o MESMO schema zod para validar só este
  // campo — mesma regra e mesmo default, sem duplicar a lógica. Endereço fixo no código quebraria em container,
  // onde `localhost` não é o Jaeger (12-Factor: configuração no ambiente).
  const otlpEndpoint = envSchema.shape.OTEL_EXPORTER_OTLP_ENDPOINT.parse(
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  );

  /** Traces: modelo PUSH — o processo envia cada span ao Jaeger via OTLP/HTTP. */
  const traceExporter = new OTLPTraceExporter({
    url: `${otlpEndpoint}/v1/traces`,
  });

  /**
   * Métricas: modelo PULL — um servidor HTTP próprio do OTel em `:<metricsPort>/metrics`, que o Prometheus coleta
   * a cada 5 s. Porta separada da API (3000): as métricas continuam acessíveis mesmo se a API estiver saturada.
   */
  const metricExporter = new PrometheusExporter({
    port: metricsPort,
    host: '0.0.0.0',
  });

  const sdk = new NodeSDK({
    // Sem `service.name`, o Jaeger lista o serviço como `unknown_service:node`
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: serviceName }),
    traceExporter,
    // Lista (`metricReaders`): o campo singular `metricReader` foi removido no OTel 3 (sdk-node 0.300). Sem ele, o
    // processo sobe normalmente e só as métricas deixam de sair; o telemetry-export.spec.ts prova que saem
    metricReaders: [metricExporter],
    // O instrumento é criado dentro da auto-instrumentação: a view é o jeito de trocar as faixas sem tocar nela
    views: [
      {
        instrumentName: 'http.server.request.duration',
        aggregation: {
          type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
          options: { boundaries: HTTP_DURATION_BOUNDARIES },
        },
      },
    ],
    // Spans automáticos de HTTP, Express e PostgreSQL, sem alterar o código da aplicação.
    // Probes (/health/*) e a coleta do Prometheus ficam fora: sem span e sem métrica HTTP, para não distorcer latência
    // e req/s. A coleta é reconhecida pela PORTA, e não pelo caminho: o servidor do /metrics é um `http` comum, que a
    // instrumentação mede como se fosse a API.
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-http': {
          ignoreIncomingRequestHook: (req) =>
            isHealthCheck(req.url) || req.socket.localPort === metricsPort,
        },
        // Query sem span pai não vira trace solto: o polling do relay (uma transação a cada 500 ms, mesmo com a
        // outbox vazia) geraria ~7 mil traces por hora sem informação. Na API, toda query de negócio já nasce
        // dentro do span HTTP; só as do boot deixam de aparecer.
        '@opentelemetry/instrumentation-pg': { requireParentSpan: true },
      }),
    ],
  });

  sdk.start();
  // console (e não o Logger do Nest): este código roda antes de o Nest existir
  console.log(
    `[OTel] Tracing e métricas inicializados (service: ${serviceName}, métricas em :${metricsPort})`,
  );

  // Encerramento: SEM handler de sinal próprio. Quem encerra o SDK é o ciclo de vida do Nest
  // (`TelemetryShutdownHook`, último passo do graceful shutdown), depois de o processo parar de trabalhar.
  registerTelemetryShutdown(() => sdk.shutdown());
}
