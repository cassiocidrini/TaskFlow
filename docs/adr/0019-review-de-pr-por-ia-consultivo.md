# ADR-0019: Review de PR por IA, consultivo, com a cota da assinatura

- **Status:** Aceito; **as ferramentas do modelo e a publicação, substituídas pelo [ADR-0020](0020-revisao-publicada-pelo-workflow.md)** (a decisão de fundo, o review consultivo com a cota da assinatura, continua valendo)
- **Decisão:** 05/12/2026 (Etapa E.6) · **Registro:** 05/12/2026
- **Relacionados:** [Módulo 08](../modules/08-ia-no-desenvolvimento.md) (IA no desenvolvimento) ·
  [Módulo 03](../modules/03-ci-cd-github-actions.md) (o pipeline e o Ruleset) ·
  [`ai-review.yml`](../../.github/workflows/ai-review.yml)

## Contexto

O TaskFlow é mantido por uma pessoa. O Ruleset exige PR e 8 checks verdes, com **0 aprovações**: com 1, o próprio
autor não conseguiria aprovar o PR, e o merge travaria. Os checks pegam o que é verificável por máquina (tipos, testes,
contrato da API, vulnerabilidades, manifestos), mas ninguém **lê** o diff antes do merge: não há quem pergunte "e se
dois pedidos chegarem juntos?", "este 403 não devia ser 404?" ou "o módulo foi atualizado?".

O [postmortem do bug de prioridade](../postmortems/2026-10-18-prioridade-no-read-model.md) mostra o custo disso: os
testes existentes pegaram uma parte do erro, e a outra (a prioridade fora do read model) só apareceu depois, por
comparação manual. Um leitor do diff teria perguntado por que o evento era montado em dois lugares.

As forças:

- **A IA erra com confiança** (Módulo 08, Parte 5): um achado dela é uma hipótese, não um veredito.
- **O conteúdo do PR é entrada não confiável** para o modelo: um texto no PR pode tentar instruí-lo (*prompt
  injection*).
- **Custo:** cada review lê o diff, o AGENTS.md e os arquivos tocados em várias rodadas (~100 a 300 mil tokens). Pela
  API, isso é cobrado por token.

## Decisão

