#!/usr/bin/env bash
# Validação dos manifestos do Kubernetes (Módulo 02, 2.6a): `npm run k8s:validate`, e o job `manifests` do CI.
#
# Para cada ambiente (k8s/overlays/*) e para as definições do Argo CD (k8s/argocd): renderiza com o Kustomize e valida o resultado com o kubeconform contra o schema
# OFICIAL da versão do cluster (1.37) e o dos CRDs usados (Gateway API). `-strict` reprova campo desconhecido: um
# `readinesProbe` digitado errado, que o `kubectl apply` descartaria em silêncio (a probe não existiria), reprova aqui.
#
# Tudo por tag E digest, como as outras ferramentas do CI (Módulo 03, E.2): o Kustomize e o kubeconform em imagem, e os
# schemas por COMMIT dos repositórios, nunca pela branch `master` (um schema que muda por baixo muda o resultado).
set -euo pipefail

KUSTOMIZE=registry.k8s.io/kustomize/kustomize:v5.8.1@sha256:899fcd3bc898160e62bcaf82932b0cb29ba38d16272353db2e7acbba82129429
KUBECONFORM=ghcr.io/yannh/kubeconform:v0.8.0@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e
KUBERNETES_VERSION=1.37.0
K8S_SCHEMAS='https://raw.githubusercontent.com/yannh/kubernetes-json-schema/e62c03bd5a52fd34ff6ac28d083e2a300e0ae7c1/{{ .NormalizedKubernetesVersion }}-standalone{{ .StrictSuffix }}/{{ .ResourceKind }}{{ .KindSuffix }}.json'
CRD_SCHEMAS='https://raw.githubusercontent.com/datreeio/CRDs-catalog/a156431e79b70bc42c4a280a90abc1d5f1045e69/{{ .Group }}/{{ .ResourceKind }}_{{ .ResourceAPIVersion }}.json'

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

for overlay in "$ROOT"/k8s/overlays/*/; do
  env="$(basename "$overlay")"
  echo "== $env"
  docker run --rm -v "$ROOT/k8s:/k8s:ro" "$KUSTOMIZE" build "/k8s/overlays/$env" |
    docker run --rm -i "$KUBECONFORM" -strict -summary -kubernetes-version "$KUBERNETES_VERSION" \
      -schema-location "$K8S_SCHEMAS" -schema-location "$CRD_SCHEMAS" -
done

# As definições do Argo CD (2.6b): não passam pelo Kustomize (são aplicadas uma vez, no bootstrap), mas são validadas
# do mesmo jeito, contra os schemas dos CRDs do Argo CD
echo "== argocd"
# `---` no começo de cada arquivo: sem ele, o `cat` juntaria dois arquivos num documento YAML só (erro de chave
# repetida, pego na primeira execução)
find "$ROOT/k8s/argocd" -name '*.yaml' -print0 | sort -z | xargs -0 awk 'FNR == 1 { print "---" } { print }' |
  docker run --rm -i "$KUBECONFORM" -strict -summary -kubernetes-version "$KUBERNETES_VERSION" \
    -schema-location "$K8S_SCHEMAS" -schema-location "$CRD_SCHEMAS" -
