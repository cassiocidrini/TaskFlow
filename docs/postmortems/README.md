# Postmortems

Um postmortem registra um incidente depois que ele acabou: o que aconteceu, por que o sistema **permitiu** que
acontecesse, como foi percebido e o que impede de repetir. O objetivo é melhorar o sistema, não achar culpados.

| Data | Incidente | Gravidade | Ações em aberto |
|---|---|---|---|
| 17–18/10/2026 | [A prioridade da tarefa perdida no read model](2026-10-18-prioridade-no-read-model.md) | Baixa (desenvolvimento, sem usuários) | 2 |

---

## Por que sem culpados (*blameless*)

"Fulano esqueceu" não é causa raiz: é o ponto em que a investigação parou. Se uma pessoa conseguiu errar, o sistema
deixou, e a próxima pessoa vai errar igual. A pergunta útil é **o que tornou o erro fácil e a detecção difícil**: o
processo, as ferramentas, os tipos, os testes, os defaults.

Isso não é gentileza, é eficiência. Num time onde o postmortem procura culpados, as pessoas escondem os erros, e quem
mais sabe sobre o incidente para de falar. O texto descreve **o que aconteceu**, não quem fez.

## Quando escrever

- O usuário sentiu o problema (erro, dado errado, indisponibilidade), ou sentiria, se o problema tivesse chegado a ele.
- Dado ficou errado ou foi perdido, mesmo que recuperável.
- Um alerta ou portão falhou em pegar algo que deveria ter pegado.
- O tempo de detecção ou de correção foi longo o bastante para surpreender.

## O modelo

```markdown
# Postmortem: <o que o usuário viu, numa frase>

| | |
|---|---|
| **Data do incidente** | quando começou e quando terminou |
| **Gravidade** | e o porquê dela |
| **Status** | ações em aberto / encerrado |
| **Autor e revisão** | quando foi escrito e revisado |

## Resumo
Três ou quatro frases: o que aconteceu, o impacto, a causa, a correção.

## Impacto
Quem foi afetado, o quê, por quanto tempo. Com números quando houver; "não medido" quando não houver.

## Linha do tempo
Horários com fonte (commit, log, alerta). Lacunas ditas como lacunas, nunca preenchidas de memória.

## Causa raiz e fatores contribuintes
Os "5 porquês" até chegar em algo que o sistema poderia ter impedido. Os fatores que deixaram o erro passar.

## Detecção
Como foi percebido. O que deveria ter percebido antes e não percebeu.

## O que funcionou
O que limitou o estrago. Vale tanto quanto o que falhou: é o que não se pode perder numa refatoração.

## Ações
| Ação | Tipo (prevenir / detectar / mitigar) | Status | Onde |
Cada ação aponta para um PR, um teste, um ADR ou uma limitação documentada. Ação sem dono e sem lugar não é ação.

## Lições
O que vale além deste incidente.
```
