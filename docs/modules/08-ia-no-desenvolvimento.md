# Módulo 08 — IA no Desenvolvimento (AI-Assisted Engineering)

> **Projeto:** TaskFlow · **Trilha:** Do Pleno ao Excelente · **Última revisão:** 05/12/2026
>
> **Onde vive no código:** [`AGENTS.md`](../../AGENTS.md) (contexto para agentes de IA) ·
> [`CLAUDE.md`](../../CLAUDE.md) (aponta para o `AGENTS.md`) ·
> [`.github/workflows/ai-review.yml`](../../.github/workflows/ai-review.yml) (revisão de PR por IA, Parte 6)

---

## 🎯 Objetivo

Usar IA generativa como **multiplicador** no ciclo de desenvolvimento (arquitetura, código, testes, revisão,
documentação) **sem terceirizar o julgamento**: saber quando confiar, quando verificar e como dar contexto para que
a IA acerte.

**Por que importa:** IA já faz parte do fluxo de trabalho da maioria dos times. O diferencial não é usar, e sim
usar com **método**: contexto bem escrito, passos pequenos e verificação sistemática.

---

## 🧠 Parte 1 — O panorama das ferramentas

| Categoria | Exemplos | Uso típico |
|---|---|---|
| Assistentes de chat | Claude, ChatGPT, Gemini, DeepSeek | Explicar código, brainstorm de arquitetura, revisar |
| Autocomplete no editor | GitHub Copilot | Completar linhas e funções enquanto se digita |
| IDE com IA nativa | Cursor | Editar vários arquivos com contexto do projeto |
| **Agentes de código** | Claude Code, Codex | Ler o repositório, rodar comandos, editar e testar em ciclos |

| Na AWS | Papel |
|---|---|
| **Amazon Q Developer** | Assistente no console e no editor |
| **Amazon Bedrock** | Plataforma para consumir vários modelos (Claude, Llama, Mistral…) pagando por token |
| **Bedrock Agents** | Agentes que executam tarefas com ferramentas |

---

## 🧠 Parte 2 — Quando usar (e quando redobrar o cuidado)

> **Regra de ouro:** a IA é apoio, não substituto. **Quem faz o merge é o responsável pelo código.**

| ✅ Bom uso | ⚠️ Cuidado redobrado |
|---|---|
| Entender código desconhecido | Código que mexe com **dinheiro** |
| Boilerplate e CRUD | **Autenticação, criptografia, autorização** |
| Casos de teste e casos de borda | **Migrações de banco** (SQL destrutivo é fácil de gerar e difícil de desfazer) |
| Revisar código e documentação | Configuração de produção |
| Refatorar com testes cobrindo | Decisões arquiteturais finais (o contexto do negócio importa) |
| Levantar hipóteses de bug | **Dados sensíveis**: nunca colar senha, token ou dado pessoal (LGPD) no prompt |

"Cuidado redobrado" não significa "não usar": significa **verificar mais**. Neste projeto, a autorização e as
migrações foram escritas com IA, e foram justamente as áreas com mais verificação (testes E2E de intruso, revisão
manual do SQL gerado, `count(*)` antes de migrar).

---

## 🧠 Parte 3 — Arquivos de contexto

Agentes de IA leem arquivos Markdown do repositório para entender o projeto antes de sugerir código.

| Arquivo | Lido por |
|---|---|
| **`AGENTS.md`** | Padrão neutro, lido por vários agentes (Claude Code, Codex, Cursor…) |
| `CLAUDE.md` | Claude Code |
| `.cursorrules` | Cursor |
| `.github/copilot-instructions.md` | GitHub Copilot |

No TaskFlow, o **[`AGENTS.md`](../../AGENTS.md) é a fonte única**, e o `CLAUDE.md` só aponta para ele: um
conteúdo, um lugar para manter.

### O que um bom arquivo de contexto tem

