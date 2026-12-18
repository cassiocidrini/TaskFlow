# ADR-0016: Aceite de risco de vulnerabilidade com prazo, por ID e com análise de alcance

- **Status:** Aceito
- **Decisão:** 03/12/2026 (Módulo 03, cadeia de suprimentos) · **Registro:** 03/12/2026
- **Relacionados:** [Módulo 03](../modules/03-ci-cd-github-actions.md) (os portões da E.2) ·
  [`security/vulnerability-exceptions.json`](../../security/vulnerability-exceptions.json) ·
  [`scripts/security/audit-gate.ts`](../../scripts/security/audit-gate.ts)

## Contexto

Desde a etapa E.2, dois portões barram o merge: o `npm audit --omit=dev --audit-level=high` (dependências de
produção) e o Trivy (a imagem como vai para o ar). Os dois foram desenhados para ficar vermelhos **sem o PR mudar
nada**, quando sai uma CVE nova.

Entre 26/11 e 02/12/2026, saíram 19 avisos para o `tar` (`node-tar`) e um CRITICAL para o `cross-spawn`. A `main`
ficou vermelha: o CI e o `publish-image.yml` do merge seguinte falharam, nenhuma imagem nova foi publicada, e todo PR
aberto passou a reprovar, inclusive os de correção do Dependabot. Junto vieram três CVEs do Alpine (openssl e busybox).

O que os dois casos do npm têm em comum:

| | `tar` 7.5.24 | `cross-spawn` 7.0.6 |
|---|---|---|
| Chega por | `@confluentinc/kafka-javascript` → `@mapbox/node-pre-gyp` | `prisma` → `@prisma/dev` → `foreground-child` |
| Correção | Só no `tar` 8.x, um *major* de 28/11/2026 | Só no `cross-spawn` 8.0, um *major* de 29/11/2026 |
| Os pais aceitam a correção? | Não: pedem `^7`, e já estão na versão mais nova | Não: o `foreground-child` pede `^7.0.6` |
| Alcançável em produção? | **Não:** o `tar` só é chamado pelo `node-pre-gyp` no `npm install`, para extrair o binário pré-compilado do librdkafka do release da Confluent (HTTPS). A aplicação nunca abre um `.tar` | **Não:** a injeção só existe no Windows, ao executar `.bat`/`.cmd`; produção é Linux, e o pacote fica no CLI do Prisma, não na API |

O `npm audit --audit-level` não tem lista de exceções: o único jeito de passar seria baixar o nível do portão para
todo mundo, ou forçar a correção.

## Decisão

**Vulnerabilidade com correção disponível é corrigida. Vulnerabilidade sem correção compatível e inalcançável em
produção pode ser aceita, por escrito, com prazo, por ID.**

1. **Corrigir o que dá para corrigir.** O Alpine: openssl e busybox nas versões corrigidas, no `Dockerfile`
   (a imagem oficial do Node de 01/12 ainda não as trazia). O `tar`: 7.5.24, que corrige um dos 20 avisos dentro da
   faixa `^7`.
2. **Aceitar o resto com quatro garantias**, em `security/vulnerability-exceptions.json`:

| Garantia | Como |
|---|---|
| **Por ID** | A exceção lista os GHSA (npm) e os CVE (Trivy) exatos. Um aviso novo no mesmo pacote reprova de novo |
| **Com motivo** | A análise de alcance acima, no próprio arquivo, revisada em PR como qualquer código |
| **Com prazo** | `expires` (aqui, 30 dias). Vencida, o portão reprova sozinho e obriga a olhar de novo. Mais de 90 dias desde a revisão é recusado |
| **Um contrato nos dois portões** | O `.trivyignore.yaml` (com `expired_at`) é o espelho do JSON; um teste confere que os CVEs e as datas batem |

O portão do npm passa a ser um script próprio (`npm run security:audit`), sem dependência nova: roda o
`npm audit --json`, reprova o que não tem exceção válida e avisa quando uma exceção não é mais necessária.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| **`overrides` para o `tar` 8 e o `cross-spawn` 8** | Força um *major* de 5 dias por baixo de pacotes que declaram `^7`, nunca testado por eles. O `tar` roda justamente no `npm install` do cliente Kafka: uma incompatibilidade quebraria o build. Troca um risco inalcançável por um risco real de quebra. O `overrides` do `effect` (E.2) foi aceitável porque a correção era do **mesmo** *major* |
| **Baixar o portão para `critical`, ou tirá-lo** | Abre a porta para todo HIGH futuro, inclusive os alcançáveis. O portão perderia o sentido para corrigir um caso |
| **Exceção por pacote** ("ignorar o `tar`") | Um aviso novo e alcançável no `tar` passaria sem ninguém ver |
| **Exceção sem prazo** | Vira "aceito para sempre": ninguém revisita quando o upstream libera a correção |
| **Ferramenta de terceiros** (`audit-ci`, `better-npm-audit`) | Faz o mesmo com mais uma dependência na cadeia que o portão protege; a lógica tem ~80 linhas e é testada |
| **Trocar o cliente Kafka** (sem `node-pre-gyp`) | Mudança de arquitetura (Módulo 13) para remover um risco que não é alcançável |

## Consequências

**Positivas**
- A `main` volta a ficar verde e o CD volta a publicar, sem afrouxar o portão para o que vier depois.
- Cada risco aceito tem dono, motivo e data, versionados e revisados em PR. Em auditoria, a resposta para "por que
  isso está em produção?" está no repositório.
- O vencimento é automático: o CI cobra a revisão, sem depender de alguém lembrar.

