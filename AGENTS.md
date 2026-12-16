# AGENTS.md

> Contexto **neutro** para agentes de IA (Claude Code, Cursor, Codex, Copilot) e para pessoas novas no projeto.
> Leia antes de sugerir qualquer código, comando ou decisão arquitetural.
> É a **fonte da verdade** de contexto de IA (`CLAUDE.md` só aponta para cá). Trate como código:
> **se o código mudar e este arquivo não, ele passa a mentir** — atualize no mesmo PR.

## 📋 Visão geral

- **TaskFlow:** API de gestão de tarefas com **CQRS + Event Sourcing** (projeto de estudo e portfólio).
- **Domínio:** `User` → possui `Project`s → que contêm `Task`s. Tarefas são **event-sourced**; usuários e projetos são CRUD simples (de propósito: ES só onde o histórico importa).

| Camada | Tecnologia |
|---|---|
| Runtime / linguagem | Node.js 24 · TypeScript 6 (`strict`, `module: nodenext`) |
| Framework | NestJS 12 · `@nestjs/cqrs` · `@nestjs/config` · `@nestjs/swagger` |
| Dados | PostgreSQL 16 · Prisma 7 (driver adapter `@prisma/adapter-pg`) |
| Validação | `zod` (ambiente) · `class-validator` (DTOs) |
| Testes | Jest · Testcontainers · supertest · k6 (carga) |
| Observabilidade | OpenTelemetry → Jaeger + Prometheus · Grafana · logs JSON (`nestjs-pino`) |
| Infra | Docker Compose · Terraform (LocalStack) · GitHub Actions |

---

## 🚀 Comandos

```bash
# Desenvolvimento
npm run setup                           # clone novo → ambiente pronto (Linux, macOS e Windows)
npm run dev                             # infra:up + start:dev → http://localhost:3000 · Swagger em /docs
npm run infra:down                      # derruba os containers (infra:up:obs inclui Prometheus + Grafana)
npm run aws:up                          # LocalStack + Terraform (aws:down · aws:recreate · aws:resources)
npm run streaming:up                    # Kafka (profile streaming) + tópicos (streaming:down · streaming:topics · kafka:smoke)
npm run relay:dev                       # relay da outbox → Kafka (processo separado; build: npm run start:relay)
npm run consumer:notifications:dev      # consumer group notifications (build: npm run start:consumer:notifications)
npm run consumer:reports:dev            # consumer group reports (build: npm run start:consumer:reports)
npm run replay                          # republica o Event Store pela outbox (--aggregate <taskId>; build: start:replay)
npm run redrive -- --group notifications --dry-run   # DLT → tópico de origem, só para o grupo (auditoria em dlt_redrives)
npm run app-version -- --platform ios --min 2.10.0 --dry-run   # versão mínima/recomendada do app (--show; auditoria)
npm run feature-flag -- --key <flag> --rollout 10 --dry-run   # feature flags (--show, --enable, --kill; auditoria)
npm run openapi:generate                # mudou a API (rota, DTO, Swagger)? regera docs/api/openapi.json e commita junto
npm run openapi:diff                    # mudanças incompatíveis no contrato contra a main (oasdiff via Docker)
npm run lambda:build                    # compila a Lambda do push (lambdas/push-sender → dist; o aws:up já roda)

# Qualidade — rodar SEMPRE antes de commitar
npx tsc --noEmit && npm run lint && npm run test:unit

# Testes com Docker (Testcontainers)
npm run test:integration                # ~1 min
npm run test:e2e                        # ~1,5 min
npm run test:streaming                  # Kafka + Postgres reais (outbox → relay → tópico → consumers), ~2 min
npm test                                # unit, integration e e2e em sequência

# Banco
npx prisma migrate dev --create-only --name <nome>   # gera o SQL SEM aplicar → REVISE → npx prisma migrate dev
npx prisma generate                                  # OBRIGATÓRIO após migrar (Prisma 7 não regenera sozinho)
```

> ⚠️ **Nunca** rodar `npx jest` direto: os scripts passam `--experimental-vm-modules` e `--runInBand`.

---

## 🏗️ Arquitetura

### Fluxo de escrita de uma tarefa (comando)

```text
Controller ─▶ CommandBus ─▶ Handler (1 linha) ─▶ TaskCommandRunner.run(target, mutate)
   1. ProjectsService.assertOwner(projectId, userId)       → 404 se o projeto não for do usuário
   2. TaskRepository.load(taskId)                          → reidrata o agregado dos eventos
      tarefa de OUTRO projeto                              → o MESMO 404 (anti-IDOR)
   3. mutate(task) → regra de domínio                      → TaskInvariantError vira 409
   4. TaskRepository.save(task) → appendMany atômico       → ConcurrencyConflictError (409)
   5. EventBus.publish(eventos gravados)                   → projeções atualizam tasks_read
```

- **Leitura:** listagens vêm do Read Model `tasks_read` (eventualmente consistente, paginado por cursor). O histórico (`GET …/history`) lê direto do Event Store.
- **Exceção:** `CreateTaskHandler` é anterior ao runner e faz o roteiro manualmente (`assertOwner` → `append(…, 0)` → `publish`).

### Onde fica cada coisa (`src/`)

