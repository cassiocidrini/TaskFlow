#!/usr/bin/env bash
# Fecha os PRs de deploy ANTIGOS quando um novo é aberto (Módulo 02, 2.6b):
#
#   scripts/k8s/close-stale-deploy-prs.sh <branch nova> <commit novo> <número do PR novo> <autor do App>
#
# Chamado pelo job `deploy-pr` do publish-image.yml logo depois de abrir o PR de deploy. Dois PRs de deploy abertos ao
# mesmo tempo mexem nas MESMAS linhas do overlay: mergear o antigo depois que o novo foi aberto deixa o novo em
# conflito (aconteceu: o #99 e o #101). E o antigo não tem nada que o novo não tenha, porque a imagem nova é de um
# commit posterior. Então o novo substitui os antigos, e fica um PR de deploy de cada vez.
#
# As travas, porque fechar o PR errado seria pior do que o conflito:
#   1. só PRs do próprio App (autor) com a branch `deploy/local-<sha>`, e o <sha> com formato de commit (7 a 40
#      hexadecimais): um PR humano parecido, ou um nome inesperado, nunca é tocado;
#   2. só os de um commit ANCESTRAL do novo (a API `compare` do GitHub, e não o número do PR): um "Re-run" de um
#      publish antigo abriria um PR velho e, sem isso, fecharia o mais novo;
#   3. nunca o próprio PR novo.
#
# MELHOR ESFORÇO: o script SEMPRE sai com 0. Quando ele roda, o PR novo já foi aberto e a branch já foi enviada; uma
# falha aqui (listar os PRs, o `compare`, o fechamento) não pode deixar o deploy vermelho, porque um Re-run cairia no
# "PR já aberto" e nunca retomaria a limpeza. Cada falha vira um `::warning::` no resumo do run e o script segue para o
# próximo candidato; o PR que não deu para avaliar FICA ABERTO (fechar na dúvida seria o erro caro). Sem `set -e` por
# isso: cada comando que pode falhar é conferido explicitamente (achado da revisão por IA do PR #103: com `set -e`, um
# erro do `compare` derrubava o script e deixava os PRs antigos abertos, o contrário do que este comentário prometia).
#
# Precisa de `gh` (com um token que feche PRs e apague branches) e `jq`, e de GITHUB_REPOSITORY. O
# close-stale-deploy-prs.spec.ts o executa com um `gh` falso, inclusive com falhas.
set -uo pipefail

new_branch="$1"
new_sha="$2"
new_pr="$3"
bot="$4"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY não definido}"

warn() { echo "::warning::close-stale-deploy-prs: $*"; }

# Até 100 PRs abertos: os de deploy são no máximo alguns por vez (um por merge de código), e o repositório tem poucos
# PRs abertos. Se um dia passar disso, os mais antigos podem não aparecer e ficariam abertos (não é perigoso)
if ! prs="$(gh pr list --repo "$repo" --state open --limit 100 --json number,headRefName,author)"; then
  warn "não deu para listar os PRs abertos; nenhum PR de deploy antigo foi fechado"
  exit 0
fi

# `jq` com comparação de TEXTO (startswith, ==), sem regex montada com nomes
if ! candidates="$(jq -r --arg bot "$bot" --arg new "$new_branch" '
      .[]
      | select(.author.login == $bot and (.headRefName | startswith("deploy/local-")) and .headRefName != $new)
      | "\(.number) \(.headRefName)"' <<< "$prs")"; then
  warn "resposta inesperada ao listar os PRs; nenhum PR de deploy antigo foi fechado"
  exit 0
fi

if [ -z "$candidates" ]; then
  echo "Nenhum PR de deploy antigo aberto"
  exit 0
fi

while read -r number branch; do
  old_sha="${branch#deploy/local-}"
  # O <sha> entra na URL do `compare`: só um formato de commit passa (o filtro do autor já limita a branches do App)
  if [[ ! "$old_sha" =~ ^[0-9a-f]{7,40}$ ]]; then
    warn "#${number} (${branch}): nome de branch sem um commit válido; fica aberto"
    continue
  fi
  # "ahead": o commit novo está à frente do antigo, ou seja, o antigo é ancestral dele. Qualquer outra resposta
  # (behind, diverged, identical) deixa o PR aberto; um ERRO da API também, com aviso
  if ! status="$(gh api "repos/${repo}/compare/${old_sha}...${new_sha}" < /dev/null | jq -r '.status')"; then
    warn "#${number} (${branch}): o compare falhou; fica aberto"
    continue
  fi
  if [ "$status" != "ahead" ]; then
    echo "#${number} (${branch}) não é anterior a ${new_sha::7} (compare: ${status}): fica aberto"
    continue
  fi
  # `< /dev/null`: dentro do laço, a entrada padrão é a lista de candidatos, e nenhum comando pode consumi-la
  if ! gh pr close "$number" --repo "$repo" --delete-branch < /dev/null \
    --comment "Substituído por #${new_pr}: a imagem do commit ${new_sha::7} é posterior à deste PR e já contém o que ele levaria ao cluster. Fechado pelo job deploy-pr (Módulo 02, 2.6b)."; then
    warn "#${number} (${branch}): o fechamento falhou; feche à mão (o #${new_pr} o substitui)"
    continue
  fi
  echo "#${number} (${branch}) fechado: substituído por #${new_pr}"
done <<< "$candidates"

exit 0