**Negativas**
- **A imagem continua levando o `tar` e o `cross-spawn` vulneráveis** (o `node_modules` de produção inclui os dois). A
  análise diz que são inalcançáveis; se ela estiver errada, o risco é real até a correção.
- **Manutenção:** duas listas (JSON e YAML) e a revisão a cada vencimento. O teste impede que divirjam, não que alguém
  renove sem reanalisar.
- **Versões do Alpine fixadas no `Dockerfile`:** quando o Alpine publicar uma revisão nova, a versão fixada sai do
  repositório e o build quebra. A linha deve sair assim que uma base nova do Node trouxer as correções. Aconteceu em
  18/12/2026 (busybox `1.37.0-r32` → `r35`, [Módulo 03, problema 31](../modules/03-ci-cd-github-actions.md)): a `main`
  ficou vermelha no job da imagem, e a correção foi trocar a revisão fixada. A versão exata continua (o build testado é
  o publicado); `>=` evitaria a quebra ao custo de cada build poder instalar uma revisão diferente.

## Revisitar quando

- **Vencer a exceção (02/01/2027):** o upstream liberou a correção compatível (`kafka-javascript`/`node-pre-gyp` com
  `tar` 8, `foreground-child` com `cross-spawn` 8)? Então atualizar e apagar a exceção.
- **O portão avisar "exceção que o npm audit não acusa mais":** apagar no próximo PR.
- **Um aviso novo em pacote já excetuado:** nova análise de alcance; a exceção não o cobre.
- **Uma base `node:24.x-alpine` com o openssl e o busybox corrigidos:** tirar o `apk add --upgrade` do `Dockerfile`.

## Evidência

- O CI e o `publish-image.yml` da `main` (`3e483a3`) reprovados nos dois portões; o PR #76 também, sem relação com a
  mudança dele.
- Local, depois da mudança: `npm run security:audit` aprovado, com 19 avisos aceitos com prazo; Trivy com 0 HIGH ou
  CRITICAL (Alpine e npm); hadolint limpo; smoke da imagem 7/7.
- `vulnerability-exceptions.spec.ts`: 11 testes. **Mutações:** exceção por pacote (ignorando o ID), vencimento um dia
  antes, sem teto de prazo e um CVE a menos no `.trivyignore.yaml`, todas reprovando.

## Correção (03/12/2026, no mesmo dia)

**A exceção do `cross-spawn` não deveria ter existido.** A tabela do Contexto diz que a correção era "só no
`cross-spawn` 8.0"; está errado. O `cross-spawn` **7.1.0** (28/11) e o **7.1.2** (29/11) corrigem o
`GHSA-ghv9-86vm-4v8m`, dentro da faixa `^7.0.6` que o `foreground-child` aceita. A conclusão veio de consultar só a
versão mais recente (`npm view cross-spawn version`, que respondeu 8.0.0), sem listar as versões da faixa compatível.

Quem pegou o erro foi o processo: o Dependabot abriu o PR #81 (7.0.6 → 7.1.2); com ele mergeado, o portão avisou
`Exceções que o npm audit não acusa mais (remova-as): GHSA-ghv9-86vm-4v8m`, e a exceção saiu do JSON e do
`.trivyignore.yaml`. A decisão deste ADR vale como está; só a exceção do `tar` continua (ali a conferência foi feita
versão a versão: o 7.5.24 corrigiu 1 dos 20 avisos, e o resto só tem correção no 8.x).

**A regra que fica:** antes de concluir que a correção só existe num *major*, listar **todas** as versões da faixa
compatível (`npm view <pacote> versions`, e a data de cada uma em `npm view <pacote> time`). A exceção é o último
recurso, depois de esgotar a correção dentro da faixa.

## Revisão (05/12/2026): um aviso novo no `tar`

O CI do PR da Etapa E.4 (só documentação) reprovou no portão: o **GHSA-9239-v992-p74f** (CVE-2026-140229, HIGH),
publicado às 00:16 UTC do mesmo dia. É um DoS por memória: a guarda `maxDecompressionRatio` do `tar` mede a
descompressão **depois** de o zlib ter alocado a saída, e um arquivo de ~64 KB derruba quem o extrai. O portão fez o
que este ADR pede: a exceção cobre só os IDs listados, e um aviso novo no mesmo pacote reprova até nova análise.

A análise, com a regra da correção acima (a faixa compatível inteira, não só a versão mais nova):

- Correção só no `tar` **8.0.0**; toda a linha 7 está na faixa vulnerável (`< 8.0.0`).
- O `@confluentinc/kafka-javascript` saiu na **1.11.1**, ainda com `tar: ^7.5.16`; o `@mapbox/node-pre-gyp` segue na
  2.0.3, com `tar: ^7.4.0`. Nenhuma correção compatível.
- O alcance não mudou: o `tar` só roda no `npm install`, extraindo o binário do librdkafka baixado por HTTPS do release
  da Confluent. A aplicação nunca abre um `.tar`.

**Decisão:** o aviso entra na exceção existente (o JSON e o `.trivyignore.yaml`), com `reviewed` em 05/12 e o **mesmo
prazo** (02/01/2027). Um aviso novo não estende o prazo: a data é quando a dependência inteira é reavaliada.

**De carona:** o log do CI parecia mostrar 8 avisos sem exceção, e era 1. O portão escrevia as aceitas no stdout e as
bloqueadas no stderr, e o GitHub Actions intercala os dois fluxos: o cabeçalho "SEM exceção" caiu no meio da lista das
aceitas. Agora o relatório inteiro sai num fluxo só, na ordem; quem reprova é o código de saída. Num incidente, um log
que exagera o problema leva a decisões erradas (aqui, quase a de que a exceção inteira estava quebrada).