| Caminho | Responsabilidade | Regra |
|---|---|---|
| `config/env.schema.ts` | Schema `zod` de TODAS as variáveis de ambiente | Variável nova entra aqui; ler via `ConfigService<Env, true>` |
| `app.setup.ts` | Helmet, CORS, `ValidationPipe`, Swagger, `trust proxy` (`TRUST_PROXY_HOPS`) | Usado pelo `main.ts` **e** pelo E2E — não duplicar config HTTP. `trust proxy` sempre por **número** de saltos (nunca `true`: o cliente forjaria o IP e escaparia do rate limit), 0 por padrão; ligar só onde a rede garante que só o proxy chega à API |
| `events/event-store.service.ts` | `append`/`appendMany` com `expectedVersion`, `{ actorId }` e `{ toOutbox }`, `loadEvents` | Único ponto de escrita no Event Store; monta o envelope `metadata` (`eventId`, `actorId`, `correlationId`, `schemaVersion`); grava `events` + `outbox` numa transação, com o contexto W3C ativo em `outbox.trace_context`; pega o lock de escrita do agregado (`aggregate-lock.ts`) na mesma transação |
| `events/outbox.ts` | `OutboxMapper`, `OutboxMessage`, `RecordedEvent` | Store genérico: quem traduz evento de domínio em contrato público é o módulo dono do agregado |
| `events/event-metadata.ts` | Tipo do envelope + `toEventMetadata` (zod, leitura) | Evento legado tem `metadata = {}`: campos opcionais na leitura, nunca inventados |
| `modules/tasks/domain/` | `TaskAggregate`, contrato `TaskRepository` | **Zero imports** de Nest, Prisma ou infra |
| `modules/tasks/infrastructure/` | `EventSourcedTaskRepository`, `toDomainEvent`, `task-event.upcasters.ts` (Módulo 14.4) | Único cast de leitura do Event Store vive aqui |
| `modules/tasks/commands/` | Commands, handlers, `TaskCommandRunner` | Handler de ciclo de vida = 1 linha via runner |
| `modules/tasks/events/` | Eventos de domínio + projeções (`@EventsHandler`) + `task.integration-events.ts` (contrato público do tópico) | Projeções **idempotentes**; contrato de integração mapeado **campo a campo** (nunca `...spread` do payload de domínio) |
| `modules/projects/` | CRUD de projetos + `assertOwner` | Ponto único de autorização por projeto |
| `common/dto/pagination.dto.ts` | Paginação por cursor (`limit ≤ 100`) | Reusar em toda listagem |
| `common/correlation/` | `X-Correlation-Id` (1º middleware) + `AsyncLocalStorage` | Ler o id com `currentCorrelationId()`, nunca de parâmetro ou header |
| `common/client/` | `X-Platform` + `X-App-Version` (Módulo 14.1): `app-version.ts` (parse e comparação numérica), `resolveClientInfo`, `createClientInfoMiddleware()` (2º middleware: request, span do request, métrica `taskflow_app_requests_total`) e `@AppClient()` | Header inválido nunca vira 400; versão é compatibilidade, **nunca** autorização; métrica só com `MAJOR.MINOR` limitado |
| `common/client/version-*` + `src/app-version.ts` + `app-version-policy/` | Versão mínima (14.2): `evaluateClient` (pura), `VersionPolicyService` (cache com TTL, leitura única, *fail-open* com o último valor), `VersionGateMiddleware` (426 / `X-App-Update`), comando `npm run app-version` com auditoria em `app_version_policy_changes` | O gate é middleware de **módulo** (depois do `pino-http`, antes dos guards), nunca `app.use()`; quem não se identifica passa; mudar a política só pelo comando (valida e audita) |
| `common/telemetry/request-span.ts` | `currentRequestSpan()`: o span HTTP do request (do `rpcMetadata`), não o ativo | Atributo de request gravado em middleware vai por aqui: o span ativo ali é o do próprio middleware |
| `common/idempotency/` | `Idempotency-Key` (14.5, ADR-0009): validação do header, `requestHash` (SHA-256, serialização estável de `common/json/`), `IdempotencyStore` (busca, 422, `writes()` para o `alsoWrite`) e a limpeza a cada hora | A chave vai NA transação do efeito (`alsoWrite` do Event Store), nunca reservada antes nem marcada depois; chave por usuário; só sucesso é guardado; autorização antes da busca |
| `common/telemetry/route-telemetry.guard.ts` | Preenche `http.route` (span e métrica); **1º `APP_GUARD`** | Não é controle de acesso (sempre `true`); grava o padrão da rota, nunca a URL |
| `health/` | `/health/live`, `/health/ready`, `ShutdownState` (drenagem) | Liveness **nunca** consulta dependências; readiness não expõe detalhe de infraestrutura |
| `common/lifecycle/` | Encerramento do OTel pelo ciclo de vida do Nest; `armShutdownWatchdog` (API e relay) | `telemetry-registry.ts` não pode ter imports (é carregado pelo `tracing.ts`, antes de tudo) |
| `common/telemetry/start-telemetry.ts` | `startTelemetry({ serviceName, metricsPort })` | Chamado por um arquivo de bootstrap por processo (`tracing.ts` = API/9464, `relay-tracing.ts` = relay/9465); só importa OTel, zod e arquivos sem dependências |
| `relay.ts` + `outbox-relay/` | Processo do relay (`createApplicationContext`): `OutboxRelay` (loop), `OutboxStore` (advisory lock de transação), porta `MessagePublisher` → `KafkaMessagePublisher` | Um lote por vez (lock); nunca `SKIP LOCKED` (quebra a ordem por tarefa); falha = lote inteiro volta; produtor Kafka só conecta uma vez (falhou: cria outro, espera de 5 s por rodada); relay genérico, não conhece Task |
| `replay.ts` + `replay/` | Comando `npm run replay` (`--aggregate <id>`): republica o Event Store **pela outbox** (`replay = true`), com o mesmo mapper da API e o envelope original | Todo escritor da outbox pega `lockAggregateForOutbox` antes de gravar (senão a ordem por tarefa quebra); reconstruir projeção = runbook do Módulo 13 |
| `redrive.ts` + `redrive/` | Comando `npm run redrive -- --group <g>` (`--dry-run`, `--include-permanent`, `--by`): DLT → tópico de origem com `redrive-group` | Política por grupo em `redrive-policy.ts`; só `exhausted` por padrão; ack do tópico ANTES de gravar `dlt_redrives`; o runner ignora `redrive-group` de outro grupo |
| `config/relay-env.schema.ts`, `config/consumer-env.schema.ts` | Ambiente do relay e dos consumers (sem `JWT_SECRET`) | Campo comum aos processos reaproveita `envSchema.shape.X` / `relayEnvSchema.shape.KAFKA_BROKERS` |
| `common/messaging/` | `KafkaConsumerRunner` (laço genérico de consumer group), `consumer-errors.ts` (classificação de falhas e decisão retry × DLT; `NonRetryableError` e `InfrastructureError` para o adapter declarar a classe) `processed-events.cleaner.ts` (limpeza por data da tabela de marcas) e `toKafkaLogger` | Offset commitado **depois** do efeito; falha `permanent` (`NonRetryableError`) → DLT na hora, `infrastructure` (banco fora) → retry para sempre, `unknown` → 5 tentativas e DLT; ack do DLT **antes** do commit; `sessionTimeout` explícito; span `process` filho do `traceparent` do header |
| `common/telemetry/trace-context.ts` | `captureTraceContext`, `carrierFor`, `contextFromCarrier` | Contexto de trace que atravessa a outbox e o Kafka (W3C). Sempre pelo propagador global, nunca montando o `traceparent` à mão |
| `modules/notifications/` | API: `GET /me/notifications` (só leitura). `consumer/`: `NotificationsHandler` (idempotente), contrato próprio (`task-event.message.ts`, zod), regras puras (`notification-rules.ts`), porta `PushQueue` → `SqsPushQueue` / `DisabledPushQueue` (13.7), processo em `notifications-consumer.ts` | Marca em `processed_events` e efeito na **mesma** `$transaction`; o `SendMessage` do push é a **última** escrita antes do COMMIT, com `pushId` = `eventId`; `TaskAssigned` com versão ≤ `assignee_version` é `stale` (redrive fora de ordem), sem efeito; o consumer **não importa** o contrato do produtor nem lê tabelas da API; a API só **lê** `notifications` |
| `modules/reports/` | API: `GET /projects/:projectId/stats` (só leitura, `assertOwner`). `consumer/`: `ReportsHandler` (idempotência pela **versão** do agregado), contrato próprio (`task-event.message.ts`), deltas puros (`report-rules.ts`), processo em `reports-consumer.ts` | Guarda `version >=` + `FOR UPDATE` na mesma `$transaction` do delta; contador só por incremento atômico (`coluna = coluna + delta`), nunca ler-somar-gravar; upsert de `project_stats` só no `TaskCreated` (CHECK avalia a linha candidata); evento que muda o projeto da tarefa = `InvalidReportMessageError` |
| `modules/feature-flags/` + `src/feature-flag.ts` | Feature flags (14.6, ADR-0010): `evaluate()` pura (inexistente → kill switch → restrições → lista → porcentagem), `bucket()` = `sha256(flag:usuário) mod 100`, porta `FeatureFlags` → `PostgresFeatureFlags` (cache 5 s, *fail-closed*), `GET /me/features`, comando com auditoria | Quem usa uma flag injeta a PORTA; o app recebe só o resultado, nunca a regra; flag nova nasce desligada; `userId` nunca vira label |
| `modules/tasks/task-list.rollout.ts` | Flag `task-list-with-stats` (14.7, ADR-0011): `TaskListRolloutMetrics` mede a listagem por `variant` e `page`; o controller avalia a flag e passa `includeStats` à consulta | Handler não conhece flags (recebe a decisão); `stats` só na 1ª página; flag arriscada = métrica por variante + critério escrito antes + plano de remoção |
| `common/logging/logger.options.ts` | Opções do `nestjs-pino` (JSON, serializers, nível por status) | Serializers são **allowlist**: não adicione headers ao log |

