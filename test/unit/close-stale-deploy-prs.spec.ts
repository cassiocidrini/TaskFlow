/**
 * O script que fecha os PRs de deploy antigos (`scripts/k8s/close-stale-deploy-prs.sh`, Módulo 02, 2.6b).
 *
 * Protege as três travas que tornam seguro fechar PRs automaticamente:
 * - só PRs do App (autor) com a branch `deploy/local-*`: um PR humano parecido nunca é fechado;
 * - só os de um commit ANCESTRAL do novo (a API `compare` responde `ahead`): um "Re-run" de um publish antigo não fecha
 *   o PR mais novo;
 * - nunca o próprio PR novo.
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

/** Um `gh` falso: `pr list` lê prs.json; `api .../compare/<antigo>...<novo>` lê compare-<antigo>; `pr close` registra. */
const FAKE_GH = `#!/bin/sh
case "$1 $2" in
  "pr list") cat "$FAKE/prs.json" ;;
  "pr close") echo "$3" >> "$FAKE/closed"; echo "$*" >> "$FAKE/close-args" ;;
  api*)
    old=$(echo "$2" | sed 's|.*/compare/||; s|\\.\\.\\..*||')
    if [ -f "$FAKE/compare-$old" ]; then printf '{"status":"%s"}' "$(cat "$FAKE/compare-$old")"; else echo '{"status":"diverged"}'; fi ;;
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
    return { status: result.status, closed, stdout: result.stdout };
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
    // O compare responderia "ahead" para essa branch: só o filtro do prefixo pode deixá-la aberta
    expect(run([pr(101, 'release-aaaaaaa')], { 'release-aaaaaaa': 'ahead' }).closed).toEqual([]);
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
});