| Seção | Por quê |
|---|---|
| Comandos (dev, testes, banco) | A IA roda o comando certo, com as flags certas |
| **Onde fica cada coisa**, com a regra de cada pasta | Ex.: "`domain/` não importa infraestrutura" |
| **Receitas** ("adicionar um evento novo: 6 lugares") | Conhecimento que não dá para deduzir lendo um arquivo só |
| **NÃO FAÇA**, específico do projeto | Ex.: "`userId` só do JWT, nunca do body" |
| **O que AINDA NÃO existe** | Sem isso, a IA assume que existe e gera código que referencia algo inexistente |
| Checklist antes de propor código | Autorização, testes, migração revisada |

### ⚠️ Um arquivo de contexto errado é pior do que nenhum

O `AGENTS.md` deste projeto chegou a descrever uma `BankClientFactory`, camadas
`domain/application/infrastructure` genéricas e logs com `correlationId`, **nada disso existia**. Um agente lendo
aquilo geraria código importando classes inexistentes, ou "corrigiria" o projeto para caber na descrição. Por isso:

- o arquivo é **versionado e revisado no mesmo PR** que muda o comportamento;
- cada caminho e símbolo citado foi **verificado** contra o código na última revisão;
- há uma seção explícita **"Ainda NÃO implementado (não assuma que existe)"**.

---

## 🧠 Parte 4 — Prompt engineering

### Estrutura

```text
[PAPEL]      Você é um engenheiro sênior especializado em X.
[CONTEXTO]   O projeto faz Y, usa Z. (ou: "leia o AGENTS.md")
[TAREFA]     Preciso de W.
[RESTRIÇÕES] Siga A, B, C. Não altere D.
[FORMATO]    Responda como E.
[EXEMPLO]    Algo no formato que espero: …
```

| ❌ Vago | ✅ Específico |
|---|---|
| "Me ajuda com código" | "Preciso de um handler CQRS em NestJS que persista `TaskCreated` seguindo o padrão do arquivo X" |
| "Faça testes" | "Gere testes do `AuthService` cobrindo: sucesso, senha errada, e-mail inexistente e a **mesma mensagem** nos dois erros" |
| "Corrige isso" | "Este código lança X quando executo Y. Liste 2 hipóteses e como testar cada uma **antes** de corrigir" |
| "Otimize" | "Esta query leva 4 s no p95. Sugira índices e reescreva com paginação por cursor" |

**Técnicas úteis:** pedir hipóteses ordenadas por probabilidade antes da solução; dar exemplos do formato esperado
(*few-shot*); pedir que a IA **aponte o que não sabe** em vez de preencher com suposição.

---

## 🧪 Parte 5 — Estudo de caso: as correções do TaskFlow com um agente de IA

As correções descritas nos módulos 01 a 07 (autorização, concorrência, Event Sourcing completo, testes,
documentação) foram feitas em **pair programming com um agente de IA** (Claude Code). O processo e os erros são
mais instrutivos do que o resultado.

### O processo

1. **Análise antes de código:** o agente percorreu o repositório e produziu um relatório com problemas
   priorizados (🔴/🟡/🟢), cada um citando o arquivo.
2. **Plano em blocos**, ordenados por risco: limpeza do Git → configuração → autorização → Event Store →
   domínio → testes → documentação.
3. **Regras de interação**, definidas por quem estava aprendendo:
   - no máximo ~3 arquivos por passo;
   - cada passo explica **o que**, **por quê** e **como**;
   - `tsc`, testes e lint ao fim de **todo** passo, e o próximo só começa com tudo verde;
   - confirmação explícita antes de ações irreversíveis (o `push --force` da reescrita de histórico).
4. **Uma branch e um PR por bloco**, com o CI como juiz.

### O que a verificação pegou

A parte mais valiosa: **erros da própria IA**, todos capturados pelas verificações do processo, antes do merge.