**Fora de `src/`** (não entram no build nem na imagem de produção; o lint cobre todos):

| Caminho | Responsabilidade | Regra |
|---|---|---|
| Kafka no `docker-compose.yml` (`kafka`, `kafka-init`) | Broker KRaft no profile `streaming` + contrato dos tópicos | Tópico novo = `kafka-init` (autocriação desligada); nome `<sistema>.<assunto>.v<N>` só com `.` e `-`; mensagem de teste nunca no tópico de eventos; consumer group novo = DLT próprio `taskflow.<grupo>-dlt.v1` no `kafka-init` |
| `grafana/` | Datasources e dashboards **provisionados** (`taskflow-api`, `taskflow-messaging`) (montados no compose) | Mudança de dashboard = editar o JSON + PR; métrica nova no painel entra em `KNOWN_METRICS` de `test/unit/grafana-dashboard.spec.ts`; nunca agrupar por label de alta cardinalidade |
| `prometheus.yml` | Jobs `taskflow` (9464), `taskflow-relay` (9465), `taskflow-notifications` (9467), `taskflow-reports` (9468) e `kafka` (`kafka-exporter:9308`, lag pelo broker) | Processo novo com métricas = job novo com porta própria |
| `prometheus/alerts.yml` + `alerts.test.yml` | 12 regras de alerta (9 da 13.6d, 2 do critério de rollout da 14.7 e o `ApiDown`) e os testes delas (`promtool test rules`, rodado por `test/integration/alert-rules.spec.ts`) | Alerta novo = regra + caso de teste com `exp_annotations`; contador de alerta publicado com 0 na subida; janela de `rate()` ≥ 4× a coleta; editou? `docker restart taskflow-prometheus` |
| `lambdas/push-sender/` | Lambda do push (Módulo 13.7), deployable próprio: `batch-processor.ts` (`batchItemFailures`), `idempotency.ts` (reserva condicional no DynamoDB), `push-request.ts` (contrato próprio, sem zod), `handler.ts` (só monta dependências) | Só o `@aws-sdk/client-dynamodb` (vem no runtime): dependência nova exige bundler; lógica testável sem AWS em `test/unit/push-sender.spec.ts`; nunca importar de `src/` |
| `terraform/push.tf` | Fila `taskflow-push` + DLQ, tabela de idempotência com TTL, Lambda (`nodejs22.x`) e event source mapping | Tempos amarrados: timeout da Lambda < `LEASE_SECONDS` < visibility timeout; `ReportBatchItemFailures` obrigatório; IAM só nos ARNs desta fila e tabela |
| `docs/api/openapi.json` + `scripts/openapi/` | Contrato da API versionado (14.3): `snapshot.ts` gera do **`dist/`** (o plugin do Swagger só roda no `nest build`) com chaves ordenadas; `diff.mjs` roda o oasdiff; workflow `api-contract.yml` | Nunca editar o JSON à mão (é gerado); `buildOpenApiDocument` é a fonte única do `/docs` e do snapshot |
| `k8s/` | Kubernetes (Módulo 02): `kind-config.yaml` (cluster local: 1 control-plane + 2 workers, nó fixado por digest) e `base/` (Kustomize: `kustomization.yaml`, a configuração em `config/*.env` e o bloco comum dos workers em `workers-common.yaml`; namespace `taskflow` com Pod Security; Deployment + Service da API; Postgres e Kafka em StatefulSet + Service headless; ConfigMaps; os Jobs `taskflow-migrate` e `kafka-topics`, hooks do Argo CD; `workers.yaml`: relay, `notifications` e `reports`); `gateway.yaml` (GatewayClass/Gateway/HTTPRoute), `autoscaling.yaml` (HPA e PDB da API), `network-policies.yaml`; `argocd/` (2.6b: os projetos `taskflow` e `platform`, as raízes e as Applications da plataforma em `platform/`); `load/` (k6 dentro do cluster: rollout direto e pela borda, rampa do HPA) | O cluster segue a `main` pelo **Argo CD** (ADR-0018): mudança no cluster = PR, nunca `kubectl apply` (o `selfHeal` desfaz); para testar uma branch, `targetRevision` da Application (e de volta à `main`); o render é o do Kustomize: `kubectl kustomize k8s/overlays/local` (e `diff -k` antes; `npm run k8s:validate` renderiza e valida os ambientes como o job `manifests`); a imagem da aplicação **sempre por digest** do `publish-image.yml`, **só** no `images:` dos overlays (nunca nos manifestos da base: o `k8s-overlays.spec.ts` confere), nunca tag (o Postgres por tag do compose + digest, vigiado pelo `test-images.spec.ts`); **Secret nunca no Git** (só o nome e as chaves que o manifesto referencia; valor por `kubectl create secret`); a senha só no Secret, a `DATABASE_URL` montada com `$(POSTGRES_PASSWORD)`; tudo no namespace `taskflow`; labels `app.kubernetes.io/name` e `part-of` (o `selector` bate com o template); nada de `scale`/`edit` à mão (vira drift, e o `selfHeal` desfaz); liveness/startup em `/health/live` e readiness em `/health/ready` (nunca a liveness no ready), drenagem < watchdog < `terminationGracePeriodSeconds` e o ConfigMap válido no schema (o `k8s-api-manifest.spec.ts` confere); `maxUnavailable: 0`; todo pod com `securityContext` do perfil `restricted` (não-root numérico, disco somente leitura, `drop: ALL`, seccomp) e `resources` medidos, com limit de memória e **sem** limit de CPU; configuração nova = editar o `config/*.env` (o ConfigMap tem hash no nome: o rollout é automático, e o `prune` apaga o antigo); ordem por `sync-wave` no `kustomization.yaml` da base e Jobs de migração/tópicos como hooks `BeforeHookCreation` (o `k8s-sync-order.spec.ts` confere); componente de plataforma novo = uma Application em `k8s/argocd/platform/` (projeto `platform`, nunca o `taskflow`), adotando o que existir com sincronização manual e o diff revisado (campos imutáveis!); campo comum aos workers = `workers-common.yaml`, não os Deployments; workers com a **mesma imagem da API** (outro `command`), ConfigMap próprio sem `JWT_SECRET` e **sem probes** (ADR-0014); tópico novo = no `kafka-init` do compose **e** no Job `kafka-topics` (o `k8s-workers-manifest.spec.ts` compara); CLI do Kafka dentro do broker sempre com `KAFKA_HEAP_OPTS=-Xmx64m` (senão herda o heap do broker); entrada só pela **Gateway API** (nunca `Ingress`, ADR-0015); o Deployment da API **sem `replicas`** (o dono é o HPA; ao remover um campo já aplicado, `kubectl apply set-last-applied` antes); espalhamento com `nodeTaintsPolicy: Honor`; toda porta nova entre pods = uma liberação na NetworkPolicy (entrada negada por padrão; carga de medição com `app.kubernetes.io/component: load-test`); `TRUST_PROXY_HOPS > 0` só com a política da API fechada ao Envoy (o `k8s-api-manifest.spec.ts` exige); comentário `#` explicando o porquê |
| `Dockerfile` + `.dockerignore` + `scripts/docker/image-smoke.mjs` | Imagem de produção (Etapa E.1, Módulo 03): estágios `deps` → `build` → `prod-deps` → `runtime`, e o target `migrate`; uma imagem para todos os processos (o comando muda). `npm run docker:smoke` = job `image` do CI | `.dockerignore` é **allowlist** (arquivo novo que a imagem precise: `!caminho`); base por tag exata + digest no estágio `base`; runtime como `USER 1000:1000` (numérico: o `runAsNonRoot` do Kubernetes exige), código do root, sem npm; `CMD` em forma exec com `node` (nunca um shell vivo como PID 1); migração nunca no boot da API; `HEALTHCHECK` só no *live* |
| `security/vulnerability-exceptions.json` + `.trivyignore.yaml` + `scripts/security/` | Vulnerabilidades aceitas com prazo (ADR-0016) e o portão do `npm audit` (`npm run security:audit`) | Exceção só por **ID** (GHSA e CVE), com motivo (análise de alcance) e `expires` de no máximo 90 dias; os dois arquivos mudam **juntos** (o `vulnerability-exceptions.spec.ts` confere); vulnerabilidade do sistema (Alpine) se corrige no `Dockerfile`, nunca vira exceção; nada de `overrides` de *major* por baixo de pacote que não o aceita; exceção que o portão aponta como desnecessária sai no próximo PR |
| `CONTRIBUTING.md` + `.github/pull_request_template.md` | O guia de contribuição e o template de PR (Etapa E.4, Módulo 03) | O CONTRIBUTING **aponta**, não copia: regra de código nova entra aqui no AGENTS.md, e o CONTRIBUTING só ganha o link; descrição de PR segue as seções do template (Contexto · O que muda · Fora do escopo · Como foi provado), com a mutação de cada teste novo |
| `.github/workflows/ai-review.yml` | Revisão de PR por IA (Etapa E.6, ADR-0019 e ADR-0020): Claude Code Action com o token da assinatura (`CLAUDE_CODE_OAUTH_TOKEN`), Sonnet, até 20 turnos; ao abrir/sair de draft e com a label `ai-review`; pula bots | **Consultivo**: nunca nos checks obrigatórios; o modelo só LÊ (nada de `Edit`/`Write`/`Bash` amplo, `gh pr comment` nem comentário de linha: o conteúdo do PR é entrada não confiável, e argumento de comando não se filtra com segurança), com a leitura fora do repositório negada; a revisão geral sai no `--json-schema` e o passo "Publicar a revisão" publica, depois da trava de formato de credencial (texto da IA só por `env:`; o teste EXECUTA o script: formato novo de credencial = padrão na trava + caso no teste); revisão que não sai = aviso de texto fixo (`if: failure()`); o `ai-review-workflow.spec.ts` trava a lista (ferramenta nova = mudar o teste, de propósito); `concurrency` no job, nunca no workflow; nada do PR interpolado no YAML; este arquivo **guia** a revisão, então regra nova aqui melhora o review |
| `.github/workflows/*.yml` (todos) | CI, publicação, contrato da API, CodeQL e revisão por IA | **Todo job com `timeout-minutes`** (~5x o tempo máximo medido, piso de 5, teto de 30; o padrão do GitHub é 6 h): o `workflow-timeouts.spec.ts` reprova um job novo sem ele; actions fixadas por SHA; `permissions` mínimas por job |
| `scripts/k8s/close-stale-deploy-prs.sh` | Fecha os PRs de deploy antigos quando o job `deploy-pr` abre um novo (Módulo 02, 2.6b; o conflito do #99 com o #101) | Um PR de deploy de cada vez: **nunca mergeie um PR de deploy antigo**, o mais novo já contém tudo. As travas do script (só PRs do App, branch com um commit válido, só de commits ancestrais pela API `compare`, nunca o novo) e o **melhor esforço** (sem `set -e`: toda falha vira `::warning::`, o PR em dúvida fica aberto, sai sempre com 0, porque o PR novo já foi aberto) são provados pelo `close-stale-deploy-prs.spec.ts` com um `gh` falso que também FALHA: mudou o script, rode as mutações |
| `docs/postmortems/` | Postmortems sem culpados (Etapa E.5): o `README.md` com o modelo e o índice; um arquivo por incidente (`AAAA-MM-DD-assunto.md`) | Incidente novo = arquivo novo + linha no índice; horários só com fonte (commit, log, alerta), lacuna dita como lacuna; cada ação aponta para PR, teste, ADR ou limitação. Ao fechar uma ação em aberto (ex.: o replay do `tasks_read`), atualizar o postmortem no MESMO PR |
| `scripts/` | Ferramentas de dev (`.ts` com `ts-node`; `.mjs` com `node`, sem dependências): `list-events.ts`, `dynamo/` (lab do Módulo 4), `kafka/smoke.ts` (Módulo 13), `docker/image-smoke.mjs` (Etapa E.1) | Script novo de dev entra aqui, **nunca** em `src/` |
| `load/k6/`, `load/autocannon/` | Testes de carga da API (Módulo 10) | Medem a API rodando; não são testes do Jest |
| `labs/node-internals/` | Experimentos do runtime (Módulo 11) | Arquivos gerados (`*.txt`, ~100 MB) são ignorados pelo Git |

### Padrões aplicados (e onde)

CQRS (`commands/` × `queries/`) · Event Sourcing (`TaskAggregate` + Event Store) · **Repository** (`TaskRepository` → `EventSourcedTaskRepository`) · Template Method funcional (`TaskCommandRunner`) · Strategy (`task-priority.strategy.ts`) · Observer (`EventBus` → projeções) · **Transactional Outbox** (`appendMany` + tabela `outbox`, Módulo 13.2) + **relay** com advisory lock (Módulo 13.3) · **Ports & Adapters** (`MessagePublisher` → `KafkaMessagePublisher`; `PushQueue` → `SqsPushQueue`, Módulo 13.7) · **Idempotent Consumer** (`processed_events`, Módulo 13.4; pela versão do agregado em `report_tasks`, Módulo 13.6a; reserva condicional no DynamoDB na Lambda do push, Módulo 13.7) · **Tolerant Reader** (contrato do consumer em zod).
**Não existe** Factory no código — não referencie nem gere uma sem pedido explícito.

### Ordem crítica no `main.ts` (e no `relay.ts`)

```typescript
import './env';      // 1º: carrega .env
import './tracing';  // 2º: OpenTelemetry ANTES de http/express/pg serem carregados (no relay: './relay-tracing')
```

O `tracing.ts`/`relay-tracing.ts` e o `start-telemetry.ts` só podem importar arquivos sem dependências de biblioteca
(hoje: `config/env.schema.ts`, `config/relay-env.schema.ts`, `common/lifecycle/telemetry-registry.ts` e
`health/health-paths.ts`). Importar algo que puxe o `@nestjs/common` faria o Nest carregar antes do `sdk.start()`.

---

## 🧩 Receitas

### Adicionar um evento novo ao ciclo de vida da tarefa (6 lugares)

1. `events/task.events.ts`: interface `XData` + classe `XEvent` (construtor com **objeto nomeado**) + entrada na união `TaskDomainEvent` + versão em `TASK_EVENT_SCHEMA_VERSIONS`.
2. `domain/task.aggregate.ts`: método de comando (valida invariantes → `raise`) + `case` no `apply()`.
3. `commands/task-command.runner.ts`: `case` no `toBusEvent()`.
4. `infrastructure/event-sourced-task.repository.ts`: tipo em `KNOWN_EVENT_TYPES`.
5. `events/task-lifecycle.projections.ts`: projeção idempotente (+ registrar no `tasks.module.ts`).
6. `events/task.integration-events.ts`: interface `XIntegrationData` (só o que o consumer precisa) + `case` no `toTaskIntegrationEvent` + versão em `TASK_INTEGRATION_EVENT_VERSIONS`. É o contrato **público** do tópico: campo a campo, sem `...spread`.

Os `switch` são exaustivos (`never`) e os `Record` de versão são exaustivos: esquecer as versões dos passos 1 e 6 ou os passos 2, 3 e 6 **não compila**. Os passos 4 e 5 só falham em runtime → cubra com teste.

Mudou o formato de um `XData` já gravado? Incremente a versão em `TASK_EVENT_SCHEMA_VERSIONS` e trate a versão antiga na leitura, em `infrastructure/task-event.upcasters.ts` (*upcaster* N → N+1, campo a campo): eventos gravados não são reescritos, e o `toDomainEvent` é o único caminho de leitura (repositório, histórico e replay). Exemplo real: `TaskCreated` v1 `{ dueDate }` → v2 `{ due: { at, timezone: null } }` (Módulo 14.4). Campo que o formato antigo não tinha vira `null`, nunca um palpite.

### Dar `Idempotency-Key` a outro endpoint de criação (Módulo 14.5)

1. Controller: `parseIdempotencyKey(header)` (400 se inválida) e `requestHash(método, rota com os ids, body)`; passe `{ key, requestHash }` no comando.
2. Handler, DEPOIS da autorização: `find` → se existe, `replay` (mesma resposta ou 422). Senão, grave o efeito com `alsoWrite: store.writes(request, resposta)` na MESMA transação.
3. No conflito da chave primária (`ConcurrencyConflictError` no Event Store), `find` de novo e devolva a resposta da vencedora.
4. Devolva `{ ..., replayed }` e ponha `Idempotent-Replayed: true` na resposta repetida. Tipo explícito no controller: o `CommandBus` devolve `any`.

### Adicionar um comando de ciclo de vida

Command `(target: TaskCommandTarget, valor)` → handler de uma linha com `runner.run(target, (task) => task.metodo(valor))` → rota no `TasksController` com `UUID_V4` nos params e `userId` vindo de `@CurrentUser()`.

### Criar/alterar uma migração

1. `npx prisma migrate dev --create-only --name <nome>` e **leia o SQL**.
2. Mudança de **tipo** de coluna: o Prisma gera `DROP COLUMN` + `ADD COLUMN` (**perde dados**). Reescreva com `ALTER COLUMN … TYPE … USING …` (exemplo: `prisma/migrations/*_read_model_status_enum_completed_at`).
3. Coluna `NOT NULL` nova em tabela com dados: default ou *expand → backfill → contract*.
4. Índice em tabela grande: `CREATE INDEX CONCURRENTLY` (migração separada, fora de transação).
   `ALTER`/`DROP` em tabela com tráfego: comece com `SET LOCAL lock_timeout = '5s'` (o lock exclusivo esperando uma consulta longa enfileira todas as requisições atrás dele), e um `DROP` de dado copiado confere antes que nada se perde (exemplo: `*_tasks_read_drop_due_date`).
5. `npx prisma migrate dev` → `npx prisma generate`. Migração já aplicada em ambiente compartilhado é **imutável**.

---

## ⚠️ NÃO FAÇA

**Segurança**
- ❌ Ler `userId`/`ownerId` do body — sempre do JWT (`@CurrentUser()`).
- ❌ Rota de tarefa/projeto sem `JwtAuthGuard` (vai na **classe** do controller) ou sem `assertOwner`.
- ❌ Responder `403` para recurso de outro usuário — use `404` (anti-enumeration).
- ❌ Ler `process.env` fora dos schemas de ambiente e dos arquivos de bootstrap da telemetria; usar `!` para silenciar variável ausente.
- ❌ Concatenar entrada do usuário em SQL; `origin: '*'` no CORS; logar senhas/tokens; expor `password`.
- ❌ Mensagens diferentes para "usuário não existe" e "senha errada".

**Event Sourcing**
- ❌ Alterar estado do agregado fora do `apply()`.
- ❌ Publicar no `EventBus` antes de gravar no Event Store (ordem: `assertOwner → save → publish`).
- ❌ `append` sem o `expectedVersion` lido do agregado.
- ❌ `actorId` vindo de outro lugar que não o `userId` do JWT do comando; preencher `actorId` de evento legado (`metadata = {}`) por inferência.
- ❌ Editar ou apagar linhas da tabela `events` (append-only; corrigir = novo evento). Formato mudou? *Upcaster* na leitura, nunca `UPDATE` no payload.
- ❌ Publicar no Kafka a partir da API (dual-write): evento de integração vai para a `outbox`, na transação do `appendMany`; quem publica é o relay.
- ❌ Paralelizar o relay com `FOR UPDATE SKIP LOCKED` ou pular a linha que falha: quebra a ordem por tarefa.
- ❌ Consumer com efeito fora da transação da marca em `processed_events`, ou commitando o offset antes do efeito (at-most-once).
- ❌ Mandar para o DLT sem classificar a falha (banco fora esvaziaria o tópico no DLT), ou commitar o offset sem o ack do DLT. Mensagem que nunca vai ser processável: lance uma `NonRetryableError`.
- ❌ Contador de projeção atualizado lendo, somando no Node e gravando (*lost update*: 20 conclusões paralelas viraram 3); use `SET coluna = coluna + delta`.
- ❌ Gravar na outbox fora do `appendMany`/replay sem `lockAggregateForOutbox`; consumer group novo sem decidir `acceptsReplay` (efeito colateral = `false`).
- ❌ Redrive sem política declarada em `redrive-policy.ts`, ou para projeção com guarda de versão (o `reports`): a mensagem reenviada cairia como duplicata; o caminho é a reconstrução.
- ❌ `PROCESSED_EVENTS_RETENTION_DAYS` menor ou igual à retenção do tópico (o schema recusa; se a retenção do tópico mudar, mude o mínimo junto).
- ❌ Idempotência com reserva separada do efeito ("reservar → executar → marcar") ou num cache externo: é dual-write. A chave vai na transação do efeito (ADR-0009). Chave global (não por usuário) vaza a resposta de outro usuário.
- ❌ Rollout sem critério de avanço escrito antes (ADR-0011) ou comparando "antes × depois" em vez de variante × controle na mesma janela; alerta de regressão só com limite relativo (dispara por ruído em latência baixa); flag sem data para sair.
- ❌ Deploy ou rollback por tag (`:main`, `:latest`): sempre pelo digest (`@sha256:`) que o workflow "Publicar imagem" mostra. Não reconstrua a imagem para publicar (o `publish-image.yml` publica o digest que o smoke e o Trivy testaram), e não dê `packages: write` a workflow que roda em PR.
- ❌ Atualizar o OpenTelemetry sem o `telemetry-export.spec.ts` verde e sem comparar os nomes e as labels das métricas (`/metrics` dos 4 processos) antes e depois: telemetria quebra calada, e um `/metrics` sem métricas responde 200. Pacotes do OTel sobem juntos (estáveis 3.x com experimentais 0.30x); `PrometheusExporter` sempre com `host` explícito (o padrão é `localhost`).
- ❌ Trocar a imagem do Postgres, Kafka ou Prometheus só no compose (ou só no teste): as constantes de `test/support/*-image.ts` e a do smoke andam junto, e o `test-images.spec.ts` reprova o desalinhamento. Major de imagem (Node, Postgres) é PR planejado, não aceite do Dependabot (ele está no `ignore`).
- ❌ Action nova por tag (`@v4`): fixe por SHA com o comentário da versão (`@<sha> # v7.0.1`); imagem de ferramenta em `run:` por tag + digest, e na lista do Módulo 03 (o Dependabot não a vê). Dependência nova tem que passar no `npm audit --omit=dev --audit-level=high`; `overrides` só com a condição de remoção escrita ao lado (Módulo 03, E.2).
- ❌ Versão na URL (`/v2`) para trocar um campo, ou depreciar sem prazo: a política é o ADR-0012 (compatível por padrão, `/v2` só para redesenho, janela de 6 meses). Campo depreciado vai em `DEPRECATED_FIELDS` (`common/deprecation/`) com `Sunset` ≥ 90 dias depois do `Deprecation`: o `deprecation-policy.spec.ts` quebra o build se for menos.
- ❌ Mandar a regra da flag para o app (porcentagem, lista de usuários): vaza os testadores e congela a lógica na versão do app. O app recebe só o `true`/`false`.
- ❌ Bucket de rollout sem o nome da flag no hash (os mesmos usuários seriam cobaia de todo rollout) ou aleatório por requisição (a tela pisca); e flag lida "fail-open": sem configuração, desligada.
- ❌ Decidir permissão pela versão ou plataforma do app (`@AppClient()`): o header é do cliente, qualquer um manda `99.0.0`. Serve para compatibilidade e experiência.
- ❌ Middleware que responde por conta própria registrado com `app.use()`: roda antes do `pino-http` e a resposta não aparece no log de acesso (problema 3 do Módulo 14). Use middleware de módulo.
- ❌ Ler a política de versão sem cache (uma query por requisição) ou *fail-closed* (bloquear todos os apps se a leitura falhar): o `VersionPolicyService` usa TTL, leitura única e o último valor conhecido.
- ❌ Mudar um campo da API de uma vez (renomear, trocar o formato): expand/contract com os critérios do ADR-0008 (Sunset, versão mínima, métrica zerada). Coluna do read model: nunca `RENAME COLUMN`; adicionar → backfill idempotente → parar de usar (com backfill final) → **outro deploy** → remover. Código e `DROP` no mesmo deploy quebram a versão anterior no ar.
- ❌ Campo que a resposta SEMPRE devolve documentado como opcional (`@ApiPropertyOptional`): use `@ApiProperty` (com `nullable` se for o caso). Opcional na resposta, a remoção passa pelo oasdiff como inofensiva (problema 11 do Módulo 14).
- ❌ Devolver a linha do Prisma crua numa resposta: mapeie campo a campo (`toTaskListItem`), senão toda coluna nova vaza para o contrato.
- ❌ Versão completa (PATCH) ou `userId` como label de métrica; atributo de request com `trace.getActiveSpan()` dentro de middleware (cai no span do middleware): use `currentRequestSpan()`.
- ❌ Histograma customizado sem buckets explícitos (`advice.explicitBucketBoundaries`): os padrões do OTel são para ms, e o percentil de uma métrica em segundos sai inventado.
- ❌ DLQ no relay da outbox: decidido contra no Módulo 13.5 (falhas ali são de infraestrutura e atingem todas as mensagens); use o runbook.
- ❌ Enviar o push depois do COMMIT (crash no meio = push perdido) ou usar como chave de idempotência um id gerado na tentativa (o id da notificação): a chave é o `eventId`.
- ❌ Chamada de rede dentro de transação confiando só no `requestTimeout` do SDK da AWS: sem `throwOnRequestTimeout` ele só avisa (pendurou o consumer, problema 37 do Módulo 13); use também `AbortSignal.timeout`.
- ❌ Lambda de SQS lançando exceção pelo lote ou sem `ReportBatchItemFailures` no event source mapping: as mensagens boas voltam junto com a ruim.
- ❌ Consumer criando o span `process` sem o contexto do header (o trace do request se partiria); use o `KafkaConsumerRunner`.
- ❌ Consumer importando código do produtor (`tasks/`) para ler a mensagem, ou consultando tabelas da API: contrato próprio + projeção local.
- ❌ Projeção não idempotente (usar `createMany({ skipDuplicates })` / `updateMany`).
- ❌ Construtor de evento/command com vários parâmetros posicionais do mesmo tipo (já corrompeu o histórico uma vez: o banco de dev tem uma tarefa com título `"HIGH"`, prioridade passada na posição do título).

**Ciclo de vida**
- ❌ `process.exit()` ou `process.on('SIGTERM')` no código da app — o encerramento é do Nest (`enableShutdownHooks`); recurso que precisa fechar usa `onApplicationShutdown` (depois de o HTTP fechar), não `onModuleDestroy`.
- ❌ Liveness consultando banco ou outra dependência (reinício em massa quando a dependência cai).

**Código e testes**
- ❌ `any` sem justificativa; `console.log` em código de produção (use `Logger` do Nest: ele escreve pelo pino, em JSON, com `correlationId` e `trace_id`).
- ❌ Regra de negócio em controller.
- ❌ Importar `AppModule` estaticamente no topo de teste E2E — use `startE2EApp()` (`test/e2e/support/e2e-app.ts`).
- ❌ `sleep` fixo para esperar projeção em teste — use `eventually()`.
- ❌ `testTimeout` dentro de `projects` no `jest.config.ts` (é ignorado) — ver `test/setup-slow-suites.ts`.

**Processo**
- ❌ Push direto na `main` ou merge com CI vermelho (4 jobs obrigatórios: quality, integration, e2e, streaming).
- ❌ Mudar a API (rota, DTO, decorator do Swagger) sem `npm run openapi:generate` no mesmo PR (o CI falha); mudança incompatível de contrato sem expand/contract, ou só para "passar" com a label `breaking-change`.
- ❌ Decisão de arquitetura nova sem ADR em `docs/adr/` no mesmo PR; editar um ADR aceito (decisão que muda = ADR novo que o substitui).

---

## 🧪 Testes

| Suíte | Onde | Como |
|---|---|---|
| Unitários | `test/unit/` | Mocks; agregado testado **sem** mocks; timeout 5 s (lento = bug) |
| Integração | `test/integration/` | `startTestDatabase()` → Postgres real; contratos com o banco (constraints, `ON CONFLICT`) |
| E2E | `test/e2e/` | `startE2EApp()`, `registerAndLogin()`, `resetDatabase()`, `eventually()` |
| Streaming | `test/streaming/` | Traces: `startInMemoryTracing()` (`test/support/`) registra provider, propagador W3C e context manager, como o `NodeSDK`. `startTestKafka()` (imagem `apache/kafka` do compose, porta anunciada = mapeada) + `startTestDatabase()`; `KafkaConsumerRunner` real; espere por resultados do consumer, nunca `sleep`; teste de caminho de erro espera o erro **acontecer** (log/resultado) e usa tópicos próprios |

- Suítes com Testcontainers rodam em fila (`--runInBand`): paralelismo esgota a RAM da máquina de dev.
- Teste novo de banco/consistência eventual: rode **3 vezes** antes de confiar.
- `ts-jest` só transpila: `npx tsc --noEmit` pega erros de tipo que os testes não pegam.

---

## 🚧 Ainda NÃO implementado (não assuma que existe)

metadata dos eventos no `EventBus`/projeções · trace pelo SQS/Lambda (o `traceparent` para no consumer) · provedor de push real e registro de dispositivos · agregador de logs (Loki) · projeções fora do `EventBus` em memória (dual-write no read model) / replay de projeções · roteamento de alertas (Alertmanager) · webhook do GitHub no Argo CD (o commit novo é achado por polling, ~3 min) · promoção automática para produção (o ambiente local recebe a imagem por PR de deploy + Argo CD; o overlay `prod` é só validado, promovido à mão) · rate limit distribuído (Redis).

---

## 🎯 Checklist antes de propor código

- [ ] Autorização: guard na classe + `assertOwner` + `userId` do JWT?
- [ ] Entrada validada (DTO com `class-validator`, `UUID_V4` nos params)?
- [ ] Regra de negócio no agregado/service, não no controller?
- [ ] Teste unitário — e de integração/E2E se tocou banco ou HTTP?
- [ ] Migração revisada (sem `DROP COLUMN` acidental) + `prisma generate`?
- [ ] `npx tsc --noEmit`, `npm run lint` e `npm run test:unit` passando?
- [ ] README/AGENTS.md atualizados se o comportamento mudou?

**Você é responsável pelo código. IA é apoio, não substituto.**
