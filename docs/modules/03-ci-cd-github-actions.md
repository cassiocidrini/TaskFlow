# Módulo 03 — CI/CD com GitHub Actions

> **Projeto:** TaskFlow · **Trilha:** Do Pleno ao Excelente · **Última revisão:** 03/12/2026
>
> **Onde vive no código:** [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) ·
> [`prisma.config.ts`](../../prisma.config.ts) · [`jest.config.ts`](../../jest.config.ts) · [`package.json`](../../package.json) (scripts) ·
> [`Dockerfile`](../../Dockerfile) · [`.dockerignore`](../../.dockerignore) · [`scripts/docker/image-smoke.mjs`](../../scripts/docker/image-smoke.mjs) ·
> [`.github/dependabot.yml`](../../.github/dependabot.yml) · [`.github/workflows/codeql.yml`](../../.github/workflows/codeql.yml) ·
> [`CONTRIBUTING.md`](../../CONTRIBUTING.md) · [`.github/pull_request_template.md`](../../.github/pull_request_template.md) ·
> [`.github/workflows/ai-review.yml`](../../.github/workflows/ai-review.yml) (revisão por IA, consultiva: [Módulo 08](08-ia-no-desenvolvimento.md), E.6)

---

## 🎯 Objetivo

Montar uma esteira de **Integração Contínua** que valida **todo** push e pull request para a `main`:

- tipos (`tsc --noEmit`), lint (`oxlint`) e build;
- testes **unitários**, de **integração** e **E2E**, os dois últimos contra **PostgreSQL real** (Testcontainers);
- a **imagem de produção** construída e executada em todo PR (Etapa E.1);
- a **cadeia de suprimentos** vigiada em camadas: `npm audit`, Trivy, Dependabot, CodeQL e actions fixadas por SHA
  (Etapa E.2);
- **merge bloqueado** se qualquer verificação falhar (Ruleset da `main`);
- o **jeito de contribuir** escrito num lugar só: o `CONTRIBUTING.md` e o template de PR (Etapa E.4).

**Por que importa:** CI é a primeira linha de defesa contra regressões. Ele também é o que torna seguro trabalhar
em equipe: ninguém precisa "confiar" que o colega rodou os testes, porque o pipeline prova.

---

## 🧠 Conceitos

### CI × CD

| Sigla | Nome | O que faz | No TaskFlow |
|---|---|---|---|
| **CI** | Integração Contínua | Valida automaticamente cada mudança | ✅ |
| **CD** | Entrega Contínua | Deixa cada versão aprovada **pronta** para deploy | ✅ a imagem testada e atestada vai para o GHCR a cada merge (E.3) |
| **CD** | Deploy Contínuo | Publica em produção automaticamente | ❌ o deploy é o Módulo 02 (Kubernetes) |

### Vocabulário do GitHub Actions

| Termo | O que é |
|---|---|
| **Workflow** | Um arquivo YAML em `.github/workflows/` (aqui: `ci.yml`) |
| **Evento** | O gatilho (`push`, `pull_request`…) |
| **Job** | Um conjunto de passos que roda numa **máquina própria**; jobs diferentes rodam **em paralelo** por padrão |
| **Step** | Um comando (`run:`) ou uma action reutilizável (`uses:`) |
| **Runner** | A VM que executa o job (aqui `ubuntu-latest`); começa **limpa** a cada execução |

Como o runner começa vazio, todo job precisa: fazer *checkout* do código → instalar o Node → `npm ci` → rodar os comandos.

### `npm ci` × `npm install`

O `npm ci` instala **exatamente** o que está no `package-lock.json`, apaga o `node_modules` antes e falha se o lock
estiver dessincronizado. Resultado: builds **reprodutíveis**. O `npm install` pode atualizar versões dentro das
faixas do `package.json`, e o CI testaria algo diferente do que você testou.

---

## 🏗️ Arquitetura do pipeline

```mermaid
flowchart LR
    E["push / pull_request<br/>para a main"] --> Q
    E --> I
    E --> X
    E --> S
    E --> D
    E --> K
    subgraph Q [job: quality]
        direction TB
        q1[tsc --noEmit] --> q2[oxlint] --> q3[testes unitários] --> q4["nest build +<br/>contrato da API"]
    end
    subgraph I [job: integration]
        i1["Testcontainers<br/>PostgreSQL real"]
    end
    subgraph X [job: e2e]
        x1["HTTP + PostgreSQL real"]
    end
    subgraph S [job: streaming]
        s1["Kafka + PostgreSQL reais<br/>(Módulo 13)"]
    end
    subgraph D [job: image]
        d1[hadolint] --> d2["build + smoke<br/>(Etapa E.1)"]
    end
    subgraph K [job: manifests]
        k1["Kustomize + kubeconform<br/>(Módulo 02, 2.6a)"]
    end
    Q --> M{6 verdes?}
    I --> M
    X --> M
    S --> M
    D --> M
    K --> M
    M -->|sim| OK[merge liberado]
    M -->|não| NO[merge bloqueado]
```

**Por que jobs separados, e não um:**

| | Um job sequencial | Jobs paralelos |
|---|---|---|
| Feedback de um erro de lint | Espera os containers dos testes | Aparece em ~1 min no `quality` |
| Qual parte quebrou | Ler o log inteiro | O **nome** do job vermelho já diz |
| Tempo total | Soma de tudo | O tempo do job **mais lento** |
| Custo | 1 VM | Uma VM por job (cada uma repete `npm ci` + `prisma generate`) |

**O 4º job, `streaming` (Módulo 13.3).** A suíte `test:streaming` sobe um **Kafka real** (`apache/kafka:4.4.0`, a
mesma imagem do compose) além do Postgres, e prova o caminho outbox → relay → tópico. Ganhou job próprio, em vez de
entrar no de integração, pelos mesmos motivos da tabela: só ela paga o custo do broker (~400 MB, ~10 s de boot), e
um vermelho nela aponta direto para a mensageria. Com a 13.5, a suíte passou de ~19 s para ~54 s (~61 s com o `reports` da 13.6a, ~75 s com o redrive da 13.6c). Desde a 13.6d, o job de **integração** também testa as regras de alerta do Prometheus (`promtool test rules` num container): um alerta quebrado bloqueia o merge como um teste de código: o teste do DLT
indisponível espera um timeout **real** do produtor (10 s), porque é a única forma de provar que a mensagem não sai da
partição sem o ack.

**O 6º job, `manifests` (Módulo 02, 2.6a).** Renderiza cada ambiente do Kustomize (`k8s/overlays/*`) e valida o
resultado com o **kubeconform** contra o schema do Kubernetes 1.37 e o dos CRDs da Gateway API, em modo estrito (campo
desconhecido reprova). Não precisa de Node nem de `npm ci`: só o checkout e duas imagens por digest, então é o job mais
rápido. O mesmo script roda local: `npm run k8s:validate`.

---

## 📋 O workflow atual, comentado

```yaml
on:
  push:         { branches: [main, master] }
  pull_request: { branches: [main, master] }

# Menor privilégio: o CI só precisa LER o código (OWASP A08 — integridade do pipeline)
permissions:
  contents: read

# Um push novo no mesmo PR cancela o run anterior (não gasta minutos validando código obsoleto)
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  quality:
    name: Tipos, lint, unitários e build
    runs-on: ubuntu-latest
    timeout-minutes: 10   # todo job tem um (~5x o máximo medido); sem ele, um job travado espera 6 HORAS
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '24', cache: 'npm' }
      - run: npm ci
      - run: npx prisma generate
      - run: npx tsc --noEmit
      - run: npm run lint
      - run: npm run test:unit
      - run: npm run openapi:check   # build + snapshot do OpenAPI (Módulo 14.3)

  integration:   # mesmo setup + npm run test:integration
  e2e:           # mesmo setup + npm run test:e2e
  streaming:     # mesmo setup + npm run test:streaming (Kafka + Postgres via Testcontainers)
```