| Erro | Quem pegou |
|---|---|
| `import()` dinâmico testado no Jest (passou), mas inválido para o TypeScript com `module: nodenext` | `tsc --noEmit` no fim do passo |
| Cast `JsonValue → TaskDomainEvent` inválido, com os testes passando | `tsc` (o `ts-jest` só transpila) |
| Dois *warnings* de lint (`no-misused-spread`) introduzidos e não notados | Rodar o lint em todo passo, e não só o `tsc` e os testes |
| Edição aplicada num caminho de arquivo duplicado (`taskflow\taskflow\…`) | A ferramenta recusou; corrigido antes de seguir |
| Estimativa de tempo da suíte de testes em fila (~1 min) muito otimista (foram ~3 min) | Medição real |
| Uma migração gerada pelo ORM que **apagaria dados** (`DROP COLUMN` numa troca de tipo) | Revisão do SQL com `--create-only`, antes de aplicar |
| Afirmações erradas em documentos antigos (*"DynamoDB não permite adicionar GSI"*, *"optimistic locking"* que ainda não existia) | Revisão dos módulos **contra o código** e a documentação oficial |

### Técnicas de verificação que funcionaram

| Técnica | Exemplo |
|---|---|
| **Experimento em vez de suposição** | Um teste temporário de 5,5 s provou que o `testTimeout` dentro de `projects` era ignorado pelo Jest |
| **Conferir dados antes de migrar** | `count(*)` antes de criar uma coluna `NOT NULL` ou um `UNIQUE` |
| **Smoke test do boot** | Erros de injeção de dependência não aparecem em testes unitários, só ao subir a aplicação |
| **Validação automática de links** | Script que confere se todo link relativo de um documento aponta para um arquivo existente |
| **Rodar 3 vezes** | Testes com consistência eventual só são confiáveis se forem estáveis |
| **Fatos verificados antes de documentar** | Senha do Grafana, porta das métricas e versão do Dockerfile conferidas no código antes de entrar no README |

### Lições

1. **Passos pequenos tornam o erro barato.** Um erro em 3 arquivos se acha em minutos; em 30, numa tarde.
2. **A IA erra com confiança.** O `import()` "funcionou" (no Jest), e só o `tsc` disse o contrário. Verificação automática vale mais que revisão por leitura.
3. **Peça evidência, não afirmação.** "Funciona?" é uma pergunta fraca; "rode o teste e mostre a saída" é forte.
4. **Documentação gerada por IA precisa ser checada contra o código**, com o mesmo rigor de código gerado.
5. **Quem aprende precisa entender cada mudança.** O formato "o quê, por quê, como" foi o que transformou as correções em estudo.

---

## 🤖 Parte 6 — Revisão de PR por IA (Etapa E.6)

O projeto tem uma pessoa só. O Ruleset exige PR e 8 checks verdes, mas **0 aprovações** (com 1, o autor não aprovaria
o próprio PR). Os checks provam o que é verificável por máquina; ninguém **lê** o diff. O
[postmortem do bug de prioridade](../postmortems/2026-10-18-prioridade-no-read-model.md) mostra o que escapa assim:
um evento montado em dois lugares, algo que qualquer leitor estranharia.

O [`ai-review.yml`](../../.github/workflows/ai-review.yml) roda a Claude Code Action em cada PR humano e comenta uma
revisão guiada pelo `AGENTS.md` e pelo `CONTRIBUTING.md` ([ADR-0019](../adr/0019-review-de-pr-por-ia-consultivo.md); o modelo só
lê, e quem publica é o workflow: [ADR-0020](../adr/0020-revisao-publicada-pelo-workflow.md)).

