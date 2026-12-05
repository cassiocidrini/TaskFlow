<!--
  Título no padrão Conventional Commits, em português, com a etapa entre parênteses quando houver:
  feat(k8s): GitOps com o Argo CD (2.6b) · fix(security): … · docs: … · chore(deps): …
  O título vira a mensagem do commit na main (squash): diga o que muda para quem usa.
  Guia completo: CONTRIBUTING.md
-->

## Contexto

<!-- O problema ou a necessidade, com a evidência (um erro, uma medição, um alerta). Por que agora? -->

## O que muda

<!-- As decisões, não a lista de arquivos (o diff já mostra). Para cada uma, o porquê. -->

## Fora do escopo

<!-- O que ficou de fora de propósito, e onde está registrado (limitações do módulo, ADR, próximo PR). -->

## Como foi provado

<!--
  Antes × depois, com números quando houver medição. Para cada teste novo, a mutação que o faz reprovar.
  Ex.: "sem o `maxUnavailable: 0`, o rollout derrubou 32 de 16.655 requisições; com ele, 0 de 17.610".
-->

- [ ] `npx tsc --noEmit && npm run lint && npm run test:unit`
- [ ] As suítes que a mudança toca (integração, E2E, streaming, `openapi:check`, `docker:smoke`, `k8s:validate`)
- [ ] Mutação: o teste novo reprova sem a correção

## Documentação e segurança

- [ ] O `docs/modules/NN-*.md` do tema, o `AGENTS.md` e o README refletem a mudança (e as listas de limitações)
- [ ] Decisão com alternativa descartada → ADR em `docs/adr/`
- [ ] Nenhum segredo no diff; exceção de vulnerabilidade só com ID, motivo e prazo
- [ ] Mudança incompatível na API → label `breaking-change` e o plano de depreciação (ADR-0008)
