# ADR-0020: A revisão por IA publicada pelo workflow, e não pelo modelo

- **Status:** Aceito
- **Decisão:** 05/12/2026 (Etapa E.6) · **Registro:** 05/12/2026
- **Substitui:** do [ADR-0019](0019-review-de-pr-por-ia-consultivo.md), a decisão "só ferramentas de ler e de comentar"
  e o texto sobre o canal de saída. O resto do ADR-0019 continua valendo: o review consultivo, fora do Ruleset, com a
  cota da assinatura, o Sonnet e os gatilhos. A única edição no ADR-0019 é o **status** (a substituição parcial),
  como manda a regra dos ADRs; o corpo dele continua dizendo "ler e comentar", porque é o registro do que foi decidido
  naquela hora.
- **Relacionados:** [Módulo 08](../modules/08-ia-no-desenvolvimento.md), Parte 6 ·
  [`ai-review.yml`](../../.github/workflows/ai-review.yml) ·
  [`ai-review-workflow.spec.ts`](../../test/unit/ai-review-workflow.spec.ts)

## Contexto

O ADR-0019 deu ao modelo ferramentas de **ler e de comentar**: `Read`, `Grep`, `Glob`, `gh pr diff/view`,
`gh pr comment` e o comentário de linha. O argumento era que, sem ferramenta de escrita ou de execução, um *prompt
injection* no PR não teria o que mandar fazer. Os reviews que o próprio workflow produziu mostraram que comentar também
é um canal de saída:

