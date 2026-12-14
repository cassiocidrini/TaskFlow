/**
 * Processo filho do `telemetry-export.spec.ts`: roda o `startTelemetry` REAL, como a API e o relay, e emite um span e
 * uma métrica de sonda.
 *
 * Sobe também um servidor HTTP comum, no papel da API: a requisição dele TEM de ser medida, e as do /metrics, não.
 *
 * Num processo próprio porque o `startTelemetry` registra providers GLOBAIS e aplica patches da auto-instrumentação
 * em `http`, `pg` e companhia: dentro do Jest, contaminaria as outras suítes e seria contaminado por elas.
 *
 * Recebe as portas pelas envs `TELEMETRY_TEST_METRICS_PORT` e `TELEMETRY_TEST_APP_PORT`; o destino dos traces é o
 * `OTEL_EXPORTER_OTLP_ENDPOINT` normal (no teste, um servidor HTTP falso no lugar do Jaeger).
 */
import { metrics, trace } from '@opentelemetry/api';
import { startTelemetry } from '../../../src/common/telemetry/start-telemetry';

startTelemetry({
  serviceName: 'telemetry-export-test',
  metricsPort: Number(process.env.TELEMETRY_TEST_METRICS_PORT),
});

metrics.getMeter('telemetry-export-test').createCounter('telemetry_export_probe').add(1);
trace.getTracer('telemetry-export-test').startSpan('telemetry-export-probe').end();

// `require` aqui, e não `import` no topo: a instrumentação aplica o patch quando o `http` é pedido por `require`, e um
// import do topo viria antes dela (a mesma ordem crítica do `main.ts`). Um `import()` também escaparia: com
// `module: nodenext` ele usa o carregador de ESM, que o patch não vê. Nos dois casos, nada seria medido.
const { createServer } = require('node:http') as typeof import('node:http');

createServer((_req, res) => res.end('ok')).listen(Number(process.env.TELEMETRY_TEST_APP_PORT), '127.0.0.1', () => {
  // Avisa o teste e fica vivo até ser encerrado (os dois servidores precisam continuar no ar)
  process.stdout.write('telemetry-child-ready\n');
});
setInterval(() => undefined, 60_000);
