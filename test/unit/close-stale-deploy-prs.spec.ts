/**
 * O script que fecha os PRs de deploy antigos (`scripts/k8s/close-stale-deploy-prs.sh`, Módulo 02, 2.6b).
 *
 * Protege as travas que tornam seguro fechar PRs automaticamente:
 * - só PRs do App (autor) com a branch `deploy/local-<sha>` e um <sha> com formato de commit: um PR humano parecido,
 *   ou um nome inesperado, nunca é fechado;
 * - só os de um commit ANCESTRAL do novo (a API `compare` responde `ahead`): um "Re-run" de um publish antigo não fecha
 *   o PR mais novo;
 * - nunca o próprio PR novo;
 * e o MELHOR ESFORÇO: uma falha (listar, `compare`, fechar) vira aviso, o PR em dúvida fica aberto, os outros candidatos
 * continuam sendo avaliados, e o script sai com 0 (o deploy já foi aberto; o job não pode ficar vermelho por isso).
 * Esse caso veio da revisão por IA do PR #103: com `set -e`, um erro do `compare` derrubava tudo.
 *
 * Roda o script de verdade (bash e jq) com um `gh` falso: a lista de PRs abertos e as respostas do `compare` vêm de
 * arquivos, e cada `gh pr close` é registrado. O formato das respostas foi conferido contra o repositório real (o
 * autor do App aparece como `app/<slug>`; `compare/antigo...novo` responde `ahead`, e o inverso, `behind`).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'k8s', 'close-stale-deploy-prs.sh');
const BOT = 'app/taskflow-deploy-cassio';
const NEW = { branch: 'deploy/local-ccccccc', sha: 'c'.repeat(40), pr: '103' };

// Sem bash/jq (ex.: Windows sem Git Bash), pula com aviso; no CI, faltar é erro
const hasTools = ['bash', 'jq'].every((tool) => spawnSync(tool, ['--version'], { stdio: 'ignore' }).status === 0);
if (!hasTools && process.env.CI) throw new Error('close-stale-deploy-prs.spec.ts: bash e jq são obrigatórios no CI');
if (!hasTools) console.warn('close-stale-deploy-prs.spec.ts: sem bash/jq; os testes foram pulados');
const describeExecuted = hasTools ? describe : describe.skip;

/**
 * Um `gh` falso. `pr list` lê prs.json (ou falha, se existir `list-fail`); `api .../compare/<antigo>...<novo>` lê
 * compare-<antigo> (ou falha, se o conteúdo for FAIL); `pr close` registra (ou falha, se existir `close-fail-<número>`).
 */
const FAKE_GH = `#!/bin/sh
case "$1 $2" in
  "pr list")
    [ -f "$FAKE/list-fail" ] && { echo "HTTP 502" >&2; exit 1; }
    cat "$FAKE/prs.json" ;;
  "pr close")
    [ -f "$FAKE/close-fail-$3" ] && { echo "HTTP 500" >&2; exit 1; }
    echo "$3" >> "$FAKE/closed"; echo "$*" >> "$FAKE/close-args" ;;
  api*)
    old=$(echo "$2" | sed 's|.*/compare/||; s|\\.\\.\\..*||')
    if [ ! -f "$FAKE/compare-$old" ]; then echo '{"status":"diverged"}'; exit 0; fi
    [ "$(cat "$FAKE/compare-$old")" = FAIL ] && { echo "HTTP 404: No common ancestor" >&2; exit 1; }
    printf '{"status":"%s"}' "$(cat "$FAKE/compare-$old")" ;;
esac
`;

