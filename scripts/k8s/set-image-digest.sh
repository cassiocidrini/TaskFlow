#!/usr/bin/env bash
# Troca o digest de uma imagem no `images:` de um overlay do Kustomize (Módulo 02, 2.6b):
#
#   scripts/k8s/set-image-digest.sh k8s/overlays/local/kustomization.yaml ghcr.io/cassiocidrini/taskflow sha256:…
#
# Usado pelo job `deploy-pr` do publish-image.yml, que abre o PR de deploy a cada imagem nova. Por LINHA, e não com o
# `kustomize edit set image`: o kustomize reescreveria o arquivo inteiro e apagaria os comentários que explicam o
# ambiente. Aqui só muda a linha `digest:` logo abaixo do `- name: <imagem>`; o resto do arquivo fica byte a byte.
#
# Falha (código ≠ 0) se o digest não tiver o formato `sha256:<64 hex>`, se a imagem não estiver no arquivo, ou se a
# linha abaixo dela não for um `digest:`: um PR de deploy com o arquivo quebrado é pior do que nenhum PR.
set -euo pipefail

file="$1"
image="$2"
digest="$3"

if [[ ! "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "digest inválido: '$digest' (esperado sha256:<64 hex>)" >&2
  exit 1
fi

# awk compara TEXTO (sem regex montada com o nome da imagem): acha a linha `- name: <imagem>` e troca a seguinte, que
# precisa ser um `digest:`. Conta as trocas para falhar se nenhuma (ou mais de uma) acontecer
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
awk -v image="$image" -v digest="$digest" '
  { line = $0; trimmed = line; sub(/^[ \t]+/, "", trimmed) }
  pending {
    pending = 0
    if (substr(trimmed, 1, 7) != "digest:") { bad = 1 }
    else { indent = substr(line, 1, index(line, "digest:") - 1); print indent "digest: " digest; changed++; next }
  }
  trimmed == "- name: " image { pending = 1 }
  { print line }
  END { if (bad || changed != 1) exit 2 }
' "$file" > "$tmp" || {
  echo "imagem '$image' não encontrada em $file, ou sem a linha 'digest:' logo abaixo" >&2
  exit 1
}
cat "$tmp" > "$file"
