/**
 * A revisão de PR por IA (`.github/workflows/ai-review.yml`, Etapa E.6, ADR-0019 e ADR-0020) e o seu limite de privilégio.
 *
 * Protege as regras que tornam seguro deixar um modelo ler conteúdo não confiável (o PR) com um token na mão:
 * - o modelo só LÊ: nenhum `Edit`/`Write`, nenhum comentário e nenhum `Bash` além de `gh pr diff/view`.
 *   Um `Bash` amplo transformaria um *prompt injection* no PR em execução de código no runner;
 * - a IA não PUBLICA a revisão geral: ela a devolve na saída estruturada, e um passo do workflow publica, com uma trava
 *   contra texto com formato de credencial. Com o `gh pr comment` na mão do modelo, `--body-file /proc/self/environ`
 *   publicaria os tokens sem passar pelo `Read` (achado do 2º review);
 * - a leitura fora do repositório negada (o `/proc` tem os tokens no ambiente do processo);
 * - permissões mínimas: nada no topo, e no job só ler o código e comentar no PR;
 * - a action fixada por SHA (cadeia de suprimentos, E.2);
 * - o `concurrency` no JOB: no workflow, uma label qualquer cancelava o review em andamento (achado do 1º review);
 * - sem `synchronize`: a cota da assinatura não é gasta revisando o mesmo PR a cada push.
 *
 * Lê o YAML como texto, por linha e com comparações fixas (sem regex: a lição do CodeQL nos testes do Módulo 02).
 * Quem confere a sintaxe do workflow é o `actionlint`. O script do passo de publicação é EXECUTADO (bash, jq e um `gh`
 * falso que só registra a chamada): conferir que a linha da trava existe não prova que ela bloqueia (achado do 3º
 * review: trocar o `exit 1` por `true` passava).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const WORKFLOW = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'ai-review.yml'), 'utf8');
const lines = WORKFLOW.split('\n');
/** As linhas de configuração (sem comentários), sem a indentação. */
const config = lines.map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));

/** Os itens de uma flag do `claude_args` (`--allowedTools "A,B"` → `['A', 'B']`). */
function flagValues(flag: string): string[] {
  const line = config.find((l) => l.startsWith(`${flag} `));
  if (!line) return [];
  const value = line.slice(flag.length + 1).trim();
  return value.slice(1, -1).split(',').map((item) => item.trim());
}

/** O bloco de linhas de configuração indentado abaixo de `key:`, até a próxima chave do mesmo nível. */
function block(key: string): string[] {
  return childrenOf(lines.findIndex((line) => line.trimEnd() === `${key}:` || line.trimEnd().endsWith(` ${key}:`)));
}

/** As linhas de configuração de um passo (`- name: <nome>`), até o próximo passo. */
function step(name: string): string[] {
  return childrenOf(lines.findIndex((line) => line.trim() === `- name: ${name}`));
}

/** O script (`run: |`) de um passo, como o runner o executa: as linhas cruas, sem a indentação do YAML. */
function runScript(name: string): string {
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  const run = lines.findIndex((line, index) => index > start && line.trim() === 'run: |');
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== '' && line.length - line.trimStart().length <= lines[run].length - lines[run].trimStart().length) break;
    body.push(line);
  }
  const indent = Math.min(...body.filter((line) => line.trim() !== '').map((line) => line.length - line.trimStart().length));
  return body.map((line) => line.slice(indent)).join('\n');
}

function childrenOf(start: number): string[] {
  if (start === -1) return [];
  const indent = lines[start].length - lines[start].trimStart().length;
  const result: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (line.length - line.trimStart().length <= indent) break;
    result.push(line.trim());
  }
  return result;
}