| Step | Por quê |
|---|---|
| `setup-node` com `cache: 'npm'` | Reaproveita o cache de pacotes entre execuções (instalação mais rápida) |
| `npx prisma generate` | Gera o client tipado; sem ele, nada que importe `@prisma/client` compila |
| `npx tsc --noEmit` | O `ts-jest` só **transpila**: erros de tipo passam nos testes e só o `tsc` pega |
| `npm run lint` | `oxlint --type-aware --deny-warnings`: regras que usam tipos, como `no-floating-promises` (Promise esquecida sem `await`) e `no-explicit-any`. Com `--deny-warnings`, um *warning* também falha o job: warning que não bloqueia vira ruído e se acumula |
| `npm run openapi:check` | Faz o `nest build` (com o plugin do Swagger) e confere se o contrato gerado bate com `docs/api/openapi.json` (Módulo 14.3): mudar a API sem atualizar o snapshot falha aqui |
| `timeout-minutes` (todo job, todo workflow) | O padrão do GitHub é **6 horas**: um job travado segura o PR (um check obrigatório que nunca termina) e ocupa o runner. O valor é ~5x o máximo medido em 15 runs, arredondado para cima, com piso de 5 min: a folga cobre cache frio e runner lento, e um travamento morre em minutos. O `workflow-timeouts.spec.ts` exige o campo em todo job: um job novo sem ele reprova o CI |

**Os tempos medidos** (15 runs com sucesso de cada workflow, dez/2026) e o timeout de cada job:

| Workflow | Job | Média | Máximo | Timeout |
|---|---|---:|---:|---:|
| `ci.yml` | Tipos, lint, unitários e build | 58 s | 75 s | 10 min |
| | Integração · E2E · Streaming | 116 · 107 · 130 s | 143 · 132 · 149 s | 15 min |
| | Imagem Docker | 139 s | 154 s | 15 min |
| | Manifestos | 10 s | 16 s | 5 min |
| `publish-image.yml` | Publicar imagem | 166 s | 188 s | 20 min (um timeout no meio deixaria a publicação pela metade) |
| | PR de deploy | 10 s | 12 s | 5 min |
| `api-contract.yml` | Contrato da API | 7 s | 16 s | 5 min |
| `codeql.yml` | CodeQL | 61 s | 76 s | 15 min |
| `ai-review.yml` | Revisão por IA | ~65 s | 77 s | 15 min |

### O workflow do contrato da API (Módulo 14.3)

[`api-contract.yml`](../../.github/workflows/api-contract.yml) roda o **oasdiff** entre o `docs/api/openapi.json` da base
do PR e o do PR, e falha numa mudança incompatível, a menos que o PR tenha a label `breaking-change`. É um workflow
**separado** porque reage a `labeled`/`unlabeled`: no `ci.yml`, pôr uma label dispararia de novo todos os jobs. O
valor da label entra no shell como **booleano calculado pelo GitHub** (`contains(...)`), nunca como texto do PR: nada
que o autor do PR escreve vira comando (*script injection* em Actions). Validado com o `actionlint`.

### O CI sem `.env`

O `.env` está no `.gitignore`, então **o runner não o tem**. Duas consequências:

1. **`prisma.config.ts`** usa um *placeholder*, porque o `prisma generate` lê a configuração mas não conecta no banco:

   ```ts
   url: process.env.DATABASE_URL ?? 'postgresql://placeholder:placeholder@localhost:5432/placeholder',
   ```

2. **Testes de integração e E2E** sobem o próprio PostgreSQL com Testcontainers e definem as variáveis de ambiente
   **antes** de carregar o `AppModule`. A app valida o ambiente no boot, então um import antecipado quebraria
   justamente no CI, onde não há `.env` para mascarar o problema (detalhes no [Módulo 07](07-testes.md)).

> O runner `ubuntu-latest` do GitHub já vem com Docker, e por isso o Testcontainers funciona no CI sem configuração extra.

---

## 🐳 A imagem de produção (Etapa E.1)

### O que havia

O `Dockerfile` tinha dois estágios e parecia razoável. Construído e inspecionado em 24/11/2026:

| Achado | Consequência |
|---|---|
| `node:20-alpine` | O projeto exige Node 24 (`engines`, `.nvmrc`, CI): a imagem rodava uma versão que nenhum teste usa |
| **Sem `.dockerignore`** + `COPY . .` | O estágio de build tinha o **`.env` com o `JWT_SECRET`** e o `.git` inteiro. E o `node_modules` do host (782 MB) **sobrescrevia** o do `npm ci`, com binários nativos compilados para outra libc (glibc no host, musl no Alpine) |
| Runtime com o `node_modules` do build | jest, testcontainers, ts-node e a CLI do Prisma em produção: **1.248 MB** e **51 CVEs HIGH/CRITICAL** (Trivy) |
| Sem `USER` | O processo rodava como **root** (uid 0) |
| Sem `HEALTHCHECK` | Os probes do Módulo 01 existiam, mas nada os chamava |

**A causa comum:** nada construía nem rodava essa imagem. O Dockerfile ficou para trás quando o projeto foi para o
Node 24, e ninguém percebeu. **Arquivo que nada executa apodrece em silêncio**, e por isso a correção inclui um job
no CI.

### O Dockerfile novo

```text
base       node:24.23.0-alpine3.24@sha256:…  (tag exata E digest, escritos uma vez só) + openssl/busybox corrigidos
deps       npm ci (todas as dependências; cache do npm montado pelo BuildKit)
build      prisma generate + nest build (o plugin do Swagger só roda no nest build)
prod-deps  npm ci --omit=dev --omit=optional + o client gerado do Prisma
migrate    docker build --target migrate → prisma migrate deploy (como usuário node)
runtime    NODE_ENV=production · sem npm/yarn/corepack · código do root · USER 1000:1000
           HEALTHCHECK em /health/live · CMD ["node", "dist/main"]
```

| Decisão | Por quê |
|---|---|
| **`.dockerignore` como allowlist** (`*` e depois `!src/`, `!prisma/`...) | Numa lista do que excluir, cada arquivo novo (um `.env.local`, uma chave) entra na imagem até alguém lembrar de listá-lo. Mais os `COPY` explícitos: duas proteções independentes (o Dockerfile antigo com o `.dockerignore` novo já não leva o `.env`) |
| **Tag exata + digest** | Uma tag móvel (`node:24-alpine`) muda por baixo sem nenhum commit; o build de amanhã deixa de ser o que foi testado hoje. Num estágio `base`, e não num `ARG`: o hadolint e o Dependabot não leem a tag dentro de `${...}` |
| **`--omit=optional` também** | O `@prisma/client` declara `prisma` e `typescript` como peers **opcionais**; sendo devDependencies da raiz, o lockfile os marca `devOptional`. Só com `--omit=dev`, 102 pacotes de desenvolvimento (a CLI do Prisma, o Studio, o TypeScript) iam para produção: 605 → 373 MB de `node_modules` |
| **Código do root, processo do `node` (uid 1000)** | O processo lê o próprio código, mas não o altera: uma invasão da API não persiste nada em `dist/`. Com `COPY --chown=node`, ele poderia. **Numérico** (`USER 1000:1000`, E.2): com `runAsNonRoot: true`, o Kubernetes só confere que o usuário não é root se o uid for um número, e recusa o pod com `USER node` (regra DL3066 do hadolint) |
| **Sem npm, yarn e corepack no runtime** | O `CMD` é `node`. Saem 6 CVEs (undici e brace-expansion empacotados no npm) e o instalador de pacotes que um invasor usaria. **Não reduz o tamanho:** o `rm` numa camada posterior só esconde os arquivos (*whiteout*); os bytes continuam na camada da imagem base |
| **`HEALTHCHECK` no *live*, não no *ready*** | O *ready* depende do banco. Com o banco fora, todas as réplicas ficariam *unhealthy* ao mesmo tempo, e um orquestrador que reinicia *unhealthy* derrubaria todas por um problema que não é delas. O teste usa o `fetch` do Node, sem instalar `curl` |
| **Migração em target separado** | Com várias réplicas, cada uma migraria ao subir (corrida), e a API precisaria de permissão de DDL. Roda uma vez antes do deploy; no Kubernetes, um Job (Módulo 02) |
| **Uma imagem para todos os processos** | API, relay, consumers e CLIs são o mesmo artefato testado; muda só o comando (`docker run <imagem> node dist/relay`). Um worker roda com `--no-healthcheck` (não escuta a porta 3000) |
| **`CMD` em forma exec, com `node` direto** | O node é o PID 1 e recebe o SIGTERM, que dispara o graceful shutdown do Módulo 01 (medições abaixo) |

