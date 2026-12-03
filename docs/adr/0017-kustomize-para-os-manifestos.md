# ADR-0017: Kustomize, e não Helm, para os manifestos do TaskFlow

- **Status:** Aceito
- **Decisão:** 03/12/2026 (Módulo 02, etapa 2.6a) · **Registro:** 03/12/2026
- **Relacionados:** [Módulo 02](../modules/02-kubernetes.md) · [`k8s/base/kustomization.yaml`](../../k8s/base/kustomization.yaml) ·
  [ADR-0015](0015-gateway-api-com-envoy-gateway.md) (os componentes de terceiros, que vêm como pacotes prontos)

## Contexto

Até a 2.5, os manifestos eram arquivos YAML aplicados um a um (`kubectl apply -f`). Funcionou para aprender, e
acumulou quatro problemas medidos ao longo do módulo:

- **O digest da imagem em cinco lugares** (a API, os três workers e o Job de migração), trocado à mão a cada versão.
- **Mudar o ConfigMap não reiniciava ninguém** (2.3, problema 10): era preciso lembrar do `rollout restart`.
- **Os três workers repetiam o mesmo bloco** de segurança, configuração, segredo e recursos.
- **Um ambiente só.** Não havia como dizer "em produção, o HPA vai até 10 e a carga de medição não entra" sem copiar
  os arquivos.

As duas ferramentas de mercado para isso são o **Helm** (templates com Go template e valores por ambiente) e o
**Kustomize** (YAML puro, uma base e *overlays* com as diferenças, embutido no `kubectl`).

## Decisão

**Os manifestos do TaskFlow usam Kustomize:** uma **base** (`k8s/base`) com o que é igual em todo lugar e um
**overlay** por ambiente (`k8s/overlays/local`, aplicado; `k8s/overlays/prod`, só renderizado e validado no CI).

| Problema | Recurso do Kustomize |
|---|---|
| Digest em 5 lugares | `images:` no overlay: duas linhas (API e migração) por ambiente, e os manifestos só com o nome da imagem |
| ConfigMap sem rollout | `configMapGenerator`: o nome ganha um hash do conteúdo, e as referências são reescritas. Mudou a configuração, mudou o template do pod, e o rollout acontece |
| Workers repetidos | Um `patch` (JSON Patch) aplicado a todo Deployment com o label `component: worker` |
| Um ambiente só | Overlays: cada ambiente é uma lista de diferenças sobre a base |

**Helm continua sendo a forma de instalar componentes de TERCEIROS**, quando eles vêm como chart (é como se distribui
software para Kubernetes). A escolha aqui é para os **nossos** manifestos.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| **Helm para os nossos manifestos** | Os arquivos deixam de ser YAML do Kubernetes e viram templates (`{{ .Values.image.digest }}`): não se validam nem se leem como estão, e um erro de indentação no template só aparece na renderização. O valor do Helm (versão empacotada, instalação por terceiros, `values` para quem não conhece o código) não se aplica a um serviço que só o próprio time instala |
| **Continuar com `kubectl apply -f` e arquivos copiados por ambiente** | Cada ambiente seria uma cópia, e uma correção feita num esqueceria o outro: o mesmo problema dos "quatro lugares" do Postgres, multiplicado |
| **`envsubst`/`sed` sobre os arquivos** | Template caseiro, sem reescrever referências (o nome do ConfigMap com hash) e sem validação de estrutura |
| **Jsonnet, CUE, cdk8s** | Linguagens a mais para o time aprender, sem ganho para um serviço deste tamanho |

## Consequências

**Positivas**
- A versão da aplicação num lugar só, por ambiente; promover para produção é copiar o digest testado.
- Configuração mudada = rollout automático, medido: `LOG_LEVEL` de `info` para `debug` reiniciou só a API, e a volta
  para `info` gerou **o mesmo** nome de antes (o hash é do conteúdo).
- A remoção da repetição dos workers não mudou nada no cluster: o `kubectl diff` mostrou só o rótulo novo e o nome do
  ConfigMap.
- Embutido no `kubectl` (`apply -k`): nenhuma ferramenta nova na máquina de quem opera, e o Argo CD (2.6b) entende
  Kustomize nativamente.

**Negativas**
- **O arquivo da base não é mais o manifesto final:** o `workers.yaml` sozinho não tem imagem nem configuração. Para
  ver o que vai para o cluster, `kubectl kustomize k8s/overlays/local`.
- **O JSON Patch dos workers endereça por posição** (`containers/0`): um worker com um segundo container exigiria rever
  o patch.
- **ConfigMaps antigos ficam órfãos:** o `apply` não apaga o que saiu dos arquivos. Até a 2.6b (o *prune* do Argo CD),
  é preciso apagar à mão.
- **O prod é só validado, nunca aplicado:** prova que o overlay renderiza e passa no schema, não que funcionaria num
  cluster de produção.

## Revisitar quando

- **O TaskFlow precisar ser instalado por outras pessoas ou times**, com opções que elas escolhem: aí um chart Helm
  (empacotado e versionado) passa a fazer sentido.
- **Os ambientes divergirem muito** (dezenas de patches por overlay): sinal de que a base está genérica demais, ou de
  que os ambientes são produtos diferentes.

## Evidência

- `kubectl diff -k k8s/overlays/local` antes do primeiro `apply`: só os nomes dos ConfigMaps e o rótulo `component:
  worker` mudaram. [Módulo 02](../modules/02-kubernetes.md), "Resultados", 2.6a.
- `npm run k8s:validate`: 23 objetos válidos em cada ambiente (Kubernetes 1.37 e CRDs da Gateway API, modo estrito).
- Testes: `k8s-overlays.spec.ts` e os testes de manifesto lendo os `.env` e o bloco comum. **Mutações:** digest de volta
  num manifesto da base, overlay sem o digest da migração, worker sem o rótulo e o bloco comum com outra imagem, todas
  reprovando.
