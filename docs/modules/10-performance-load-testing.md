# Módulo 10 — Performance e Load Testing (k6)

> **Projeto:** TaskFlow · **Trilha:** Do Pleno ao Excelente · **Última revisão:** 11/12/2026
>
> **Onde vive no código:** [`load/k6/k6-smoke.js`](../../load/k6/k6-smoke.js) ·
> [`load/k6/k6-register.js`](../../load/k6/k6-register.js) · [`load/k6/k6-tasks.js`](../../load/k6/k6-tasks.js) · scripts com autocannon em [`load/autocannon/`](../../load/autocannon/)
>
> ℹ️ Resultados medidos em **11/12/2026**, numa máquina Linux de 16 núcleos que roda a API **e** o k6. Servem para comparar
> cenários entre si, e não como promessa de capacidade em produção.

---

## 🎯 Objetivo

**Medir, interpretar e explicar** o comportamento da API sob carga:

- **k6** para gerar carga e definir **SLOs** que falham o teste;
- **Grafana + Prometheus** para ver as métricas **durante** a carga;
- diferenciar gargalos **CPU-bound** e **I/O-bound**, e entender o "joelho da curva".

**Por que importa:** funcionar não basta; precisa funcionar **sob carga**. E "está lento" só vira ação quando se sabe
**quanto**, **em qual percentil** e **por quê**.

---

## 🧠 Conceitos

| Termo | Definição |
|---|---|
| **Throughput** | Trabalho por unidade de tempo; em APIs, **requisições por segundo** |
| **Latência** | Tempo entre enviar a requisição e receber a resposta |
| **Concorrência** | Quantas requisições estão em andamento ao mesmo tempo |
| **VU** (*virtual user*) | Um "usuário" do k6, que executa o script em loop |
| **SLO** | Meta interna (ex.: *p95 < 500 ms*) |
| **SLA** | Compromisso contratual com o cliente, normalmente mais frouxo que o SLO |
| **Error budget** | Quanto de falha o SLO permite. Com 99,9% de disponibilidade: ~43 min/mês |

### Percentis

A média esconde a cauda: com 99 requisições de 10 ms e uma de 5 s, a média é ~60 ms, mas alguém esperou 5 s.

| Percentil | Uso |
|---|---|
| **p50** | Experiência típica |
| **p95** | **O padrão de mercado para SLO**: é o que se monitora |
| **p99** | A cauda: é o que se investiga em incidente |
| **max** | Detectar *outliers* |

### Tipos de teste

| Tipo | Carga | Duração | Pergunta que responde |
|---|---|---|---|
| **Smoke** | 1–10 VUs | Segundos | Funciona? |
| **Load** | A esperada | 5–30 min | Aguenta o normal dentro do SLO? |
| **Stress** | Acima da esperada | 5–30 min | Onde quebra, e como? |
| **Spike** | Pico súbito | 1–5 min | Sobrevive a uma rajada? |
| **Soak** | A normal | Horas | Vaza memória? Degrada com o tempo? |

### CPU-bound × I/O-bound

| | Gargalo | Exemplo no TaskFlow | Como escalar |
|---|---|---|---|
| **CPU-bound** | Processamento | `POST /auth/register` (bcrypt) | Mais CPU, mais instâncias, *worker threads* |
| **I/O-bound** | Esperar rede ou disco | Consultas ao PostgreSQL | Pool de conexões, cache, índices |

### Lei de Little

```text
Concorrência = Throughput × Latência
```

Ela vale para qualquer sistema estável, e os números deste módulo a confirmam: no cadastro com 20 VUs,
**95,8 iterações/s × 0,208 s por iteração ≈ 20**, ou seja, os 20 usuários virtuais. Trocando o tempo da iteração pelo da
**requisição**, ela diz quantas estão **dentro da API**: 95,8 × 0,108 s ≈ 10,3.

Consequência prática: aumentar a concorrência **não aumenta o throughput para sempre**. Quando o recurso gargalo satura,
o throughput **para de crescer** e toda concorrência extra vira **latência**. Esse é o **joelho da curva**.

---

## 🧰 Ferramentas