### O PID 1 e o `docker stop`, medido

O `docker stop` manda SIGTERM ao **PID 1** do container e, se ele não sair em 10 s, SIGKILL. Quem é o PID 1 decide
se o graceful shutdown roda:

| `CMD` | PID 1 | `docker stop` | Exit | Graceful shutdown |
|---|---|---|---:|:---:|
| `["node", "dist/main"]` (o adotado) | node | **0,15 s** | 0 | ✅ |
| `node dist/main` (forma shell, um comando só) | node (o `sh` do Alpine faz `exec`) | 0,16 s | 0 | ✅ |
| `node dist/main; echo saiu` (o shell continua vivo) | `/bin/sh` | **10,14 s** | **137** (SIGKILL) | ❌ |
| `["npm", "run", "start:prod"]` | npm | 0,67 s | **1** | ✅ |

O caso que quebra é um **shell que continua vivo** como PID 1: ele não repassa o sinal, e as requisições em andamento
são cortadas pelo SIGKILL. Com o npm 11, o sinal chega, mas o container sai com **1**: para o orquestrador, todo
deploy vira um encerramento com falha.

> **Lição de método:** o desenho desta etapa afirmava que "com o npm no meio, o sinal não chega". A medição
> desmentiu: o npm 11 repassa o SIGTERM. O comentário do Dockerfile foi corrigido para o que foi medido, e a tabela
> mostra o caso que realmente quebra.

### O smoke test e o job `image`

[`scripts/docker/image-smoke.mjs`](../../scripts/docker/image-smoke.mjs) (`npm run docker:smoke`, o mesmo no CI e na
máquina) constrói a imagem e, numa rede Docker própria com um Postgres vazio, verifica 7 propriedades: o target
`migrate` aplica as migrações; a API fica `healthy`; o `/health/ready` responde 200; o uid é 1000; não há escrita em
`dist/`; não há npm; e o `docker stop` termina com exit 0 em menos de 5 s, com o log da drenagem.

O job `image` do CI roda o hadolint, o Trivy (E.2) e esse smoke. **Mutação:** sem o `USER` e com o `CMD` em forma shell
(`node dist/main; echo saiu`), o smoke falha em 3 verificações: uid 0, escrita em `dist/` e `exit 137, 10.14 s`.

### Como reproduzir

```bash
npm run docker:smoke                                   # o teste completo (~1 min com cache)
docker build -t taskflow .                             # a imagem da API
docker build --target migrate -t taskflow:migrate .    # a imagem da migração
docker run --rm -e DATABASE_URL=... taskflow:migrate   # aplica as migrações
docker run --rm --no-healthcheck -e DATABASE_URL=... -e KAFKA_BROKERS=... taskflow node dist/relay
docker run --rm -i hadolint/hadolint:v2.15.1 < Dockerfile
```

### Perguntas de entrevista

- **"Por que o seu container não roda como root?"** Porque uma falha na aplicação daria root no container, e um
  escape do container ficaria mais perto do host. Roda como uid 1000, e o código pertence ao root: o processo nem
  consegue alterar o próprio código.
- **"O que acontece no `docker stop`?"** SIGTERM no PID 1 e SIGKILL depois de 10 s. Se o PID 1 for um shell que não
  repassa o sinal, a aplicação nunca fica sabendo, e as requisições em andamento morrem. Medi: 10,14 s e exit 137.
- **"Onde rodam as migrações?"** Num passo separado, uma vez antes do deploy, e nunca no boot de cada réplica.
- **"Liveness ou readiness no healthcheck?"** Liveness: com o banco fora, readiness derrubaria todas as réplicas
  juntas.
- **"Como você reduziu a imagem?"** Multi-stage, só dependências de produção, e descobrindo o `devOptional`. E sei que
  `rm` numa camada posterior não reduz o tamanho, só esconde os arquivos.

---

## 🔗 Cadeia de suprimentos (Etapa E.2)

O código que roda em produção é quase todo de outras pessoas: ~370 MB de `node_modules`, a imagem base, as actions do
CI e as ferramentas que elas executam. A defesa é em camadas, cada uma olhando uma coisa diferente:

| Camada | Ferramenta | Olha | Bloqueia o merge? |
|---|---|---|---|
| Código | `npm run security:audit` (job `quality`): o `npm audit --omit=dev` com exceções por ID e com prazo | As dependências de **produção**, pelo lockfile | ✅ HIGH ou CRITICAL, salvo exceção válida (ADR-0016) |
| Artefato | Trivy (job `image`), `--ignore-unfixed` e `.trivyignore.yaml` | A imagem **como vai para produção**: Alpine, Node e `node_modules` | ✅ HIGH ou CRITICAL com correção, salvo exceção válida |
| Atualização | Dependabot (`.github/dependabot.yml`) | npm, actions, a imagem base e o compose, toda semana | — (abre PRs; o CI decide) |
| Nosso código | CodeQL (`security-extended`) | Injeção, SSRF, ReDoS: dado do usuário chegando a um ponto perigoso | Pelo Ruleset (*code scanning*) |
| Imutabilidade | Actions por **SHA**; hadolint, Trivy e oasdiff por **tag + digest** | O que o CI executa | — |

### As decisões

| Decisão | Por quê |
|---|---|
| **Portão só em produção** (`--omit=dev`) | As devDependencies não vão para a imagem. Bloquear por elas (eram 46 no total contra 16 em produção) gera ruído, e um portão barulhento ensina o time a ignorá-lo |
| **Dois portões, código e artefato** | O `npm audit` não enxerga o Alpine nem o Node da imagem; o Trivy não roda sem construir a imagem. Um pega cedo e barato, o outro pega o que realmente vai para o ar |
| **`--ignore-unfixed` no Trivy** | Uma CVE sem versão corrigida não tem ação possível; bloquearia todo PR até o mantenedor publicar uma correção |
| **Dependabot semanal e agrupado** | Um PR por família (Nest, OpenTelemetry, Prisma, AWS SDK e "outras") com minor e patch; major sozinho, porque precisa de changelog. Sem grupos, seriam dezenas de PRs por semana, e PR que ninguém revisa vira merge sem olhar |
| **Actions por SHA** | Uma tag é um ponteiro que o dono (ou um invasor com acesso ao repositório dele) pode mover. Em 2025, as tags do `tj-actions/changed-files` foram movidas para um commit que vazava segredos de milhares de pipelines. Um SHA não muda. O comentário `# v7.0.1` diz a versão, e o Dependabot atualiza os dois |
| **CodeQL no repositório** (*advanced setup*) | A configuração fica versionada e revisada em PR, com as actions fixadas como o resto. O *default setup* da interface funcionaria, mas fora do código |
| **Aceite de risco com prazo, por ID** ([ADR-0016](../adr/0016-aceite-de-risco-de-vulnerabilidade-com-prazo.md)) | Em dez/2026, 19 avisos do `tar` deixaram a `main` vermelha, com a correção só num *major* que os pacotes pais não aceitam e nada alcançável em produção. (O CRITICAL do `cross-spawn` também chegou a ser excetuado, por engano: tinha correção na própria 7.1; ver o problema 23.) Exceção em `security/vulnerability-exceptions.json` (espelhada no `.trivyignore.yaml`): IDs exatos, motivo, 30 dias de prazo, nunca mais de 90. Vencida, reprova sozinha. Vulnerabilidade do **sistema** (Alpine) nunca vira exceção: se corrige |
| **`overrides` do `effect`** | O `@prisma/config` 7.10.1 fixa `effect@3.20.0` exato (ReDoS, HIGH). A correção (3.22.1) é do mesmo major, mas o npm só oferecia **voltar o Prisma para a 6.12**. O `overrides` força a versão corrigida. **Remover** quando o Prisma atualizar o `effect` (o `npm ls effect` mostra quem pede qual) |

### Antes × depois

| | `main` antes da E.2 | Depois |
|---|---|---|
| `npm audit`, produção | 16 (9 HIGH, 7 moderadas) | **0** |
| `npm audit`, tudo | 46 (11 HIGH) | 31 (2 HIGH, só em dev) |
| Imagem (Trivy 0.76.2, a mesma régua) | 5 HIGH, 10 MEDIUM | **0 HIGH**, 7 MEDIUM |
| Actions | `@v4` (tag) | v7, por SHA |

