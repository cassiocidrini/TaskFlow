# ADR-0018: GitOps com o Argo CD, e o deploy por PR de um GitHub App

- **Status:** Aceito
- **Decisão:** 03/12/2026 (Módulo 02, etapa 2.6b) · **Registro:** 03/12/2026
- **Relacionados:** [ADR-0017](0017-kustomize-para-os-manifestos.md) (os manifestos que o Argo CD renderiza) ·
  [ADR-0015](0015-gateway-api-com-envoy-gateway.md) (a plataforma que passou a ser gerenciada) ·
  [Módulo 02](../modules/02-kubernetes.md) · [`k8s/argocd/`](../../k8s/argocd/taskflow.yaml)

## Contexto

Até a 2.6a, o cluster recebia mudanças por `kubectl apply -k`, rodado por uma pessoa. Quatro problemas medidos ao
longo do módulo vinham daí:

- **O cluster só mudava quando alguém lembrava de aplicar**, e o drift (um `kubectl scale` à mão) ficava até alguém
  rodar `kubectl diff` (2.1).
- **A ordem era manual:** banco → migração → API e Kafka → tópicos → workers, com `kubectl wait` (2.2, 2.4), e o Job de
  migração precisava de um nome novo a cada versão (o template de um Job é imutável).
- **O que saía dos arquivos ficava no cluster:** os ConfigMaps de hashes antigos (2.6a).
- **O digest era trocado à mão** a cada imagem publicada, e a plataforma (Envoy Gateway, CRDs, metrics-server) era
  instalada por comandos fora do repositório (2.5).

## Decisão

**O cluster segue o Git, pelo Argo CD:** uma `Application` (`taskflow`) renderiza `k8s/overlays/local` da `main` e
aplica a diferença, com `prune` (o que sai do Git sai do cluster) e `selfHeal` (o que muda no cluster volta ao Git).

| Problema | Recurso |
|---|---|
| Aplicar à mão; drift parado | Reconciliação contínua: o merge na `main` chega ao cluster sozinho; `selfHeal` desfez um `kubectl scale` e recriou uma NetworkPolicy apagada em 4 s |
| Ordem manual; Job com o commit no nome | `sync-wave` (namespace → rede → dependências → hooks → aplicação) e os Jobs de migração e de tópicos como `hook` `BeforeHookCreation` |
| Órfãos | `prune`: o Job `taskflow-migrate-074de6f` saiu do Git e foi apagado do cluster |
| Plataforma fora do repositório | *App of apps*: uma Application raiz (`platform`) que aplica uma Application por componente, com versão fixa |
| Digest à mão | O `publish-image.yml` abre um **PR** trocando o digest no overlay local; mergeado, o Argo CD aplica |

**Dois projetos (`AppProject`), pelo menor privilégio:** `taskflow` só pode o namespace `taskflow` e dois objetos de
cluster (o Namespace e a GatewayClass); `platform` pode CRDs, RBAC de cluster e os namespaces da plataforma. O Argo CD
aplica como administrador do cluster: sem o projeto restrito, um manifesto num PR viraria acesso de administrador.

**O PR de deploy é aberto por um GitHub App**, e não pelo `GITHUB_TOKEN` nem por um token pessoal:

| Opção | Por que sim ou não |
|---|---|
| `GITHUB_TOKEN` | Um PR aberto por ele **não dispara workflows** (proteção contra loop do GitHub): os checks obrigatórios nunca rodariam, e o PR nunca poderia ser mergeado |
| Token pessoal (*fine-grained PAT*) | Funciona, mas é de longa duração e atrelado a uma pessoa: se vazar, vale até expirar, com a identidade dela |
| **GitHub App** (escolhido) | Token gerado a cada execução, válido por **1 hora**, só neste repositório, só com `contents` e `pull-requests`; identidade própria nos commits (`taskflow-deploy-cassio[bot]`) |