| Ferramenta | Por que |
|---|---|
| **k6** (Grafana Labs) | Scripts em JavaScript, **thresholds nativos** (o teste falha se o SLO for violado, ótimo para CI), percentis prontos |
| **autocannon** | Simples, roda via `npm`; usado nos primeiros experimentos e depois substituído pelo k6 |
| **Grafana + Prometheus** | Mostram a latência **durante** a carga, e não só o resumo final. O dashboard **TaskFlow API** (`npm run infra:up:obs`, pasta *TaskFlow*) já sobe provisionado: p95 por rota, pool do banco e event loop lado a lado mostram se o gargalo é CPU ou I/O ([Módulo 01](01-observabilidade.md#-dashboard-como-código)) |

| Na AWS | Papel |
|---|---|
| Distributed Load Testing on AWS | Gerar carga a partir de várias máquinas |
| CloudWatch · X-Ray | Métricas e traces durante o teste |
| RDS Performance Insights | Descobrir queries lentas no banco |

> Load test em produção real se faz contra **staging** com o mesmo "formato" de produção (mesmo tipo de banco e de
> instância), nunca contra a produção em si.

---

## 📋 Como reproduzir

### 1. k6, sem instalar

A imagem oficial roda o script da pasta do projeto. `--network host` é o que faz o `localhost` do script ser a sua
máquina, e não o container:

```bash
k6run() { docker run --rm --network host -v "$PWD/load/k6:/scripts:ro" grafana/k6 run "$@"; }   # na raiz do projeto
k6run /scripts/k6-smoke.js
```

### 2. Desligar o rate limit (só para o teste)

O throttler (Módulo 06) bloqueia depois de 100 req/min, e o cadastro, depois de **3 por minuto**. Sem desligá-lo, o
teste mede o **rate limit**, e não a API (100% de respostas 429).

```bash
npm run build
DISABLE_THROTTLE=true LOG_PRETTY=false node dist/main   # a versão compilada: o modo watch distorce a medição
```

A variável é validada pelo schema de ambiente (só aceita `true`/`false`). O guard continua **registrado** e apenas
deixa de bloquear (`skipIf`); em produção ela fica `false`.

### 3. Smoke: `GET /`

```javascript
// load/k6/k6-smoke.js
export const options = { vus: 10, duration: '10s' };

export default function () {
  const res = http.get('http://localhost:3000');
  check(res, {
    'status é 200': (r) => r.status === 200,
    'tempo < 100ms': (r) => r.timings.duration < 100,
  });
  sleep(0.1); // "tempo de pensar" do usuário
}
```

### 4. Load com SLO: `POST /auth/register`

```javascript
// load/k6/k6-register.js
export const options = {
  vus: 10,
  duration: '10s',
  thresholds: {
    http_req_failed: ['rate<0.01'],     // < 1% de erro
    http_req_duration: ['p(95)<1000'],  // p95 < 1 s
  },
};

export default function () {
  const email = `load-${__VU}-${__ITER}-${Date.now()}@test.com`; // e-mail único: evita 409
  const res = http.post('http://localhost:3000/auth/register',
    JSON.stringify({ email, name: 'Load Test', password: 'senha12345' }),
    { headers: { 'Content-Type': 'application/json' } });

  check(res, {
    'status é 201': (r) => r.status === 201,
    'não expõe password': (r) => r.json('password') === undefined,
  });
  sleep(0.1);
}
```

```bash
k6run /scripts/k6-register.js                                      # 10 VUs por 10 s (o que está no arquivo)
k6run --quiet --vus 20 --duration 60s /scripts/k6-register.js      # a configuração dos resultados abaixo
```

> Cada execução cria usuários de verdade no banco (cerca de 6 mil por minuto com 20 VUs), todos com e-mail
> `load-…@test.com`.

### 5. Carga autenticada: as tarefas

[`k6-tasks.js`](../../load/k6/k6-tasks.js) mede o que as pessoas fazem de verdade: **70% listagem, 20% histórico, 10%
criação** (mistura estimada: o projeto não tem tráfego real para medir).

```bash
k6run --quiet -e MODE=load /scripts/k6-tasks.js      # 20 VUs por 60 s: o uso normal
k6run --quiet -e MODE=stress /scripts/k6-tasks.js    # degraus de 10 a 200 VUs: onde está o limite
```

| Decisão | Por quê |
|---|---|
| Cadastro e login no `setup()` | Roda uma vez, antes dos VUs: o bcrypt do login distorceria as latências |
| Uma meta por operação | Uma só esconderia uma criação lenta atrás de muitas leituras rápidas |
| Etiqueta `name` em cada requisição | Sem ela, cada `taskId` na URL viraria uma métrica separada |
| Degraus de 25 s parados no `stress` | A latência de um nível só é legível com a carga estável |

> O resumo do k6 **mistura os degraus** do `stress`: um ✓ ali não diz que o último passou. Leia cada um no Grafana.

---

## 📊 Interpretando a saída do k6

```text
█ THRESHOLDS
  http_req_duration  ✓ 'p(95)<1000' p(95)=116.58ms
  http_req_failed    ✓ 'rate<0.01'  rate=0.00%

checks_succeeded...: 100.00% 17307 out of 17307        ← 5.769 requisições × 3 checks

http_req_duration..: avg=107.72ms med=106.59ms p(90)=113.68ms p(95)=116.58ms max=226.24ms
http_reqs..........: 5769   95.846714/s
iteration_duration.: avg=208.35ms                      ← requisição (~108 ms) + sleep (100 ms)
vus................: 20
```

| Bloco | Leitura |
|---|---|
| **THRESHOLDS** | ✓ = SLO cumprido. Um ✗ faz o `k6 run` sair com código ≠ 0 e falhar o pipeline |
| **checks** | Corretude **sob carga**: rápido, mas errado, não serve |
| `http_req_duration` | Só a requisição HTTP |
| `iteration_duration` | A volta inteira do VU, **incluindo o `sleep`** (é ela que entra na Lei de Little) |
| `http_reqs` | Total e taxa (throughput) |
| **Código de saída** | `0` metas cumpridas · `99` meta violada · `107` erro no script. **Confira sempre:** um threshold sem nenhuma amostra aparece como ✓ com `p(95)=0s` |

### No Grafana, durante a carga

O dashboard **TaskFlow API** responde à pergunta que o k6 não responde: **qual recurso** saturou.

| Painel | Cadastro, 20 VUs | Tarefas, 200 VUs |
|---|---|---|
| Event loop: utilização | 12% (folgado) | **100%** |
| Pool da API: em uso × máximo | até 3 de 10 | **10 de 10**, com 127 esperando |
| Conclusão | O gargalo é o **thread pool** (bcrypt) | O gargalo é o **event loop** (provável) |

O formato esperado é um **platô** por nível de carga. Uma latência que **cresce continuamente** durante uma carga
constante indicaria saturação ou vazamento.

---

## 📈 Resultados e análise

### Cadastro: CPU-bound no thread pool

| Carga | Threads | Throughput | Latência média | p95 |
|---|---:|---:|---:|---:|
| 10 VUs | 4 | 67,6/s | 47 ms | 51 ms |
| 20 VUs | 4 | 95,8/s | 108 ms | **117 ms** |
| 20 VUs | **8** | **134,7/s** | **48 ms** | **53 ms** |

**Dobrar a concorrência (10 → 20 VUs) aumentou o throughput em 42%, e a latência, em 2,3 vezes.** O bcrypt roda no
*thread pool* do libuv, que tem **4 threads** por padrão. Com 10 VUs há ~3 requisições na API (cabem); com 20, ~10: 4
executando e ~6 na fila.

**A prova** é a terceira linha. Banco e event loop estavam folgados, o que tornava o thread pool só o suspeito que
sobrou. Mudando **apenas** ele (`UV_THREADPOOL_SIZE=8`), a fila sumiu. Não ficou como padrão: threads só ajudam com
núcleos livres (a máquina tem 16), e um pod com pouca CPU não ganharia o mesmo. O
[Módulo 11](11-nodejs-internals.md) explora esse limite.

### Tarefas: uso normal (20 VUs, 60 s)

190 req/s, 0 erros em 11.538 requisições: `listar` p95 **7,8 ms** · `historico` **7,1 ms** · `criar` **17 ms**. As 1.172
tarefas criadas chegaram ao fim do caminho assíncrono (evento → listagem → Kafka → relatório), com 0,27 s de espera
média na outbox.

### Tarefas: até o limite

| VUs | Throughput | Latência média | Event loop | Esperando conexão |
|---:|---:|---:|---:|---:|
| 10 | 97/s | 2 ms | 16% | 0 |
| 25 | 239/s | 3 ms | 37% | 0 |
| 50 | 475/s | 4 ms | 65% | 0 |
| **100** | **790/s** | **21 ms** | **99%** | 15 |
| 200 | 814/s | **138 ms** | **100%** | **127** |

O joelho fica **perto de 80 a 100 VUs**. De 100 para 200, o throughput sobe 3%, e a latência fica quase 7 vezes pior,
**sem nenhum erro** em 70.340 requisições: o excesso espera, não é recusado. (Latência medida no servidor, pelo
Prometheus; não inclui o tempo de rede.)

**O que não está provado:** o event loop e o pool saturaram juntos. A fila do pool pode ser consequência (o event loop
ocupado demora a devolver a conexão), mas nenhum dos dois foi isolado.

### Registro histórico (versão inicial da API, outra máquina)

| Endpoint | Carga | p95 | Throughput |
|---|---|---:|---:|
| `GET /` | 10 VUs | 7 ms | — |
| `POST /auth/register` | 10 VUs | 183 ms | ~43 req/s |
| `POST /auth/register` | 20 VUs | 431 ms | ~56 req/s |

### Referências de mercado (dependem do negócio)

| Métrica | Desenvolvimento | Staging | Produção |
|---|---|---|---|
| p95 | < 1 s | < 500 ms | **< 200 ms** (leitura) |
| p99 | < 3 s | < 1 s | **< 500 ms** |
| Taxa de erro | < 1% | < 0,1% | **< 0,01%** |
| CPU | < 80% | < 70% | **< 60%** (folga para picos) |

Um app bancário exige p95 bem abaixo de 200 ms; um painel interno tolera segundos. **O SLO vem do negócio**, e
alertas costumam disparar antes de o SLO ser violado (ex.: alerta em 70% do limite).

---

## ⚠️ Problemas encontrados e soluções

| # | Problema | Causa | Solução |
|---:|---|---|---|
| 1 | `k6` não reconhecido (no Windows) | PATH não atualizado | Adicionar a pasta do k6 ao PATH do usuário |
| 2 | `winget install k6` falha com `0x8a15000f` | Repositório do winget corrompido | Instalador MSI oficial |
| 3 | 100% das requisições com **429** | O rate limit estava ativo | `DISABLE_THROTTLE=true` durante o teste |
| 4 | autocannon 8 quebrava o body dinâmico | *Breaking change* no `setupRequest`: é preciso modificar o `req` recebido, e não devolver um objeto novo | Migrar para o k6 |
| 5 | `p95` indefinido no autocannon | Ele reporta `p97_5`, e não `p95` | k6, que tem `p(95)` nativo |
| 6 | O Grafana mostrava p95 de 242 ms quando o k6 media 117 ms (11/12/2026) | As faixas padrão do histograma são largas | Faixas próprias no `startTelemetry` ([Módulo 01](01-observabilidade.md), problema 30) |
| 7 | O `k6-tasks.js` abortava na preparação, com os 4 thresholds em ✓ | O script exigia 201, e o login responde 200; sem amostras, a meta não é violada | Aceitar qualquer 2xx. Lição: confiar no **código de saída**, não no ✓ |

### Lições

1. **Rate limit é feature, não bug.** O 429 em massa era o OWASP A04 funcionando. Em produção, testa-se contra staging com limites maiores ou com carga distribuída por IPs.
2. **Isole antes de concluir.** Quando o autocannon devolveu 100% de erros: `Invoke-RestMethod` funcionou → body estático funcionou → body dinâmico falhou. O problema estava na ferramenta, e não na API.
3. **O gargalo pode estar onde não se olha.** Com o banco a 0,02% de CPU, a latência vinha do bcrypt no processo Node.
4. **Suspeito não é prova.** Mudar uma variável por vez é o que transforma "deve ser o thread pool" em diagnóstico.

---

## 🚧 Limitações e próximos passos

- **Isolar o pool do event loop:** tornar o tamanho do pool configurável e repetir o `stress` mudando só ele.
- **Gerar a carga de outra máquina:** hoje o k6 disputa CPU com a API.
- **Soak:** nenhum teste passou de 3 minutos; um vazamento lento de memória não apareceria.
- **Rodar o k6 no CI** com thresholds: um smoke rápido em cada PR pegaria regressões grosseiras de performance.

---

## ✅ Checklist

- [x] Throughput, latência, percentis, SLO, SLA e error budget
- [x] k6 com thresholds que falham o teste
- [x] Smoke (`GET /`) e load com SLO (`POST /auth/register`)
- [x] Leitura da saída do k6 e do Grafana
- [x] Lei de Little verificada com os próprios números e o joelho da curva identificado
- [x] Gargalo CPU-bound (bcrypt / thread pool) diagnosticado **e provado**, mudando uma variável
- [x] Load test autenticado nos endpoints de tarefas, com rampa até o limite
- [ ] Smoke de performance no CI

---

**Anterior:** [Módulo 09 — Infraestrutura como Código](09-infraestrutura-como-codigo.md) ·
**Próximo:** [Módulo 11 — Node.js internals](11-nodejs-internals.md)