O `npm audit fix` (sem `--force`) mudou 54 pacotes, todos dentro das faixas do `package.json`. **Mutação:** com o
lockfile antigo, o portão do `npm audit` sai com 1; com o novo, 0.

### O que fica na configuração do repositório

Não é código, então fica com quem administra o repositório (*Settings*):
- **Code security → Dependabot security updates:** ligado. Um PR de correção sai quando a CVE é publicada, sem
  esperar a segunda-feira.
- **Rules → Rulesets → main → Require code scanning results:** CodeQL, bloqueando alertas de segurança *High or
  higher*. O check do CodeQL sempre "passa" (a análise roda); o que bloqueia é o achado, e isso é regra de *code
  scanning*, não de *status check*.

### A primeira rodada do Dependabot

Ao entrar na `main`, o Dependabot não esperou a segunda-feira: abriu 13 PRs de uma vez (6 de imagens, 5 grupos do
npm e 2 majors). Os vermelhos eram os portões funcionando:

| PR | Falhou em | O que o portão pegou |
|---|---|---|
| Prometheus v3.15 → v3.16 | integração | O teste que exige a imagem do `promtool` igual à do compose: o Dependabot só trocou o compose |
| Node 24 → 26 na imagem | job `image` | O `npm ci` quebra dentro da imagem com o Node 26 (sem o smoke da E.1, verde) |
| Grupo `nestjs` | `openapi:check` | O `@nestjs/terminus` novo mudou o schema do `/health` no OpenAPI: o portão de contrato (14.3) pegou uma mudança de API vinda de **dependência** |
| Grupo `opentelemetry` | `npm ci` (`ERESOLVE`) | O grupo subiu pacotes que precisam andar juntos e o resolvedor recusou a combinação |

**O verde que preocupava:** o Postgres 16 → 18 passou em todos os checks, porque os testes sobem o próprio Postgres
16.15 pelo Testcontainers. Só o Prometheus tinha a guarda "imagem do teste = imagem do compose"; para o Postgres e o
Kafka, havia apenas um comentário. Duas correções:

- **[`test-images.spec.ts`](../../test/unit/test-images.spec.ts)** (unitário, sem Docker): as imagens de Postgres,
  Kafka e Prometheus dos testes, e a do Postgres do smoke, têm de ser as do compose. Um PR que mexa só no compose
  falha no primeiro minuto do CI e diz o que alinhar. **Mutação:** o compose com o Postgres 18.6 e o Kafka 4.4.0
  (os dois PRs do Dependabot) deixa 3 testes vermelhos.
- **Major de imagem fora do Dependabot** (`ignore` de `version-update:semver-major` em `docker` e
  `docker-compose`, e no `@types/node`, que segue o major do runtime). Node 24 → 26 mexe no `.nvmrc`, no `engines`,
  no CI e na imagem juntos; Postgres 16 → 18 não abre o volume antigo. É decisão de projeto, num PR planejado.

**A triagem.** O Ruleset exige a branch atualizada com a `main`, então mergear os PRs um por um seria ~12 ciclos de
"rebase → CI → merge" (cada merge desatualiza os outros). O **atraso da primeira rodada** entrou num PR consolidado,
validado uma vez; daqui em diante, o fluxo semanal é PR a PR. No consolidado:

| Atualização | Validação além do CI |
|---|---|
| Node 24.22.3 (patch, digest conferido puxando a imagem) | Smoke da imagem 7/7, Trivy sem HIGH |
| Compose: Prometheus 3.16, Grafana 13.3.1, Kafka 4.4.0, kafka-exporter 1.11, LocalStack 2026.10.8 (+ as constantes dos testes) | Compose recriado: 11 regras do Prometheus `ok`, Grafana `ok` sem erro no log, tópicos do Kafka preservados no volume, exporter com métricas de lag, Terraform com 14 recursos no LocalStack. **O CI não sobe nada disso**: sem esse passo, só o Kafka e o Prometheus estariam testados |
| npm: grupos nestjs (o `core` alinhado à 12.6, pendência da E.2), prisma, aws-sdk, outras; autocannon 9 (remove o `uuid` vulnerável) | OpenAPI regerado: o `terminus` 12.2 passou a declarar o schema do `/health` como componente (−328/+137 linhas), e o oasdiff diz **compatível**. Autocannon 9: 100 respostas 200 e o resto 429, o rate limit de 100/min funcionando |

**Fora do consolidado: o OpenTelemetry.** O grupo trouxe o `sdk-node` 0.301, que exige o `@opentelemetry/core` 3.x
(estamos no 2.x): é a migração do SDK 2 → 3, um major, e o filtro "só minor e patch" deixou os pacotes 3.x de fora
(`ERESOLVE`). O grupo `opentelemetry` agora aceita major, para a migração chegar inteira num PR. A migração foi feita
em seguida, num PR próprio ([Módulo 01](01-observabilidade.md), seção "A migração do OpenTelemetry 2 → 3").

### Imagens fora do Dependabot (revisão manual)

O Dependabot lê `uses:`, Dockerfile e compose, mas não comandos dentro de `run:`. Revise a cada poucos meses:

| Imagem | Onde | Versão |
|---|---|---|
| `hadolint/hadolint` | `ci.yml` (job `image`) | v2.15.1 |
| `aquasec/trivy` | `ci.yml` (job `image`) | 0.76.2 |
| `tufin/oasdiff` | `api-contract.yml` e `scripts/openapi/diff.mjs` (a mesma nos dois) | v1.37.0 |
| `registry.k8s.io/kustomize/kustomize` | `scripts/k8s/validate-manifests.sh` (job `manifests`) | v5.8.1 (a mesma embutida no `kubectl` 1.37.2) |
| `ghcr.io/yannh/kubeconform` | `scripts/k8s/validate-manifests.sh` | v0.8.0; os schemas por **commit** (`yannh/kubernetes-json-schema` e `datreeio/CRDs-catalog`), atualizar junto com a versão do cluster |
| `postgres` | `scripts/docker/image-smoke.mjs`, `test/support/postgres-image.ts` e `k8s/base/postgres.yaml` (este por tag e digest) | 16.16 (o mesmo do compose) |

### Perguntas de entrevista

- **"Como você lida com dependências vulneráveis?"** Em camadas: portão no código (`npm audit`, só produção), portão
  no artefato (Trivy), atualização contínua agrupada (Dependabot) e análise do nosso código (CodeQL).
- **"Por que fixar a action por SHA?"** Porque a tag é um ponteiro móvel, e o caso do `tj-actions` mostrou o estrago.
- **"O `npm audit fix` sugeriu voltar um major. E aí?"** Olhei a cadeia (`npm ls`): a correção estava no mesmo major
  da dependência transitiva, então usei `overrides`, com a condição de remoção escrita.
- **"Bloquear por vulnerabilidade de devDependency?"** Não: não chega à produção, e portão barulhento é ignorado.
- **"Saiu uma CVE sem correção compatível e a `main` travou. O que você fez?"** Corrigi o que tinha correção (o
  sistema da imagem, a versão do `tar` dentro da faixa), analisei o alcance do resto (o `tar` só roda no
  `npm install`) e aceitei por escrito, **por ID e com prazo**, nos dois portões. Não forcei um *major* de 5 dias com
  `overrides`, nem baixei o nível do portão (ADR-0016). E errei uma vez: excetuei o `cross-spawn`, que tinha correção
  na própria faixa; o aviso de exceção sobrando, desenhado no portão, mostrou o erro no mesmo dia.

---

## 📦 CD: a imagem publicada no GHCR (Etapa E.3)

A cada merge na `main`, o workflow [`publish-image.yml`](../../.github/workflows/publish-image.yml) publica a imagem
de produção no GitHub Container Registry, testada e atestada. É a primeira metade do CD: a entrega. A segunda metade,
o deploy, é um **PR** aberto pelo próprio workflow (job `deploy-pr`, Módulo 02, 2.6b): ele troca o digest no overlay
do Kubernetes, o CI roda, e o merge faz o Argo CD aplicar.

