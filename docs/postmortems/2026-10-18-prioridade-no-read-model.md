# Postmortem: a prioridade da tarefa perdida no read model

| | |
|---|---|
| **Data do incidente** | 17/10/2026, 22:31 → 18/10/2026, 02:07 (horário de Brasília), quando a correção entrou na `main` |
| **Gravidade** | Baixa: ambiente de desenvolvimento, sem usuários. Seria **alta** em produção (dado errado exibido em silêncio, sem erro nem alerta) |
| **Status** | Corrigido na origem; **2 ações em aberto** (ver "Ações") |
| **Escrito em** | 05/12/2026 (Etapa E.5), reconstruído do histórico do Git, do PR #3 e dos testes da época |

> **Sobre as fontes:** este documento foi escrito sete semanas depois do incidente. Cada horário vem de um commit ou
> de um PR; onde o Git não registrou algo (quantas tarefas foram afetadas, o que exatamente foi visto na tela), o texto
> diz que não há registro, em vez de reconstruir de memória.

---

## Resumo

Ao introduzir o cálculo de prioridade (a Strategy do Módulo 12), o handler que cria tarefas passou a montar o mesmo
fato **duas vezes**: o evento gravado no Event Store e o evento publicado para as projeções, este com argumentos
**posicionais**. A ordem saiu trocada, e o read model gravou o **título no lugar do projeto e a prioridade no lugar do
título**. Treze minutos depois, a ordem foi corrigida, mas a prioridade continuou sem chegar ao read model. A correção
de fundo (um objeto só para os dois eventos, parâmetros nomeados, a coluna `priority` e um teste "gravado = publicado")
veio no PR #3. A coluna nasceu com `DEFAULT 'MEDIUM'`, e as tarefas antigas ficaram com `MEDIUM` no read model, enquanto
o Event Store guardava o valor certo.

## Impacto

| Período | O que ficou errado | Onde |
|---|---|---|
| 17/10, 22:31 → 22:44 (13 min) | Tarefas criadas tiveram, no read model, `project_id` = o título e `title` = `HIGH`/`MEDIUM`: **sumiam da listagem do projeto** (a consulta filtra por `project_id`). O evento gravado perdeu o `assigneeId` (a `priority` entrou no lugar dele) | `tasks_read` e `events` |
| 17/10, 22:44 → 18/10, 02:07 | A prioridade calculada ia para o Event Store, mas não para o read model (nem o evento publicado nem a tabela tinham o campo) | `tasks_read` |
| A partir de 18/10, 02:07 | As tarefas criadas antes da correção ficaram com `priority = MEDIUM` no read model, inclusive as que eram `HIGH` | `tasks_read` |

Quantas tarefas: **não há registro** (banco de desenvolvimento, recriado depois). Nenhum usuário real; nenhum dado de
produção.