**Um workflow próprio (`ai-review.yml`) roda a [Claude Code Action](https://github.com/anthropics/claude-code-action)
em cada PR e comenta uma revisão guiada pelo `AGENTS.md` e pelo `CONTRIBUTING.md`. É consultivo: não entra nos checks
obrigatórios.**

| Decisão | Por quê |
|---|---|
| **Consultivo, fora do Ruleset** | Um check obrigatório de IA transformaria uma hipótese em portão: um falso positivo travaria o merge, e um falso negativo daria uma aprovação que ninguém deu. Quem decide são os checks determinísticos e a pessoa que lê o comentário |
| **Credencial: token da assinatura Claude Pro** (`claude setup-token`, secret `CLAUDE_CODE_OAUTH_TOKEN`) | Sem cobrança por token: o custo é a cota de uso da assinatura que já existe. A chave de API exigiria saldo pré-pago e limite de gasto (~US$ 5 a 18/mês com o Sonnet, estimado) |
| **Sonnet 5.5, até 20 turnos** | A cota é a mesma do Claude Code no terminal: um review não pode consumir a janela de uso inteira. O Sonnet é bom em revisão de código e mais leve que o Opus |
| **Roda ao abrir e ao sair de draft; de novo com a label `ai-review`** | Sem `synchronize`: cada push revisaria o PR inteiro outra vez, gastando cota com o que já foi comentado |
| **Pula drafts e bots** | PRs do Dependabot e do App de deploy têm diff mecânico (versão, digest): revisá-los gastaria cota sem achado possível. Os do Dependabot nem recebem os secrets |
| **Só ferramentas de ler e de comentar** (`Read`, `Grep`, `Glob`, `gh pr diff/view/comment`, comentário de linha), **com a leitura fora do repositório negada** (`/proc`, `/sys`, `/etc`, as pastas ocultas da home) | Contra *prompt injection*: mesmo que um texto no PR convença o modelo, ele não tem como editar arquivos, rodar código do PR ou fazer push. Ler e comentar ainda é um canal de saída (ler os tokens no ambiente do processo e colá-los num comentário); o deny fecha esse caminho, e o que sobra está em "Piora". O `ai-review-workflow.spec.ts` trava a lista: ampliar as ferramentas reprova o CI |
| **`GITHUB_TOKEN` do workflow** (`contents: read`, `pull-requests: write`) **em vez do GitHub App do Claude** | O token do job expira com ele e só pode comentar. O App oficial pediria escrita no repositório inteiro |
| **Nada do PR interpolado no `run`/`prompt`** | O prompt só usa `github.repository` e o número do PR. O título e a descrição, que o autor do PR controla, chegam ao modelo pelo `gh pr view`, como dado, nunca como parte do YAML (*script injection*) |
| **Action e checkout fixados por SHA** | A mesma regra da cadeia de suprimentos (E.2); o Dependabot atualiza |
| **As regras do revisor vêm da base** | A action restaura da branch base o `AGENTS.md`, o `CLAUDE.md` e o `.claude/` antes de o modelo começar ([`docs/security.md`](https://github.com/anthropics/claude-code-action/blob/main/docs/security.md) da action): um PR não reescreve as regras que o revisam. O `CONTRIBUTING.md` não está nessa lista e vem do PR (ver "Piora") |
| **Sem `.github/copilot-instructions.md`** | O `AGENTS.md` continua a fonte única de contexto para pessoas, agentes e o revisor. Um segundo arquivo divergiria (Módulo 08, "um arquivo de contexto errado é pior do que nenhum") |

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| **Chave de API da Anthropic** | Cobrança por token, saldo pré-pago e mais um limite de gasto para administrar. Melhor quando o volume de PRs passar da cota da assinatura, ou num time (custo por PR visível no Console) |
| **GitHub Copilot code review** (pelo Ruleset) | Exige plano do Copilot, e não há o que configurar nem defender: as regras do projeto (AGENTS.md) não guiam a revisão |
| **Só processo** (`/code-review` local antes do PR) | Depende de lembrar; o workflow roda sempre, e o comentário fica no PR para quem ler depois |
| **Check obrigatório** | Ver a primeira linha da Decisão |
| **Review a cada push** | Cota gasta em revisões repetidas do mesmo diff; a label resolve o "revise de novo" quando há mudança grande |

## Consequências

**Melhora:**

- Todo PR humano ganha uma leitura do diff contra as regras do projeto, de graça (dentro da assinatura), antes do merge.
- O `AGENTS.md` passa a ser exercitado em todo PR: regra desatualizada aparece como achado estranho.

**Piora:**

- **A cota é compartilhada:** um review pesado pode reduzir o que sobra para o trabalho no terminal na mesma janela.
- **O token é uma credencial da conta**, não só do repositório, e vale por cerca de um ano. Vazou: revogar na conta e
  gerar outro (`claude setup-token`, `gh secret set CLAUDE_CODE_OAUTH_TOKEN`).
- **Falsos positivos** custam atenção. Um achado errado se responde no próprio PR, e a regra que faltou vai para o
  AGENTS.md.
- **Risco residual de exfiltração:** ler e comentar continua sendo um canal de saída. O que o contém: o deny de leitura
  fora do repositório, o modo de permissão da action, só quem tem escrita no repositório dispara o review (hoje, só o
  mantenedor), e os PRs de bot ficam de fora. Um caminho de credencial que o deny não cubra seria a brecha: novo
  caminho, nova linha no `--disallowedTools` (e no teste).
- **O `CONTRIBUTING.md` lido vem do PR:** um PR que o altere muda parte do que o revisor considera. Impacto pequeno: as
  regras que pesam estão no `AGENTS.md`, que vem da base, e o prompt diz que ele prevalece.
- **PRs de fork não são revisados** (sem secrets, e a action os pula por padrão). Aceito: o repositório não recebe
  contribuições externas hoje.

## Revisitar quando

- **A cota da assinatura não der conta** (reviews falhando por limite, ou atrapalhando o trabalho): chave de API com
  limite de gasto, ou só a label `ai-review`, sem review automático ao abrir.
- **Houver mais pessoas no repositório:** o review humano obrigatório (1 aprovação) volta a ser possível, e a IA vira
  um primeiro passe antes dele, não o único leitor.
- **A taxa de falsos positivos passar de ~1 em 3 achados** (contados nos PRs): ajustar o prompt, ou desligar.
- **Contribuições de fora** (forks): reavaliar com o `docs/security.md` da action, sem dar ao fork acesso aos secrets.

## Evidência

- `actionlint` limpo no `ai-review.yml`; `ai-review-workflow.spec.ts` com 7 testes e 7 mutações reprovando (`Bash`
  amplo, sem o deny, `issues: write`, action por tag, `concurrency` no workflow, `synchronize`, o título do PR
  interpolado no YAML).
- **O primeiro review (PR #94, o desta etapa), em 1 min 06 s:** 7 achados sobre o próprio workflow. **5 procedentes**
  (o `concurrency` no workflow, cancelado por qualquer label; o texto deste ADR prometendo mais do que a configuração
  garantia; a evidência prometida e ainda não registrada; o teste que travasse as ferramentas; a decisão do
  `copilot-instructions.md` sem registro), **1 intencional** (sem `reopened`) e **1 falso positivo parcial** (o
  `AGENTS.md` "vindo do PR": a action o restaura da base; só o `CONTRIBUTING.md` vem do PR). A correção que ele
  sugeriu para a leitura (negar `/home/runner/**`) estava errada: bloquearia o próprio repositório. Os achados
  procedentes foram corrigidos no PR **seguinte**: o #94 foi mergeado antes do push da correção (a lição está no
  Módulo 08, Parte 6).
- **A cota de um review:** medida no PR das correções, com o Claude Code parado (a sessão da assinatura é a mesma):
  ver o Módulo 08, Parte 6.