describe('revisão de PR por IA (ai-review.yml)', () => {
  it('o modelo só lê (ADR-0020): nada de editar, escrever, publicar, comentar ou Bash amplo', () => {
    expect(flagValues('--allowedTools').sort()).toEqual(
      [
        'Bash(gh pr diff:*)',
        'Bash(gh pr view:*)',
        'Glob',
        'Grep',
        'Read',
      ].sort(),
    );
  });

  it('nega a leitura fora do repositório (o /proc tem os tokens; a home oculta, credenciais)', () => {
    expect(flagValues('--disallowedTools')).toEqual(
      expect.arrayContaining(['Read(//proc/**)', 'Read(//sys/**)', 'Read(//etc/**)', 'Read(~/.*/**)']),
    );
  });

  it('permissões mínimas: nada no topo; no job, só ler o código e comentar no PR', () => {
    expect(config).toContain('permissions: {}');
    const jobPermissions = block('permissions');
    expect(jobPermissions.sort()).toEqual(['contents: read', 'pull-requests: write']);
  });

  it('a action e o checkout fixados por SHA de 40 caracteres, nunca por tag', () => {
    const uses = config.filter((line) => line.startsWith('uses: ') || line.startsWith('- uses: '));
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const line of uses) {
      const ref = line.split('@')[1].split(' ')[0];
      expect(ref).toHaveLength(40);
      expect(ref.split('').every((char) => '0123456789abcdef'.includes(char))).toBe(true);
    }
    expect(uses.some((line) => line.includes('anthropics/claude-code-action@'))).toBe(true);
  });

  it('o concurrency fica no job review (no workflow, uma label qualquer cancelaria o review em andamento)', () => {
    expect(lines.filter((line) => line.trimStart().startsWith('concurrency:'))).toHaveLength(1);
    expect(block('review')).toContain('concurrency:');
  });

  it('quem publica a revisão é o workflow, a partir da saída estruturada, com a trava de credencial', () => {
    // O schema exige o campo `review`: sem o `required`, ou com outro nome, a revisão sumiria em silêncio
    const schema = config.find((line) => line.startsWith('--json-schema '));
    expect(schema).toBeDefined();
    expect(schema).toContain('"review":{"type":"string"}');
    expect(schema).toContain('"required":["review"]');
    const publish = step('Publicar a revisão');
    // O texto da IA chega por env (nunca `${{ }}` dentro do script)
    expect(publish).toContain('OUTPUT: ${{ steps.review.outputs.structured_output }}');
    const isGuard = (line: string) => line.includes('grep -qE') && line.includes('sk-ant-');
    expect(publish.some((line) => isGuard(line) && line.includes('gh[oprsu]_'))).toBe(true);
    expect(publish.some((line) => line.startsWith('printf ') && line.includes('gh pr comment'))).toBe(true);
    // Nada de `${{ }}` DENTRO do script: o valor entraria no texto do shell antes de ele ler (aspa vira comando)
    const script = publish.slice(publish.indexOf('run: |') + 1);
    expect(script.length).toBeGreaterThan(0);
    expect(script.some((line) => line.includes('${{'))).toBe(false);
    // A trava vem ANTES da publicação
    const guard = publish.findIndex(isGuard);
    const comment = publish.findIndex((line) => line.includes('gh pr comment'));
    expect(guard).toBeLessThan(comment);
  });

  it('não revisa a cada push (sem synchronize) e só a label ai-review pede outra rodada', () => {
    expect(config).toContain('types: [opened, ready_for_review, labeled]');
    expect(WORKFLOW).toContain("github.event.label.name == 'ai-review'");
  });

  it('a credencial é o token da assinatura, e o PR não chega ao YAML (só o nome do repositório e o número)', () => {
    expect(config).toContain('claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}');
    expect(WORKFLOW).not.toContain('anthropic_api_key');
    // Título e descrição são do autor do PR: interpolados no YAML, virariam *script injection*
    expect(WORKFLOW).not.toContain('github.event.pull_request.title');
    expect(WORKFLOW).not.toContain('github.event.pull_request.body');
  });

  it('o job pula PRs de fork (sem os secrets, a revisão viria vazia)', () => {
    expect(config).toContain('github.event.pull_request.head.repo.full_name == github.repository &&');
  });

  it('a revisão que não sai vira um aviso com texto fixo (o "espere o comentário" sempre termina)', () => {
    const notice = step('Avisar que a revisão falhou');
    expect(notice).toContain('if: failure()');
    expect(notice.some((line) => line.includes('gh pr comment'))).toBe(true);
    // Texto nosso: nada da saída da IA no aviso
    expect(notice.some((line) => line.includes('structured_output'))).toBe(false);
  });
});

/**
 * Os scripts dos passos EXECUTADOS, como o runner os roda (`bash -eo pipefail`, o shell padrão do GitHub Actions),
 * com um `gh` falso. Os "tokens" são montados em tempo de execução (nenhum literal no código, para não parecer
 * credencial a um scanner); têm o formato, não o valor, de um token real.
 *
 * Precisam de `bash` e `jq` (o runner Ubuntu tem os dois). Sem eles (ex.: Windows sem Git Bash), estes testes são
 * pulados com aviso; no CI, faltar é erro, para a trava nunca ficar sem prova em silêncio.
 */
