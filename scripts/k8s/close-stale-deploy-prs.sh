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
# As três travas, porque fechar o PR errado seria pior do que o conflito:
#   1. só PRs do próprio App (autor) com a branch `deploy/local-*`: um PR humano parecido nunca é tocado;
#   2. só os de um commit ANCESTRAL do novo (a API `compare` do GitHub, e não o número do PR): um "Re-run" de um
#      publish antigo abriria um PR velho e, sem isso, fecharia o mais novo;
#   3. nunca o próprio PR novo.
#
# Precisa de `gh` (com um token que feche PRs e apague branches) e `jq`, e de GITHUB_REPOSITORY. O
# close-stale-deploy-prs.spec.ts o executa com um `gh` falso.
set -euo pipefail

new_branch="$1"
new_sha="$2"
new_pr="$3"
bot="$4"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY não definido}"

# `jq` com comparação de TEXTO (startswith, ==), sem regex montada com nomes
candidates="$(
  gh pr list --repo "$repo" --state open --limit 100 --json number,headRefName,author |
    jq -r --arg bot "$bot" --arg new "$new_branch" '
      .[]
      | select(.author.login == $bot and (.headRefName | startswith("deploy/local-")) and .headRefName != $new)
      | "\(.number) \(.headRefName)"'
)"

if [ -z "$candidates" ]; then
  echo "Nenhum PR de deploy antigo aberto"
  exit 0
fi

while read -r number branch; do
  old_sha="${branch#deploy/local-}"
  # "ahead": o commit novo está à frente do antigo, ou seja, o antigo é ancestral dele. Qualquer outra resposta
  # (behind, diverged, identical, erro) deixa o PR aberto
  status="$(gh api "repos/${repo}/compare/${old_sha}...${new_sha}" | jq -r '.status')"
  if [ "$status" != "ahead" ]; then
    echo "#${number} (${branch}) não é anterior a ${new_sha::7} (compare: ${status}): fica aberto"
    continue
  fi
  gh pr close "$number" --repo "$repo" --delete-branch \
    --comment "Substituído por #${new_pr}: a imagem do commit ${new_sha::7} é posterior à deste PR e já contém o que ele levaria ao cluster. Fechado pelo job deploy-pr (Módulo 02, 2.6b)."
  echo "#${number} (${branch}) fechado: substituído por #${new_pr}"
done <<< "$candidates"