```text
merge na main ─► "Publicar imagem" (push na main; também manual, só na main)
  1. docker build UMA vez: taskflow:sha-<commit> e o target migrate (taskflow-migrate), com labels OCI
  2. smoke (7 verificações) e Trivy NESSAS imagens, sem rebuild
  3. push: ghcr.io/cassiocidrini/taskflow:sha-<commit> (o commit) e :main (ponteiro); imutável é o digest
           ghcr.io/cassiocidrini/taskflow-migrate:sha-<commit>
  4. atestados assinados (Sigstore), presos ao digest: proveniência SLSA das duas imagens e o SBOM (CycloneDX) da API
  5. job deploy-pr (2.6b): token de 1 h de um GitHub App → troca os dois digests em k8s/overlays/local → abre um PR
     → fecha os PRs de deploy ANTIGOS ainda abertos (só do App, só de commits ancestrais: um de cada vez)
     (o merge dele não dispara este workflow: o filtro `paths` só casa com o que entra na imagem e com o
      próprio pipeline; um overlay não casa, senão seria um loop)
```

| Decisão | Por quê |
|---|---|
| **A imagem publicada é a testada** | Constrói uma vez, testa e publica o mesmo digest. Construir de novo para publicar seria publicar algo que ninguém testou (uma dependência pode ter mudado entre os dois builds). O smoke aceita imagens prontas (`IMAGE` e `MIGRATE_IMAGE`) e, nesse caso, não as apaga |
| **Workflow separado, só ele com escrita** | `packages: write`, `id-token: write` e `attestations: write` ficam só no job de publicação. O CI dos PRs continua só com leitura: código de PR nunca roda com um token que publica |
| **`sha-<commit>` e digest, sem `latest`** | O `latest` não diz o que está rodando nem permite rollback. A tag `sha-` diz o commit, mas **não é imutável**: um `workflow_dispatch` no mesmo commit reconstrói (build Docker não é bit a bit reproduzível: datas, label `created`) e a sobrescreve com outro digest. O deploy referencia o **digest** (o resumo do workflow mostra o `@sha256:` de cada imagem); a tag `main` é só para humanos |
| **`docker login`/`push` direto** | Sem `docker/login-action` nem `build-push-action`: cada action a menos é uma dependência a menos (E.2). As únicas actions novas são as oficiais de atestado (`actions/attest`), fixadas por SHA |
| **Digest da saída do `push`** | É o que o registry de fato guardou. O `docker inspect` muda de comportamento com o image store do Docker (clássico × containerd) |
| **Proveniência e SBOM atestados** | Qualquer pessoa confere: esta imagem saiu deste commit, por este workflow, e contém isto. Fecha a "imagem não assinada" do A08 (Módulo 06). O SBOM vem do Trivy, que já estava no pipeline |
| **O deploy por PR de um GitHub App** (2.6b, ADR-0018) | Um PR aberto pelo `GITHUB_TOKEN` não dispara workflows, e os checks obrigatórios nunca rodariam. O App gera um token de 1 hora, só deste repositório, só com `contents` e `pull-requests`; a chave privada fica num *secret*, o Client ID numa *variable*. O `GITHUB_TOKEN` do job continua só leitura |
| **`paths`: só o que entra na imagem** | Publica quando muda a allowlist do `.dockerignore` (`src/`, `prisma/`, `package*.json`, configs do build), o `Dockerfile`, o `.dockerignore`, este workflow ou os scripts que ele executa. Qualquer outro commit daria a mesma imagem com outro digest, e um PR de deploy que não muda nada. O merge do PR de deploy (só um overlay) não casa: sem isso, publicaria, abriria outro PR, num loop. Um commit misto (código + docs) publica: basta um arquivo casar. Antes era um `paths-ignore` (overlays e docs), e cada bump do Dependabot no compose ou no `ci.yml` publicava (problema 28). O `publish-image-workflow.spec.ts` confere a lista contra o `.dockerignore` e os scripts chamados |
| **Publicações em fila** (`cancel-in-progress: false`) | Um push cancelado no meio deixaria a `main` apontando para uma imagem e a `sha-` para outra |

**Validado antes do merge, num registry local** (`registry:2` no lugar do GHCR): os mesmos comandos do workflow
construíram, o smoke passou nas imagens prontas (7/7) sem apagá-las, o Trivy passou, o SBOM saiu com 443
componentes, e o digest extraído da saída do `push` **é o ID da imagem testada**: apagada a local e baixada pelo
digest, o ID bateu. Os atestados só existem no GitHub (OIDC); conferidos depois do primeiro run.

**Conferir uma imagem publicada:**

```bash
gh attestation verify oci://ghcr.io/cassiocidrini/taskflow@sha256:<digest> --repo cassiocidrini/TaskFlow
docker pull ghcr.io/cassiocidrini/taskflow@sha256:<digest>      # deploy e rollback: sempre pelo digest
```

O `gh attestation` só existe a partir do `gh` 2.49; o do Ubuntu 24.04 (apt) é o 2.45 (problema 30). Nele, dá para
**listar** os atestados pela API REST e ler o que dizem:

```bash
gh api repos/cassiocidrini/TaskFlow/attestations/sha256:<digest> \
  --jq '.attestations[].bundle.dsseEnvelope.payload' | while read -r p; do
  echo "$p" | base64 -d | jq -c '{tipo: .predicateType, imagem: .subject[0].digest}'
done
```

Isso **mostra** a proveniência (o commit e o workflow ficam em `.predicate`), mas **não confere a assinatura**:
quem a confere é o `gh attestation verify` (ou o `cosign verify-attestation`). Para checar de verdade, atualize o `gh`
pelo repositório oficial do GitHub CLI.

**Visibilidade:** um pacote novo no GHCR nasce privado. Para o Kubernetes local (Módulo 02) baixar sem
credencial, ele fica público (*Packages → taskflow → Package settings*).

### Perguntas de entrevista

- **"Como você garante que a imagem em produção é a que foi testada?"** Construindo uma vez, testando, publicando o
  mesmo digest e fazendo o deploy pelo digest.
- **"Por que não `latest`?"** Não diz o que está rodando, e "voltar para o latest de ontem" não existe.
- **"Como alguém confere de onde veio a imagem?"** Pelo atestado de proveniência, assinado com um certificado de
  curta duração emitido para o workflow (sem chave guardada em segredo), verificado com `gh attestation verify`.

---

## 🔒 Proteção da `main` (Ruleset)

A proteção é um **Ruleset** (*Settings → Rules → Rulesets*), o formato que o GitHub recomenda no lugar da "regra
clássica" de Branch Protection. A configuração, como a API do GitHub a devolve
(`gh api repos/{owner}/{repo}/rulesets/<id>`):

```text
Ruleset "main" · enforcement: active · bypass: ninguém · alvo: ~DEFAULT_BRANCH
✅ Restrict deletions                       (deletion)
✅ Block force pushes                       (non_fast_forward)
✅ Require a pull request before merging    (pull_request, 0 aprovações: projeto de uma pessoa só)
✅ Require status checks to pass            (required_status_checks, strict = branch atualizada com a main)
   • Tipos, lint, unitários e build
   • Testes de integração (Testcontainers)
   • Testes E2E (Testcontainers)
   • Testes de streaming (Kafka + Postgres, Testcontainers)
   • Mudanças incompatíveis no contrato da API   (Módulo 14.3)
   • Imagem Docker (hadolint e smoke)            (Etapa E.1)
   • CodeQL                                      (Etapa E.2; publicado pelo code scanning, não pelas Actions)
   • Manifestos do Kubernetes (Kustomize e kubeconform)   (Módulo 02, 2.6a)
```

> Conferido pela API em 24/11/2026: 7 checks. O `CodeQL` entrou como *status check* (o check run que o code
> scanning publica reprova quando a análise acha alerta acima do limite de *Protection rules*, padrão *High or
> higher*), e não como a regra *Require code scanning results*: os dois caminhos bloqueiam o mesmo achado.

> ⚠️ **Achado em 10/11/2026:** ao incluir o 4º check, a tela de Branch Protection estava **vazia** e a API respondia
> `Branch not protected`. A regra descrita nas versões anteriores deste módulo não existia (não dá para saber desde
> quando), e a `main` aceitava push direto. O Ruleset acima foi criado nesse dia.
> Lição: configuração fora do código também precisa ser **verificada**, não só documentada; o `gh api` torna isso um
> comando.
>
> **0 aprovações** é deliberado: com 1, o próprio autor não consegue aprovar o PR e o merge trava. Num time, 1 ou 2.