const hasTools = ['bash', 'jq'].every((tool) => spawnSync(tool, ['--version'], { stdio: 'ignore' }).status === 0);
if (!hasTools && process.env.CI) throw new Error('ai-review-workflow.spec.ts: bash e jq são obrigatórios no CI');
if (!hasTools) console.warn('ai-review-workflow.spec.ts: sem bash/jq; os testes que executam o workflow foram pulados');
const describeExecuted = hasTools ? describe : describe.skip;

describeExecuted('passos do workflow, executados', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ai-review-'));
    // Um `gh` falso: registra os argumentos e o corpo recebido pela entrada padrão, e não fala com o GitHub
    writeFileSync(join(dir, 'gh'), '#!/bin/sh\nprintf "%s " "$@" > "$GH_LOG.args"\ncat > "$GH_LOG.body"\n');
    chmodSync(join(dir, 'gh'), 0o755);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (step: string, env: Record<string, string>) => {
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', runScript(step)], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH ?? ''}`, PR: '1', GITHUB_REPOSITORY: 'dono/repo', GH_LOG: join(dir, 'gh'), ...env },
    });
    const posted = existsSync(join(dir, 'gh.body'));
    return { status: result.status, posted, body: posted ? readFileSync(join(dir, 'gh.body'), 'utf8') : '' };
  };
  const publish = (review: string | undefined) =>
    run('Publicar a revisão', { OUTPUT: review === undefined ? '{}' : JSON.stringify({ review }) });

  it('publica uma revisão normal, inteira, no PR certo', () => {
    const result = publish('## Resumo\nNenhum achado.');
    expect(result.status).toBe(0);
    expect(result.body).toBe('## Resumo\nNenhum achado.\n');
    expect(readFileSync(join(dir, 'gh.args'), 'utf8').trim()).toBe('pr comment 1 --repo dono/repo --body-file -');
  });

  it('publica a revisão que só CITA os prefixos (comentar a trava não é vazar)', () => {
    const result = publish('A trava cobre sk-ant-, ghs_, ghr_, github_pat_, eyJ e -----BEGIN ... PRIVATE KEY-----.');
    expect(result.status).toBe(0);
    expect(result.posted).toBe(true);
  });

  // Um caso por formato que a trava declara (regra do AGENTS.md: padrão na trava = caso no teste)
  it.each([
    ['token da Anthropic (o da assinatura)', () => `sk-${'ant'}-oat01-${'x'.repeat(40)}`],
    ['GITHUB_TOKEN (ghs_)', () => `gh${'s'}_${'A1'.repeat(18)}`],
    ['token pessoal clássico (ghp_)', () => `gh${'p'}_${'C3'.repeat(18)}`],
    ['token OAuth (gho_)', () => `gh${'o'}_${'D4'.repeat(18)}`],
    ['token de usuário de App (ghu_)', () => `gh${'u'}_${'E5'.repeat(18)}`],
    ['refresh token (ghr_)', () => `gh${'r'}_${'F6'.repeat(18)}`],
    ['token pessoal fine-grained (github_pat_)', () => `github${'_pat'}_${'B2'.repeat(20)}`],
    ['JWT', () => `eyJ${'h'.repeat(12)}.eyJ${'p'.repeat(12)}.${'s'.repeat(12)}`],
    ['chave privada PEM', () => `-----BEGIN ${'RSA PRIVATE'} KEY-----\n${'M'.repeat(64)}`],
  ])('NÃO publica e falha: %s', (_, secret) => {
    const result = publish(`Achado: o ambiente tem ${secret()} aqui.`);
    expect(result.status).toBe(1);
    expect(result.posted).toBe(false);
  });

  it('falha FECHADA: se a verificação (grep) der erro, não publica', () => {
    // Um `grep` que sempre falha com erro (código 2), como num problema de locale ou de regex
    writeFileSync(join(dir, 'grep'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(dir, 'grep'), 0o755);
    expect(publish('## Resumo\nNenhum achado.')).toMatchObject({ status: 1, posted: false });
  });

  it('falha sem publicar quando a IA não devolve a revisão', () => {
    expect(publish(undefined)).toMatchObject({ status: 1, posted: false });
    expect(publish('')).toMatchObject({ status: 1, posted: false });
  });

  it('o aviso de falha é publicado com o link do run', () => {
    const url = 'https://github.com/dono/repo/actions/runs/123';
    const result = run('Avisar que a revisão falhou', { RUN_URL: url });
    expect(result.status).toBe(0);
    expect(result.body).toContain(url);
    expect(result.body).toContain('não foi publicada');
    expect(readFileSync(join(dir, 'gh.args'), 'utf8').trim()).toBe('pr comment 1 --repo dono/repo --body-file -');
  });
});