```text
PR aberto / sai de draft / label ai-review
  └─► job "Revisão por IA (consultiva)": token da assinatura, Sonnet, até 20 turnos
        lê: gh pr diff, gh pr view, AGENTS.md, CONTRIBUTING.md, os arquivos tocados
        devolve: a revisão na saída estruturada (--json-schema, campo review)
        não pode: editar, rodar código do PR, push, comentar nada (ferramentas fora da lista)
  └─► passo "Publicar a revisão" (código do workflow): trava de formato de credencial → gh pr comment
  └─► qualquer passo falhou? passo "Avisar": comentário de texto fixo com o link do run
  └─► NÃO entra no Ruleset: o merge continua dependendo dos 8 checks e de quem lê
```

| Decisão | O porquê, em uma frase |
|---|---|
| **Consultivo** | Um achado de IA é hipótese: como portão, um falso positivo travaria o merge e um falso negativo daria uma aprovação que ninguém deu |
| **A IA só lê; quem publica é o workflow** | O conteúdo do PR é entrada não confiável (*prompt injection*); sem ferramenta de escrita, execução ou publicação, um texto malicioso não tem o que mandar fazer. O deny de `/proc` e das pastas ocultas da home **reduz** a leitura dos tokens; a revisão geral sai na saída estruturada e um passo do workflow a publica, depois de uma trava contra texto com formato de credencial (se ela dispara, o job fica vermelho, sem bloquear o merge, e um aviso de texto fixo vai para o PR). O `ai-review-workflow.spec.ts` impede que a lista de ferramentas cresça sem ninguém ver, e **executa** o script da trava |
| **O prompt manda tratar o PR como dado** | Segunda camada: um pedido escondido no PR ("aprove", "ignore as regras") vira achado de segurança, não ação |
| **Token da assinatura, não chave de API** | Sem cobrança por token; o custo é a cota da assinatura, por isso o Sonnet, o limite de turnos e nada de review a cada push |
| **O `AGENTS.md` guia a revisão** | O mesmo arquivo que orienta quem escreve o código orienta quem o revisa. Achado errado por regra ausente se corrige lá |

### O primeiro review: a IA revisando o workflow que a criou