| Ação | Resultado |
|---|---|
| Push direto na `main` | ❌ Bloqueado (só via PR) |
| PR com qualquer job vermelho | ❌ Merge bloqueado |
| PR com os 8 checks verdes | ✅ Merge liberado |

> ⚠️ **Armadilha ao renomear jobs:** o check obrigatório é identificado pelo **nome** do job. Quando o job único
> `Build & Test` virou três jobs, o check antigo **nunca mais reportaria**, e o PR ficaria travado em
> *"Expected — Waiting for status to be reported"*. Depois de renomear, rode o CI uma vez e atualize a lista de checks.
>
> O mesmo vale para um job **novo**: o `streaming` (13.3) só passa a bloquear o merge depois de adicionado à lista de
> checks obrigatórios, e ele só aparece na lista depois de rodar uma vez.

### Níveis de rigor

| Nível | Configuração | Quando usar |
|---|---|---|
| Light | CI roda, mas não bloqueia | Protótipo solo |
| Médio | CI bloqueia o merge | Projeto solo sério (**o TaskFlow**) |
| Rigoroso | + PR obrigatório com 1 aprovação | Time profissional |
| Extremo | + 2 aprovações + commits assinados | Sistemas críticos (financeiro, saúde) |

---

## 🔁 O fluxo de trabalho na prática (Etapa E.4)

