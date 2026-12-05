# Contribuindo com o TaskFlow

O TaskFlow é um projeto de estudo mantido por uma pessoa, mas trabalhado como se fosse de um time: toda mudança passa
por PR, CI e documentação. Este guia é a porta de entrada; o detalhe de cada regra está nos documentos linkados.

> **Leia antes:** o [`AGENTS.md`](AGENTS.md) é a fonte das regras do código (padrões aplicados, o que NÃO fazer, o que
> ainda NÃO existe). Ele vale para pessoas e para agentes de IA.

---

## 1. O ambiente

Pré-requisitos: **Node.js 24+** (há um `.nvmrc`) e **Docker** com Compose v2.

```bash
npm run setup    # confere Node e Docker, cria o .env, instala, sobe Postgres + Jaeger e aplica as migrações
npm run dev      # API em modo watch: http://localhost:3000/docs
```

O resto da infraestrutura sobe sob demanda: observabilidade (`infra:up:obs`), Kafka (`streaming:up`), AWS no
LocalStack (`aws:up`) e o cluster Kubernetes local (passo a passo no
[Módulo 02](docs/modules/02-kubernetes.md#-como-reproduzir)). A lista completa está no
[README](README.md#comandos-do-dia-a-dia).

## 2. Qual teste rodar

Rode antes de abrir o PR o que a sua mudança toca. O CI roda tudo de novo, mas descobrir no CI custa mais.

| Mudou | Rode | Infraestrutura |
|---|---|---|
| Qualquer coisa | `npx tsc --noEmit && npm run lint && npm run test:unit` | Nenhuma (~3 s nos unitários) |
| Repositório, projeção, migração, outbox, consumer | `npm run test:integration` | Docker (Testcontainers) |
| Controller, pipe, guard, header, rota | `npm run test:e2e` | Docker |
| Relay, contrato de integração, tópicos | `npm run test:streaming` | Docker (sobe Kafka) |
| Rota ou DTO (o contrato da API) | `npm run openapi:generate`, e commite o `docs/api/openapi.json` | Nenhuma |
| `Dockerfile` ou dependência de produção | `npm run docker:smoke` e `npm run security:audit` | Docker |
| `k8s/` | `npm run k8s:validate` | Docker |
| `.github/workflows/ai-review.yml` | `npm run test:unit` (o `ai-review-workflow.spec.ts` **executa** os scripts do workflow) | `bash` e `jq` (no Windows, Git Bash; sem eles, esses testes são pulados com aviso, e no CI são obrigatórios) |
| Comentários e Swagger | os scripts da skill [`taskflow-docs`](.claude/skills/taskflow-docs/SKILL.md) | Nenhuma |

**Teste que passa não prova nada sozinho.** Para cada guarda nova, quebre o código de propósito (uma *mutação*) e
confira que o teste reprova; depois, desfaça. Os PRs deste repositório registram a mutação usada.

## 3. O ciclo de uma mudança

```text
git switch main && git pull --ff-only        → a branch sai da main ATUALIZADA (o merge é squash)
git switch -c feat/<assunto>                 → uma branch por assunto, um PR por etapa
commits no padrão Conventional               → ver abaixo
git push -u origin feat/<assunto>            → o PR abre com o template (.github/pull_request_template.md)
                                               (pela interface web; o `gh pr create --fill` NÃO usa o template:
                                               use --body-file com a descrição preenchida)
CI verde nos 8 checks obrigatórios           → vermelho? corrige na mesma branch
espere e leia o comentário da revisão por IA → consultivo, mas ANTES do squash; corrija, e a label ai-review revisa de novo
squash and merge                             → 1 PR = 1 commit na main (histórico linear)
git switch main && git pull --ff-only && git branch -D feat/<assunto>
```

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) em português, com o escopo quando ajuda e a
  etapa do roteiro entre parênteses: `feat(k8s): GitOps com o Argo CD (2.6b)`, `fix(security): …`, `docs: …`,
  `chore(deps): …`, `ci: …`, `test: …`. O título diz **o que muda para quem usa**, não o arquivo que foi editado.
- **A `main` é protegida** por um Ruleset: só via PR, sem force push, os 8 checks verdes e a branch atualizada com a
  `main` (*strict*). A lista e o porquê estão no [Módulo 03](docs/modules/03-ci-cd-github-actions.md#-proteção-da-main-ruleset).
- **A revisão por IA** ([ADR-0019](docs/adr/0019-review-de-pr-por-ia-consultivo.md), [ADR-0020](docs/adr/0020-revisao-publicada-pelo-workflow.md)) roda quando o PR é aberto ou sai
  de draft, e de novo com a label `ai-review`. Ela não bloqueia o merge: cada achado é uma hipótese a conferir. Achado
  errado que vem de uma regra ausente ou desatualizada? A correção é no `AGENTS.md`, que guia a revisão.
- **Depois de um squash**, o `git branch -d` recusa apagar a branch (os hashes mudaram); com o PR *Merged*, o `-D` é
  seguro.

## 4. O que não se negocia

- **Nenhum segredo no Git.** `.env` fica fora; Secret do Kubernetes é criado com `kubectl create secret`; chaves e
  tokens do CI são *secrets* do repositório. O `.dockerignore` é allowlist pelo mesmo motivo.
- **Vulnerabilidade não se cala, se aceita com prazo.** O `npm run security:audit` e o Trivy bloqueiam HIGH e
  CRITICAL; uma exceção só entra em `security/vulnerability-exceptions.json` e no `.trivyignore.yaml` com ID, motivo e
  data de expiração ([ADR-0016](docs/adr/0016-aceite-de-risco-de-vulnerabilidade-com-prazo.md)).
- **A documentação muda no mesmo PR.** O `docs/modules/NN-*.md` do tema (o que mudou, o porquê, como reproduzir,
  resultados medidos), o `AGENTS.md`, o README e, quando uma limitação conhecida deixa de existir, as listas de
  limitações. Documento que descreve o código de ontem é pior do que nenhum.
- **Toda decisão com alternativa descartada vira um ADR** em [`docs/adr/`](docs/adr/README.md), com o contexto, as
  opções, o porquê e quando revisitar.
- **Medir antes e depois.** Mudança de desempenho, resiliência ou configuração de infraestrutura vem com o número de
  antes e o de depois, não com "deve melhorar".
- **Imagens e actions por versão fixa**: actions pelo SHA do commit, imagens por tag e digest.

## 5. Receitas

As mudanças recorrentes têm passo a passo no [`AGENTS.md`](AGENTS.md):

- [Adicionar um evento novo ao ciclo de vida da tarefa](AGENTS.md#adicionar-um-evento-novo-ao-ciclo-de-vida-da-tarefa-6-lugares)
  (os lugares que o compilador cobra e os que só o teste cobra)
- Adicionar um comando, uma rota (Swagger obrigatório, padrão em [`taskflow-docs`](.claude/skills/taskflow-docs/SKILL.md)),
  um tópico do Kafka (no compose **e** no Job do Kubernetes) e uma migração (expand/contract, [Módulo 14](docs/modules/14-api-para-web-e-apps.md))

## 6. Quando algo dá errado

Um incidente (dado errado, indisponibilidade, um portão que deixou passar o que devia pegar) vira um **postmortem sem
culpados** em [`docs/postmortems/`](docs/postmortems/README.md), com o modelo lá: o que aconteceu, por que o sistema
permitiu, como foi detectado e as ações, cada uma com o lugar onde foi feita. O objetivo é corrigir o sistema, não
achar quem errou.