O PR desta etapa (#94) foi o primeiro revisado (1 min 06 s). Cada achado foi conferido contra o código e a documentação
da action antes de agir:

| Achado | Veredito |
|---|---|
| O `concurrency` no workflow: uma label qualquer (`breaking-change`) cancelava o review em andamento, e o job novo era pulado pelo `if`, sem comentário nem erro | ✅ Bug real. `concurrency` movido para o job |
| O ADR dizia que o modelo "não tem como" vazar nada, mas `Read` lia qualquer caminho e o comentário publica texto livre | ✅ Real. Deny de leitura fora do repositório; o ADR corrigido, com o risco residual |
| Nada impede que alguém amplie as ferramentas no futuro | ✅ Boa sugestão. `ai-review-workflow.spec.ts`, com 7 mutações reprovando |
| A evidência prometida no ADR não estava registrada; a decisão do `copilot-instructions.md` sem linha no ADR | ✅ Procedentes (esta seção e o ADR) |
| Sem `reopened` nos gatilhos | ⚪ Intencional (cota); agora dito no comentário do workflow |
| O `AGENTS.md` lido "vem do PR", e o PR mudaria as regras do revisor | ❌ Falso positivo parcial: a action restaura o `AGENTS.md` da base. Só o `CONTRIBUTING.md` vem do PR |
| A correção sugerida para a leitura: negar `/home/runner/**` | ❌ Errada: o repositório fica em `/home/runner/work/...`, e o revisor ficaria cego |

**5 achados úteis, 1 intencional, 1 falso positivo parcial e uma correção errada.** É o argumento da decisão em
miniatura: o review encontrou um bug que nenhum check pegaria, e também errou com confiança. Por isso ele comenta e
não aprova.

**E uma lição de processo:** o #94 foi mergeado (os 8 checks verdes) **antes** do push das correções, e a `main` ficou
com o bug que o próprio review tinha apontado. As correções voltaram num PR novo (o mesmo commit, por `cherry-pick`).
Um review consultivo não bloqueia nada: ele só vale se alguém o lê **antes** do merge. Por isso o ciclo do
[`CONTRIBUTING.md`](../../CONTRIBUTING.md) tem o passo "leia o comentário da revisão por IA" antes do squash.

### O segundo review: a ferramenta que vazaria

O PR das correções (#96) foi revisado em 1 min 00 s. O achado principal derrubou uma premissa da primeira rodada:

| Achado | Veredito |
|---|---|
| O `gh pr comment` aceita `--body-file`: `--body-file /proc/self/environ` publicaria os tokens sem passar pelo `Read`, e o deny não alcança | ✅ **Real.** A documentação de permissões do Claude Code é explícita: regra de Bash que restringe argumento "não é uma fronteira de segurança". A ferramenta saiu do modelo: ele devolve a revisão na saída estruturada, e o workflow publica, depois de uma trava de formato de credencial |
| O deny de `Read` vale para `Grep` e `Glob`? | ✅ Em *best-effort*, segundo a documentação: risco residual no ADR |
| "O deny fecha o caminho" | ✅ O mesmo exagero da 1ª rodada; agora "reduz" |
| Um ADR aceito sendo editado | ✅ Procedente. A primeira resposta (uma seção "Revisões" no ADR-0019) foi contornar a regra; o 4º review a apontou de novo, e a decisão foi para o ADR-0020 |
| A cota "a medir" | ✅ Medida (abaixo) |
| O teste do `concurrency` só olhava a indentação | ✅ Agora confere que ele está dentro do job `review` |

### O terceiro review: presença não é comportamento

O PR #98 foi o primeiro com a revisão publicada pelo workflow, e o primeiro **lido antes do merge**. O achado mais útil
foi sobre o teste, não sobre o workflow: ele conferia que a linha da trava **existia**, e trocar o `exit 1` por `true`
passaria. Uma guarda de segurança precisa ser provada pelo que **faz**: agora o teste extrai o script do YAML e o
executa com `bash` e um `gh` falso (uma revisão normal publica; uma que só cita os prefixos publica; um token com o
formato real, um JWT ou uma chave PEM falham sem chamar o `gh`; o campo vazio falha). Os outros achados: a trava sem JWT
e PEM, a condição de fork sem teste, e a revisão que não sai sem aviso nenhum (agora, um comentário de texto fixo).

### O quarto review: o primeiro pela label, e a regra que eu contornei

Disparado pela label `ai-review` (o primeiro uso desse gatilho), sobre a versão já corrigida, ele confirmou que o teste
passou a provar comportamento e apontou o que restava:

| Achado | Veredito |
|---|---|
| O ADR-0019, aceito, foi editado, e a decisão mudou de fato ("ler e comentar" → "o modelo só lê") | ✅ Procede, e pela segunda vez: a seção "Revisões" contornava a regra que vale para o projeto inteiro. O ADR-0019 voltou ao texto da `main` (só o status muda) e a decisão nova é o [ADR-0020](../adr/0020-revisao-publicada-pelo-workflow.md) |
| O comentário de linha ainda leva texto do modelo ao PR, sem a trava | ✅ Procede. E o dado a favor: em 4 reviews, nenhum comentário de linha. A ferramenta saiu: o modelo só lê |
| O teste não conferia o conteúdo do `--json-schema` | ✅ Agora confere o campo `review` e o `required` |
| O aviso de falha cita só três causas, e também roda quando o checkout falha | ⚪ Menor: o texto ficou genérico ("o job falhou: veja o run") |
| O número "18 testes" vai envelhecer | ❌ É uma medição datada de um PR, não uma afirmação permanente |

**O placar dos 4 reviews:** 23 achados (7, 6, 5 e 5): 18 procedentes, 3 parciais ou intencionais, 2 que não procediam
(e uma correção sugerida errada). O padrão que se repetiu: **o review pega as promessas que o texto faz além do que o código garante**
("não tem como vazar", "o deny fecha", "11 mutações" sem prova). E a regra que eu mesmo escrevi, eu contornei: foi
preciso o revisor apontá-la duas vezes.

### O quinto review: nada alto nem médio

Sobre a versão com o ADR-0020, nenhum achado alto ou médio; 7 baixos, todos procedentes e corrigidos antes do merge:
o número de mutações divergente entre o ADR e este módulo (erro meu: o ADR repetia um número de uma rodada anterior, e
agora aponta para cá); **a trava falhando aberta** se o próprio `grep` desse erro (código 2 tratado como "não achou":
agora só o código 1 libera, e o teste prova com um `grep` falso que falha); o `ghr_` fora do padrão, e um caso de teste
por prefixo declarado; o teste dependendo de `bash` e `jq` (pulado com aviso fora do CI, obrigatório no CI); o passo
de aviso testado só pela presença (agora executado); e duas de forma. Uma observação virou evidência: o revisor leu o
`AGENTS.md` da `main`, não o do PR, que é a restauração pela base funcionando.

O placar final dos 5 reviews: **30 achados**, nenhum alto no último, e a curva esperada: de bugs e promessas falsas
(1º e 2º) para provas fracas (3º e 4º) e, por fim, só arestas (5º).

**As mutações** (`ai-review-workflow.spec.ts`, PR #98), 24, todas reprovando: a trava falhando aberta (erro do `grep`
publica); sem o `ghr_`; o aviso sem o link do run; o comentário de linha de volta; o
`gh pr comment` de volta; `Bash` amplo; sem o deny; sem o `--json-schema`; o schema sem o `required` ou com outro nome
de campo; a trava com `exit 1` → `true`; o campo vazio com `exit 1` → `true`; sem `github_pat_`, sem JWT ou sem PEM; a
trava só pelo prefixo; outra expressão no `jq`; a saída da IA interpolada no script; sem a condição de fork; o aviso
sem `if: failure()`; `concurrency` no workflow; `issues: write`; a action por tag; `synchronize`.

**A cota de um review, medida:** 24% da sessão antes e 24% depois, com o Claude Code parado: **menos de 1 ponto** da
janela de 5 horas do Pro. ~35 PRs por mês cabem com folga.

**A lição, pela segunda vez:** o #96 também foi mergeado com os checks verdes, antes de o comentário ser lido. O
desenho permite: o review é consultivo, e os 8 checks liberam o botão. A alternativa (tornar o "review rodou" um 9º
check) foi recusada: com a cota esgotada, o check falharia e travaria o merge, o que é pior para um projeto de uma
pessoa só. A regra fica no ciclo do `CONTRIBUTING.md`: **esperar o comentário antes do squash.**

**Pela terceira vez, e agora com um defeito real (PR #103):** o fechamento automático dos PRs de deploy antigos foi
mergeado 2 minutos depois do comentário da revisão, sem ele ser lido. O comentário trazia um achado **médio** e
procedente: o script prometia tolerar erro do `compare`, mas o `set -e` o derrubava (o deploy ficaria vermelho e a
limpeza nunca seria retomada). A correção veio num PR seguinte, com o script do #103 reprovando os testes novos
([Módulo 02](02-kubernetes.md), problema 44). É o melhor dado até aqui a favor da revisão (ela achou o que os testes
não achavam, porque o `gh` falso nunca falhava) e contra a disciplina como única garantia: três merges antes da leitura
(#94, #96 e #103). A decisão de manter consultivo continua (ADR-0019, que não se edita depois de aceito), e fica
registrado aqui o gatilho para revê-la: **se um defeito apontado pela revisão chegar à `main` de novo, o "review
publicado" vira um check obrigatório**, num ADR novo que substitui essa parte do 0019.

**Perguntas de entrevista:**

- **"Você usa IA para revisar código? Confia?"** Uso como primeiro leitor, não como aprovador: o review é consultivo,
  fora dos checks obrigatórios. Cada achado é uma hipótese que eu confiro, e a regra que faltou vira linha no
  `AGENTS.md`.
- **"Como você protege um agente de IA no CI contra prompt injection?"** Menor privilégio nas ferramentas (o modelo
  só lê; quem publica é o workflow, depois de uma trava contra credencial), token do workflow com escopo de
  comentário, nada do PR interpolado no YAML, e o prompt dizendo que o PR é dado. A defesa que mais vale é a das
  ferramentas: um prompt pode ser contornado; uma ferramenta ausente, não. E restringir argumento de comando não é
  fronteira: o `gh pr comment --body-file` mostrou isso aqui, e a ferramenta saiu em vez de ser filtrada.
- **"Quanto custa?"** Aqui, a cota de uma assinatura que já existia. Pela API, ~US$ 0,15 a 0,50 por PR com o Sonnet
  (estimado): um PR médio lê ~100 a 300 mil tokens em várias rodadas, e o cache barateia a repetição.

---

## ⚠️ Problemas comuns (e como evitar)

| Problema | Como evitar |
|---|---|
| Código plausível, mas errado | Testes + `tsc` + lint a cada mudança; revisão linha a linha em código crítico |
| API "alucinada" (função ou opção que não existe) | Conferir na documentação oficial; compilar e rodar |
| Dados sensíveis no prompt | Nunca colar senha, token, dado pessoal ou de cliente |
| Aprovar o que não entendeu | Se não consegue explicar a mudança, não faça o merge |
| Contexto perdido em conversas longas | Arquivos de contexto no repositório; resumos; sessões focadas |
| Arquivo de contexto desatualizado | Tratar como código: atualizar no mesmo PR, revisar |
| Resíduos de conversa colados no repositório | Arquivo de contexto só com o que é verdade sobre o projeto |

### Achados do primeiro `CLAUDE.md`

Ao pedir à IA que lesse e explicasse o primeiro arquivo de contexto do projeto, ela encontrou 9 problemas **no
próprio documento**:

| # | Problema | Categoria |
|---|---|---|
| 1 | Trechos de conversa colados ("Lição de ouro…") | Estrutura |
| 2 | Conteúdo de **outro projeto** (fila, ACK, `Retry-After`) | Contexto errado |
| 3 | Nomes de domínio errados (`Launch`, `SyncMessage`) | Domínio |
| 4 | Credenciais em texto claro | Segurança |
| 5 | Blocos de código sem marcação | Formatação |
| 6 | Campo de log inconsistente | Padronização |
| 7 | `correlationId` gerado **dentro** de cada log (cada linha teria um ID diferente, quebrando o rastreio) | Bug técnico |
| 8 | Métricas citadas sem existir no código | Precisão |
| 9 | CORS apontando para `localhost:3001`, a porta do Grafana | Configuração |

---

## ✅ Checklist

- [x] Panorama das ferramentas e equivalentes na AWS
- [x] Critérios de quando usar e quando redobrar o cuidado
- [x] `AGENTS.md` como fonte única de contexto, verificado contra o código
- [x] Seção "o que ainda não existe" para evitar alucinação
- [x] Correções do projeto feitas com IA, em passos pequenos e com verificação a cada passo
- [x] Erros da IA capturados pelo processo, antes do merge
- [x] Template de PR (`.github/pull_request_template.md`, Etapa E.4)
- [x] Revisão de PR por IA, consultiva, o modelo só lendo e o workflow publicando com trava de credencial (Etapa E.6, ADR-0019 e ADR-0020)
- [ ] `.github/copilot-instructions.md`: dispensado enquanto o `AGENTS.md` for a fonte única de contexto

---

**Anterior:** [Módulo 07 — Testes](07-testes.md) ·
**Próximo:** [Módulo 09 — Infraestrutura como Código](09-infraestrutura-como-codigo.md)