- **1º review (PR #94):** `Read` lia qualquer caminho, inclusive o ambiente do processo (`/proc/self/environ`), onde
  estão o `CLAUDE_CODE_OAUTH_TOKEN` e o `GITHUB_TOKEN`; o modelo poderia colá-los num comentário. A resposta foi negar a
  leitura fora do repositório (`--disallowedTools`).
- **2º review (#96):** o deny não alcança o `gh pr comment --body-file /proc/self/environ`, que publica um arquivo sem
  passar pelo `Read`. Restringir o argumento não resolve: a documentação de permissões do Claude Code diz que uma regra
  de Bash que limita argumento "não é uma fronteira de segurança".
- **4º review (#98):** o comentário de linha (`mcp__github_inline_comment__create_inline_comment`) também leva texto do
  modelo para fora, sem nenhuma trava.

Os mesmos reviews apontaram duas vezes que o ADR-0019 estava sendo editado depois de aceito, contra a regra dos ADRs.
Esta decisão muda o que o modelo pode fazer, e por isso é um ADR novo.

## Decisão

**O modelo só lê. Quem publica é o workflow**, depois de uma trava determinística.

| Decisão | Por quê |
|---|---|
| **Ferramentas do modelo: `Read`, `Grep`, `Glob`, `gh pr diff`, `gh pr view`. Só isso** | Sem ferramenta que publique, um *prompt injection* não tem como levar nada para fora por conta própria. O `gh pr comment` saiu em vez de ser filtrado (um argumento de comando não se filtra com segurança). O comentário de linha também saiu: nos 4 primeiros reviews, o modelo não fez **nenhum**, e todos os achados vieram no comentário geral, com `arquivo:linha` |
| **Leitura fora do repositório negada** (`/proc`, `/sys`, `/etc`, as pastas ocultas da home) | **Reduz** o que o modelo consegue ler: os tokens no ambiente do processo e as credenciais. Para `Grep` e `Glob`, a documentação do Claude Code diz que o deny vale em *best-effort* |
| **A revisão sai na saída estruturada** (`--json-schema`, campo `review` obrigatório) | O texto vira um dado que o workflow recebe, e não uma ação do modelo |
| **O passo "Publicar a revisão"** (código nosso) **publica com `gh pr comment`** | O texto chega por `env:`, nunca interpolado no script: uma aspa na revisão viraria comando |
| **Trava de credencial antes de publicar** | A última barreira, determinística: texto com o **formato** de um token (`sk-ant-…`, `gh[oprsu]_…`, `github_pat_…` e JWT, com a sequência longa, ou o cabeçalho de uma chave privada PEM) não é publicado, e o job falha. O prefixo sozinho não trava, porque uma revisão que comenta esta regra o cita Falha **fechada**: só o código 1 do `grep` ("não achou") libera; um erro da própria verificação bloqueia |
| **A revisão que não sai vira aviso** (`if: failure()`) | Qualquer falha do job (a action, a cota, os turnos, a trava, até o checkout) gera um comentário de texto **fixo**, com o link do run. O ciclo do `CONTRIBUTING.md` ("espere o comentário antes do squash") sempre termina num comentário. O check fica vermelho, sem bloquear o merge |
| **O teste executa o script de publicação** | Conferir que a linha da trava existe não prova que ela bloqueia (achado do 3º review: trocar o `exit 1` por `true` passava). O `ai-review-workflow.spec.ts` extrai o script do YAML e o roda com `bash`, `jq` e um `gh` falso |

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| **Deny de `gh pr comment *--body-file*`** | Restrição de argumento é frágil (`-F`, ordem das opções, variáveis), e a documentação do Claude Code diz que não é uma fronteira de segurança |
| **Comentários de linha pela saída estruturada**, publicados pelo workflow depois da trava | Funcionaria, mas é código a mais (posição no diff, API de review) para um recurso que não foi usado em nenhum dos 4 reviews. Se fizer falta, é o caminho |
| **Manter o comentário de linha, como risco aceito** | É o último canal sem trava, sem nenhum uso que o justifique |
| **Sanitizar o ambiente do processo** antes da action | A action e o Claude Code precisam dos tokens no ambiente, e a action só faz essa limpeza em outro modo (`allowed_non_write_users`) |

## Consequências

**Melhora:**

- Nada do que o modelo escreve chega ao PR sem passar pela trava.
- Uma falha do review sempre deixa um rastro no PR.
- A trava é provada pelo comportamento: o teste executa o script, e as mutações (listadas no Módulo 08, Parte 6)
  reprovam, inclusive o `exit 1` trocado por `true` e a trava falhando aberta.

**Piora:**

- **Sem comentários de linha:** os achados ficam no comentário geral, com `arquivo:linha`, e não ancorados no diff.
- **Risco residual:** a trava vê o formato literal. Um segredo codificado (base64) ou quebrado em pedaços ou em linhas passaria. Para
  chegar lá, o modelo teria antes de ler o segredo, e o que o impede é o deny (*best-effort* em `Grep` e `Glob`), o modo
  de permissão da action e a origem do review: só quem tem escrita no repositório o dispara, e PRs de bot e de fork
  ficam de fora.
- **Formato novo de credencial** no ambiente exige um padrão novo na trava **e** um caso no teste.

## Revisitar quando

- **Os comentários de linha fizerem falta:** publicá-los pelo workflow, depois da mesma trava.
- **Aparecer um segredo novo no runner**, com um formato que a trava não conhece.
- **A action oferecer a limpeza do ambiente** no modo usado aqui.

## Evidência

- Os quatro reviews e o placar estão no [Módulo 08](../modules/08-ia-no-desenvolvimento.md), Parte 6.
- O passo de publicação em produção: o 3º, o 4º e o 5º reviews saíram como `github-actions[bot]`. O 4º foi disparado
  pela label `ai-review`, o primeiro uso desse gatilho.
- **As regras do revisor vêm da base, observado:** o 5º review relatou que o `AGENTS.md` da cópia de trabalho era o
  "antigo" (sem o ADR-0020) e leu a versão do PR pelo `gh pr diff`. É a action restaurando o `AGENTS.md` da `main`
  antes de revisar, como o ADR-0019 afirma.
- `ai-review-workflow.spec.ts` no PR #98: o script de publicação executado (uma revisão normal publica; uma que só cita
  os prefixos publica; tokens com o formato real, JWT e PEM falham sem chamar o `gh`; o campo vazio falha) e as regras
  estruturais. As mutações estão listadas no Módulo 08.
