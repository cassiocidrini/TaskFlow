/**
 * A revisão de PR por IA (`.github/workflows/ai-review.yml`, Etapa E.6, ADR-0019) e o seu limite de privilégio.
 *
 * Protege as regras que tornam seguro deixar um modelo ler conteúdo não confiável (o PR) com um token na mão:
 * - só ferramentas de LER e de COMENTAR: nenhum `Edit`/`Write` e nenhum `Bash` além de `gh pr diff/view/comment`. Um
 *   `Bash` amplo transformaria um *prompt injection* no PR em execução de código no runner;
 * - a leitura fora do repositório negada (o `/proc` tem os tokens no ambiente do processo);
 * - permissões mínimas: nada no topo, e no job só ler o código e comentar no PR;
 * - a action fixada por SHA (cadeia de suprimentos, E.2);
 * - o `concurrency` no JOB: no workflow, uma label qualquer cancelava o review em andamento (achado do 1º review);
 * - sem `synchronize`: a cota da assinatura não é gasta revisando o mesmo PR a cada push.
 *
 * Lê o YAML como texto, por linha e com comparações fixas (sem regex: a lição do CodeQL nos testes do Módulo 02).
 * Quem confere a sintaxe do workflow é o `actionlint`.
 */
import { readFileSync } from 'node:fs';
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
  const start = lines.findIndex((line) => line.trimEnd() === `${key}:` || line.trimEnd().endsWith(` ${key}:`));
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
  it('só ferramentas de ler e de comentar: nada de editar, escrever ou Bash amplo', () => {
    expect(flagValues('--allowedTools').sort()).toEqual(
      [
        'Bash(gh pr comment:*)',
        'Bash(gh pr diff:*)',
        'Bash(gh pr view:*)',
        'Glob',
        'Grep',
        'Read',
        'mcp__github_inline_comment__create_inline_comment',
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

  it('o concurrency fica no job (no workflow, uma label qualquer cancelaria o review em andamento)', () => {
    const concurrency = lines.filter((line) => line.trimStart().startsWith('concurrency:'));
    expect(concurrency).toHaveLength(1);
    // Indentado: dentro de `jobs.review`, não na raiz do workflow
    expect(concurrency[0].startsWith('concurrency:')).toBe(false);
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
});