**O que não foi afetado:** o histórico (`GET …/history`), reconstruído dos eventos, sempre respondeu a prioridade certa.
É a parte que o [Módulo 05](../modules/05-event-sourcing-cqrs.md#a-prova-de-que-os-eventos-são-a-fonte-da-verdade)
usa como prova de que os eventos são a fonte da verdade.

## Linha do tempo

| Quando (BRT) | O quê | Fonte |
|---|---|---|
| 12/10, 16:55 | O `TaskCreatedEvent` nasce com 4 parâmetros posicionais, todos `string`: `(taskId, projectId, title, assigneeId?)`. A projeção copia esses 4 campos | `9a2d9d7` |
| **17/10, 22:31** | **Início.** A Strategy de prioridade entra (estudo do Módulo 12), num commit direto na `main`. O payload gravado troca o `assigneeId` pela `priority`; o evento publicado vira `new TaskCreatedEvent(taskId, command.title, priority)` | `d823372` |
| 17/10, 22:44 | "Correção nos testes": a ordem dos argumentos volta a `taskId, projectId, title, assigneeId`, e o `assigneeId` volta ao payload. A `priority` continua fora do evento publicado | `61acc5c` |
| 18/10, 01:01 | O primeiro PR do repositório (#1). Até aqui, os commits iam direto para a `main` | PR #1 |
| 18/10, 01:58 | A migração `read_model_priority_due_date` cria a coluna `priority` com `NOT NULL DEFAULT 'MEDIUM'` | migração `20261018045839` |
| **18/10, 02:07** | **Fim.** PR #3: um objeto `TaskCreatedData` alimenta o Event Store **e** o EventBus; `TaskCreatedEvent` com parâmetros nomeados; `priority` e `dueDate` no read model; teste "evento GRAVADO = evento PUBLICADO" | PR #3 (`9c036b5`) |
| 10/11 | O Ruleset passa a exigir PR e CI verde para entrar na `main` | [Módulo 03](../modules/03-ci-cd-github-actions.md#-proteção-da-main-ruleset) |

Não há run do CI registrado para os commits `d823372` e `61acc5c`.

## Causa raiz

Os "5 porquês", até chegar em algo que o sistema poderia ter impedido:

1. **Por que o read model gravou o título no lugar do projeto?** O evento publicado foi construído com os argumentos
   fora de ordem: `(taskId, title, priority)` num construtor que esperava `(taskId, projectId, title, assigneeId)`.
2. **Por que o compilador aceitou?** Os quatro parâmetros eram `string` (e o `'LOW' | 'MEDIUM' | 'HIGH'` da prioridade é
   atribuível a `string`). Para a tipagem estrutural do TypeScript, qualquer ordem servia.
3. **Por que havia um segundo lugar para errar?** O handler montava o fato **duas vezes**: um objeto literal para o
   `append` e um `new TaskCreatedEvent(...)` para o `publish`. Ao mudar o fato (entrou a `priority`), uma das duas
   construções foi atualizada de um jeito e a outra de outro.
4. **Por que a prioridade, depois de corrigida a ordem, ainda não chegava ao read model?** O evento publicado e a tabela
   eram listas de campos **independentes** do evento gravado. Nada obrigava "o que está no Event Store" e "o que vai para
   a projeção" a serem o mesmo conjunto.
5. **Por que isso entrou na `main`?** Commit direto, sem PR e sem portão de CI: a `main` aceitava qualquer push.

**Causa raiz:** o mesmo fato era construído em dois lugares, por parâmetros posicionais de mesmo tipo, sem nada que
comparasse os dois. O erro de ordem foi o gatilho; a duplicação foi o que o tornou possível e silencioso.

### Fatores contribuintes

- **Um default que parece dado.** A coluna nova nasceu `NOT NULL DEFAULT 'MEDIUM'`. Para as linhas antigas, `MEDIUM` não
  é "desconhecido": é um valor válido, indistinguível de uma tarefa de prioridade média de verdade. Um `NULL` (ou um
  *backfill* a partir dos eventos) teria deixado o buraco visível.
- **Projeção sem log de falha.** O `publish()` do EventBus é *fire-and-forget*: o cliente recebia `201` e uma falha na
  projeção não deixava rastro (corrigido no mesmo PR #3, com o `taskId` no log).
- **Mudança de domínio misturada com estudo.** A Strategy entrou num commit chamado "Modulo 12", junto com arquivos de
  laboratório (`test/load/`), o que diluiu a revisão da mudança que importava.

## Detecção

- **A primeira fase (a ordem trocada)** era coberta: o teste do handler já conferia `projectId` e `title` do evento
  publicado, e o `assigneeId` do evento gravado. O commit seguinte, "Correção nos testes", corrigiu a ordem e o payload
  13 minutos depois, o que indica que foram os testes, rodados localmente, que acusaram (o Git não guarda a execução).
- **A segunda fase (a prioridade fora do read model)** não tinha teste: nenhum comparava o evento gravado com o
  publicado, e nenhum olhava a prioridade da listagem. Foi percebida comparando, para a mesma tarefa, o histórico
  (`current.priority: HIGH`, dos eventos) com a listagem (`priority: MEDIUM`, do read model), a comparação registrada no
  Módulo 05.

**O que deveria ter detectado antes:** um portão de CI na `main` (a fase 1 não teria entrado) e um teste de que o evento
gravado e o publicado são o mesmo dado (a fase 2 não teria existido).

## O que funcionou

- **O Event Store como fonte da verdade.** O dado certo nunca se perdeu: estava nos eventos, e o histórico o mostrava.
  Num CRUD, a tabela errada seria a única cópia. É o argumento central do Event Sourcing, provado por acidente.
- **Os testes que existiam** pegaram a parte que cobriam, em minutos.
- **A correção atacou a classe de erro, não a instância.** O PR #3 não só reordenou argumentos: tornou impossível
  construir o fato duas vezes (um objeto só) e impossível trocar a ordem (parâmetros nomeados).

## Ações

| Ação | Tipo | Status | Onde |
|---|---|---|---|
| Um objeto `TaskCreatedData` alimenta o Event Store e o EventBus: gravado = publicado por construção | Prevenir | ✅ Feito | PR #3 |
| `TaskCreatedEvent` (e os comandos) com parâmetros nomeados | Prevenir | ✅ Feito | PR #3; [Módulo 12](../modules/12-design-patterns.md#4-command) |
| Teste "evento GRAVADO e evento PUBLICADO devem carregar exatamente os mesmos dados" | Detectar | ✅ Feito | [`create-task.handler.spec.ts`](../../test/unit/create-task.handler.spec.ts) |
| Log da falha de projeção, com o `taskId` | Detectar | ✅ Feito | PR #3 |
| Projeção idempotente (`skipDuplicates`), para poder reprocessar sem duplicar | Mitigar | ✅ Feito | PR #3 |
| PR e CI verde obrigatórios na `main` | Prevenir | ✅ Feito (10/11) | Ruleset, [Módulo 03](../modules/03-ci-cd-github-actions.md#-proteção-da-main-ruleset) |
| Eventos para o Kafka gravados na mesma transação (outbox): fim do *dual-write* nesse caminho | Prevenir | ✅ Feito | Módulo 13.2, [ADR-0002](../adr/0002-transactional-outbox-com-relay-por-polling.md) |
| **Reconstruir o read model a partir dos eventos** (replay das projeções), o que corrigiria as linhas com `MEDIUM` | Mitigar | ⏳ **Em aberto** | "Ainda NÃO implementado" no [`AGENTS.md`](../../AGENTS.md); o `npm run replay` atual republica para o Kafka, não reconstrói o `tasks_read` |
| **As projeções do EventBus em memória** continuam em *dual-write* (o processo pode cair entre o `append` e o `publish`) | Prevenir | ⏳ **Em aberto** (limitação aceita) | Limitações no README e no [Módulo 05](../modules/05-event-sourcing-cqrs.md) |

## Lições

1. **Um fato, uma construção.** Se o mesmo dado precisa ir para dois lugares, ele é montado uma vez e entregue aos dois.
   Duas construções "iguais" divergem na primeira mudança.
2. **Parâmetros do mesmo tipo em sequência são uma armadilha.** Objeto nomeado (`{ taskId, projectId, title }`) custa
   nada e torna a troca impossível. Tipos distintos para IDs (*branded types*) iriam além; não adotados, por ora.
3. **Coluna nova sobre dado existente: `NULL` ou *backfill*, nunca um default que pareça valor real.** O default
   escondeu o problema melhor do que qualquer bug.
4. **A `main` sem portão é onde os incidentes entram.** Os testes existiam e pegaram a primeira fase; o que faltou foi
   um lugar que impedisse o commit de entrar antes de passar.
5. **Event Sourcing não evita o bug; evita a perda.** A projeção errou do mesmo jeito que um CRUD erraria. A diferença é
   que o dado certo continuou lá, e a correção é reprocessar, não adivinhar.
