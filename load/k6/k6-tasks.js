/**
 * k6 — carga autenticada nas tarefas, com a mistura de uma tela real (Módulo 10). NÃO é teste do Jest.
 *
 * A mistura (70% listagem, 20% histórico, 10% criação) é uma ESTIMATIVA: um sistema real lê muito mais do que
 * escreve, e o projeto não tem tráfego de produção para medir.
 *
 * - `MODE=load` (padrão): 20 VUs por 60 s, o uso normal.
 * - `MODE=stress`: degraus de 10 a 200 VUs. As metas PODEM ser violadas (o k6 sai com 99): achar onde isso acontece
 *   é o objetivo. O resumo final mistura os degraus; para ver cada um, use o Grafana.
 *
 * Pré-requisito: `DISABLE_THROTTLE=true`. Cada execução grava usuário, projeto, tarefas e eventos REAIS.
 * Rodar: `k6 run -e MODE=stress load/k6/k6-tasks.js`.
 */
import http from 'k6/http';
import { check, fail, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const MODE = __ENV.MODE || 'load';
const SEED_TASKS = 50;

const SCENARIOS = {
  load: { executor: 'constant-vus', vus: 20, duration: '60s' },
  stress: {
    executor: 'ramping-vus',
    startVUs: 0,
    // Cada degrau sobe em 5 s e fica 25 s parado: só com a carga parada dá para ler a latência daquele nível
    stages: [10, 25, 50, 100, 200].flatMap((target) => [
      { duration: '5s', target },
      { duration: '25s', target },
    ]),
  },
};

if (!SCENARIOS[MODE]) throw new Error(`MODE inválido: "${MODE}". Use load ou stress.`);

export const options = {
  scenarios: { [MODE]: SCENARIOS[MODE] },
  // Metas por operação, e não uma só: a média esconderia uma criação lenta atrás de muitas leituras rápidas
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:listar}': ['p(95)<200'],
    'http_req_duration{name:historico}': ['p(95)<200'],
    'http_req_duration{name:criar}': ['p(95)<500'],
  },
};

/** Opções da requisição. `name` agrupa as medidas: sem ele, cada `taskId` na URL viraria uma métrica separada. */
function params(name, token, headers = {}) {
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  return { headers: { 'Content-Type': 'application/json', ...auth, ...headers }, tags: { name } };
}

/** POST da preparação: aborta o teste se falhar, porque sem esses dados todas as medidas seriam de erros. */
function mustPost(path, body, token) {
  const res = http.post(`${BASE_URL}${path}`, JSON.stringify(body), params('preparacao', token));
  // Qualquer 2xx: o login responde 200, e as criações, 201
  if (res.status < 200 || res.status > 299) fail(`preparação: POST ${path} respondeu ${res.status}`);
  return res.json();
}

/** Roda UMA vez, antes dos VUs: o login fica fora da medição (bcrypt distorceria as latências). */
export function setup() {
  const id = crypto.randomUUID();
  const email = `load-tasks-${id}@test.com`;
  // Senha descartável, gerada a cada execução: nada fixo no repositório
  const password = `k6-${crypto.randomUUID()}`;

  mustPost('/auth/register', { email, name: 'Load Test', password });
  const token = mustPost('/auth/login', { email, password }).accessToken;
  const projectId = mustPost('/projects', { name: 'Teste de carga' }, token).id;
  const taskIds = Array.from(
    { length: SEED_TASKS },
    (_, i) => mustPost(`/projects/${projectId}/tasks`, { title: `Tarefa de carga ${i}` }, token).taskId,
  );

  return { token, projectId, taskIds };
}

/** Uma ação de usuário, sorteada conforme a mistura. */
export default function ({ token, projectId, taskIds }) {
  const tasksUrl = `${BASE_URL}/projects/${projectId}/tasks`;
  const dice = Math.random();

  if (dice < 0.7) {
    const res = http.get(tasksUrl, params('listar', token));
    check(res, { 'listar: 200 com tarefas': (r) => r.status === 200 && r.json('items').length > 0 });
  } else if (dice < 0.9) {
    const taskId = taskIds[Math.floor(Math.random() * taskIds.length)];
    const res = http.get(`${tasksUrl}/${taskId}/history`, params('historico', token));
    check(res, { 'histórico: 200 da tarefa certa': (r) => r.status === 200 && r.json('taskId') === taskId });
  } else {
    const res = http.post(
      tasksUrl,
      JSON.stringify({ title: `Criada na carga ${__VU}-${__ITER}` }),
      params('criar', token, { 'Idempotency-Key': crypto.randomUUID() }),
    );
    check(res, { 'criar: 201 com taskId': (r) => r.status === 201 && Boolean(r.json('taskId')) });
  }

  sleep(0.1);
}
