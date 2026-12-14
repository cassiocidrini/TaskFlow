# Módulo 02 — Orquestração com Kubernetes

> **Projeto:** TaskFlow · **Trilha:** Do Pleno ao Excelente · **Última revisão:** 05/12/2026
>
> **Status:** ✅ concluído (2.1 a 2.6b). O fim do caminho medido: um merge de código vira imagem publicada, PR de
> deploy aberto por um GitHub App, merge, e o Argo CD aplicando (migração antes da API) em **~3 min**, sem nenhum
> `kubectl apply` digitado (o primeiro deploy automático, PR #87).
>
> **Onde vive no código:** [`k8s/kind-config.yaml`](../../k8s/kind-config.yaml) (o cluster) ·
> [`k8s/base/`](../../k8s/base/api.yaml) (API e Service) · [`postgres.yaml`](../../k8s/base/postgres.yaml) ·
> [`config/*.env`](../../k8s/base/config/api.env) (os ConfigMaps, gerados pelo Kustomize desde a 2.6a) · [`migrate-job.yaml`](../../k8s/base/migrate-job.yaml) ·
> [`kafka.yaml`](../../k8s/base/kafka.yaml) · [`kafka-topics-job.yaml`](../../k8s/base/kafka-topics-job.yaml) ·
> [`workers.yaml`](../../k8s/base/workers.yaml) (relay e consumers) · [`gateway.yaml`](../../k8s/base/gateway.yaml) ·
> [`autoscaling.yaml`](../../k8s/base/autoscaling.yaml) (HPA e PDB) ·
> [`network-policies.yaml`](../../k8s/base/network-policies.yaml) ·
> [`k8s/load/`](../../k8s/load/k6-rollout.yaml) (as cargas: rollout direto e pela borda, e a rampa do HPA) ·
> [`k8s/base/kustomization.yaml`](../../k8s/base/kustomization.yaml) e [`k8s/overlays/`](../../k8s/overlays/local/kustomization.yaml)
> (2.6a) · [`validate-manifests.sh`](../../scripts/k8s/validate-manifests.sh) ·
> [`k8s-api-manifest.spec.ts`](../../test/unit/k8s-api-manifest.spec.ts) ·
> [`k8s-workers-manifest.spec.ts`](../../test/unit/k8s-workers-manifest.spec.ts) · a imagem que o cluster roda vem do workflow
> [`publish-image.yml`](../../.github/workflows/publish-image.yml) ([Módulo 03](03-ci-cd-github-actions.md), E.3)

---

## 🎯 Objetivo

O pipeline termina numa imagem testada, atestada e publicada por digest (Módulo 03). Falta quem a **rode** em
produção, respondendo o que um `docker run` numa máquina não responde:

1. Quantas cópias rodam, e quem sobe outra quando uma cai (ou quando a máquina cai)?
2. Como trocar a versão sem derrubar as requisições em andamento?
3. Para onde mandar o tráfego, e só quando a cópia nova estiver pronta?
4. Como a migração do banco roda uma vez, antes da API nova?

O Kubernetes é um **orquestrador**: declara-se o estado desejado ("2 cópias desta imagem, com estas probes"), e ele
trabalha continuamente para que o real fique igual ao declarado.

**Por que importa:** muito do que o projeto já tem foi feito para isto, e só aqui vira comportamento:

| O que já existe | Onde vira peça no Kubernetes |
|---|---|
| `/health/live` e `/health/ready` ([Módulo 01](01-observabilidade.md)) | *liveness* e *readiness probes* (2.3) |
| Graceful shutdown com drenagem (Módulo 01) | Rolling update sem perder requisição (2.3) |
| Imagem não-root, `USER 1000:1000` numérico (Módulo 03, E.1/E.2) | `runAsNonRoot: true` conferível (2.3) |
| Target `migrate` separado (E.1) | Um **Job** que roda antes da API (2.2) |
| Imagem publicada por digest (E.3) | O manifesto referencia o digest, nunca uma tag (2.1) |
| Configuração só por variável de ambiente (12-Factor) | ConfigMap e Secret (2.2) |

---

## 🗺️ Roteiro do módulo

| Etapa | O que entrega | Status |
|---|---|:-:|
| **2.1** | Cluster local com **kind** (1 control-plane + 2 workers, versão fixada por digest), `kubectl`, e o primeiro Deployment da API, que falha de propósito: o diagnóstico de um `CrashLoopBackOff` e a reconciliação observada | ✅ |
| **2.2** | Postgres no cluster (StatefulSet + volume persistente), ConfigMap e Secret (fora do Git), a **migração como Job**, e a API respondendo por um Service | ✅ |
| **2.3** | A API de verdade: probes, recursos medidos, `securityContext` e Pod Security, **rolling update sob carga sem erro** (medido antes e depois) e rollback | ✅ |
| **2.4** | Kafka (StatefulSet KRaft) e os tópicos como Job; relay e consumers como Deployments da mesma imagem, sem probes (ADR-0014); **o Kafka fora do ar sem perder evento**, partições × réplicas e rollout de consumer com eventos fluindo | ✅ |
| **2.5** | A entrada do cluster pela **Gateway API** (Envoy Gateway, com IP de LoadBalancer dado pelo cloud-provider-kind), escala automática (metrics-server + HPA), PodDisruptionBudget com espalhamento pelos nós, e NetworkPolicy; no caminho, a correção do IP do cliente atrás do proxy (`TRUST_PROXY_HOPS`, Módulo 06) | ✅ |
| **2.6a** | Os manifestos no **Kustomize** (ADR-0017): base + overlays `local` e `prod`, o digest num lugar só por ambiente, ConfigMaps com hash (rollout automático), o bloco comum dos workers como patch, e a validação no CI (kubeconform) | ✅ |
| **2.6b** | GitOps com o **Argo CD** (ADR-0018): o cluster seguindo a `main` (`selfHeal`, `prune`), a ordem por *sync waves* e a migração como *hook*, a plataforma como *app of apps* em projeto próprio, e o PR de deploy aberto por um GitHub App | ✅ |

---

## 🏗️ Arquitetura (estado atual: 2.5)

```text
sua máquina
  ├─ kubectl ──HTTPS──► 127.0.0.1:<porta>  (a API do cluster, publicada pelo kind; credencial em ~/.kube/config)
  ├─ curl -H 'Host: taskflow.local' http://172.19.0.5 ──► o IP do LoadBalancer (a entrada de verdade, 2.5)
  ├─ cloud-provider-kind --gateway-channel disabled --enable-default-ingress=false   (dá IP aos Services LoadBalancer)
  │
  └─ Docker
       ├─ compose: postgres, kafka, jaeger, prometheus, grafana, localstack   (ambiente de dev, sem relação com o cluster)
       └─ rede "kind" (172.19.0.0/16)
            ├─ taskflow-control-plane  ── apiserver · etcd · scheduler · controller-manager · coredns
            │                             (taint control-plane:NoSchedule: não recebe os pods da aplicação)
            ├─ taskflow-worker   ──┐
            └─ taskflow-worker2  ──┴─ kubelet + containerd · kube-proxy · kindnet (rede dos pods, 10.244.0.0/16)

namespace envoy-gateway-system   (Envoy Gateway v1.10.0; CRDs da Gateway API v1.6.3, canal standard)
  envoy-gateway (o controller) ─ lê Gateway/HTTPRoute ─► Deployment envoy-taskflow-taskflow-… (o Envoy)
  Service envoy-taskflow-taskflow-… (LoadBalancer, EXTERNAL-IP 172.19.0.5) ─► Envoy ─► IPs dos pods prontos da API

namespace kube-system: metrics-server v0.9.1 (CPU e memória de cada pod: o `kubectl top` e o HPA)

namespace taskflow   (Pod Security: enforce baseline · warn/audit restricted)
  GatewayClass envoy · Gateway taskflow (HTTP :80, só taskflow.local) · HTTPRoute taskflow-api (/ → Service da API)
  NetworkPolicy: entrada negada por padrão; API ← Envoy e cargas; Postgres ← API, migração, workers; Kafka ← workers, Job
  HPA taskflow-api (2 a 5 réplicas, CPU 70% do request) · PDB taskflow-api (maxUnavailable 1)
  ConfigMap taskflow-api (NODE_ENV, LOG_LEVEL, OTEL_SDK_DISABLED, SHUTDOWN_DRAIN_MS=5000, SHUTDOWN_TIMEOUT_MS=20000,
                         TRUST_PROXY_HOPS=1)  ← Git
  Secret taskflow-db (password) · Secret taskflow-api (jwt-secret)       ← kubectl create, NUNCA no Git
       │
       ├─► Service postgres (headless) ─► StatefulSet postgres ─► postgres-0 ─► PVC data-postgres-0 (1 GiB) ─► PV (local-path)
       │                                    readiness: pg_isready
       ├─► Job taskflow-migrate-074de6f ─► prisma migrate deploy (20 migrações) ─► Complete     (1º, com kubectl wait)
       └─► Service taskflow-api (ClusterIP :80) ─► EndpointSlice (IPs dos pods prontos)
                                                  └─► Deployment taskflow-api ─► ReplicaSet ─► 2 a 5 pods (HPA), espalhados pelos nós
                                                        imagem ghcr.io/cassiocidrini/taskflow@sha256:1343e88c… (074de6f)
                                                        DATABASE_URL = postgresql://taskflow:$(POSTGRES_PASSWORD)@postgres:5432/taskflow
                                                        startup/liveness: /health/live · readiness: /health/ready
                                                        rolling update maxSurge 1 / maxUnavailable 0 · grace 30 s
                                                        uid 1000, disco somente leitura, sem capabilities, seccomp
                                                        requests 100m / 192Mi · limit 384Mi (sem limit de CPU)
                                                        sem nenhuma variável KAFKA_*: grava o evento na outbox, na mesma transação

  ConfigMap taskflow-workers (NODE_ENV, LOG_LEVEL, OTEL_SDK_DISABLED, KAFKA_BROKERS=kafka:9092, SHUTDOWN_TIMEOUT_MS)  ← Git
       ├─► Service kafka (headless) ─► StatefulSet kafka ─► kafka-0 (KRaft: broker + controller) ─► PVC data-kafka-0 (2 GiB)
       │      anuncia kafka-0.kafka.taskflow.svc.cluster.local:9092 · readiness tcpSocket · uid 1000, disco somente leitura
       ├─► Job kafka-topics ─► task-events.v1 (3 partições, 7 dias) · notifications-dlt.v1 · reports-dlt.v1 · smoke
       └─► 3 Deployments, a MESMA imagem da API, outro command, sem probes (ADR-0014), requests 100m / 128Mi · limit 256Mi
             taskflow-relay (2)          node dist/relay                   outbox ──► Kafka (advisory lock por lote)
             taskflow-notifications (2)  node dist/notifications-consumer  group notifications: partições 2 + 1
             taskflow-reports (1)        node dist/reports-consumer        group reports: as 3 partições

  Job k6-rollout (k8s/load, só para medir) ─► GET http://taskflow-api/health/live, ~195 req/s, durante o rollout
```

---

## 🧠 Conceitos

### Declarativo e reconciliação: a ideia central

Num modelo **imperativo**, você dá ordens: "suba um container", "suba outro". Se um cair, ninguém sabe que eram
dois. No **declarativo**, você grava o **estado desejado** ("2 réplicas desta imagem") na API, e componentes
independentes (os *controllers*) ficam num laço: **observar** o estado real, **comparar** com o desejado e **agir**
para aproximar os dois. Esse laço é a **reconciliação**, e tudo no Kubernetes funciona assim.

Os eventos da criação do nosso Deployment mostram a corrente, sem ninguém dar ordem a ninguém:

```text
deployment/taskflow-api   ScalingReplicaSet   o controller de Deployment criou um ReplicaSet com 2 réplicas
replicaset/…-7c6999f7c    SuccessfulCreate×2  o controller de ReplicaSet criou 2 pods (ainda sem nó)
pod/…                     Scheduled           o scheduler escolheu um worker para cada um
pod/…                     Pulling → Pulled    o kubelet do nó baixou a imagem (10,8 s, 131 MB) e a rodou
```

### Os componentes

| Peça | Onde | O que faz |
|---|---|---|
| `kube-apiserver` | control-plane | A **única** porta de entrada: todo `kubectl`, todo controller e todo kubelet falam com ela |
| `etcd` | control-plane | O banco chave-valor com **todo** o estado do cluster (o desejado e o observado) |
| `kube-scheduler` | control-plane | Decide **em qual nó** cada pod novo roda |
| `kube-controller-manager` | control-plane | Os laços de reconciliação (Deployment, ReplicaSet, nós, Jobs…) |
| `kubelet` + `containerd` | cada nó | Roda os containers dos pods daquele nó e informa o estado à API |
| `kube-proxy` | cada nó (DaemonSet) | Regras de rede que fazem um *Service* chegar aos pods (2.2) |
| `coredns` | qualquer nó | DNS interno: o nome de um Service vira IP (2.2) |
| `kindnet` | cada nó (DaemonSet) | A rede entre os pods (o CNI do kind) |

**DaemonSet** é o "uma cópia em cada nó": o `kube-proxy` e o `kindnet` aparecem exatamente uma vez por máquina.

### Pod, ReplicaSet, Deployment: por que três camadas

| Objeto | Responsabilidade | Por que não basta |
|---|---|---|
| **Pod** | Um ou mais containers que nascem e morrem juntos, com um IP | Se morre ou o nó cai, **ninguém o recria** |
| **ReplicaSet** | Manter **N** pods iguais vivos (recria os que somem) | Não sabe trocar de versão: um template novo exigiria apagar e recriar tudo de uma vez |
| **Deployment** | Gerenciar **versões**: cria um ReplicaSet novo por template e transfere as réplicas aos poucos (2.3) | — (é o que se usa para aplicações sem estado) |

O nome do pod conta a hierarquia: `taskflow-api-7c6999f7c-b749p` = Deployment + hash do template (o ReplicaSet) +
sufixo do pod. Trocar a imagem gera um hash novo, ou seja, um ReplicaSet novo.

**Labels e selectors:** o Deployment reconhece os pods que são dele **pelos labels**, não pelo nome. O
`selector.matchLabels` precisa bater com os labels do `template`, senão a API recusa o manifesto.

### Container reinicia × pod é substituído

| | O container reinicia | O pod é substituído |
|---|---|---|
| Quando | O processo saiu (o kubelet aplica a `restartPolicy`) | O pod foi apagado, ou o nó caiu |
| Nome e IP | Os mesmos | **Novos** (`10.244.2.2` → `10.244.2.3` no experimento) |
| `RESTARTS` | Sobe | Recomeça do 0 |

**O IP de um pod não é estável.** Ninguém chama um pod pelo IP: é para isso que existe o *Service* (2.2).

### `CrashLoopBackOff`

Não é um erro, é um **estado de espera**: o container sai, o kubelet reinicia, sai de novo, e o kubelet passa a
esperar cada vez mais entre as tentativas (10 s, 20 s, 40 s… até 5 min). O *backoff* existe para não martelar um
processo que está quebrado (nem o banco, nem a API externa que ele chama no boot).

### O scheduler e os nós

- **Taint e toleration:** o control-plane tem o *taint* `node-role.kubernetes.io/control-plane:NoSchedule`, uma
  "repelência": só pods que declaram **tolerá-lo** vão para lá. É por isso que os pods do TaskFlow caem nos workers.
- **Ele decide uma vez, na criação, e não rebalanceia.** Os dois `coredns` ficaram no control-plane: toleram o taint
  e nasceram (aos 2m12s) antes de os workers entrarem (aos 2m09s de idade). Continuam lá até serem recriados.
- **Pontuação, não rodízio:** com 3 réplicas, o 3º pod foi para o worker que já tinha um. Ao reduzir para 2, o
  ReplicaSet tirou justamente um dos dois desse worker: ele prefere manter as réplicas espalhadas.

### Duas redes

| Faixa | O que é |
|---|---|
| `172.19.0.x` | IPs dos **nós** (a rede Docker `kind`). `etcd`, `apiserver`, `kube-proxy` e `kindnet` usam a rede do próprio nó (`hostNetwork`) |
| `10.244.x.x` | A **rede dos pods**: cada pod comum ganha um IP dela |

### `apply`, drift e a fonte da verdade

- `kubectl apply -f` envia o estado desejado e é **idempotente**: cria o que não existe, atualiza só o que mudou.
- Ele guarda o último manifesto aplicado no próprio objeto (`kubectl.kubernetes.io/last-applied-configuration`) para
  calcular a diferença entre **o último aplicado, o que está no cluster e o arquivo**.
- `kubectl scale` (imperativo) muda o cluster por fora: o `kubectl diff` mostrou `replicas: 3` no cluster contra `2`
  no arquivo. Isso é **drift**, e o próximo `apply` desfaz a mudança de quem escalou "na mão". **O arquivo no Git é a
  fonte da verdade**: a ideia que leva ao GitOps (2.6).
- O objeto no cluster tem mais campos que o arquivo: a API **preenche os padrões** (`progressDeadlineSeconds: 600`,
  `revisionHistoryLimit: 10`), e cada mudança no `spec` incrementa a `generation`.

### Por que kind

| Opção | Por que sim ou não |
|---|---|
| **kind** (*Kubernetes IN Docker*) | ✅ A escolha. Cada nó é um container rodando o Kubernetes **oficial**; é o que o próprio projeto usa para se testar; cluster de **vários nós**; configuração num arquivo versionado; sobe em ~1 min |
| minikube | Um nó por padrão, e addons que escondem o que o Kubernetes faz |
| k3d (k3s) | Leve e ótimo, mas é uma distribuição própria, com diferenças |

O `kind` só cria e apaga o cluster. Todo o resto passa pelo `kubectl`, como seria no EKS ou no GKE: o que se aprende
aqui vale lá.

### Estado no Kubernetes: StatefulSet e volumes (2.2)

| | Deployment | **StatefulSet** |
|---|---|---|
| Nome dos pods | Aleatório (`taskflow-api-6b456c7c95-2qfbh`) | **Estável** (`postgres-0`, sempre) |
| Disco | Nenhum por réplica (os pods são intercambiáveis) | **Um PVC por réplica**, que sobrevive ao pod |
| Ordem | Todos de uma vez | Uma réplica por vez, em ordem |
| Para | Processos sem estado (a API) | Bancos, brokers (o Kafka, na 2.4) |

**O disco tem três peças:**

| Peça | O que é | No experimento |
|---|---|---|
| **StorageClass** | O "fornecedor" de discos e as regras dele | `standard` (o `local-path` do kind): uma pasta no nó |
| **PersistentVolumeClaim** (PVC) | O **pedido**: "1 GiB, leitura e escrita por um nó" (`RWO`) | `data-postgres-0`, criado pelo `volumeClaimTemplates` |
| **PersistentVolume** (PV) | O **disco de fato**, que atende o pedido | Criado pelo StorageClass; `Bound` ao PVC |

- **`WaitForFirstConsumer`:** o disco só é criado quando o pod é agendado (o PV nasceu 2 s depois do PVC), e por isso
  nasce **no nó do pod**. Um disco local não pode ser montado de outra máquina.
- **A prova:** o pod `postgres-0` apagado voltou com o mesmo nome, montou o mesmo PVC (10 min de idade contra 8 s do
  pod), subiu em 8 s sem *initdb* (a primeira subida levou 16 s), e o cadastro continuava lá.
- **`RECLAIM POLICY: Delete`:** apagar o **pod** é seguro, apagar o **StatefulSet** também (por padrão ele não apaga os
  PVCs), mas apagar o **PVC** apaga o disco. Em produção, volume de banco usa `Retain`, e **backup não é opcional**:
  volume persistente protege da queda de um pod, não de um comando errado.
- **Banco em produção costuma ficar fora do cluster** (RDS, Cloud SQL): backup, failover e upgrade gerenciados. Aqui
  está dentro para o cluster local ser completo e para exercitar estado no Kubernetes.

### Service: um endereço estável (2.2)

O IP de um pod muda a cada recriação (visto na 2.1). Um **Service** dá um nome e um endereço estáveis, e o DNS
interno (CoreDNS) resolve o nome dentro do cluster:

| Tipo | Como funciona | No TaskFlow |
|---|---|---|
| **ClusterIP** | Um IP virtual que o `kube-proxy` de cada nó distribui entre os pods do `selector` | `taskflow-api` (porta 80 → `http` do container) |
| **Headless** (`clusterIP: None`) | Sem IP virtual: o DNS devolve direto o IP do pod (e `postgres-0.postgres` aponta para aquele pod) | `postgres`, o Service que o StatefulSet exige |

**Quem está por trás do Service:** um controller mantém o **EndpointSlice**, a lista de IPs dos pods que têm o label
do `selector` **e estão prontos**. Um pod que deixa de estar pronto sai da lista e para de receber tráfego: é isso que
a readiness probe controla (2.3). `targetPort: http` usa o **nome** da porta do container: mudar o número lá não
exige mudar aqui.

### ConfigMap × Secret (2.2)

| | ConfigMap | Secret |
|---|---|---|
| Para quê | Configuração comum (`NODE_ENV`, `LOG_LEVEL`) | Senha do banco, `JWT_SECRET` |
| Vai para o Git? | ✅ Como qualquer manifesto | ❌ **Nunca.** Criado por `kubectl create secret`, com valores aleatórios gerados na hora |
| Como chega ao container | `envFrom` (todas as chaves viram variáveis) | `valueFrom.secretKeyRef` (uma chave por variável) |

**Um Secret não é cifrado, é base64.** O `kubectl get secret … -o jsonpath='{.data.password}' | base64 -d` mostrou a
senha em claro, sem chave nenhuma. Quem pode **ler** Secrets no namespace lê a senha, e um YAML de Secret no Git é uma
senha no Git. Em produção: RBAC restringindo a leitura de Secrets, o etcd configurado para cifrá-los no disco, e o
valor vindo de um cofre (**External Secrets Operator** + AWS Secrets Manager/Vault) ou cifrado no Git (**Sealed
Secrets**, **SOPS**). O Git guarda **qual** segredo a API espera (nome e chaves); o valor fica fora. É a exceção
consciente à regra do "Git é a fonte da verdade".

**A senha existe num lugar só:** o Kubernetes expande `$(POSTGRES_PASSWORD)` dentro do `value` de outra variável,
desde que ela venha **antes** na lista. A `DATABASE_URL` é montada no manifesto, e a senha é gerada em hex (sem `@`,
`/` ou `:`, que quebrariam a URL).

### A migração como Job (2.2)

Um **Job** roda um processo **até terminar com sucesso**; um Deployment o mantém vivo para sempre. A migração roda
**uma vez**, antes da API, e não no boot de cada réplica (corrida entre réplicas e permissão de DDL na API): o desenho
do target `migrate` da imagem ([Módulo 03](03-ci-cd-github-actions.md), E.1) virando realidade.

| Decisão | Por quê |
|---|---|
| **Nome com o commit** (`taskflow-migrate-<commit>`, hoje `074de6f`) | O template de um Job é **imutável**: não se "atualiza" um Job que já rodou. Cada versão é um Job novo, e o histórico diz qual migração rodou com qual versão |
| `backoffLimit: 3` | Cobre o banco ainda subindo. Uma migração com erro falha as 4 vezes, o Job fica `Failed`, e o `kubectl wait` do deploy estoura: a API nova não sobe sobre um schema pela metade |
| `restartPolicy: Never` | Cada tentativa é um pod novo, e o log das que falharam continua lá |
| Sem `ttlSecondsAfterFinished` | O pod `Completed` (`0/1`: não há nada rodando para estar pronto) fica para o log ser lido |
| A ordem, à mão (`kubectl wait --for=condition=complete`) | Ver na mão o que precisa acontecer em sequência. Automatizar a ordem é a 2.6 |

### Troca de versão: o primeiro rolling update (2.2)

Mudar o template do pod (a API ganhou `envFrom` e `env`) criou um **ReplicaSet novo** (`6b456c7c95`) e esvaziou o
antigo (`7c6999f7c`, que ficou com `0`, guardado: é para ele que um rollback volta). `kubectl rollout status` acompanha
a troca até o fim, e é o comando que um pipeline usa para saber se o deploy deu certo. Sem probes (2.3), "pronto"
ainda é "processo rodando".

### Por que um rollout derruba requisições (2.3)

A linha de base da 2.3, medida com um k6 **dentro do cluster** durante um `kubectl rollout restart`, deu 32 falhas
em 16.655 requisições e ~4 s com o Service sem nenhum pod respondendo. Mesmo assim, o rollout terminou em
`successfully rolled out`. Os eventos explicam a sequência:

1. O pod novo é marcado **Ready no segundo em que o container inicia**, porque sem *readiness probe* "pronto" significa
   "processo rodando". O Nest ainda estava no boot, sem ouvir a porta 3000.
2. O Deployment usa esse "pronto" para decidir quando pode derrubar um pod velho. Com os novos "prontos" na hora,
   ele apagou os dois velhos em ~1,5 s. O padrão `maxUnavailable: 25%` (0 com 2 réplicas) não protegeu nada, porque
   ele conta pods *prontos*, e o "pronto" era falso.
3. O pod velho também fechou a porta na hora (`SHUTDOWN_DRAIN_MS` no padrão 0), enquanto o kube-proxy ainda mandava
   conexões para ele.

Resultado: `connection refused` no pod novo, que ainda não ouvia a porta; `request timeout` nas conexões presas ao
velho. **O Kubernetes só sabe o que o manifesto conta para ele.** São dois lados do problema, e cada um tem a sua
peça:

| Lado | O que dá errado | A peça que resolve |
|---|---|---|
| Pod **novo** | Recebe tráfego antes de responder | **readinessProbe**: só entra no Service quando `/health/ready` responde 200 |
| Pod **velho** | Fecha enquanto ainda recebe tráfego | **Drenagem**: continua atendendo por 5 s depois do SIGTERM, com readiness 503 e `Connection: close` ([Módulo 01](01-observabilidade.md)) |
| O Deployment | Derruba capacidade antes de ter substituto | `maxSurge: 1` + `maxUnavailable: 0`: sobe 1 novo, espera ele ficar pronto, e só então derruba 1 velho |

**Por que a drenagem é necessária, se a readiness existe:** quando um pod é apagado, o kubelet manda o SIGTERM e o
controller de EndpointSlice tira o pod do Service **ao mesmo tempo**, e cada kube-proxy aplica a remoção nas regras do
seu nó um instante depois. A readiness não ajuda aqui: o pod já está saindo. A medição isolou cada peça: com
readiness e **sem** drenagem, foram 11 falhas, em duas rajadas, uma por pod velho; com as duas, 0. A janela existe
até no kind (3 nós na mesma máquina). Num cluster grande, ou com um balanceador de nuvem na frente, ela é maior.

**Drenagem na app × `preStop`:** quem não tem drenagem no código usa `lifecycle.preStop: sleep: { seconds: 5 }` (nativo
desde o 1.30), e o kubelet espera antes de mandar o SIGTERM. Aqui ela já existia na aplicação (Módulo 01), com o bônus
do readiness 503 e do `Connection: close` para quem mantém conexão aberta. Usar as duas somaria as esperas.

### Três probes, três perguntas (2.3)

| Probe | Pergunta | Se falhar | Rota e ritmo |
|---|---|---|---|
| **startup** | "Já terminou de subir?" | Enquanto não passa, as outras não rodam; esgotou, reinicia | `/health/live`, a cada 2 s, até 30 vezes (60 s) |
| **liveness** | "O processo travou?" | O kubelet **reinicia** o container | `/health/live`, a cada 10 s, 3 falhas |
| **readiness** | "Posso receber tráfego?" | Sai do Service (EndpointSlice), **sem** reiniciar | `/health/ready`, a cada 5 s, 2 falhas |

- **Liveness nunca consulta dependência.** Com a liveness no `/health/ready`, um Postgres fora do ar faria o
  kubelet reiniciar **todas** as réplicas juntas (*restart storm*): reiniciar a API não conserta o banco, e o boot
  simultâneo ainda pesaria nele na volta. O `k8s-api-manifest.spec.ts` trava essa regra.
- **A startup existe para a liveness poder ser rápida.** Sem ela, a liveness teria que tolerar o pior boot (disco
  frio, imagem grande) e demoraria para detectar um travamento real.
- **A readiness consulta o banco, e isso é uma escolha com custo:** banco fora significa todas as réplicas fora do
  Service, e o cliente recebe `connection refused` em vez de um 503 com mensagem. Para uma API que sem banco não
  responde nada útil, é aceitável. Uma API com cache ou rotas sem banco deixaria o banco fora da readiness.

### Recursos: medir antes de declarar (2.3)

> A decisão, com as alternativas recusadas e quando revisitá-la: [ADR-0013](../adr/0013-recursos-medidos-sem-limit-de-cpu.md).

O **request** é o que o scheduler **reserva** no nó: decide onde o pod cabe e garante a parte dele quando há disputa.
O **limit** é o teto. Os números vieram do cgroup do container (`memory.current`, `memory.peak`, `cpu.stat`), lido
com `kubectl exec` antes e depois de 90 s de carga:

| Medida (por pod) | Valor | Decisão |
|---|---|---|
| Memória, pico do boot | 183 MiB | `requests.memory: 192Mi` (reservar menos deixaria o nó superlotar no boot) |
| Memória, sob carga | ~110 MiB | `limits.memory: 384Mi` (2× o pico: rotas com bcrypt e banco custam mais que o `/health/live` medido) |
| CPU, ~97 req/s | ~0,04 núcleo | `requests.cpu: 100m`, **sem** `limits.cpu` |

- **Memória tem limit, CPU não.** Memória não é comprimível: sem limit, um vazamento esgota o nó e o kernel mata
  processos dos vizinhos. Com limit, quem morre é o próprio pod (`OOMKilled` no `describe`), e o kubelet o
  reinicia. CPU é comprimível: falta de CPU vira lentidão, não morte. O limit de CPU aplica *throttling* por janela de
  100 ms mesmo com o nó ocioso, o que aparece como latência de cauda (p99) sem causa visível. O request já garante a
  parte justa de cada pod.
- **O Node lê o limit.** O Node 20+ dimensiona o heap pelo limit de memória do cgroup, não pela memória do nó.
- **No kind, os requests não protegem nada.** Cada nó diz ter 16 CPUs e 32 GiB (`allocatable`), mas os três são
  containers na **mesma** máquina: o cluster acha que tem 3× o hardware real. Num cluster de verdade, são a base da
  decisão do scheduler e do HPA (2.5).
- **Postgres:** 26 MiB medidos com o banco vazio, mas ele cresce até o `shared_buffers` (128 MB) mais o `work_mem` de
  cada consulta. `request` 256Mi e `limit` 512Mi, com folga larga, porque um OOMKill no banco derruba todas as conexões
  de uma vez.

### `securityContext` e Pod Security Admission (2.3)

| Campo | O que impede |
|---|---|
| `runAsNonRoot: true` + `runAsUser: 1000` | O kubelet recusa iniciar o container como root. O `USER 1000:1000` numérico da imagem (Módulo 03, E.1) foi feito para isto: com `USER node`, o kubelet não teria como conferir |
| `readOnlyRootFilesystem: true` | Quem invadir não grava binário nem altera o código. A API e o Prisma CLI (o Job de migração) rodaram sem gravar em disco; se precisassem, um `emptyDir` só no diretório necessário |
| `allowPrivilegeEscalation: false` | Um processo filho não ganha mais privilégio que o pai (setuid, sudo) |
| `capabilities: drop: ['ALL']` | Nenhuma capability do Linux; a porta 3000 não é privilegiada |
| `seccompProfile: RuntimeDefault` | Bloqueia syscalls que um servidor Node nunca usa |
| `automountServiceAccountToken: false` | A API não fala com a API do Kubernetes; uma invasão não ganha uma credencial do cluster |

O **Pod Security Admission** é o API server avaliando cada pod contra os perfis padrão **antes** de ele existir, por
labels no namespace. Aqui: `enforce: baseline` (recusa o que é claramente perigoso: `privileged`, `hostNetwork`,
`hostPath`) e `warn`/`audit: restricted` (o perfil mais rígido, só avisando). No `apply`, o aviso veio **só** para o
Postgres, listando as 4 regras que ele não cumpre; a API, o Job e o k6 passaram calados. Subir para `enforce:
restricted` é uma linha, depois de endurecer o Postgres.

### Rollback: o deploy quebrado não derruba nada (2.3)

Um `JWT_SECRET` curto demais (`kubectl set env`) simulou uma versão ruim. O schema recusa o boot e o pod novo entra em
`CrashLoopBackOff`, com a espera entre tentativas dobrando (10 s, 20 s, 40 s, 80 s). Com `maxUnavailable: 0`, os dois
pods velhos **nunca saíram**, e o k6 registrou 0 falhas em 17.650 requisições. Aos 120 s (`progressDeadlineSeconds`),
o `rollout status` saiu com `exceeded its progress deadline`: é o erro que faz um pipeline de CD falhar e avisar
alguém. O deploy ruim custa tempo, não disponibilidade.

`kubectl rollout undo` volta à revision anterior **reativando o ReplicaSet antigo**, sem reconstruir nada: os pods
velhos continuaram os mesmos, com a mesma idade, e só o pod quebrado foi removido. Mas o `undo` é imperativo: o
próprio kubectl avisa que a anotação `last-applied-configuration` não acompanha. Num fluxo GitOps (2.6), o rollback é
um `git revert`, e o cluster segue o Git.


---

### Kafka no Kubernetes: o endereço anunciado (2.4)

Um cliente Kafka usa o endereço da configuração (`KAFKA_BROKERS=kafka:9092`) **só no primeiro contato**, o
*bootstrap*. O broker responde com os metadados do cluster, incluindo o endereço que **ele anuncia**
(`advertised.listeners`), e daí em diante o cliente conecta nesse endereço. Se o anunciado não for alcançável de onde
o cliente está, o primeiro contato funciona e todo o resto falha. É o "erro clássico de Kafka em Docker", que no
compose foi resolvido com dois listeners.

No Kubernetes, o StatefulSet dá a resposta: cada pod tem um DNS estável pelo Service headless,
`kafka-0.kafka.taskflow.svc.cluster.local`. O nome do pod entra na variável pela *downward API* (`fieldRef:
metadata.name`), e o broker anuncia `$(POD_NAME).kafka.taskflow.svc.cluster.local:9092`. Duas armadilhas evitadas:

| Decisão | O que daria errado |
|---|---|
| Controller em `1@localhost:9093`, e não no DNS do pod | O registro DNS de um pod headless só existe depois de ele ficar **pronto**, e o broker não fica pronto sem achar o controller: um impasse no boot |
| Readiness por `tcpSocket`, e não o `kafka-broker-api-versions.sh` do compose | O script sobe uma **JVM dentro do container** a cada 5 s, e ela conta no limit de memória do broker. O mesmo cuidado vale para diagnóstico: `env KAFKA_HEAP_OPTS=-Xmx64m` antes do `kafka-consumer-groups.sh` |
| `CLUSTER_ID` fixo no manifesto | O id é gravado no volume na formatação; um id novo a cada pod faria o broker recusar o próprio disco |
| `emptyDir` em `/opt/kafka/config`, `/opt/kafka/logs` e `/tmp` | O entrypoint da imagem **gera** o `server.properties` a partir das variáveis; com o disco da imagem somente leitura, só esses três diretórios precisam ser graváveis. O broker passou calado pelo Pod Security `restricted` |

Kafka de verdade em Kubernetes costuma vir de um **operador** (Strimzi): recursos próprios (`Kafka`, `KafkaTopic`,
via CRD) e um controller que cuida de réplicas, upgrade sem parada, certificados e tópicos, o mesmo padrão de
reconciliação do Deployment, aplicado a um sistema com estado. Aqui o StatefulSet foi escrito à mão para ver o que
o operador automatiza.

### Os workers: uma imagem, três processos (2.4)

O relay e os dois consumers rodam a **mesma imagem da API**, trocando só o `command` (`node dist/relay`,
`node dist/notifications-consumer`, `node dist/reports-consumer`): o desenho da imagem única do
[Módulo 03](03-ci-cd-github-actions.md) (E.1). Um Deployment por processo, porque cada um escala e é atualizado
sozinho. O ConfigMap `taskflow-workers` tem só o que os schemas deles pedem: **sem `JWT_SECRET`**, que só a API usa
(menor privilégio).

- **Duas réplicas do relay não duplicam publicação.** Cada lote roda sob um advisory lock de transação no Postgres
  (`pg_try_advisory_xact_lock`): uma réplica publica, a outra encontra o lock ocupado e tenta no próximo ciclo. É uma
  reserva quente, sem eleição de líder.
- **Partição é a unidade de paralelismo.** Dentro de um grupo, cada partição é de **um** consumer só (é assim que a
  ordem por tarefa se mantém). Com 3 partições e 4 réplicas do `notifications`, o broker deu 1 + 1 + 1 + **0**: a
  quarta ficou ociosa, gastando memória. Escalar consumer além das partições não aumenta vazão; aumentar partições
  muda a distribuição das chaves (Módulo 13, ADR-0003).
- **Sem probes** ([ADR-0014](../adr/0014-workers-sem-probes.md)): um worker não está atrás de Service (readiness não
  tem o que decidir); o processo que morre já é reiniciado; o consumer travado sai do grupo quando a sessão do Kafka
  expira; e o travamento que importa (lote preso) aparece no **resultado** (backlog da outbox, lag do consumer), não
  numa rota que prova só que o event loop responde. O custo: `1/1 Running` diz apenas que o processo está de pé.

### A promessa da outbox, com o broker fora do ar (2.4)

A API não fala com o Kafka: grava o evento na tabela `outbox`, **na mesma transação** da tarefa
([ADR-0002](../adr/0002-transactional-outbox-com-relay-por-polling.md)). Com o Kafka fora (`scale --replicas=0`):

1. A API respondeu **20 × 201**. A escrita não depende do broker.
2. A outbox acumulou **20 pendentes** (`published_at IS NULL`), e o `total` do projeto continuou em 1: o `reports`
   ainda não tinha visto nada (consistência eventual).
3. Os clientes não deram "conexão recusada", e sim **`Failed to resolve 'kafka:9092'`**: um Service headless sem pod
   pronto não tem registro DNS. O consumer perdeu a sessão do grupo (`session timed out after 30021 ms`).
4. O Kafka voltou **no mesmo PVC** (tópicos e offsets intactos), o relay registrou `Publicação restabelecida`, e a
   outbox esvaziou. Os consumers levaram alguns segundos a mais: tentam de novo a cada ~5 s e precisam entrar no grupo
   de novo.
5. **21 tarefas, 21 efeitos** em cada consumer: nenhuma perda, nenhuma duplicação.

### Entrega *at-least-once*, efeito *exactly-once* (2.4)

Um `rollout restart` dos dois consumers caiu no meio de uma rajada de 30 tarefas (pods velhos encerrados às 03:43:40;
eventos gravados de 03:43:33 a 03:43:42). No SIGTERM, o consumer termina a mensagem em andamento, commita e avisa o
grupo que está saindo (*LeaveGroup*), e o rebalance é imediato. Uma mensagem processada e ainda não commitada seria
**reentregue** a quem assumisse a partição: a entrega do Kafka é *at-least-once*. O que impede o efeito duplicado é a
idempotência do consumer (`processed_events` no `notifications`, versão do agregado no `reports`, ADR-0005). A prova
é contar: **81 eventos `TaskCreated`, 81 efeitos em cada consumer**.

### A entrada: Gateway API, Envoy e um IP de LoadBalancer (2.5)

O `Ingress` está congelado e o controller mais usado dele (ingress-nginx) foi aposentado; a sucessora oficial é a
**Gateway API**, que separa **papéis** em objetos ([ADR-0015](../adr/0015-gateway-api-com-envoy-gateway.md)):

| Objeto | Papel | Aqui |
|---|---|---|
| `GatewayClass` | Qual implementação atende (plataforma) | `envoy`: o controller do Envoy Gateway |
| `Gateway` | A porta de entrada: porta, protocolo, hosts aceitos, quem pode pendurar rotas (plataforma) | `taskflow`: HTTP :80, só `taskflow.local`, rotas só do mesmo namespace |
| `HTTPRoute` | Para onde vai cada requisição (aplicação) | `taskflow-api`: `/` → Service da API |

Para cada Gateway, o Envoy Gateway cria um Deployment do **Envoy** e um Service **`type: LoadBalancer`** no namespace
dele. Numa nuvem, o *cloud controller manager* criaria um balanceador e gravaria o IP no Service; no kind, quem faz isso
é o **cloud-provider-kind**, um processo na sua máquina. É o terceiro tipo de Service do módulo, depois do ClusterIP e
do headless. O Envoy não passa pelo IP virtual do Service da API: recebe a lista de pods **prontos** do controller e
balanceia direto entre eles, então a readiness da 2.3 vale também na borda.

A instalação ensinou duas coisas sobre **quem é dono de quê**:

- **Field managers.** O cloud-provider-kind v0.12 também implementa a Gateway API, ligado por padrão: instalou os CRDs
  dela, criou uma `GatewayClass` e se registrou como `IngressClass` padrão. O `kubectl apply --server-side` do Envoy
  Gateway foi **recusado** (`Apply failed with conflicts ... "cloud-provider-kind"`): no *server-side apply*, cada
  campo tem um dono, e o API server não deixa dois atores reescreverem o mesmo campo em silêncio. A resposta é a mesma
  de dois controllers no mesmo objeto: **um dono só**. O cloud-provider-kind ficou só com o LoadBalancer
  (`--gateway-channel disabled --enable-default-ingress=false`).
- **Canais e uma política de admissão.** O `install.yaml` do Envoy Gateway traz os CRDs da Gateway API no canal
  **experimental**, e com eles uma `ValidatingAdmissionPolicy` do próprio projeto (`safe-upgrades`, regra em CEL,
  avaliada pelo API server sem webhook) que recusa experimental por cima de standard. Os CRDs ficaram os oficiais,
  **v1.6.3 standard** (a versão dos testes de conformidade do Envoy Gateway 1.10): `Gateway` e `HTTPRoute` são estáveis,
  e nada experimental é usado.

### O IP do cliente atrás do proxy, e o rate limit por réplica (2.5)

Com o Envoy na frente, o IP da conexão que chega à API é **o do Envoy**, o mesmo para todo cliente. Medido: um pod que
nunca tinha chamado o cadastro recebeu **`429`** pelo Envoy, porque a sua máquina tinha gastado o limite; o mesmo pod,
direto na API, recebeu `400`. A correção foi na aplicação, num PR próprio: `TRUST_PROXY_HOPS=1` faz o Express tirar o
IP do último salto do `X-Forwarded-For`, o escrito pelo Envoy ([Módulo 06](06-seguranca-owasp.md), "Por IP atrás de
um proxy"). Depois do deploy da imagem nova (`074de6f`, o primeiro deploy de código novo do módulo), o mesmo pod passou
a receber `400`: balde próprio.

A correção abriu uma brecha, também medida: com a API **acreditando** no header, um pod falando **direto** com ela
mandou 10 IPs inventados e recebeu 10 × `400`, nunca `429`. Confiar no header só é seguro se a **rede** garantir que só
o proxy chega à API: é a NetworkPolicy abaixo.

E uma limitação já conhecida virou número: o rate limit é **em memória, por réplica**. Com 2 réplicas, o cadastro
aceitou **6** tentativas por minuto (3 em cada), e não 3. Com o HPA, o limite real cresce junto com a escala.

### NetworkPolicy: a rede deixa de ser plana (2.5)

Sem política, qualquer pod abre conexão com qualquer outro. Medido antes: o relay abria a API, a API abria o Kafka, um
consumer abria a API. As políticas (`network-policies.yaml`) **negam a entrada por padrão** e liberam por label de
origem e porta:

| Destino | Origens permitidas |
|---|---|
| API `:3000` | os pods do Envoy **deste** Gateway (namespace `envoy-gateway-system`) e as cargas de medição (`component: load-test`) |
| Postgres `:5432` | API, migração, relay, consumers |
| Kafka `:9092` | relay, consumers, o Job de tópicos |

- **Políticas se somam** (união): a `default-deny-ingress` fecha tudo, cada outra abre um caminho, e nenhuma fecha o
  que outra abriu.
- **`namespaceSelector` e `podSelector` no mesmo item** significam "estes pods, naquele namespace". Em itens
  separados, seria "qualquer pod daquele namespace **ou** pods com este label em qualquer namespace": um erro comum.
- **Bloqueio aparece como timeout**, não como "conexão recusada": a política descarta o pacote em silêncio. Num
  diagnóstico, timeout entre pods é a primeira pista de NetworkPolicy.
- **Quem aplica é o CNI.** O do kind (kindnet) aplica, com o controller `kube-network-policies` (nftables). Um CNI sem
  suporte **aceita** os objetos e os ignora: por isso o bloqueio foi provado, não só a criação.
- As probes do kubelet passam: o tráfego do próprio nó para os seus pods é sempre permitido.

### Escala automática: HPA e metrics-server (2.5)

O **metrics-server** lê o consumo de cada container no kubelet (o mesmo cgroup lido à mão na 2.3) e o publica na API do
Kubernetes: é o que faz o `kubectl top` e o HPA funcionarem. No kind, precisa de `--kubelet-insecure-tls` (o
certificado do kubelet é autoassinado e não traz o IP do nó); num cluster de produção, nunca.

O **HPA** compara a CPU média com o alvo, **em porcentagem do request** (100m, ADR-0013): 70% = 70m por pod. Sem
request, não há com o que comparar. O `behavior` é assimétrico de propósito:

| | Política | Por quê |
|---|---|---|
| **Subir** | Sem janela; até dobrar a cada 30 s | Subir tarde custa erro e latência para o usuário |
| **Descer** | Só depois de 2 min abaixo do alvo; 1 pod por minuto | Descer tarde custa só pod ocioso; sem a janela, carga oscilando faz o HPA subir e descer sem parar (*flapping*), e cada subida paga o boot de um pod |

Medido com uma rampa até 1.200 req/s (`k6-hpa.yaml`, taxa de chegada imposta): **2 → 4** numa única decisão (CPU em
149%), **→ 5** (o teto), e de volta a 2, um pod por minuto, depois da janela; **0 falhas em 271.499 requisições**.

**O campo `replicas` só pode ter um dono.** Com o HPA, o Deployment deixa de declarar `replicas`: senão, cada `kubectl
apply` devolveria a API ao número do arquivo no meio de um pico. Mas remover o campo de um objeto já aplicado faz o
`apply` **apagá-lo**, e o Deployment cai para o padrão, **1 réplica** (medido com `--dry-run=server`: 2 → 1). O
`kubectl apply set-last-applied` troca antes só a anotação `last-applied-configuration`; o `apply` calcula o que
apagar pelas três versões (anotação, arquivo, objeto vivo) e deixa o campo com o HPA (o dry-run passou a dar 2).

### Manutenção de nó: PDB, espalhamento e o scheduler que decide uma vez (2.5)

- **`topologySpreadConstraints`** (`maxSkew: 1`, `DoNotSchedule`): as réplicas **obrigatoriamente** espalhadas pelos
  nós. Com 5 réplicas, 3 + 2. Com o padrão `nodeTaintsPolicy: Ignore`, o control-plane (que a API não pode usar)
  contaria como um nó com 0 pods, e a terceira réplica nunca subiria; `Honor` o tira da conta, e o mesmo vale para um
  nó em manutenção.
- **PodDisruptionBudget** (`maxUnavailable: 1`): limita as saídas **voluntárias** (drain, upgrade de nó, autoscaler
  de nós), não as falhas. `maxUnavailable` e não `minAvailable: 1`: com 5 réplicas, "pelo menos 1" deixaria tirar 4 de
  uma vez. `unhealthyPodEvictionPolicy: AlwaysAllow`: um pod quebrado não trava o drain para sempre.
- **O drain medido**, com 2 pods da API no nó: o primeiro despejo passou; o segundo levou `Cannot evict pod as it
  would violate the pod's disruption budget` e esperou o substituto ficar pronto no outro nó. **0 falhas em 17.609**
  requisições durante a manutenção.
- **O scheduler decide uma vez** (visto na 2.1). Com o nó de volta (`uncordon`), os pods **não** voltaram para ele, e
  o HPA, ao descer de 4 para 2, deixou **as duas réplicas no mesmo nó**: o espalhamento é regra de agendamento, não de
  permanência. O remédio foi recriar os pods (`rollout restart`); em produção, o **descheduler**, que despeja pods fora
  das regras para o scheduler realocar.

### O rollout pela borda (2.5)

O teste da 2.3 de novo, com a carga entrando **pelo Envoy** (`k6-rollout-gateway.yaml`, o mesmo script): **0 falhas em
17.450**. O Envoy recebe a lista de pods com um salto a mais de atraso e mantém um pool de conexões com eles: a
drenagem de 5 s e o `Connection: close` do Módulo 01 cobrem também essa janela. O salto a mais custa ~0,4 ms de média
(1,15 ms pela borda × 0,76 ms direto no Service).

### Kustomize: uma base, um overlay por ambiente (2.6a)

Até a 2.5, cada arquivo era aplicado com `kubectl apply -f`, e quatro problemas medidos foram se acumulando: o digest
da imagem em 5 lugares, o ConfigMap que não reiniciava ninguém (problema 10), os workers repetidos e um ambiente só. O
**Kustomize**, embutido no `kubectl` (`apply -k`), resolve os quatro com YAML puro
([ADR-0017](../adr/0017-kustomize-para-os-manifestos.md)):

```text
k8s/base/                     o que é igual em todo lugar (não se aplica direto)
  kustomization.yaml            a lista dos manifestos, os geradores de ConfigMap e o patch dos workers
  config/api.env, workers.env   a configuração (vira ConfigMap com hash no nome)
  workers.yaml                  só o que difere entre os três workers
  workers-common.yaml           o bloco comum, como JSON Patch, aplicado a quem tem o rótulo component: worker
k8s/overlays/local/           o kind: QUAL imagem roda (digest da API e da migração). É o que se aplica
k8s/overlays/prod/            HPA 3–10 e sem a liberação das cargas de medição. Só renderizado e validado no CI
```

| Problema | O recurso | O que se viu |
|---|---|---|
| Digest em 5 lugares | `images:` no overlay | Duas linhas por ambiente; promover = copiar o digest testado no local para o prod, num PR |
| ConfigMap sem rollout | `configMapGenerator` | O nome ganha um hash do conteúdo (`taskflow-api-72bcc9httf`), e as referências são reescritas. `LOG_LEVEL=debug` mudou o hash e reiniciou **só a API**; a volta para `info` gerou **o mesmo nome** de antes |
| Workers repetidos | `patches:` com `labelSelector` | O `kubectl diff` depois da troca: só o rótulo novo e o nome do ConfigMap. O bloco comum gera o mesmo manifesto que estava repetido |
| Um ambiente só | Overlays | `local` × `prod` diferem só no HPA e na regra da NetworkPolicy, e mais nada (conferido renderizando os dois) |

- **JSON Patch, e não *strategic merge*, no bloco dos workers:** o merge do Kubernetes junta containers pelo **nome**,
  e cada worker tem o seu. O JSON Patch endereça por posição (`containers/0`), igual nos três.
- **`op: test` antes do `remove`** no prod: se a ordem das regras da NetworkPolicy mudar, o Kustomize falha em vez de
  remover a regra errada (a do Envoy).
- **A validação no CI** (job `manifests`, `npm run k8s:validate`): cada overlay renderizado e validado pelo
  **kubeconform** contra o schema oficial do Kubernetes 1.37 e os CRDs da Gateway API, em modo **estrito**. Um
  `readinesProbe` digitado errado, que o `kubectl apply` descartaria em silêncio (a probe não existiria), reprova 3
  objetos; um `port: "oitenta"` no `HTTPRoute` reprova pelo schema do CRD. Kustomize e kubeconform em imagem por tag +
  digest, e os schemas por **commit** dos repositórios, nunca pela branch `master`.

### GitOps: o cluster segue o Git (2.6b)

O **Argo CD** é um *controller*, como o do Deployment, cujo "estado desejado" é um **repositório Git**: a cada poucos
minutos, ele renderiza `k8s/overlays/local` da `main` (Kustomize, nativo nele), compara com o cluster e aplica a
diferença ([ADR-0018](../adr/0018-gitops-com-argo-cd.md)). O mesmo laço de reconciliação da 2.1, um nível acima.

| Recurso | O que se viu |
|---|---|
| **Seguir a `main`** | A revisão sincronizada é a da `origin/main` (o mesmo commit). Os objetos aplicados à mão nas etapas anteriores foram **adotados**, não recriados |
| **`selfHeal`** | Um `kubectl scale --replicas=4` foi desfeito antes do primeiro quadro do `watch`; a NetworkPolicy do Kafka, apagada, voltou em **4 s** (`Initiated automated sync … networkpolicy kafka created`) |
| **`prune`** | O Job `taskflow-migrate-074de6f` saiu do Git e foi apagado do cluster (`status: 'Pruned'` no log do controller). O que o Argo CD não aplicou (os Secrets, as cargas de medição, o Job criado à mão na 2.2) ele não toca |
| **Testar uma branch** | `targetRevision` da Application apontado para a branch: as mudanças rodaram no ambiente antes do merge, e voltam para `main` depois |

**A ordem, declarada** (`kustomization.yaml` da base, patches por tipo; `k8s-sync-order.spec.ts`): o Argo CD aplica
uma onda e espera ela ficar `Healthy` antes da próxima.

```text
-3  Namespace            antes de tudo (num cluster vazio, sem ele nada com namespace existe)
-2  NetworkPolicies      a rede fechada antes de qualquer pod novo
-1  Postgres, Kafka e os ConfigMaps
 0  hooks: a migração (taskflow-migrate) e os tópicos (kafka-topics)
 1  API, workers, HPA, PDB, Gateway, HTTPRoute
```

Os dois Jobs viraram **hooks** `BeforeHookCreation`: a cada operação de sincronização, o Argo CD apaga o anterior,
cria de novo e espera terminar. Isso acabou com o `kubectl wait` e com o **commit no nome do Job** (o template de um Job
é imutável, e cada versão precisava de um Job novo, trocado à mão). O hook roda só quando há sincronização (um commit
novo, um drift desfeito): ~3 s com `No pending migrations`.

**Dois projetos, pelo menor privilégio.** O Argo CD aplica como administrador do cluster; com o projeto `default` (que
permite tudo), um manifesto num PR poderia criar um `ClusterRoleBinding`, e o Git viraria acesso de administrador. O
`taskflow` só pode este repositório, o namespace `taskflow` e dois objetos de cluster (Namespace e GatewayClass); o
`platform` pode CRDs, RBAC de cluster e os namespaces da plataforma.

### A plataforma no Git: *app of apps* (2.6b)

Uma Application raiz (`platform`) aplica a pasta `k8s/argocd/platform/`, que só contém **outras** Applications, uma por
componente, com versão fixa: os CRDs da Gateway API (o repositório oficial, pelo commit da v1.6.3, canal standard), os
CRDs e o controller do Envoy Gateway (charts OCI v1.10.0) e o metrics-server (chart 3.14.0 com a imagem 0.9.1 e o
argumento do kind). Mudar a versão de um componente passou a ser um PR.

A **adoção** do que já estava instalado foi feita com as filhas em sincronização **manual**, revisando antes o que
mudaria, e com uma sonda contínua na entrada:

| Componente | Resultado |
|---|---|
| CRDs (Gateway API e Envoy Gateway) | Adotados sem mudança de conteúdo; só a política `safe-upgrades` foi reaplicada |
| Envoy Gateway | Os 17 recursos com os **mesmos nomes** (`releaseName: eg`, o release que gerou o `install.yaml`), então adotados, não duplicados. Com outro nome, o Helm criaria um segundo controller disputando o mesmo Gateway. Os pods foram recriados (o template do chart difere do `install.yaml`), e a sonda seguiu em `200` |
| metrics-server | **A sincronização falhou no meio:** o seletor do Deployment no chart (`app.kubernetes.io/*`) é diferente do `components.yaml` (`k8s-app`), e seletor é **imutável**. O Service novo já tinha sido aplicado e ficou sem pods: métricas fora, e o HPA da API parado (`ScalingActive=False`), deixando o `taskflow` `Degraded`. Resolvido recriando o Deployment. **Revisar a adoção por nome não basta: qualquer campo imutável com valor diferente quebra** |

Depois da adoção conferida, as filhas passaram a automáticas, e a raiz aplicou a mudança sozinha a partir do commit.

### O deploy vira um PR (2.6b)

Ao fim do `publish-image.yml`, o job `deploy-pr` troca os dois digests no `overlays/local`
(`scripts/k8s/set-image-digest.sh`, por linha, para não apagar os comentários como o `kustomize edit` faria) e abre um
**PR**. O CI roda nele; mergeado, o Argo CD aplica, com a migração antes da API.

- **Por um GitHub App:** um PR aberto pelo `GITHUB_TOKEN` não dispara workflows (proteção do GitHub contra loop), e os
  checks obrigatórios nunca rodariam. O token do App vale 1 hora, só neste repositório, só com `contents` e
  `pull-requests`, e os commits saem como `taskflow-deploy-cassio[bot]`.
- **Sem loop do próprio CD:** o `publish-image.yml` ignora pushes que só mudam `k8s/overlays/**`. Sem isso, o merge do
  PR de deploy publicaria uma imagem nova (digest sempre novo: o build não é bit a bit reproduzível), que abriria outro
  PR, para sempre.
- **Sem PR de deploy para documentação:** o mesmo filtro ignora `docs/**` e `*.md`. Nada disso entra na imagem; a
  publicação geraria um digest novo para o mesmo código, e um PR de deploy que não muda nada.
- **Um PR de deploy de cada vez:** dois merges de código seguidos abrem dois PRs de deploy, que mexem nas mesmas duas
  linhas do overlay. Mergear o antigo depois que o novo foi aberto deixa o novo em **conflito** (aconteceu: o #99 e o
  #101). E o antigo não tem nada que o novo não tenha: a imagem nova é de um commit posterior. Por isso, ao abrir um PR,
  o job fecha os antigos (`scripts/k8s/close-stale-deploy-prs.sh`), com um comentário e a branch apagada. Três travas:
  só PRs do App com a branch `deploy/local-*`; só os de um commit **ancestral** do novo, perguntado à API `compare` do
  GitHub e não deduzido do número do PR (um "Re-run" de um publish antigo não fecha o mais novo); e nunca o próprio PR.
  O nome da branch também precisa trazer um commit válido (7 a 40 hexadecimais), porque ele entra na URL do `compare`.
- **A limpeza é de melhor esforço, e nunca derruba o deploy:** quando o script roda, o PR novo já foi aberto. Uma
  falha ao listar, no `compare` ou ao fechar vira um aviso no resumo do run (`::warning::`), o PR em dúvida **fica
  aberto** e os outros continuam sendo avaliados. A primeira versão tinha `set -e`, e um erro do `compare` derrubava o
  script: o job ficava vermelho com o PR novo já aberto, e um Re-run caía no "PR já aberto" e nunca retomava a limpeza.
  O defeito foi achado pela revisão por IA do PR #103, que foi mergeado antes de o comentário ser lido (problema 44).
- **Primeiro run em produção** (o merge do #103): `Nenhum PR de deploy antigo aberto`, job verde, PR #104 aberto.
- **Primeiro fechamento de verdade** (o merge do #105): o job abriu o #106 e fechou o #104, com o comentário
  "Substituído por #106" e a branch apagada.

**O primeiro deploy automático** (o código do PR #86, publicado e levado ao cluster pelo PR #87):

```text
07:20:18  merge do PR #87 (aberto por app/taskflow-deploy-cassio, 9 checks verdes)
07:22:28  o Argo CD encontra o commit fdc6213 no polling e começa a sincronizar          +2 min 10 s
07:22:37  onda 0: os hooks kafka-topics e taskflow-migrate (25 s)                         +2 min 19 s
07:23:07  sincronização Succeeded; rolling update da API e dos 3 workers                  +2 min 49 s
07:23:21  último pod novo da API, com a imagem @sha256:4ef30441…                          ~3 min
```

O atraso é quase todo o **polling** do Argo CD (~3 min, com variação). Em produção, um webhook do GitHub avisa o Argo
CD no push e tira essa espera; aqui o GitHub não alcança o cluster do kind.

---

## 📋 Como reproduzir

> **Os passos 1–19 são o registro da construção**, etapa por etapa, com os arquivos aplicados um a um, como eram na
> época. Alguns arquivos mudaram depois: o `k8s/base/config.yaml` dos passos 6 a 11 virou `k8s/base/config/*.env`,
> gerado pelo Kustomize (2.6a), e o Job de migração perdeu o commit no nome (hook do Argo CD, 2.6b). Esses comandos
> não rodam mais como estão.
>
> **Para subir o estado atual:** o cluster (passo 2), os Secrets (passo 6), o cloud-provider-kind (passo 15, que roda
> na sua máquina) e o Argo CD (passo 21), que aplica o resto a partir da `main`: a plataforma (Envoy Gateway,
> metrics-server) e a aplicação. Sem o Argo CD, o passo 20 (`kubectl apply -k k8s/overlays/local`) sobe a aplicação,
> com a plataforma instalada à mão (passos 15 e 18).

### 1. Ferramentas: versão fixa e checksum conferido

Binário oficial, numa versão fixa, conferido contra o SHA-256 publicado antes de instalar (a mesma lógica de cadeia
de suprimentos do Módulo 03, E.2). Sem `curl | bash` e sem o pacote do sistema (desatualizado).

```bash
cd /tmp
curl -LO "https://dl.k8s.io/release/v1.37.2/bin/linux/amd64/kubectl"
curl -LO "https://dl.k8s.io/release/v1.37.2/bin/linux/amd64/kubectl.sha256"
echo "$(cat kubectl.sha256)  kubectl" | sha256sum --check          # kubectl: OK
sudo install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl
kubectl version --client                                            # v1.37.2 (com Kustomize v5.8.1 embutido)

curl -LO "https://github.com/kubernetes-sigs/kind/releases/download/v0.33.0/kind-linux-amd64"
curl -LO "https://github.com/kubernetes-sigs/kind/releases/download/v0.33.0/kind-linux-amd64.sha256sum"
sha256sum --check kind-linux-amd64.sha256sum                        # kind-linux-amd64: OK
sudo install -o root -g root -m 0755 kind-linux-amd64 /usr/local/bin/kind
kind version                                                        # v0.33.0
rm kubectl kubectl.sha256 kind-linux-amd64 kind-linux-amd64.sha256sum; cd -
```

O `kubectl` pode estar uma versão *minor* acima ou abaixo do cluster: 1.37.2 com o nó 1.37.0.

### 2. O cluster

```bash
kind create cluster --config k8s/kind-config.yaml     # ~1 min; grava ~/.kube/config e o contexto kind-taskflow
kubectl cluster-info                                  # a API em https://127.0.0.1:<porta>
kubectl get nodes -o wide                             # 3 nós Ready, v1.37.0, containerd
docker ps --filter name=taskflow- --format 'table {{.Names}}\t{{.Image}}'   # os nós são containers kindest/node
kubectl get namespaces                                # default, kube-system, kube-public, kube-node-lease, local-path-storage
kubectl get pods -n kube-system -o wide               # o próprio Kubernetes, rodando como pods
kubectl describe node taskflow-control-plane | grep -A2 Taints
```

### 3. O Deployment, que falha de propósito

```bash
kubectl apply -f k8s/base/namespace.yaml
kubectl apply -f k8s/base/api.yaml --dry-run=server   # a API valida sem gravar
kubectl apply -f k8s/base/api.yaml
kubectl get pods -n taskflow -o wide --watch          # ContainerCreating → Running → Error → CrashLoopBackOff
```

### 4. O diagnóstico (do geral para o específico)

```bash
kubectl get deployment,replicaset,pods -n taskflow                                   # o objeto está como pedi? 0/2
kubectl describe pod -n taskflow -l app.kubernetes.io/name=taskflow-api | grep -A6 "Last State"   # Exit Code 1
kubectl get events -n taskflow --sort-by=.lastTimestamp                               # o que o Kubernetes fez
kubectl logs -n taskflow deploy/taskflow-api | head -25                               # o porquê
```

| Pergunta | Comando | Resposta |
|---|---|---|
| O objeto está como eu pedi? | `get` | Não: `0/2` prontos |
| Como o container terminou? | `describe` → `Last State` | Exit code **1**: o processo decidiu sair (137 seria SIGKILL, como falta de memória) |
| O que o Kubernetes fez? | `get events` | Tudo certo do lado dele (escalonou, baixou, iniciou): o problema está **dentro** do processo |
| Por quê? | `logs` | `DATABASE_URL` e `JWT_SECRET` ausentes: o fail-fast de configuração do Módulo 01 |

### 5. A reconciliação observada

```bash
kubectl delete pod -n taskflow -l app.kubernetes.io/name=taskflow-api --wait=false
kubectl get pods -n taskflow                          # 2 pods NOVOS em segundos, o mesmo ReplicaSet
kubectl scale deployment taskflow-api -n taskflow --replicas=3
kubectl diff -f k8s/base/api.yaml                     # drift: replicas 3 no cluster, 2 no arquivo
kubectl apply -f k8s/base/api.yaml                    # o arquivo vence: volta para 2
```

### 6. Configuração e segredos (2.2)

```bash
kubectl create secret generic taskflow-db -n taskflow --from-literal=password="$(openssl rand -hex 24)"
kubectl create secret generic taskflow-api -n taskflow --from-literal=jwt-secret="$(openssl rand -hex 32)"
kubectl get secret taskflow-db -n taskflow -o jsonpath='{.data.password}' | base64 -d; echo   # base64 não é cifra
kubectl apply -f k8s/base/config.yaml
```

### 7. O banco, a migração e a API, nesta ordem (2.2)

```bash
kubectl apply -f k8s/base/postgres.yaml
kubectl get pods -n taskflow -l app.kubernetes.io/name=postgres --watch     # postgres-0: Running 0/1 → 1/1 (initdb)
kubectl get pvc,pv -n taskflow                                              # Bound; o PV criado com o pod

kubectl apply -f k8s/base/migrate-job.yaml
kubectl wait --for=condition=complete job/taskflow-migrate-074de6f -n taskflow --timeout=120s
kubectl logs -n taskflow job/taskflow-migrate-074de6f                       # 20 migrações aplicadas

kubectl apply -f k8s/base/api.yaml
kubectl rollout status deployment/taskflow-api -n taskflow --timeout=120s
kubectl get replicaset,pods,endpointslices -n taskflow
```

### 8. Testar de fora e provar o StatefulSet (2.2)

```bash
kubectl port-forward -n taskflow svc/taskflow-api 8080:80        # numa aba própria: o túnel prende o terminal
curl -s localhost:8080/health/ready; echo                         # database: up
curl -s -X POST localhost:8080/auth/register -H 'Content-Type: application/json' \
  -d '{"name":"Cassio K8s","email":"k8s@example.com","password":"Senha-forte-123"}'; echo
curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/docs      # 404: NODE_ENV=production
kubectl exec -n taskflow postgres-0 -- psql -U taskflow -d taskflow -c 'SELECT email FROM "User";'

kubectl delete pod postgres-0 -n taskflow                         # o pod some...
kubectl get pods,pvc -n taskflow -l app.kubernetes.io/name=postgres
kubectl exec -n taskflow postgres-0 -- psql -U taskflow -d taskflow -c 'SELECT email FROM "User";'   # ...os dados, não
```

### 9. Medir um rollout sob carga (2.3)

A carga roda **dentro** do cluster: o `port-forward` se prende a um pod e cai com ele, então mediria o túnel, não a
aplicação. Use três terminais:

```bash
# Terminal 1: 90 s de carga em /health/live (sem throttler, sem banco: uma falha só pode ser de conexão)
kubectl -n taskflow delete job k6-rollout --ignore-not-found     # o template de um Job é imutável
kubectl apply -f k8s/load/k6-rollout.yaml
kubectl -n taskflow wait --for=condition=Ready pod -l app.kubernetes.io/name=k6-rollout --timeout=180s
kubectl -n taskflow logs -f job/k6-rollout                       # no fim: http_req_failed (meta: 0)

# Terminal 2: a troca, pod a pod
kubectl -n taskflow get pods -l app.kubernetes.io/name=taskflow-api -w

# Terminal 3, ~15 s depois de a carga começar: uma "versão nova" sem publicar nada (muda só uma anotação)
kubectl -n taskflow rollout restart deployment/taskflow-api
kubectl -n taskflow rollout status deployment/taskflow-api
```

O consumo, para dimensionar os `resources` (rode antes e depois de uma carga sem rollout, e compare):

```bash
for p in $(kubectl -n taskflow get pods -l app.kubernetes.io/name=taskflow-api -o name); do
  echo "== $p"
  kubectl -n taskflow exec $p -- cat /sys/fs/cgroup/memory.current /sys/fs/cgroup/memory.peak
  kubectl -n taskflow exec $p -- grep usage_usec /sys/fs/cgroup/cpu.stat   # contador: vale a diferença
done
```

### 10. Aplicar a 2.3, na ordem (2.3)

```bash
kubectl diff -f k8s/base/namespace.yaml -f k8s/base/config.yaml -f k8s/base/postgres.yaml -f k8s/base/api.yaml
kubectl apply -f k8s/base/namespace.yaml                          # a regra de segurança antes dos pods novos
kubectl apply -f k8s/base/config.yaml -f k8s/base/postgres.yaml   # Warning: o Postgres viola o "restricted"
kubectl -n taskflow rollout status statefulset/postgres
kubectl -n taskflow delete job taskflow-migrate-074de6f           # Job imutável: recriar (as migrações são idempotentes)
kubectl apply -f k8s/base/migrate-job.yaml
kubectl -n taskflow wait --for=condition=complete job/taskflow-migrate-074de6f --timeout=120s
kubectl apply -f k8s/base/api.yaml
kubectl -n taskflow rollout status deployment/taskflow-api
kubectl -n taskflow exec deploy/taskflow-api -- id                # uid=1000
kubectl -n taskflow exec deploy/taskflow-api -- touch /app/x      # Read-only file system (o erro é o resultado certo)
```

Depois, repita o passo 9: a meta é `http_req_failed` 0.

### 11. Isolar a drenagem, e o rollback (2.3)

```bash
# Drenagem desligada só no cluster (drift proposital). O ConfigMap muda, mas os pods NÃO: env é lido no start
kubectl -n taskflow patch configmap taskflow-api --type merge -p '{"data":{"SHUTDOWN_DRAIN_MS":"0"}}'
kubectl -n taskflow exec deploy/taskflow-api -- printenv SHUTDOWN_DRAIN_MS        # ainda 5000
kubectl -n taskflow rollout restart deployment/taskflow-api                       # agora 0; repita o passo 9
kubectl apply -f k8s/base/config.yaml && kubectl -n taskflow rollout restart deployment/taskflow-api   # volta ao Git

# Uma versão quebrada, com a carga do passo 9 rodando
kubectl -n taskflow set env deployment/taskflow-api JWT_SECRET=curto              # o schema recusa o boot
kubectl -n taskflow rollout status deployment/taskflow-api                        # 120 s → exceeded its progress deadline
kubectl -n taskflow rollout history deployment/taskflow-api
kubectl -n taskflow rollout undo deployment/taskflow-api
```

### 12. Kafka, tópicos e workers, nesta ordem (2.4)

```bash
kubectl apply -f k8s/base/kafka.yaml                              # sem Warning: o broker passa no "restricted"
kubectl -n taskflow get pods -l app.kubernetes.io/name=kafka -w   # 1/1 em ~17 s
kubectl -n taskflow logs kafka-0 | grep -E "===>|Kafka Server started|ERROR"
kubectl apply -f k8s/base/kafka-topics-job.yaml
kubectl -n taskflow wait --for=condition=complete job/kafka-topics --timeout=180s
kubectl apply -f k8s/base/workers.yaml
kubectl -n taskflow logs -l app.kubernetes.io/name=taskflow-notifications --prefix | grep conectado

# O grupo visto pelo broker. A CLI sobe uma JVM no container do broker: heap pequeno só para ela
kubectl -n taskflow exec kafka-0 -- env KAFKA_HEAP_OPTS=-Xmx64m \
  /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group notifications
```

### 13. O Kafka fora do ar (2.4)

Com o `port-forward` da API aberto numa aba própria, e as variáveis **no mesmo terminal** em que serão usadas:

```bash
API=localhost:8080; SUF=$(date +%s)
for who in ana bia; do curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d "{\"name\":\"$who\",\"email\":\"$who-$SUF@example.com\",\"password\":\"Senha-forte-123\"}"; echo; done
login() { curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d "{\"email\":\"$1-$SUF@example.com\",\"password\":\"Senha-forte-123\"}" | jq -r .accessToken; }
TOKEN_A=$(login ana); TOKEN_B=$(login bia)
B_ID=$(curl -s $API/auth/me -H "Authorization: Bearer $TOKEN_B" | jq -r .userId)
PROJ=$(curl -s -X POST $API/projects -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' \
  -d '{"name":"Projeto K8s"}' | jq -r .id)
task() { curl -s -o /dev/null -w '%{http_code} ' -X POST $API/projects/$PROJ/tasks -H "Authorization: Bearer $TOKEN_A" \
  -H 'Content-Type: application/json' -d "{\"title\":\"$1\",\"assigneeId\":\"$B_ID\"}"; }
count() { kubectl -n taskflow exec postgres-0 -- psql -U taskflow -d taskflow -At \
  -c "SELECT count(*) FROM outbox WHERE published_at IS NULL;" \
  -c "SELECT total FROM project_stats WHERE project_id='$PROJ';" \
  -c "SELECT count(*) FROM notifications WHERE user_id='$B_ID';"; }

task "Primeira"; echo; sleep 5; count                              # 0 pendentes, total 1, 1 notificação
kubectl -n taskflow scale statefulset kafka --replicas=0           # drift proposital
for i in $(seq 1 20); do task "Offline $i"; done; echo; count      # 20 × 201; 20 pendentes; total ainda 1
kubectl apply -f k8s/base/kafka.yaml && kubectl -n taskflow rollout status statefulset/kafka
sleep 30; count                                                    # 0 pendentes, 21, 21
```

### 14. Partições × réplicas, e o rollout de consumer com eventos fluindo (2.4)

```bash
kubectl -n taskflow scale deployment taskflow-notifications --replicas=4
kubectl -n taskflow exec kafka-0 -- env KAFKA_HEAP_OPTS=-Xmx64m /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server localhost:9092 --describe --group notifications --members        # um membro com 0 partições
kubectl apply -f k8s/base/workers.yaml                                                   # volta a 2

for i in $(seq 1 30); do task "Rollout $i"; sleep 0.3; done; echo                        # num terminal...
kubectl -n taskflow rollout restart deployment/taskflow-notifications deployment/taskflow-reports   # ...e no outro
sleep 30; count                                                                          # efeitos = eventos
```

### 15. A plataforma da entrada: cloud-provider-kind, Gateway API e Envoy Gateway (2.5)

Três instalações de terceiros, fora do repositório, cada uma por versão e checksum, **nesta ordem**:

```bash
cd /tmp
curl -LO "https://github.com/kubernetes-sigs/cloud-provider-kind/releases/download/v0.12.0/cloud-provider-kind_0.12.0_linux_amd64.tar.gz"
curl -LO "https://github.com/kubernetes-sigs/cloud-provider-kind/releases/download/v0.12.0/cloud-provider-kind_0.12.0_checksums.txt"
sha256sum --check --ignore-missing cloud-provider-kind_0.12.0_checksums.txt
tar -xzf cloud-provider-kind_0.12.0_linux_amd64.tar.gz cloud-provider-kind
sudo install -o root -g root -m 0755 cloud-provider-kind /usr/local/bin/cloud-provider-kind

# Os CRDs oficiais da Gateway API, canal standard (digest do arquivo na release, lido pela API do GitHub)
curl -LO "https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.6.3/standard-install.yaml"
echo "356c2b8e286a964dc20995435659ad1095386329974793af10bbfe3eff977fe5  standard-install.yaml" | sha256sum --check
kubectl apply --server-side -f standard-install.yaml

# O Envoy Gateway. Os 10 "denied request" nos CRDs da Gateway API são a política safe-upgrades recusando o canal
# experimental do install.yaml por cima do standard: esperado; o resto é aplicado
curl -LO "https://github.com/envoyproxy/gateway/releases/download/v1.10.0/install.yaml"
echo "f87f4d59b983aa760da52a2a0002c612028106fe69beefdf3d30cfb03905944e  install.yaml" | sha256sum --check
kubectl apply --server-side -f install.yaml
kubectl -n envoy-gateway-system wait --for=condition=Available deployment/envoy-gateway --timeout=180s
rm -f cloud-provider-kind* standard-install.yaml install.yaml; cd -
```

Numa aba própria (fica em pé), só com o papel de LoadBalancer:

```bash
cloud-provider-kind --gateway-channel disabled --enable-default-ingress=false
```

O kind divide o kernel com a máquina; com muitos pods, o `kubectl logs -f` pode falhar com `too many open files`
(limite de instâncias de inotify, 128 por padrão):

```bash
echo 'fs.inotify.max_user_instances = 512' | sudo tee /etc/sysctl.d/99-kind.conf && sudo sysctl --system
```

### 16. A entrada no ar (2.5)

```bash
kubectl apply -f k8s/base/gateway.yaml
kubectl -n taskflow get gateway taskflow                       # PROGRAMMED True, ADDRESS = IP do LoadBalancer
GW=$(kubectl -n taskflow get gateway taskflow -o jsonpath='{.status.addresses[0].value}')
curl -s -i http://$GW/health/ready -H 'Host: taskflow.local' | head -1                    # 200
curl -s -o /dev/null -w '%{http_code}\n' http://$GW/health/ready -H 'Host: outro.local'    # 404, do próprio Envoy
```

### 17. A rede fechada, provada (2.5)

```bash
probe() {  # probe <deployment> <host> <porta>: abre uma conexão TCP com o node da imagem e diz o que aconteceu
  kubectl -n taskflow exec deploy/$1 -- node -e "
    const s = require('net').connect({ host: '$2', port: $3, timeout: 3000 });
    s.on('connect', () => { console.log('$1 -> $2:$3 ABERTA'); process.exit(0); });
    s.on('timeout', () => { console.log('$1 -> $2:$3 BLOQUEADA (timeout)'); process.exit(1); });
    s.on('error', (e) => { console.log('$1 -> $2:$3 ERRO ' + e.code); process.exit(1); });"
}
probe taskflow-relay taskflow-api 80; probe taskflow-api kafka 9092; probe taskflow-relay postgres 5432   # antes: 3 ABERTA
kubectl apply -f k8s/base/network-policies.yaml
probe taskflow-relay taskflow-api 80; probe taskflow-api kafka 9092; probe taskflow-relay postgres 5432   # BLOQ, BLOQ, ABERTA
```

### 18. metrics-server, HPA e a escala sob carga (2.5)

```bash
cd /tmp && curl -LO "https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.9.1/components.yaml"
echo "3c7f57cdbee0f57fb0259a150e8f6d6cb4f29d72d1aa5dce8803151dd6d4c2a1  components.yaml" | sha256sum --check
kubectl apply -f components.yaml && rm components.yaml; cd -
kubectl -n kube-system patch deployment metrics-server --type=json \
  -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'   # só no kind
kubectl -n taskflow top pods

# O api.yaml deixou de declarar `replicas`: troque a anotação ANTES, senão o apply derruba a API para 1 réplica
kubectl apply set-last-applied -f k8s/base/api.yaml
kubectl apply --dry-run=server -f k8s/base/api.yaml -o json | jq '.items[0].spec.replicas'   # 2 (sem o passo acima: 1)
kubectl apply -f k8s/base/api.yaml -f k8s/base/autoscaling.yaml

kubectl -n taskflow get hpa taskflow-api -w                       # num terminal
kubectl apply -f k8s/load/k6-hpa.yaml                             # noutro: rampa até 1.200 req/s (~5 min)
kubectl -n taskflow describe hpa taskflow-api | sed -n '/Events:/,$p'   # cada decisão, com o motivo
```

### 19. O drain com o PDB, e o rollout pela borda (2.5)

```bash
kubectl -n taskflow patch hpa taskflow-api --type merge -p '{"spec":{"minReplicas":4}}'   # 2 pods por nó (drift)
kubectl drain taskflow-worker --pod-selector app.kubernetes.io/name=taskflow-api --ignore-daemonsets   # o PDB segura o 2º
kubectl uncordon taskflow-worker && kubectl apply -f k8s/base/autoscaling.yaml
kubectl -n taskflow rollout restart deployment/taskflow-api       # reespalha: o scheduler não realoca sozinho

kubectl apply -f k8s/load/k6-rollout.yaml -f k8s/load/k6-rollout-gateway.yaml   # a carga pelo Envoy
kubectl -n taskflow rollout restart deployment/taskflow-api                       # no meio dela
```

`--pod-selector` limita o drain aos pods da API: o `kafka-0` e o `postgres-0` usam volume local-path, preso ao nó, e
ficariam `Pending` até o nó voltar.

### 20. O estado atual de uma vez, pelo Kustomize (2.6a)

```bash
kubectl kustomize k8s/overlays/local | less          # o YAML final, como vai para o cluster
kubectl diff -k k8s/overlays/local                   # o que mudaria
kubectl apply -k k8s/overlays/local
npm run k8s:validate                                 # renderiza e valida os dois ambientes, como o CI

# Configuração nova = rollout automático (o hash do ConfigMap muda)
sed -i 's/^LOG_LEVEL=info$/LOG_LEVEL=debug/' k8s/base/config/api.env && kubectl apply -k k8s/overlays/local
kubectl -n taskflow exec deploy/taskflow-api -- printenv LOG_LEVEL                     # debug, sem rollout restart
sed -i 's/^LOG_LEVEL=debug$/LOG_LEVEL=info/' k8s/base/config/api.env && kubectl apply -k k8s/overlays/local

# O apply não apaga o que saiu dos arquivos: os ConfigMaps de hashes antigos ficam órfãos (até o prune da 2.6b)
kubectl -n taskflow get configmap
```

### 21. O Argo CD e o bootstrap do GitOps (2.6b)

```bash
kubectl create namespace argocd
curl -LO "https://raw.githubusercontent.com/argoproj/argo-cd/79451a971995f2e3d61cb6dd222755f78c172afd/manifests/install.yaml"
echo "e26d1a14dac27b38af2929a6936954da00f00d4b9721acae37d2fd1c59b2f88d  install.yaml" | sha256sum --check   # v3.6.4
kubectl apply -n argocd --server-side --force-conflicts -f install.yaml && rm install.yaml

kubectl apply -f k8s/argocd/ -f k8s/argocd/platform/    # os projetos, o registry OCI e as raízes: o único apply à mão
kubectl -n argocd get applications                      # taskflow e platform (e as 4 filhas) Synced/Healthy

# A interface: senha inicial do admin (troque, e apague o Secret depois do primeiro acesso)
kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d; echo
kubectl -n argocd port-forward svc/argocd-server 8443:443

# selfHeal: as duas mudanças à mão são desfeitas em segundos
kubectl -n taskflow scale deployment taskflow-relay --replicas=4
kubectl -n taskflow delete networkpolicy kafka

# Testar uma branch no ambiente, antes do merge (e voltar para a main com o apply de k8s/argocd/)
kubectl -n argocd patch application taskflow --type merge -p '{"spec":{"source":{"targetRevision":"<branch>"}}}'
```

### 22. Conferir que um deploy chegou (2.6b)

O `Synced` compara o cluster com a revisão que o Argo CD **já viu**; logo depois de um merge, ele ainda pode ser a
anterior. Quem diz se o deploy chegou é a revisão e o digest:

```bash
git log origin/main -1 --format='%h %s'                                         # o commit esperado
kubectl -n argocd get application taskflow -o jsonpath='{.status.sync.revision}{"\n"}'   # o mesmo commit?
kubectl -n taskflow get deploy taskflow-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'  # o digest do overlay?
kubectl -n taskflow get jobs taskflow-migrate -o custom-columns=NAME:.metadata.name,CREATED:.metadata.creationTimestamp,OK:.status.succeeded

# Sem esperar o polling (~3 min): pede ao Argo CD que consulte o Git agora (o botão REFRESH da interface)
kubectl -n argocd patch application taskflow --type merge -p '{"metadata":{"annotations":{"argocd.argoproj.io/refresh":"normal"}}}'
```

O cloud-provider-kind (passo 15) roda **na sua máquina**, fora do cluster: depois de reiniciar a máquina, suba de novo,
senão a entrada responde `000` (o Service continua com o `EXTERNAL-IP` anotado, mas ninguém atende nele).

Para apagar tudo: `kind delete cluster --name taskflow`. Num cluster novo, os Secrets precisam ser criados de novo
(não estão no Git).

---

## ⚠️ Problemas encontrados e soluções

| # | Problema | Causa | Solução |
|---:|---|---|---|
| 1 | Por ~2 s, o pod que ia morrer apareceu como `READY 1/1` | Sem *readiness probe*, "processo rodando" é tratado como "pronto". Com um Service na frente, chegaria tráfego a um pod que nem subiu | Esperado na 2.1 (o manifesto mínimo). **(2.3)** Medido e resolvido: ver problema 8 |
| 2 | `kubectl describe pod -l …` não trouxe a seção `Events` | No `kubectl` 1.37, o `describe` com seletor de label veio sem os eventos | `kubectl get events -n <ns> --sort-by=.lastTimestamp`: o histórico do namespace inteiro, em ordem. Eventos **expiram** (1 h por padrão): num incidente, colete cedo |
| 3 | `kubectl logs --previous` respondeu `unable to retrieve container logs` | Com o pod parado em `Error`/`CrashLoopBackOff`, o container "atual" **já é** a tentativa que morreu, e o anterior a ela o kubelet já descartou | Pod parado: `kubectl logs` **sem** `--previous`. O `--previous` é para o pod que reiniciou e está `Running` |
| 4 | A mensagem de erro de boot manda conferir o `.env` | Escrita para o desenvolvimento local; num container não existe `.env` | **(2.2)** O texto passou a citar os dois lugares: o `.env` no desenvolvimento, o ConfigMap e o Secret num container |
| 5 | O erro de boot saiu em **texto**, não em JSON | O logger JSON (pino) só assume depois de o Nest subir; um erro antes disso sai no formato padrão do Nest | Registrado (limitações): a linha mais importante de um `CrashLoopBackOff` chega a um agregador sem estrutura |
| 6 | **(2.2)** O `curl` digitado na aba do `port-forward` não executou | O `port-forward` prende o terminal enquanto o túnel está aberto; o texto fica na fila e só roda quando o túnel fecha | O túnel numa aba própria, os testes em outra |
| 7 | **(2.2)** O CodeQL reprovou o PR: *Incomplete string escaping* (High) no `test-images.spec.ts` | A primeira versão do teste montava uma regex com o nome da imagem e escapava **só o ponto**; uma regex tem outros metacaracteres, e o escape parcial é um padrão frágil (a entrada era o nosso compose, mas o CodeQL não tem como saber) | Sem regex montada com texto: tag comparada por **igualdade** e digest por uma regex fixa. As duas mutações (tag e digest errados) continuam reprovando. O portão de *code scanning* da E.2 pegando código nosso |
| 8 | **(2.3)** Um `rollout restart` derrubou 32 de 16.655 requisições, com ~4 s sem nenhum pod respondendo, e o rollout disse `successfully rolled out` | Sem readiness, o pod novo virou Ready no segundo em que o container iniciou, e o Deployment apagou os dois velhos em ~1,5 s; os velhos também fecharam a porta na hora (drenagem 0) | Readiness, startup e liveness; `maxSurge 1`/`maxUnavailable 0`; drenagem de 5 s. Medido de novo: **0** de 17.610 |
| 9 | **(2.3)** Com readiness e sem drenagem, ainda 11 falhas | O SIGTERM e a saída do Service acontecem em paralelo; o kube-proxy aplica a remoção um instante depois | `SHUTDOWN_DRAIN_MS=5000` no ConfigMap. A peça isolada com um experimento: drenagem 0 → 11 falhas, 5000 → 0 |
| 10 | **(2.3)** Mudar o ConfigMap não mudou os pods (`printenv` ainda mostrava o valor antigo) | O `envFrom` é lido **uma vez**, quando o container inicia | `kubectl rollout restart` depois de mudar o ConfigMap. Automatizar (hash do conteúdo no nome do ConfigMap, com o `configMapGenerator` do Kustomize) é a 2.6 |
| 11 | **(2.3)** O `rollout undo` avisou que a `last-applied-configuration` não acompanha | O `undo` muda o objeto direto, sem passar pelo `apply`; o próximo `apply` calcula o diff a partir de uma anotação que não reflete o cluster | Rollback imperativo é para emergência. O estado se resolve no Git; em GitOps (2.6), o rollback é um `git revert` |
| 12 | **(2.3)** `rollout history` com `CHANGE-CAUSE` vazio em todas as revisions | O campo vem da anotação `kubernetes.io/change-cause`, que ninguém preencheu | Aceito: o "porquê" de cada versão fica no Git (commit e digest). O pipeline da 2.6 pode preencher a anotação |
| 13 | **(2.4)** `Failed to acquire idempotence PID ... Coordinator load in progress` no primeiro boot dos workers | O produtor idempotente pede um *producer id* ao coordenador de transações, e num broker recém-formatado o tópico interno `__transaction_state` ainda está sendo criado | Transitório: o cliente tenta de novo, e a linha seguinte é `conectado`. Ruído explicado |
| 14 | **(2.4)** `WARNING: ... topics with a period ('.') or underscore ('_') could collide` a cada tópico criado | Nos nomes de métrica do Kafka, `.` e `_` viram o mesmo caractere; o aviso sai para qualquer tópico com um deles | Os nossos usam só ponto: não há colisão possível. Ruído explicado |
| 15 | **(2.4)** Com o Kafka de volta e a outbox vazia, o `total` ainda era 1 depois de 10 s | Os consumers estavam no intervalo entre tentativas (~5 s, com `Failed to resolve`) e precisavam entrar no grupo de novo depois de perder a sessão | Esperar mais e medir pelo **broker** (`LAG` 0) e pelo banco. Consistência eventual: a confirmação da escrita vem muito antes do efeito |
| 16 | **(2.4)** O `jq length` deu "2 notificações" | A rota é paginada e devolve um objeto (`{ items, nextCursor }`); `length` de objeto conta as **chaves** | `jq '.items \| length'`, e a contagem confiável pelo banco (a página tem limite) |
| 17 | **(2.4)** `kubectl logs deploy/taskflow-relay` não mostrou erro com o Kafka fora | Com 2 réplicas, `deploy/…` escolhe **um** pod, e os erros estavam no outro | `kubectl logs -l app.kubernetes.io/name=taskflow-relay --prefix`: todos os pods, cada linha com o nome do seu |
| 18 | **(2.4)** O loop de tarefas devolveu `000` em todas | As variáveis (`API`, `TOKEN_A`, `PROJ`) foram definidas noutro terminal; variável de shell não atravessa terminais. `000` é o `curl` sem resposta HTTP | Definir as variáveis no terminal que vai usá-las (o passo 13 junta tudo num bloco) |
| 19 | **(2.4)** Contar `"duplicate"` nos logs não media nada | O resultado de cada mensagem vai para uma **métrica** (label `result`), não para o log; as métricas estão desligadas no cluster, e `logs -l` só lê os pods atuais | A prova válida é **efeitos = eventos** no banco. A falta de métricas no cluster é limitação registrada (ADR-0014) |
| 20 | **(2.4)** O teste de tópicos passava com a retenção diferente no cluster | Ao unir as linhas `\`, sobrava o espaço antes da barra (dois espaços), e o `--config` deixava de casar: a retenção não era comparada nos dois lados | Unir com `\s*` dos dois lados da barra. Pego pelo **teste de mutação** (retenção e `cleanup.policy` mudadas só no cluster): sem ele, a guarda entraria sem proteger a retenção |
| 21 | **(2.5)** O `apply --server-side` do Envoy Gateway falhou: `Apply failed with conflicts ... "cloud-provider-kind"` | O cloud-provider-kind v0.12 implementa Gateway API por padrão: instalou os CRDs dela (ficando **dono** dos campos), criou uma `GatewayClass` e virou `IngressClass` padrão | Cada ferramenta num papel só: `--gateway-channel disabled --enable-default-ingress=false`, e a `GatewayClass`/`IngressClass` dele apagadas |
| 22 | **(2.5)** Com `--force-conflicts`, os CRDs foram recusados: `Installing experimental CRDs on top of standard channel CRDs is prohibited` | O `install.yaml` do Envoy Gateway traz o canal **experimental**, e a `ValidatingAdmissionPolicy` `safe-upgrades` (do projeto Gateway API) o recusa por cima do standard | Os CRDs oficiais **v1.6.3 standard**, à parte. Reaplicar o `install.yaml` mostra os 10 `denied request` de novo: esperado (ADR-0015) |
| 23 | **(2.5)** A primeira tentativa de provar o IP compartilhado não deu nenhum `429` | O rate limit é em memória, **por réplica**: o Envoy espalhou as 4 chamadas entre 2 pods | Volume suficiente para estourar os dois contadores; o limite efetivo medido foi **6/min** (3 × 2 réplicas) |
| 24 | **(2.5)** Atrás do Envoy, um cliente recebia `429` pelo limite que outro gastou | Sem `trust proxy`, o `req.ip` era o do Envoy para todos | `TRUST_PROXY_HOPS` (PR próprio, Módulo 06), deploy da imagem `074de6f` e `TRUST_PROXY_HOPS: '1'` no ConfigMap |
| 25 | **(2.5)** Com a correção, um pod falando direto com a API forjou o IP e nunca chegou ao `429` (10 × `400`) | A API passa a acreditar no `X-Forwarded-For`; sem rede fechada, qualquer pod manda o que quiser | NetworkPolicy: só o Envoy (e as cargas) chegam à API. A mesma tentativa virou `download timed out`; e o teste de manifesto exige a política sempre que `TRUST_PROXY_HOPS > 0` |
| 26 | **(2.5)** Tirar `replicas` do `api.yaml` faria o `apply` derrubar a API para **1** réplica | O `apply` apaga o campo que estava na anotação `last-applied-configuration` e saiu do arquivo; o Deployment cai para o padrão | `kubectl apply set-last-applied` antes. Medido com `--dry-run=server`: 1 antes, 2 depois |
| 27 | **(2.5)** `kubectl logs -f` falhou com `failed to create fsnotify watcher: too many open files` | Os nós do kind dividem o kernel da máquina; o limite de instâncias de inotify (128) se esgota | `fs.inotify.max_user_instances = 512` em `/etc/sysctl.d/99-kind.conf` + `sysctl --system` (recomendação do próprio kind). Sem `-f`, o log já gravado sai normalmente |
| 28 | **(2.5)** O HPA começou com `FailedGetResourceMetric` (`no metrics returned`) | Pods recém-criados ainda sem a primeira coleta do metrics-server | Transitório: sem métrica, o HPA **não age** (nem sobe nem desce), o comportamento seguro |
| 29 | **(2.5)** Depois do drain e da descida do HPA, as duas réplicas ficaram no mesmo nó | O scheduler decide uma vez; o espalhamento vale no agendamento, não depois; o ReplicaSet escolhe **quais** pods apagar, não onde os restantes ficam | `rollout restart` para reagendar (1 + 1). Em produção, o descheduler |
| 30 | **(2.5)** `kubectl top` sem dados logo depois de instalar o metrics-server no kind | O kubelet do kind usa certificado autoassinado, sem o IP do nó | `--kubelet-insecure-tls`, só num cluster local |
| 31 | **(2.6a)** Depois do primeiro `apply -k`, os ConfigMaps `taskflow-api` e `taskflow-workers` continuaram no cluster | O `kubectl apply` cria e atualiza, mas não apaga o que saiu dos arquivos; com o hash, cada configuração nova deixa um ConfigMap antigo para trás | Apagados à mão (`kubectl delete configmap`). Na 2.6b, o *prune* do Argo CD apaga do cluster o que saiu do Git |
| 32 | **(2.6a)** Todo `apply -k` mostrou `configured` nos StatefulSets, no PDB, no HTTPRoute e nas NetworkPolicies, mesmo sem mudança | O verbo é um palpite do `kubectl` a partir do patch que ele calcula, não a prova de mudança | A prova: `kubectl diff -k` vazio e a `generation` do StatefulSet do Postgres parada em 3 (o pod do Kafka seguia sendo o de 26/11) |
| 33 | **(2.6a)** O `git diff --stat k8s/base/config/api.env` saiu vazio, e isso não provava que o arquivo tinha voltado ao original | O arquivo era novo (ainda fora do Git): o `git diff` não compara arquivo não monitorado | Conferido pelo conteúdo (`grep LOG_LEVEL`) e pelo cluster (`kubectl diff -k` vazio) |
| 34 | **(2.6a)** Dois padrões do CodeQL no teste dos overlays: uma regex montada com o nome da imagem (pego antes do PR) e, no PR, *Missing regular expression anchor* (High) numa regex que procurava `ghcr.io/...` sem `^` | Escape parcial (o problema 7 de novo); e uma regex de endereço sem âncora casa em qualquer ponto do texto (numa validação de URL de verdade, `https://atacante.com/?ghcr.io/...` passaria). A entrada era um arquivo do repositório, mas o CodeQL barra o **padrão**, e está certo | Sem regex sobre endereço: comparação de linhas (`indexOf`) e prefixo fixo (`startsWith`). A mutação (digest de volta na base) continua reprovando |
| 35 | **(2.6b)** A validação das definições do Argo CD deu `1 resource, Errors: 1` | O `cat` juntou dois arquivos sem o separador `---`: um documento YAML só, com chaves repetidas | `awk` pondo `---` no começo de cada arquivo |
| 36 | **(2.6b)** O cloud-provider-kind instalou os CRDs da Gateway API sozinho, e o `apply --server-side` do Envoy Gateway foi recusado (`conflicts with "cloud-provider-kind"`) | Ele implementa Gateway API por padrão e ficou **dono** (*field manager*) dos campos dos CRDs | Cada ferramenta num papel só (o problema 21, revisitado ao trazer a plataforma para o Git) |
| 37 | **(2.6b)** Uma Application sem namespace de destino não casaria com o projeto `platform` | Os destinos permitidos do projeto têm namespace; a dos CRDs (objetos de cluster) não tinha | `namespace: envoy-gateway-system`, ignorado para objetos de cluster, só para casar com o projeto |
| 38 | **(2.6b)** A adoção do metrics-server falhou no meio: `spec.selector … field is immutable` | O chart usa `app.kubernetes.io/*` no seletor; o `components.yaml`, `k8s-app`. O Service novo já tinha sido aplicado e ficou sem pods: métricas fora, HPA parado, `taskflow` `Degraded` | Deployment antigo apagado e recriado pelo Argo CD. A revisão de adoção precisa olhar campos imutáveis, não só nomes |
| 39 | **(2.6b)** Depois de reiniciar a máquina, a entrada respondia `000`, com o `EXTERNAL-IP` ainda no Service | O cloud-provider-kind é um processo na máquina, não no cluster; o reboot o derrubou, e o status do Service guarda o último valor | Subir de novo o cloud-provider-kind. Numa nuvem, o balanceador é gerenciado e sempre de pé |
| 40 | **(2.6b)** A primeira versão do PR de deploy seria um loop infinito | O merge do PR de deploy é um push na `main`, que publicaria uma imagem nova (digest sempre novo), que abriria outro PR | `paths-ignore: k8s/overlays/**` no `publish-image.yml`, antes do primeiro run |
| 41 | **(2.6b)** A variável `DEPLOY_APP_CLIENT_ID` foi gravada com o texto do exemplo (`Iv23…`), e depois com o **App ID** (um número) | O comando de exemplo trazia o valor encurtado, e foi colado como estava; o App ID e o Client ID ficam lado a lado na página do App | Funciona: o GitHub aceita os dois como emissor do JWT do App, e o PR #87 saiu assim. A action recomenda o Client ID (`Iv23li…`, em *General* do App): trocar é um `gh variable set` (variável não é segredo: o `gh variable list` mostra o valor) |
| 42 | **(2.6b)** Logo depois do merge do PR de deploy, a Application estava `Synced`/`Healthy`, e o cluster ainda rodava a imagem antiga | `Synced` compara com a revisão que o Argo CD **já viu**; o polling (~3 min) ainda não tinha encontrado o commit novo | Conferir `status.sync.revision` e o digest do Deployment, não o `Synced` (como reproduzir, passo 22). Dois minutos depois, o polling sincronizou sozinho |
| 43 | **(2.6b)** O PR de deploy #101 entrou em conflito no `kustomization.yaml` do overlay | Dois PRs de deploy abertos ao mesmo tempo (o #99, da imagem do `cb40f78`, e o #101, do `3d8ef85`) trocam as mesmas duas linhas; o #99 foi mergeado depois que o #101 já existia | Resolvido ficando com o lado do #101, a imagem mais nova, conferida no log de cada publicação. Depois, o job `deploy-pr` fecha os PRs de deploy antigos ao abrir um novo (`close-stale-deploy-prs.sh`, testado com um `gh` falso; 6 mutações reprovando, entre elas fechar um PR humano, fechar o mais novo num Re-run e não apagar a branch) |
| 44 | **(2.6b)** A primeira versão do `close-stale-deploy-prs.sh` prometia, no comentário, que um erro do `compare` deixaria o PR aberto; com `set -euo pipefail`, o erro **derrubava o script** | `set -e` encerra o script no primeiro comando com falha, inclusive dentro de `$(...)`. O job ficaria vermelho depois de o PR novo já ter sido aberto, e um Re-run nunca retomaria a limpeza (ele sai cedo no "PR já aberto"). O teste não pegou porque o `gh` falso nunca falhava. Achado pela revisão por IA do #103, mergeado 2 min depois do comentário, sem lê-lo | Sem `set -e`: cada comando que pode falhar é conferido, e a falha vira `::warning::`, deixa o PR em dúvida aberto e segue para o próximo; o script sempre sai com 0. O `gh` falso do teste passou a falhar em cada etapa (listar, `compare`, fechar). **Prova:** o script do #103 reprova 4 dos testes novos; 10 mutações reprovando (cada falha derrubando o script, sem validar o commit, os argumentos do workflow trocados e as travas originais). Uma mutação sobreviveu na primeira rodada: a validação nova do commit também barrava o caso do filtro de prefixo, e o teste foi trocado para isolar cada trava |

---

## 📊 Resultados obtidos

**2.1 — cluster local e o primeiro Deployment**

| Experimento | Resultado |
|---|---|
| Instalação | `kubectl` 1.37.2 e `kind` 0.33.0, os dois com o SHA-256 conferido (`OK`) |
| `kind create cluster` | 3 nós `Ready` (1.37.0, Debian 13, containerd 2.3.4); a API em `127.0.0.1:<porta>` |
| Pods do sistema | apiserver, etcd, scheduler e controller-manager no control-plane; `kube-proxy` e `kindnet` um por nó; os 2 `coredns` no control-plane (toleram o taint e nasceram antes dos workers) |
| Deployment com 2 réplicas | Um pod em cada worker; nenhum no control-plane |
| Imagem do GHCR por digest | Baixada pelo kubelet em 10,8 s (131 MB, pacote público, sem credencial); nas reinicializações, "already present on machine" |
| O ciclo de falha | `ContainerCreating` → `Running` (`READY 1/1` por ~2 s) → `Error` → `CrashLoopBackOff`, com a espera entre tentativas crescendo |
| Diagnóstico | Exit code 1; eventos sem erro do lado do Kubernetes; log: `DATABASE_URL` e `JWT_SECRET` ausentes |
| `delete` dos 2 pods | 2 pods novos em ~5 s, mesmo ReplicaSet, IPs novos, `RESTARTS` do 0 |
| `scale --replicas=3` + `diff` + `apply` | O 3º pod no worker que já tinha um; o `diff` mostrou o drift (3 × 2); o `apply` voltou para 2, tirando um pod do worker com dois |


**2.2 — banco, configuração e migração**

| Experimento | Resultado |
|---|---|
| Secrets por comando, valores aleatórios | `taskflow-db` e `taskflow-api` (`Opaque`); `base64 -d` mostrou a senha em claro |
| Postgres (StatefulSet) | `postgres-0` no `taskflow-worker2`: `Running` aos 11 s e `1/1` aos 16 s (o *initdb*); PVC `data-postgres-0` `Bound` a um PV de 1 GiB criado 2 s depois, com o pod |
| Job de migração | As 20 migrações aplicadas em 20 s (com o download da imagem `taskflow-migrate`); `Complete 1/1`; o pod ficou `Completed` |
| API | `kubectl apply` criou o ReplicaSet `6b456c7c95` (2/2 prontos, 0 reinícios); o `7c6999f7c` ficou com 0; EndpointSlice com os 2 IPs; logs em JSON com o nome do pod no `hostname` |
| De fora (`port-forward`) | `/health/ready` com `database: up`; cadastro 201, conferido com `psql` no pod do banco; `/docs` 404 (`NODE_ENV=production`) |
| `postgres-0` apagado | Voltou com o mesmo nome em 8 s, sem *initdb*, no mesmo PVC (10 min × 8 s); o cadastro continuava lá; a API reconectou sozinha (`database: up`), sem reiniciar |
| `test-images.spec.ts` | Confere também o Postgres do manifesto (tag do compose + digest). **Mutação:** `postgres:18.6` no manifesto → o teste falha dizendo a versão esperada |


**2.3 — troca de versão sem perder requisição**

| Experimento | Resultado |
|---|---|
| Linha de base: `rollout restart` sob ~185 req/s, sem probes nem drenagem | **32 falhas** em 16.655 (22 `connection refused` em ~1 s, depois 10 `request timeout`); ~4 s sem nenhuma requisição concluída; os 2 pods velhos apagados em ~1,5 s; `successfully rolled out` |
| Grupo de controle: carga sem rollout | 0 falhas em 17.590: as falhas vinham do rollout, não da carga |
| Consumo (cgroup) | Pico de 183 MiB no boot; ~110 MiB sob carga; ~0,04 núcleo por pod (diferença de `usage_usec` em ~95 s); Postgres 26 MiB (pico 34 MiB) |
| `apply` da 2.3 | `Warning` do Pod Security só no Postgres (4 regras do `restricted`); Job de migração com disco somente leitura: `No pending migrations to apply`; API `uid=1000`, `touch` recusado (`Read-only file system`) |
| 2.3 completa: `rollout restart` sob carga | **0 falhas** em 17.610; pod novo `0/1` por ~2 s antes de `1/1`; só então um velho em `Terminating`; o velho termina `Completed` (exit 0) 5 s depois: a drenagem |
| Só a drenagem desligada (`SHUTDOWN_DRAIN_MS=0`) | **11 falhas** em 17.339, em duas rajadas (uma por pod velho, ~3 s de intervalo); `Terminating` → `Completed` em ~1 s |
| Versão quebrada (`JWT_SECRET` curto) sob carga | Pod novo em `CrashLoopBackOff` (esperas 10/20/40/80 s); os 2 velhos `1/1` o tempo todo; **0 falhas** em 17.650; `exceeded its progress deadline` aos 120 s |
| `rollout undo` | O ReplicaSet anterior reativado: os mesmos 2 pods (4 min de idade, 0 reinícios), o quebrado removido |
| `k8s-api-manifest.spec.ts` | 5 testes. **Mutações:** grace 15 s (abaixo do watchdog de 20 s), liveness em `/health/ready` e `LOG_PRETTY=true` no ConfigMap, todas reprovando |


**2.4 — Kafka, relay e consumers**

| Experimento | Resultado |
|---|---|
| Kafka (`apply`) | Sem `Warning` do Pod Security (perfil `restricted`, disco somente leitura com 3 `emptyDir`); `1/1` em 17 s; `Kafka Server started` |
| Job `kafka-topics` | 4 tópicos; `task-events.v1` com 3 partições, `Leader: 1`, retenção de 7 dias |
| Workers (`apply`) | 5 pods `1/1` (2 relay, 2 notifications, 1 reports), sem `Warning`; logs `conectado`; broker com o `notifications` em 2 + 1 partições |
| Ponta a ponta | Uma tarefa → `total: 1` no `reports` e a notificação da Bia, em menos de 3 s |
| Kafka fora (`scale --replicas=0`) | 20 × `201`; 20 pendentes na outbox; `total` parado em 1; clientes com `Failed to resolve 'kafka:9092'`; consumer com `session timed out after 30021 ms` |
| Kafka de volta (mesmo PVC) | Relay: `Publicação restabelecida após 1 falha(s)`; outbox com 0 pendentes; offsets 5 + 8 + 8 = 21 nos dois grupos, `LAG` 0; **21 tarefas, 21 efeitos** em cada consumer |
| 4 réplicas, 3 partições | `--members`: 1 + 1 + 1 + **0** |
| Rollout dos consumers no meio de 30 tarefas | Pods trocados às 03:43:40, eventos de 03:43:33 a 03:43:42; **81 eventos, 81 efeitos** em cada consumer |
| Memória (`memory.peak`) | Kafka: 332 MiB ocioso, 494 MiB de pico → request 512Mi, limit 1Gi. Workers: 115–124 MiB → request 128Mi, limit 256Mi |
| Testes | `k8s-workers-manifest.spec.ts` (4) e o `test-images.spec.ts` vigiando o Kafka do cluster. **Mutações:** partições, retenção e `cleanup.policy` só no cluster; `KAFKA_BROKERS` inválido; entrypoint inexistente; grace de 15 s; `apache/kafka:4.3.0`; todas reprovando |

**2.5 — entrada, escala, manutenção e rede**

| Experimento | Resultado |
|---|---|
| Plataforma | CRDs da Gateway API v1.6.3 standard (após os problemas 21 e 22); Envoy Gateway v1.10.0; cloud-provider-kind v0.12.0 só como LoadBalancer; metrics-server v0.9.1 |
| Gateway | `GatewayClass envoy` `ACCEPTED`; `Gateway taskflow` `PROGRAMMED`, IP `172.19.0.5`; `200` em `taskflow.local`, `404` do Envoy em `outro.local` |
| IP compartilhado (antes da correção) | Sua máquina gastou o limite (6 × `400`, 3 por réplica); o relay, **pelo Envoy**, recebeu `429` nas três; direto na API, `400` |
| Depois da imagem `074de6f` + `TRUST_PROXY_HOPS=1` | O relay pelo Envoy: `400` nas três (balde próprio). Direto na API com IPs inventados: 10 × `400`, a brecha |
| NetworkPolicy | Antes: relay → API, API → Kafka, notifications → API **ABERTA**. Depois: as três **BLOQUEADA (timeout)**; relay → Postgres ABERTA; Gateway → API `200`; a falsificação direta: `download timed out` |
| Fluxo inteiro com as políticas | Uma tarefa pelo Gateway: 82 no `project_stats` e 82 notificações (eram 81) |
| HPA (rampa até 1.200 req/s) | 2 → **4** (CPU 149%) → **5**, e de volta a 2 um pod por minuto depois da janela de 2 min; **0 falhas em 271.499** (~1.005 req/s em média); 5 réplicas em 3 + 2 nós |
| Drain com o PDB (2 pods da API no nó) | 1º despejo imediato; 2º com `would violate the pod's disruption budget`, esperou o substituto; **0 falhas em 17.609** |
| Rollout pela borda (carga entrando no Envoy) | **0 falhas em 17.450**; latência média 1,15 ms (direto no Service: 0,76 ms) |
| `kubectl top` | API com 84–86 Mi de *working set* (o cgroup da 2.3 mostrava ~110 MiB com o cache de arquivos) |
| Testes | `k8s-api-manifest.spec.ts` com 4 guardas novas. **Mutações:** `replicas` de volta, `minReplicas: 1`, sem `nodeTaintsPolicy`, sem o `default-deny`, API aberta ao namespace: todas reprovando |

**2.6a — Kustomize e validação**

| Experimento | Resultado |
|---|---|
| `kubectl diff -k` antes do primeiro `apply` | Só os nomes dos ConfigMaps (com hash) e o rótulo `component: worker` nos 3 workers: o bloco comum como patch gera o mesmo manifesto que estava repetido |
| `apply -k` | Rollout da API e dos 3 workers (o nome do ConfigMap mudou); ConfigMaps antigos apagados à mão |
| `LOG_LEVEL=debug` e de volta | Hash `72bcc9httf` → `7g5kct6cfc`: rollout **só da API**, `printenv` = `debug`, workers `unchanged`; de volta a `info`, o mesmo `72bcc9httf` (`unchanged`) |
| `local` × `prod` renderizados | Diferem só no HPA (2–5 × 3–10) e na regra `load-test` da NetworkPolicy |
| `npm run k8s:validate` | 23 objetos válidos em cada ambiente, `Skipped: 0` (inclusive `Gateway`, `GatewayClass` e `HTTPRoute`). **Mutações:** `readinesProbe` (3 inválidos) e `port: "oitenta"` no `HTTPRoute` (1 inválido) |
| Testes | `k8s-overlays.spec.ts` (5) e os de manifesto adaptados (18 no total). **Mutações:** digest de volta na base, overlay sem o digest da migração, worker sem o rótulo, bloco comum com outra imagem: todas reprovando |

**2.6b — GitOps**

| Experimento | Resultado |
|---|---|
| Argo CD v3.6.4 | 7 componentes `Running` em ~1 min; o *patch* mais novo da linha 3.6 (o 3.6.3 corrige 4 HIGH no próprio Argo CD), escolhido acima da regra das duas semanas |
| A Application `taskflow` | `Synced`/`Healthy` na revisão `9d03297`, a mesma da `origin/main`; 23 recursos adotados |
| `selfHeal` | Escala para 4 desfeita antes do primeiro quadro do `watch`; NetworkPolicy do Kafka recriada em 4 s |
| Ondas e hooks (testados pela branch) | `taskflow-migrate` (3 s, `No pending migrations`) e `kafka-topics` (10 s) como hooks; o Job `taskflow-migrate-074de6f` podado |
| Plataforma (*app of apps*) | 4 filhas adotadas com sincronização manual e sonda na entrada (`200` durante o sync do Envoy Gateway); o metrics-server falhou no seletor e foi recriado; depois, todas automáticas, atualizadas pela raiz a partir do commit |
| Ao fim | 6 Applications `Synced`/`Healthy` |
| O primeiro run do `deploy-pr` | 12 s; o PR #87 aberto por `app/taskflow-deploy-cassio`, com os 9 checks rodando (o token do App dispara workflows) e verdes. Depois do merge, **nenhuma** publicação nova: sem loop |
| O primeiro deploy automático | Merge às 07:20:18 → Argo CD na revisão `fdc6213` às 07:22:28 → hooks às 07:22:37 → `Succeeded` às 07:23:07 → últimos pods novos às 07:23:21: **~3 min**, a imagem `@sha256:4ef30441…` na API e nos workers, sem `kubectl apply` |
| Testes | `k8s-sync-order.spec.ts` (5) e `set-image-digest.spec.ts` (4). **Mutações:** a API antes da migração, o Job sem `BeforeHookCreation`, o namespace na onda 0 e a troca de digest por prefixo (que trocaria também a migração): todas reprovando. `actionlint` limpo no `publish-image.yml` |

---

## 🔄 Como este módulo evoluiu com o projeto

| Antes | Hoje | Por quê |
|---|---|---|
| A imagem publicada no GHCR, sem ninguém para rodá-la | **(2.1)** Um cluster local reproduzível (arquivo versionado, versão fixada) rodando a imagem por digest | O fim do pipeline precisa de um orquestrador: réplicas, troca de versão, tráfego só para o que está pronto |
| A API em `CrashLoopBackOff`, sem configuração nem banco | **(2.2)** Postgres num StatefulSet com volume, ConfigMap no Git e Secrets fora dele, migração como Job, e a API atrás de um Service | O deploy completo de um serviço com estado: a ordem banco → migração → API, e cada tipo de objeto no seu papel |
| A versão do Postgres em três lugares (compose, testes, smoke) | **(2.2)** Quatro, com o manifesto, e o `test-images.spec.ts` vigiando os quatro | O Dependabot não lê manifestos do Kubernetes: sem o teste, o cluster ficaria numa versão e o resto em outra |
| Pod "pronto" = container iniciado; rollout derrubando 32 de 16.655 requisições | **(2.3)** Três probes, `maxUnavailable: 0`, drenagem de 5 s: 0 falhas, medido; versão quebrada sem derrubar nada | O `/health/ready` e o graceful shutdown do Módulo 01 ganharam quem os consuma, e cada peça foi provada isolada |
| Sem `resources` nem `securityContext` | **(2.3)** Recursos a partir do cgroup medido; não-root, disco somente leitura, sem capabilities; Pod Security no namespace | O scheduler só decide bem com requests reais; o perfil `restricted` é verificado pelo API server, não pela boa vontade |
| O fluxo de eventos só no compose | **(2.4)** Kafka num StatefulSet, tópicos como Job, relay e consumers como Deployments da mesma imagem, sem probes (ADR-0014) | A outbox provada onde ela importa: broker fora, escrita aceita, nenhum evento perdido |
| A versão do Kafka e os tópicos só no compose | **(2.4)** Também no cluster, com os testes vigiando a imagem (tag + digest) e o contrato dos tópicos (partições, retenção) | Tópico é contrato: dois lugares com a mesma definição precisam de quem os compare |
| Acesso só por `port-forward`; rede plana; 2 réplicas fixas | **(2.5)** Gateway API com IP de LoadBalancer; NetworkPolicy negando por padrão; HPA de 2 a 5; PDB e espalhamento obrigatório | A entrada, a escala e a manutenção de um cluster real, cada uma medida com carga e sem erro |
| O rate limit "por IP" sem considerar proxy | **(2.5)** `TRUST_PROXY_HOPS` na app + NetworkPolicy na rede, com a falha e a brecha medidas antes de cada correção | Confiar num header é decisão de aplicação **e** rede; uma sem a outra é um buraco |
| Arquivos aplicados um a um; digest em 5 lugares; ConfigMap sem rollout; workers repetidos | **(2.6a)** Kustomize: base + overlays, `images:` por ambiente, ConfigMaps com hash, bloco comum como patch, validação estrita no CI | O que era lembrança de alguém virou estrutura: a versão num lugar, a configuração que reinicia sozinha, o manifesto inválido barrado antes do cluster |
| `kubectl apply` à mão, drift parado, ordem por `kubectl wait`, digest trocado à mão, plataforma fora do repositório | **(2.6b)** Argo CD: o cluster segue a `main` (`selfHeal`, `prune`), ondas e hooks, *app of apps* em projeto próprio, e o PR de deploy aberto por um GitHub App | O deploy vira um merge revisado; o Git diz o que está rodando, e o que não está no Git não fica no cluster |
| Módulo planejado "para um ambiente Linux dedicado" | Feito no Linux de desenvolvimento, com kind | O kind roda o Kubernetes oficial em containers: não precisa de máquina dedicada |

---

## 🚧 Limitações e próximos passos

- **Secrets criados à mão:** num cluster novo, alguém precisa rodar o `kubectl create secret` (e guardar os valores
  fora), e o Argo CD não os conhece. O caminho de produção é o External Secrets Operator lendo de um cofre, ou Sealed
  Secrets/SOPS no Git.
- **O bootstrap do GitOps é manual:** a instalação do Argo CD (as imagens dele por tag, como o projeto as publica) e o
  `kubectl apply -f k8s/argocd/` das raízes. Daí em diante, tudo vem do Git.
- **O balanceador do kind vive fora do cluster:** o cloud-provider-kind é um processo na máquina; um reboot derruba a
  entrada até alguém subi-lo de novo.
- **Um PR de deploy por merge que muda código:** o build não é reproduzível, e toda publicação gera um digest novo
  (documentação já não publica). Agrupar, ou o Image Updater no ambiente local, é o caminho se o volume incomodar.
  Abertos ao mesmo tempo, o mais novo fecha os antigos; resta uma janela curta, entre o publish e o fechamento, em que
  alguém ainda poderia mergear o antigo.
- **Sem webhook:** o Argo CD descobre um commit novo por polling (~3 min, medido no primeiro deploy). Com um webhook
  do GitHub, seriam segundos; aqui o GitHub não alcança o cluster do kind.
- **Jobs criados à mão ficam:** o `prune` só apaga o que o Argo CD aplicou; o Job de migração da 2.2 e as cargas do
  k6 continuam no cluster até alguém apagá-los.
- **Postgres sem backup, sem réplica e como root:** um pod, um disco local, `RECLAIM POLICY: Delete`, e a imagem
  oficial rodando com o usuário padrão. Em produção, um banco gerenciado (ou um operador como o CloudNativePG).
  Por isso o namespace fica em `enforce: baseline`, com o `restricted` só avisando: endurecer o Postgres (uid 999,
  `fsGroup` no volume) libera o `enforce: restricted`.
- **Recursos medidos com o caminho mais barato:** o `/health/live` não toca o banco nem o bcrypt. O dimensionamento
  real vem das métricas de produção (ou de um VPA em modo recomendação), não de um teste local.
- **Readiness depende do banco:** com o Postgres fora, todas as réplicas saem do Service ao mesmo tempo, e o cliente
  recebe `connection refused` em vez de um 503 com mensagem (decisão consciente; ver "Três probes").
- **O espalhamento vale só no agendamento:** depois de um drain ou de uma descida do HPA, as réplicas podem ficar no
  mesmo nó até um rollout (medido). Em produção, o descheduler.
- **StatefulSets presos ao nó:** o volume local-path do `kafka-0` e do `postgres-0` é uma pasta de um nó; um drain
  desse nó os deixa `Pending` até ele voltar. Num cluster real, discos de rede (EBS, PD) acompanham o pod para outro nó
  da mesma zona.
- **Rate limit por réplica:** o limite real é o configurado vezes o número de réplicas (6/min com 2), e cresce com o
  HPA. Em produção, *storage* compartilhado (Redis).
- **Sem regra de saída (Egress):** as NetworkPolicies controlam só quem **entra**; um pod comprometido ainda abre
  conexão para fora. Restringir a saída exige liberar o DNS e cada destino.
- **Sem TLS na borda:** o listener do Gateway é HTTP. Certificado (cert-manager + listener HTTPS) fica para depois.
- **Consumers sem escala automática:** o sinal deles é o lag, não a CPU (KEDA), e o teto é o número de partições.
- **O nome do Service do Envoy no `k6-rollout-gateway.yaml`** é gerado pelo Envoy Gateway (hash de `namespace/nome` do
  Gateway): estável enquanto o Gateway não for renomeado.
- **Telemetria desligada no cluster** (`OTEL_SDK_DISABLED`): ainda não há coletor lá dentro. Com isso, ninguém vê
  no cluster o backlog da outbox, o lag dos consumers nem as reentregas: os alertas `OutboxStalled` e
  `ConsumerLagHigh` existem só no Prometheus do compose. É a lacuna aceita pelo ADR-0014 (workers sem probes).
- **Kafka de um nó só:** sem réplica (RF 1), um broker fora para o fluxo de eventos inteiro (a outbox segura a
  escrita, mas os efeitos param). Em produção, 3 brokers, RF 3, `min.insync.replicas` 2, num operador (Strimzi) ou
  num serviço gerenciado (MSK, Confluent Cloud).
- **Push desligado no cluster:** sem `PUSH_QUEUE_URL`, o `notifications` grava a notificação e não enfileira o push
  (não há SQS no cluster; o fluxo com LocalStack é o do Módulo 13.7).
- **O overlay `prod` é só validado:** renderiza e passa no schema, mas nunca foi aplicado num cluster de produção.
- **Erro de boot fora do JSON:** o que acontece antes de o pino assumir sai em texto.
- **Cluster local, de um computador:** sem alta disponibilidade do control-plane (um nó só) nem nós em zonas
  diferentes. Os conceitos são os mesmos de um cluster gerenciado (EKS, GKE); a operação do control-plane, não.

---

## ✅ Checklist

- [x] `kubectl` e `kind` instalados em versão fixa, com checksum conferido (2.1)
- [x] Cluster de 3 nós a partir de um arquivo versionado, com a versão do Kubernetes fixada por digest (2.1)
- [x] Namespace próprio e o primeiro Deployment, com a imagem por digest (2.1)
- [x] Um `CrashLoopBackOff` diagnosticado com `get`, `describe`, `events` e `logs` (2.1)
- [x] Reconciliação observada: pods recriados, escala, drift e o `apply` como fonte da verdade (2.1)
- [x] Postgres num StatefulSet com volume persistente, provado apagando o pod (2.2)
- [x] ConfigMap no Git e Secrets fora dele; a `DATABASE_URL` montada a partir do Secret (2.2)
- [x] Migração como Job, com nome por commit e a ordem garantida por `kubectl wait` (2.2)
- [x] A API respondendo por um Service, com o primeiro rolling update (2.2)
- [x] Linha de base medida com carga dentro do cluster: 32 falhas num rollout sem probes (2.3)
- [x] Startup, liveness e readiness, cada uma na rota certa, travadas por teste (2.3)
- [x] Rolling update sem erro (0 falhas, medido) e a drenagem provada isolada (11 → 0) (2.3)
- [x] Recursos a partir do consumo medido no cgroup; sem limit de CPU, por decisão (2.3)
- [x] Não-root, disco somente leitura, sem capabilities, seccomp; Pod Security no namespace (2.3)
- [x] Versão quebrada sem derrubar nada, `progressDeadlineSeconds` e `rollout undo` (2.3)
- [x] Kafka num StatefulSet KRaft, com o endereço anunciado pelo DNS do pod, no perfil `restricted` (2.4)
- [x] Tópicos como Job, com o contrato comparado ao do compose por teste (2.4)
- [x] Relay e consumers como Deployments da mesma imagem; sem probes, com o porquê no ADR-0014 (2.4)
- [x] Kafka fora do ar: escrita aceita, outbox acumulando e nenhum evento perdido (21 → 21) (2.4)
- [x] Partições × réplicas e rollout de consumer sem efeito duplicado (81 → 81) (2.4)
- [x] A entrada pela Gateway API (Envoy Gateway), com IP de LoadBalancer e cada ferramenta num papel só (2.5)
- [x] O IP do cliente atrás do proxy corrigido (`TRUST_PROXY_HOPS`) e a brecha que ele abre fechada pela rede (2.5)
- [x] NetworkPolicy negando por padrão, com o bloqueio provado antes e depois (2.5)
- [x] HPA de 2 a 5 sob rampa de carga, sem erro, com subida rápida e descida lenta (2.5)
- [x] PDB e espalhamento obrigatório, com um drain sob carga sem erro (2.5)
- [x] Kustomize: base + overlays `local` e `prod`, digest num lugar só, ConfigMaps com hash e o bloco dos workers como patch (2.6a)
- [x] Manifestos validados no CI (kubeconform estrito, Kubernetes 1.37 + CRDs), com mutações reprovando (2.6a)
- [x] Argo CD seguindo a `main`, com `selfHeal` e `prune` provados (2.6b)
- [x] A ordem por ondas e a migração como hook, testadas (2.6b)
- [x] A plataforma como *app of apps*, em projeto próprio, com a adoção revisada (2.6b)
- [x] O PR de deploy por um GitHub App, sem loop do CD (2.6b)
- [x] O primeiro deploy automático: do merge ao cluster em ~3 min, com a migração antes da API, sem `kubectl` (2.6b)

### Perguntas de entrevista (2.1)

- **"O que é um Pod, e por que não se cria Pod direto?"** A menor unidade (containers que compartilham rede e
  ciclo de vida). Sozinho, ninguém o recria: usa-se um controller (Deployment) que mantém as réplicas.
- **"Deployment × ReplicaSet?"** O ReplicaSet mantém N cópias de um template; o Deployment gerencia versões,
  criando um ReplicaSet por template e transferindo as réplicas.
- **"O pod está em `CrashLoopBackOff`. O que você faz?"** `get` (o estado), `describe` (exit code e eventos),
  `get events` (o que o Kubernetes fez), `logs` (o porquê; `--previous` se ele já reiniciou e está rodando). Exit 1
  é o processo; 137 é SIGKILL (memória, probe).
- **"Por que o Kubernetes é declarativo?"** Grava-se o estado desejado; controllers reconciliam continuamente.
  Resiste a falhas (o que some é recriado) e deixa o Git como fonte da verdade.

### Perguntas de entrevista (2.2)

- **"StatefulSet × Deployment?"** Identidade estável, um volume por réplica que sobrevive ao pod, ordem. Para banco e
  broker; Deployment para o que não tem estado.
- **"Secret do Kubernetes é seguro?"** É base64, não cifra. Segurança vem de RBAC, cifra do etcd no disco e de o valor
  vir de um cofre (External Secrets) ou ir cifrado (Sealed Secrets/SOPS); nunca em texto no Git.
- **"Por que a migração é um Job, e não um initContainer da API?"** O initContainer roda em CADA réplica, a cada
  pod novo: corrida entre réplicas e DDL a cada escala. O Job roda uma vez, antes, e falha o deploy se falhar.
- **"Por que o Job tem nome novo a cada versão?"** O template de um Job é imutável; e o nome com o commit vira o
  histórico de qual migração rodou com qual versão.
- **"O que acontece com os dados se o pod do banco morrer? E se apagarem o PVC?"** O pod volta e monta o mesmo disco;
  apagar o PVC (com `Delete`) apaga o disco. Por isso `Retain` e backup.

### Perguntas de entrevista (2.3)

- **"Como você garante deploy sem downtime no Kubernetes?"** Três peças, cada uma para um lado: readiness (o pod novo
  só recebe tráfego quando responde), `maxUnavailable: 0` com `maxSurge` (nunca abaixo da capacidade) e drenagem no
  encerramento (o velho continua atendendo enquanto a remoção se propaga). E medir: aqui, 32 falhas → 0.
- **"Se tem readiness, para que drenagem?"** No encerramento, o SIGTERM e a saída do Service acontecem em paralelo, e
  cada kube-proxy aplica a remoção um pouco depois. Medido: sem drenagem, 11 falhas; com, 0.
- **"Liveness × readiness × startup?"** Liveness reinicia (processo travado); readiness tira do tráfego (não pode
  atender agora); startup protege o boot. Liveness nunca olha dependência, senão um banco fora vira *restart storm*.
- **"Por que você não põe limit de CPU?"** CPU é comprimível; o limit causa *throttling* por janela de 100 ms mesmo
  com o nó ocioso, e isso vira p99 alto. Memória não é comprimível, então tem limit (OOMKill previsível).
- **"Como você escolheu requests e limits?"** Medindo: `memory.peak` e `cpu.stat` do cgroup sob carga. O request
  cobre o pico do boot; o limit tem folga para as rotas caras. Em produção, a partir das métricas (ou do VPA).
- **"O deploy subiu uma versão quebrada. O que acontece?"** Com `maxUnavailable: 0`, nada sai do ar: o pod novo nunca
  fica pronto, os velhos continuam, o `progressDeadlineSeconds` marca o rollout como falho e o pipeline avisa. O
  rollback (`rollout undo`, ou `git revert` em GitOps) reativa o ReplicaSet anterior.
- **"Que `securityContext` você usa?"** Não-root conferível (uid numérico), disco somente leitura, sem capabilities,
  sem escalada de privilégio, seccomp `RuntimeDefault` e sem token da ServiceAccount; com o Pod Security Admission
  no namespace para o API server recusar o que fugir disso.

### Perguntas de entrevista (2.4)

- **"O Kafka caiu. O que acontece com os eventos?"** Nada se perde: a API grava o evento na outbox, na mesma transação
  da escrita, e continua respondendo (aqui, 20 × 201 com o broker fora). O relay publica quando o broker volta. O
  custo é a consistência eventual: os efeitos (notificação, relatório) atrasam.
- **"Como um cliente Kafka acha o broker dentro do Kubernetes?"** O bootstrap usa o Service (`kafka:9092`); o broker
  devolve o endereço anunciado, que precisa ser alcançável de qualquer pod: o DNS estável do StatefulSet
  (`kafka-0.kafka.<ns>.svc`), injetado pela downward API.
- **"Se eu tenho 3 partições e 4 consumers?"** Um fica ocioso: dentro de um grupo, cada partição é de um consumer só,
  e é isso que garante a ordem por chave. Partição é o teto do paralelismo.
- **"Seu consumer é exactly-once?"** A entrega é at-least-once (um rebalance pode reentregar o que não foi commitado);
  o **efeito** é exactly-once porque o consumer é idempotente. Prova: 81 eventos, 81 efeitos, com rollout no meio.
- **"Como você faz health check de um worker Kafka?"** Pelo resultado, não por uma rota: lag do consumer medido no
  broker e backlog da outbox. O processo que morre o kubelet reinicia; o consumer travado sai do grupo pela sessão.
  Uma liveness que só prova que o event loop responde diria "vivo" com a fila parada (ADR-0014).
- **"Por que não um Deployment para o Kafka?"** Identidade estável (o endereço anunciado) e um disco por broker que
  sobrevive ao pod; em produção, um operador (Strimzi) ou um serviço gerenciado.

### Perguntas de entrevista (2.5)

- **"Ingress ou Gateway API?"** Gateway API: o `Ingress` está congelado (o que falta vira anotação de cada controller)
  e o ingress-nginx foi aposentado. A Gateway API separa papéis em objetos (`GatewayClass`, `Gateway`, `HTTPRoute`),
  validados e portáveis entre implementações.
- **"Como o cliente tem IP num cluster?"** Um Service `LoadBalancer`; numa nuvem, o *cloud controller manager* cria o
  balanceador; no kind, o cloud-provider-kind faz esse papel.
- **"Seu rate limit é por IP. Atrás de um proxy, que IP é esse?"** O do proxy, para todo mundo, se a app não confiar
  no `X-Forwarded-For`. Confiar com **número** de saltos (nunca `true`, que deixaria o cliente forjar), e só com a rede
  garantindo que apenas o proxy chega à app. Medido aqui: os dois lados do problema.
- **"Como funciona NetworkPolicy?"** Quem aplica é o CNI; as políticas se somam; `default-deny` + liberações por
  label. Bloqueio aparece como timeout. Um CNI sem suporte aceita e ignora: prove o bloqueio.
- **"Como o HPA decide?"** CPU média em porcentagem do **request** (sem request, não funciona), com `behavior`
  assimétrico: sobe rápido, desce devagar, para não oscilar. E o `replicas` sai do manifesto, senão o deploy briga com
  o HPA.
- **"O que é PodDisruptionBudget?"** Um limite para interrupções **voluntárias** (drain, upgrade), respeitado pela
  Eviction API: o drain espera o substituto em vez de derrubar o serviço. Não protege de falha de nó.
- **"Por que meus pods ficaram todos num nó?"** O scheduler decide uma vez; espalhamento e afinidade valem no
  agendamento. Reagendar (rollout) ou descheduler.

### Perguntas de entrevista (2.6a)

- **"Kustomize ou Helm?"** Para os nossos manifestos, Kustomize: YAML do Kubernetes de verdade (lê e valida como
  está), cada ambiente uma lista de diferenças. Helm para instalar software de terceiros, que vem como chart.
- **"Mudei o ConfigMap e nada aconteceu. Por quê?"** O ambiente é lido no start do container. Com o
  `configMapGenerator`, o nome ganha um hash do conteúdo; mudou o conteúdo, mudou o nome, mudou o template do pod, e o
  rollout acontece. E a mesma configuração gera sempre o mesmo nome.
- **"Como você promove uma versão de dev para prod?"** Copiando o **digest** que rodou no dev para o overlay do prod,
  num PR: a mesma imagem, byte a byte, nunca um build novo.
- **"Como você valida manifestos no CI?"** Renderizando cada ambiente e validando com o kubeconform contra o schema
  da versão do cluster e dos CRDs, em modo estrito: campo desconhecido reprova (o `kubectl apply` o descartaria em
  silêncio).

### Perguntas de entrevista (2.6b)

- **"O que é GitOps?"** O cluster segue o Git: um controller dentro do cluster (Argo CD, Flux) compara o que está no
  repositório com o que está rodando e aplica a diferença. O deploy vira um merge, o drift some, e o rollback é um
  `git revert`. O CI não precisa de credencial do cluster.
- **"Como você garante a ordem banco → migração → API?"** Ondas de sincronização e a migração como hook: o Argo CD só
  aplica a API depois do hook terminar com sucesso; uma migração que falha para a sincronização.
- **"O Argo CD tem acesso de administrador ao cluster. Isso não é perigoso?"** É, por isso cada aplicação fica num
  `AppProject` que limita repositórios, namespaces e tipos de objeto de cluster. Sem isso, um PR viraria acesso de
  administrador.
- **"Como o pipeline atualiza a versão no Git sem entrar em loop?"** Um PR (por um GitHub App, porque o `GITHUB_TOKEN`
  não dispara workflows) e um filtro no gatilho da publicação: commits que só mudam o overlay não publicam imagem.
- **"Dois PRs de deploy na fila. Qual vale?"** O mais novo: a imagem dele é de um commit posterior e já contém tudo o
  que o antigo levaria. Mergear o antigo depois deixa o novo em conflito. Aqui, o PR novo fecha os antigos ao ser
  aberto, mas só os do próprio App e só os de commits **ancestrais** do novo, perguntado ao Git (API `compare`), e não
  deduzido da ordem: um Re-run de uma publicação antiga não pode fechar o deploy mais recente.
- **"Você adotou componentes já instalados num GitOps. O que pode dar errado?"** Nomes diferentes (duplicação: resolvida
  com o mesmo release name) e campos imutáveis diferentes (o seletor do metrics-server: a sincronização falhou no meio e
  derrubou as métricas). Revisar o diff com sincronização manual antes de ligar o automático.
- **"Polling ou webhook no GitOps?"** Polling funciona sempre (o controller puxa do Git), mas atrasa: aqui, ~3 min do
  merge ao início da sincronização. O webhook avisa no push e tira a espera, mas exige que o GitHub alcance o Argo CD
  (um endpoint exposto e autenticado). Na prática, os dois: o webhook para a velocidade, o polling para quando o
  webhook falhar.
- **"Como você sabe que o deploy chegou?"** Não pelo `Synced`: ele compara com a revisão que o controller já viu, e
  logo depois do merge pode ser a anterior. Pela revisão sincronizada (o commit da `main`), pelo digest no Deployment e
  pelos pods novos (com o hook de migração rodado antes).
- **"O que o `prune` do Argo CD apaga?"** Só o que ele aplicou e saiu do Git (rastreado por um rótulo). O que foi criado
  à mão (Secrets, Jobs de teste) ele não conhece e não toca, de propósito: o GitOps não apaga o que não é dele.

---

**Anterior:** [Módulo 01 — Observabilidade](01-observabilidade.md) ·
**Próximo:** [Módulo 03 — CI/CD com GitHub Actions](03-ci-cd-github-actions.md)