E o filtro que impede o loop do próprio CD: o `publish-image.yml` ignora pushes que só mudam `k8s/overlays/**`. Sem
isso, o merge do PR de deploy publicaria uma imagem nova (o build não é bit a bit reproduzível: digest sempre novo),
que abriria outro PR de deploy, para sempre.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| **Flux** | Também CNCF e também GitOps; sem interface web nativa, o que pesa num projeto de estudo (a árvore de recursos e o diff ajudaram a revisar a adoção da plataforma). O Argo CD é o mais encontrado em vagas no Brasil |
| **CD por push** (o CI roda `kubectl apply` no cluster) | O CI precisaria de uma credencial de administrador do cluster, e o drift continuaria invisível entre deploys. No GitOps, quem tem acesso ao cluster é o Argo CD, de dentro dele |
| **Argo CD Image Updater** (observa o registry e escreve no Git) | Mais um componente para manter, e o Git passaria a ser escrito por um processo fora do fluxo de PR revisado |
| **Seguir a tag `main` da imagem** em vez do digest | O cluster mudaria sem nenhum commit, e o Git deixaria de dizer o que está rodando: o oposto do GitOps |

## Consequências

**Positivas**
- O deploy é um merge; o histórico do Git é o histórico de deploy, e o rollback é um `git revert` (o `rollout undo` da
  2.3 avisava que fugia do Git).
- O drift some em segundos, inclusive o de segurança (a NetworkPolicy apagada voltou em 4 s).
- A ordem e a migração ficaram declaradas, testadas (`k8s-sync-order.spec.ts`) e sem passo manual.
- A plataforma está no repositório, com versão fixa, e mudar uma versão é um PR.

**Negativas**
- **O bootstrap é manual:** os dois projetos, as duas Applications raiz e o registro do registry OCI são aplicados uma
  vez com `kubectl apply -f k8s/argocd/`. O próprio Argo CD (a instalação) também não está no Git.
- **Os Secrets continuam fora do Git** (criados por comando): o Argo CD não os conhece. Sealed Secrets ou External
  Secrets seriam uma etapa à parte.
- **O hook de migração roda a cada operação de sincronização** (só quando há diferença), ~3 s sem migração nova.
- **A adoção da plataforma teve um incidente:** o metrics-server tinha um seletor diferente no chart (campo imutável); a
  sincronização falhou no meio, com o Service novo sem pods, derrubando as métricas e o HPA até o Deployment ser
  recriado. Revisar a adoção só por nome não bastou.
- **Mais uma credencial para proteger:** a chave privada do App, num secret do repositório.

## Revisitar quando

- **Houver mais de um cluster** (staging, produção): ApplicationSets para gerar uma Application por cluster, e a
  promoção do digest entre overlays por PR.
- **Os Secrets precisarem estar no fluxo:** External Secrets Operator lendo de um cofre.
- **O volume de PRs de deploy incomodar** (um por merge que muda código; documentação não publica): agrupar, ou deixar o ambiente local seguir a imagem
  mais nova com o Image Updater, mantendo o PR só para produção.

## Evidência

- **Um PR de deploy de cada vez (05/12/2026):** dois PRs de deploy abertos juntos entraram em conflito (o #99 e o
  #101: as mesmas linhas do overlay). Refinamento da mesma decisão, e não uma decisão nova: o job `deploy-pr` passou a
  fechar os PRs de deploy antigos ao abrir um novo, só os do App e só os de commits ancestrais (a API `compare`).
  [Módulo 02](../modules/02-kubernetes.md), problema 43.
- `taskflow` `Synced`/`Healthy` na revisão da `origin/main`; `selfHeal` (escala desfeita, NetworkPolicy recriada em
  4 s); `prune` do Job antigo, no log do controller. [Módulo 02](../modules/02-kubernetes.md), "Resultados", 2.6b.
- O primeiro deploy automático (PR #87, aberto pelo App): do merge ao cluster em ~3 min, quase todo de polling, com
  os hooks antes da API e nenhuma publicação nova depois do merge (sem loop). [Módulo 02](../modules/02-kubernetes.md), "O deploy vira um PR".
- A plataforma adotada sem duplicar nada (o `envoy-gateway` com os mesmos nomes, pelo `releaseName: eg`), com a sonda
  na entrada em `200` durante a sincronização.
- `k8s-sync-order.spec.ts` e `set-image-digest.spec.ts`, com mutações (a API antes da migração, o Job sem
  `BeforeHookCreation`, a troca de digest por prefixo).