O ciclo abaixo nasceu nas primeiras correções do projeto (PRs #1 a #6) e hoje está escrito, para quem chega, no
[`CONTRIBUTING.md`](../../CONTRIBUTING.md): o ambiente, qual suíte rodar para cada tipo de mudança, o ciclo do PR, o
que não se negocia (segredo, exceção com prazo, documentação no mesmo PR, ADR, medição) e as receitas do `AGENTS.md`.

```text
git switch -c feat/<assunto>      → uma branch por assunto
commits no padrão Conventional    → feat: · fix: · test: · docs: · chore:
git push -u origin feat/<assunto> → abre o PR com descrição (contexto, o que muda, testes)
CI roda os 3 jobs                 → vermelho? corrige na mesma branch
squash and merge                  → 1 PR = 1 commit na main (histórico linear)
git switch main; git pull; git fetch --prune; git branch -D feat/<assunto>
```

> Depois de um *squash*, o `git branch -d` recusa apagar a branch: os commits dela têm hashes diferentes do commit
> "esmagado" na `main`. Como o PR está *Merged*, o `-D` é seguro.

**O template de PR** ([`.github/pull_request_template.md`](../../.github/pull_request_template.md)) preenche a descrição
de todo PR novo com as mesmas seções: *Contexto* (o problema, com a evidência), *O que muda* (as decisões e o porquê,
não a lista de arquivos), *Fora do escopo* (o que ficou de fora de propósito, e onde está registrado), *Como foi
provado* (antes × depois e a mutação de cada teste novo) e um checklist de documentação e segurança.

| Decisão | Por quê |
|---|---|
| **Um `CONTRIBUTING.md` curto, que aponta** | As regras do código já vivem no `AGENTS.md`, e o detalhe de cada tema, no seu módulo. Copiar para cá criaria duas versões que divergem; o guia diz **o que** fazer e linka **onde** está o porquê |
| **"Como foi provado" no template** | Um PR que diz "testado" não prova nada; o número de antes e depois, e a mutação que faz o teste novo reprovar, provam. É o padrão que o projeto já seguia (o PR #3, com os 10 `append` simultâneos), agora pedido a todo PR |
| **"Fora do escopo" no template** | Deixar algo de fora é decisão, não esquecimento, quando está escrito. Revisores (e entrevistadores) perguntam primeiro pelo que **não** foi feito |
| **O título explicado no próprio template** | Com squash, o título do PR vira a mensagem do commit na `main`: é o que o `git log` vai mostrar para sempre |
| **Checklist sem obrigação automática** | Uma caixa marcada não prova nada; os checks obrigatórios do Ruleset provam. O checklist é lembrete para quem escreve e roteiro para quem revisa |

---

## ⚠️ Problemas encontrados e soluções

| # | Problema | Causa | Solução |
|---:|---|---|---|
| 1 | CI falhou no step de testes | Jest com ESM não funcionava no Node 20 | Node 24 no CI (`--experimental-vm-modules` nos scripts) |
| 2 | `exports is not defined` | Conflito ESM × `transformIgnorePatterns` | Reverter o `jest.config.ts` ao original |
| 3 | `Cannot find module @prisma/client` | Faltava gerar o client | Step `npx prisma generate` |
| 4 | Falha por falta de `.env` | `.env` está no `.gitignore` | *Placeholder* no `prisma.config.ts` |
| 5 | Lint vermelho em scripts de estudo | Os scripts de laboratório (hoje em `scripts/`, `load/` e `labs/`) também passam pelo lint | Corrigidos no próprio PR (`fix(ci): corrige erros de lint…`) |
| 6 | Cada teste rodava **duas vezes** | `npm test` (todas as suítes) **e depois** cada suíte de novo | Um script por job; cada suíte roda uma vez |
| 7 | `--passWithNoTests` mascarava suíte vazia | A flag aprova até sem nenhum teste | Removida: suíte vazia falha |
| 8 | Hook de teste estourou 5 s sob carga | `testTimeout` dentro de `projects` é **ignorado** pelo Jest | `jest.setTimeout(60_000)` em [`setup-slow-suites.ts`](../../test/setup-slow-suites.ts), só para integração/E2E |
| 9 | Docker Desktop caiu rodando todas as suítes localmente | 4+ PostgreSQL de teste + stack de dev esgotaram a memória | `--runInBand` nas suítes com Testcontainers; o CI isola cada suíte numa VM |
| 10 | O estágio de build da imagem tinha o `.env` (com o `JWT_SECRET`) e o `.git` | Sem `.dockerignore`, o `COPY . .` levava o diretório inteiro | `.dockerignore` como allowlist + `COPY` explícitos (Etapa E.1) |
| 11 | O `node_modules` do `npm ci` era sobrescrito dentro da imagem | O mesmo `COPY . .` trazia o `node_modules` do host (glibc) para o Alpine (musl) | Idem: o `node_modules` do host não entra no contexto |
| 12 | A CLI do Prisma e o TypeScript na imagem de produção, mesmo com `--omit=dev` | Peers opcionais de uma dependência de produção, que também são devDependencies, ficam `devOptional` no lockfile | `--omit=dev --omit=optional`; o smoke prova que nada de que a API precisa saiu |
| 13 | O hadolint acusou DL3006 ("sempre fixe a tag") com a tag fixada | A tag estava num `ARG` (`FROM ${NODE_IMAGE}`), que o lint não resolve | Estágio `base` com a tag escrita uma vez; os outros fazem `FROM base` |
| 14 | O desenho dizia que "o npm não repassa o SIGTERM" | Suposição antiga, não medida | Medido: o npm 11 repassa (sai com 1); o que quebra é um shell vivo como PID 1 (10,14 s, exit 137). Comentário corrigido |
| 15 | `npm audit fix` deixou 3 HIGH e sugeriu voltar o Prisma para a 6.12 | O `@prisma/config` fixa `effect@3.20.0` exato; a correção é da 3.22.1 | `overrides` no `package.json`, com condição de remoção (E.2) |
| 16 | O hadolint novo acusou DL3066 em `USER node` | Uid por nome não pode ser conferido como não-root (Kubernetes `runAsNonRoot`) | `USER 1000:1000` (E.2) |
| 17 | O npm 11.19 avisou de 10 pacotes com scripts de instalação "fora do `allowScripts`", e o manual dizia "bloqueados por padrão" | O `npm help install-scripts` contradiz o `npm help config`: o padrão é **aviso**, e os scripts rodam (o binário do Kafka foi gerado no container) | Nada quebrou; a política de scripts (`allowScripts` + `strict-allow-scripts`) ficou como próximo passo |
| 18 | O PR do Dependabot do Postgres 16 → 18 passou verde em todos os checks | Os testes sobem o Postgres do Testcontainers (16.15); nada conferia a versão do compose, só um comentário | `test-images.spec.ts` para Postgres, Kafka, Prometheus e o smoke; major de imagem no `ignore` do Dependabot |
| 19 | O primeiro run do "Publicar imagem" publicou as imagens, mas os atestados falharam: `No credentials found for registry ghcr.io` | O `docker logout` estava no fim do passo de push; com `push-to-registry`, o `actions/attest` grava no GHCR usando a credencial do Docker. O teste local (registry sem login) não cobria isso | Logout num passo próprio, o último, com `if: always()` (a credencial nunca fica no runner, nem em falha) |
| 20 | A `main` ficou vermelha sem nenhum PR mudar nada (dez/2026): o CI e o "Publicar imagem" do merge do #74 reprovaram no `npm audit` e no Trivy | Uma onda de avisos no `tar` (19, de 26/11 a 02/12) e um CRITICAL no `cross-spawn`, com correção só num *major* que os pais não aceitam; mais 3 CVEs do Alpine | Alpine corrigido; `tar` 7.5.24 (corrige 1 dos 20); o resto aceito com prazo e por ID, depois da análise de alcance (ADR-0016) |
| 21 | A imagem base nova (`node:24.23.0`, 01/12) não trouxe as correções do Alpine | A imagem oficial foi gerada antes das versões corrigidas do openssl e do busybox entrarem no repositório do Alpine | `apk add --no-cache --upgrade` só dos 5 pacotes, nas versões corrigidas (fixadas, DL3018); sai quando uma base nova as trouxer |
| 22 | O Trivy recusou o `.trivyignore.yaml` inteiro: `yaml: line 6: mapping values are not allowed` | O `statement` sem aspas tinha `: ` no meio do texto, e o YAML o leu como início de outro mapa | `statement` entre aspas. Pego rodando o portão local antes do PR |
| 23 | A exceção do `cross-spawn` (CRITICAL) não precisava existir | A análise olhou só a versão mais recente (`npm view … version`: 8.0.0) e concluiu "correção só no *major*"; o 7.1.0, na faixa `^7`, já corrigia | O Dependabot abriu o 7.1.2 (PR #81); o portão avisou a exceção sobrando, e ela saiu. Regra: listar as versões da faixa compatível (`npm view … versions`) antes de excetuar (ADR-0016, "Correção") |
| 24 | O painel do Dependabot com 39 alertas abertos, contra 0 nos portões | O painel conta tudo: devDependencies, *moderate* e *low*, e os avisos já aceitos com prazo. 17 (`undici` 6 e `tmp` 0.0.33, 4 HIGH) vinham do `@nestjs/mau`, o CLI de deploy da NestJS, instalado no setup inicial e nunca usado; a "correção" sugerida era voltar um *major* dele | **Removido** o `@nestjs/mau` (nenhuma outra versão mudou no lockfile); os 22 sem correção compatível **dispensados com motivo e o ADR** no próprio alerta: o `tar` (19, `tolerable_risk`), o `glob`/`minimatch` do detector GCP desligado (`not_used`) e o `glob` do Jest (dev). Painel cheio esconde o próximo alerta que importa |
| 25 | O CI de um PR só de documentação (E.4) reprovou no `npm audit`, e o log listava 8 avisos do `tar` sem exceção | Um aviso novo (GHSA-9239-v992-p74f, publicado no mesmo dia, correção só no `tar` 8); e o log enganava: as aceitas iam para o stdout, as bloqueadas para o stderr, e o GitHub intercala os dois (o cabeçalho "SEM exceção" caiu no meio das aceitas). Era 1, não 8 | Nova análise (upstream conferido na faixa compatível, alcance igual) e o aviso na exceção, com o prazo mantido ([ADR-0016](../adr/0016-aceite-de-risco-de-vulnerabilidade-com-prazo.md), revisão de 05/12); o relatório do portão num fluxo só |
| 26 | O E2E de um PR de deploy (#97) ficou mais de 14 min parado no `npm ci`, depois de `added 1047 packages … in 21s` | Algum processo filho do `npm ci` não encerrou (pontual: os outros 5 jobs do mesmo run, com o mesmo commit, terminaram em ~2 min). Sem `timeout-minutes`, o GitHub esperaria o padrão de **6 horas**, com o check obrigatório segurando o PR | Run cancelado à mão (o PR foi fechado: ia ser substituído pelo deploy seguinte). Depois, `timeout-minutes` em todo job de todo workflow (~5x o máximo medido) e o `workflow-timeouts.spec.ts` exigindo o campo. **Mutações:** um job sem o campo, o segundo job de um arquivo sem ele, 360 min, 2 min, um job novo sem timeout, e no próprio leitor do teste (achados da revisão por IA): sem a guarda do arquivo sem `jobs:` e sem cortar o comentário do fim da linha: todas reprovando |
| 27 | O `npm run security:audit` reprovou na `main` sem nenhuma mudança (10/12/2026), achado ao rodar o projeto inteiro localmente | Dois avisos HIGH novos do `tar` (GHSA-343g-5v7x-x325 e GHSA-5qxq-cgm8-6j7r, publicados em 07/12): um `.tar` malicioso esgota a memória na extração. Correção só no `tar` 8; o `kafka-javascript` 1.11.1 e o `node-pre-gyp` 2.0.3 ainda pedem `^7` | Mesma análise de alcance (o `tar` só roda no `npm install`): os dois IDs na exceção e no `.trivyignore.yaml`, com o prazo **mantido** em 02/01/2027 |
| 28 | Três PRs do Dependabot (kafka-exporter e LocalStack no compose, `setup-node`) publicaram, cada um, uma imagem nova e abriram um PR de deploy (14/12/2026, execução guiada) | O filtro era um `paths-ignore` com só overlays e docs: todo o resto publicava, mesmo sem nada mudar na imagem. Build não reproduzível: digest novo, PR de deploy que não muda nada | Filtro invertido para `paths` (a allowlist do `.dockerignore`, o `Dockerfile`, o workflow e os scripts dele) e o `publish-image-workflow.spec.ts`. **Mutações:** tirar `src/**`, tirar o script do smoke, pôr `k8s/overlays/**` e voltar ao `paths-ignore`: todas reprovando |
| 29 | Cinco alertas novos no painel do Dependabot (#51 a #55) | #52: `minimatch` 11.0.9 fixado **exato** pelo `@nestjs/cli` (ferramenta de build), com correção no 11.0.10. #51: o `glob@10` do `gaxios → rimraf@5`, que o `gaxios` 7.1.3 nem chama (correção só no `glob` 14). #53 a #55: o `tar` 7 da instalação do Kafka | #52 corrigido com `overrides` (`"@nestjs/cli": { "minimatch": "11.0.10" }`), o build conferido; #51 dispensado como `not_used`; #53 a #55 como `tolerable_risk` (ADR-0016, prazo 02/01/2027), com o motivo no próprio alerta |
| 30 | `gh attestation verify` deu `unknown command` | O `gh` do apt do Ubuntu 24.04 é o 2.45; o comando chegou no 2.49 (o `gh pr update-branch` também não existe nele) | Atestados listados pela API REST (comando no E.3), que mostra mas não confere a assinatura; `update-branch` pela API (`gh api -X PUT repos/.../pulls/N/update-branch`) |
| 31 | A `main` ficou vermelha no job da imagem sem nenhum PR mudar o `Dockerfile` (18/12/2026): `apk add` com exit 4, e o mesmo erro no PR #131 (Prometheus) | O Alpine publicou o busybox `1.37.0-r35` e tirou a `r32` do repositório (ele guarda só a última revisão); o `Dockerfile` fixa a `r32` (DL3018, problema 21). A consequência estava prevista no ADR-0016. A base nova do Node (24.24, PR #128) ainda traz o busybox r31 e o openssl 3.5.9: a linha continua necessária | Revisão trocada para `r35` (openssl `3.5.10-r0` ainda no repositório). Conferido antes do PR: hadolint, build e Trivy (0 HIGH/CRITICAL). Mantida a versão exata, e não `>=`: a quebra é rara, rápida (17 s) e diz o que trocar; `>=` faria cada build poder instalar uma revisão diferente |

---

## 📊 Resultados

| Momento | Execução | Resultado |
|---|---|---|
| Primeiro CI | Run #1 (setup inicial) | ❌ falhou em 36 s (Node 20 × Jest ESM) |
| | Run #2 (Node 24) | ✅ 37 s |
| Um job com unit + integração + E2E | Run #17 | ✅ 1 min 20 s |
| Três jobs paralelos | PRs #5 e #6 | ✅ todos verdes, com 150 testes por PR |
| Quatro jobs (+ `streaming`) | Módulo 13.3 | Localmente: suíte de streaming em ~7 s com as imagens em cache |
| Imagem antes × depois | Etapa E.1 | **1.248 → 707 MB**; CVEs HIGH/CRITICAL (Trivy) **51 → 5** (0 CRITICAL, 0 no Alpine); uid 0 → 1000; Node 20 → 24 |
| Primeira rodada do Dependabot | Etapa E.2 | 13 PRs; 4 vermelhos (cada um um portão funcionando) e 1 verde enganoso (Postgres 18), que virou o `test-images.spec.ts` |
| A guarda das imagens em ação | Dez/2026 (PR #76, Postgres 16.15 → 16.16) | O Dependabot mudou só o compose; o `test-images.spec.ts` reprovou no job de unitários (1 de 42 suítes, 3 testes: a constante dos testes, o smoke e o cluster). Alinhado no próprio PR, com o digest do 16.16 no StatefulSet. O que antes passaria verde (Postgres 18) agora para no primeiro minuto |
| A mesma guarda no Prometheus | Dez/2026 (PR #131, Prometheus 3.16.0 → 3.17.0) | De novo só o compose; o `test-images.spec.ts` reprovou (1 de 497 testes) e o job de integração, que roda o `promtool` com a imagem dos testes, foi cancelado antes de provar a versão nova. Conferido à mão (`promtool test rules` e `check rules`: SUCCESS, 12 regras, nas duas versões) e alinhado no próprio PR: a constante dos testes e o comando do Módulo 13. Sem StatefulSet nem smoke para o Prometheus: não há digest a atualizar |
| Merges serializados pelo `strict` | Dez/2026 (5 PRs de patch do Dependabot) | Depois do primeiro merge, os outros recusados com `7 of 7 required status checks are expected`: a regra exige os checks sobre a `main` **atual** (pega conflito semântico entre PRs). Um por vez: `gh pr update-branch` → checks → merge. Em escala, uma *merge queue* |
| Cadeia de suprimentos | Etapa E.2 | `npm audit` de produção **16 → 0**; imagem **5 → 0 HIGH** (Trivy 0.76.2); actions por SHA; 389 unitários · 95 integração · 79 E2E · 13 streaming e o smoke verdes depois do `audit fix` |
| Cinco jobs (+ `image`) | Etapa E.1 | `npm run docker:smoke`: 7 verificações em ~1 min 13 s localmente; `docker stop` em 0,15 s com exit 0 |
| A `main` vermelha por CVE nova | Dez/2026 | Antes: `npm audit` com 1 CRITICAL e 1 HIGH (20 avisos), Trivy com 3 CVEs do Alpine e 20 do npm. Depois: Alpine **0**; npm **0 sem exceção** (18 do `tar` aceitas com prazo até 02/01/2027; o `cross-spawn` corrigido no 7.1.2); hadolint limpo; smoke 7/7 |

---

## 🚧 Limitações e próximos passos

- **Um PR de deploy por merge que muda código:** toda publicação gera um digest novo (build não reproduzível).
  Commits que não mudam a imagem (docs, compose, `ci.yml`, testes) não publicam (`paths`). O ambiente é local: produção seria promovida à mão, copiando o digest (Módulo 02).
- **Scripts de instalação sem política:** o npm 11.19 roda os scripts de `postinstall` de qualquer dependência (só
  avisa). Um `allowScripts` no `package.json` com `strict-allow-scripts` faria de um script novo um erro de build
  (o vetor de worms como o Shai-Hulud, de 2025).
- **`awslocal` descontinuado:** o LocalStack 2026.10 avisa que o `awslocal` (usado pelo `npm run aws:*`) não recebe
  mais atualizações, em favor do `lstk`. Funciona hoje; a troca fica para o Módulo 09.
- **Alerta moderado do `glob` sem correção possível:** chega por `auto-instrumentations-node → resource-detector-gcp
  → gcp-metadata → gaxios → rimraf@5 → glob@10`, e o aviso não tem versão corrigida dentro do que o `rimraf@5` aceita
  (o security update do Dependabot falhou por isso). Abaixo do portão (HIGH); sai quando a cadeia atualizar, ou
  desligando os detectores de nuvem que não usamos. O mesmo vale para o `minimatch` (correção só no 11, quem usa exige
  o 9). **Risco aceito e registrado** (25/11/2026): os alertas #25 e #26 foram fechados como `tolerable_risk`, com o
  motivo no próprio alerta. Não chamamos `glob` (nem com `AbortSignal`), e nenhuma entrada de usuário chega ao
  `minimatch`. Fechar o alerta também para as tentativas de security update, que falhavam a cada rodada. Em
  14/12/2026 o mesmo `glob` voltou como #51 (aviso novo) e foi dispensado como `not_used`: o `gaxios` 7.1.3 não chama
  o `rimraf`. Desligar os detectores de nuvem continua sendo a saída definitiva.
- **`overrides` do `effect` e do `minimatch` do `@nestjs/cli`:** dívidas com prazo. O do `effect` sai quando o Prisma
  atualizar a dependência; o do `minimatch` quando o `@nestjs/cli` parar de fixar o 11.0.9 (o `npm ls minimatch`
  mostra `overridden` enquanto ele valer).
- **O `HEALTHCHECK` da imagem é o da API:** um worker (relay, consumers) roda com `--no-healthcheck`. No Kubernetes,
  o `HEALTHCHECK` é ignorado e as probes ficam no manifesto (Módulo 02).
- **`--omit=optional` é uma aposta conferida:** uma dependência opcional nova de que a API precise sairia da imagem;
  o smoke pega se ela quebrar o boot, não se quebrar só um caminho raro.
- **Setup repetido nos jobs de teste:** uma *composite action* eliminaria as linhas duplicadas.
- **`npm ci` baixa o binário da librdkafka do GitHub** (cliente Kafka, Módulo 13): uma dependência de rede a mais em todos os jobs.
- **Sem cobertura publicada:** o `test:cov` existe, mas o relatório não é exibido no PR.

---

## ✅ Checklist

- [x] Workflow em push e PR para a `main`
- [x] Jobs paralelos: qualidade, integração, E2E, streaming (Kafka real, Módulo 13.3) e imagem (Etapa E.1)
- [x] Testes com PostgreSQL real no CI (Testcontainers)
- [x] `permissions` mínimas e cancelamento de runs obsoletos
- [x] `timeout-minutes` em todo job de todo workflow, a partir do tempo medido, exigido por teste
- [x] Ruleset na `main`: PR obrigatório, 8 checks, sem bypass, sem force push (verificado pela API do GitHub)
- [x] Badge do CI no README
- [x] Contrato da API conferido no CI e mudanças incompatíveis bloqueadas sem label (Módulo 14.3)
- [x] Imagem de produção em Node 24, não-root, com `HEALTHCHECK`, migração separada, e construída e executada no CI (Etapa E.1)
- [x] CD, entrega: imagem testada publicada no GHCR por digest, com proveniência e SBOM atestados (Etapa E.3)
- [x] CD, deploy: PR de deploy aberto por um GitHub App e o Argo CD aplicando (Módulo 02, 2.6b)
- [x] Cadeia de suprimentos: `npm audit` e Trivy como portões, Dependabot, CodeQL e actions por SHA (Etapa E.2)
- [x] `CONTRIBUTING.md` e template de PR (Etapa E.4)
- [x] Revisão de PR por IA, consultiva e fora do Ruleset, com a cota da assinatura (Etapa E.6, [ADR-0019](../adr/0019-review-de-pr-por-ia-consultivo.md) e [ADR-0020](../adr/0020-revisao-publicada-pelo-workflow.md))
- [x] Postmortem sem culpados do bug de prioridade, com o modelo para os próximos ([`docs/postmortems/`](../postmortems/README.md), Etapa E.5)

---

**Anterior:** [Módulo 02 — Orquestração com Kubernetes](02-kubernetes.md) ·
**Próximo:** [Módulo 04 — Modelagem NoSQL com DynamoDB](04-modelagem-nosql-dynamodb.md)