describeExecuted('close-stale-deploy-prs.sh', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stale-deploy-'));
    writeFileSync(join(dir, 'gh'), FAKE_GH);
    chmodSync(join(dir, 'gh'), 0o755);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const pr = (number: number, branch: string, author = BOT) => ({ number, headRefName: branch, author: { login: author } });

  const run = (prs: object[], compare: Record<string, string> = {}) => {
    writeFileSync(join(dir, 'prs.json'), JSON.stringify(prs));
    for (const [sha, status] of Object.entries(compare)) writeFileSync(join(dir, `compare-${sha}`), status);
    const result = spawnSync('bash', [SCRIPT, NEW.branch, NEW.sha, NEW.pr, BOT], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH ?? ''}`, FAKE: dir, GITHUB_REPOSITORY: 'dono/repo' },
    });
    const closed = existsSync(join(dir, 'closed')) ? readFileSync(join(dir, 'closed'), 'utf8').trim().split('\n') : [];
    const warnings = result.stdout.split('\n').filter((line) => line.startsWith('::warning::'));
    return { status: result.status, closed, stdout: result.stdout, warnings };
  };

  it('fecha o PR de deploy de um commit anterior, com comentário e apagando a branch', () => {
    const result = run([pr(101, 'deploy/local-aaaaaaa'), pr(103, NEW.branch)], { aaaaaaa: 'ahead' });
    expect(result.status).toBe(0);
    expect(result.closed).toEqual(['101']);
    const args = readFileSync(join(dir, 'close-args'), 'utf8');
    expect(args).toContain('--delete-branch');
    expect(args).toContain('Substituído por #103');
  });

  it('fecha todos os antigos quando há mais de um', () => {
    const result = run([pr(99, 'deploy/local-aaaaaaa'), pr(101, 'deploy/local-bbbbbbb'), pr(103, NEW.branch)], {
      aaaaaaa: 'ahead',
      bbbbbbb: 'ahead',
    });
    expect(result.closed).toEqual(['99', '101']);
  });

  it('NÃO fecha um PR humano, mesmo com a branch deploy/local-*', () => {
    const result = run([pr(101, 'deploy/local-aaaaaaa', 'cassiocidrini')], { aaaaaaa: 'ahead' });
    expect(result.status).toBe(0);
    expect(result.closed).toEqual([]);
  });

  it('NÃO fecha um PR do App fora de deploy/local-*', () => {
    // Um nome que é um commit válido e para o qual o compare responderia "ahead": só o filtro do prefixo pode
    // deixá-lo aberto (com `release-…`, a validação do commit também barraria, e o teste não isolaria esta trava)
    expect(run([pr(101, 'aaaaaaa')], { aaaaaaa: 'ahead' }).closed).toEqual([]);
  });

  it.each([
    ['de um commit MAIS NOVO (o Re-run de um publish antigo)', 'behind'],
    ['de uma linha que divergiu', 'diverged'],
    ['do mesmo commit', 'identical'],
  ])('NÃO fecha um PR %s', (_, status) => {
    const result = run([pr(105, 'deploy/local-ddddddd')], { ddddddd: status });
    expect(result.status).toBe(0);
    expect(result.closed).toEqual([]);
    expect(result.stdout).toContain('fica aberto');
  });

  it('nunca fecha o próprio PR novo', () => {
    expect(run([pr(103, NEW.branch)], { ccccccc: 'ahead' }).closed).toEqual([]);
  });

  it('sem PRs de deploy abertos, não faz nada e sai com sucesso', () => {
    const result = run([]);
    expect(result.status).toBe(0);
    expect(result.closed).toEqual([]);
    expect(result.stdout).toContain('Nenhum PR de deploy antigo');
  });

  it('NÃO fecha um PR cuja branch não tem um commit válido no nome (o <sha> entra na URL do compare)', () => {
    // O compare responderia "ahead": só a validação do formato pode deixá-lo aberto
    const result = run([pr(101, 'deploy/local-x/../y')], { 'x/../y': 'ahead' });
    expect(result.status).toBe(0);
    expect(result.closed).toEqual([]);
    expect(result.warnings.join()).toContain('sem um commit válido');
  });

  describe('melhor esforço: uma falha vira aviso, nunca derruba o job', () => {
    it('o compare falhando num PR: ele fica aberto, e os outros continuam sendo avaliados', () => {
      const result = run([pr(99, 'deploy/local-aaaaaaa'), pr(101, 'deploy/local-bbbbbbb')], {
        aaaaaaa: 'FAIL',
        bbbbbbb: 'ahead',
      });
      expect(result.status).toBe(0);
      expect(result.closed).toEqual(['101']);
      expect(result.warnings.join()).toContain('#99');
    });

    it('o fechamento falhando num PR: avisa para fechar à mão, e segue para o próximo', () => {
      writeFileSync(join(dir, 'close-fail-99'), '');
      const result = run([pr(99, 'deploy/local-aaaaaaa'), pr(101, 'deploy/local-bbbbbbb')], {
        aaaaaaa: 'ahead',
        bbbbbbb: 'ahead',
      });
      expect(result.status).toBe(0);
      expect(result.closed).toEqual(['101']);
      expect(result.warnings.join()).toContain('feche à mão');
    });

    it('a listagem dos PRs falhando: nada é fechado, com aviso, e sai com 0', () => {
      writeFileSync(join(dir, 'list-fail'), '');
      const result = run([pr(99, 'deploy/local-aaaaaaa')], { aaaaaaa: 'ahead' });
      expect(result.status).toBe(0);
      expect(result.closed).toEqual([]);
      expect(result.warnings.length).toBe(1);
    });
  });

  it('o workflow chama o script com os argumentos na ordem certa (são posicionais)', () => {
    const workflow = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'publish-image.yml'), 'utf8');
    const calls = workflow.split('\n').filter((line) => line.includes('close-stale-deploy-prs.sh'));
    // A linha que executa (as outras são comentários)
    const call = calls.map((line) => line.trim()).filter((line) => line.startsWith('bash '));
    expect(call).toEqual([
      'bash scripts/k8s/close-stale-deploy-prs.sh "$branch" "$GITHUB_SHA" "${pr_url##*/}" "app/${APP_SLUG}"',
    ]);
  });
});
