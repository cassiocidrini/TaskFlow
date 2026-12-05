/**
 * A revisão de PR por IA (`.github/workflows/ai-review.yml`, Etapa E.6, ADR-0019) e o seu limite de privilégio.
 *
 * Protege as regras que tornam seguro deixar um modelo ler conteúdo não confiável (o PR) com um token na mão:
 * - só ferramentas de LER (mais o comentário de linha): nenhum `Edit`/`Write` e nenhum `Bash` além de `gh pr diff/view`.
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
  return childrenOf(lines.findIndex((line) => line.trimEnd() === `${key}:` || line.trimEnd().endsWith(` ${key}:`)));
}

/** As linhas de configuração de um passo (`- name: <nome>`), até o próximo passo. */
function step(name: string): string[] {
  return childrenOf(lines.findIndex((line) => line.trim() === `- name: ${name}`));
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
  it('só ferramentas de ler (e o comentário de linha): nada de editar, escrever, publicar ou Bash amplo', () => {
    expect(flagValues('--allowedTools').sort()).toEqual(
      [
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

  it('o concurrency fica no job review (no workflow, uma label qualquer cancelaria o review em andamento)', () => {
    expect(lines.filter((line) => line.trimStart().startsWith('concurrency:'))).toHaveLength(1);
    expect(block('review')).toContain('concurrency:');
  });

  it('quem publica a revisão é o workflow, a partir da saída estruturada, com a trava de credencial', () => {
    expect(config.some((line) => line.startsWith('--json-schema '))).toBe(true);
    const publish = step('Publicar a revisão');
    // O texto da IA chega por env (nunca `${{ }}` dentro do script)
    expect(publish).toContain('OUTPUT: ${{ steps.review.outputs.structured_output }}');
    expect(publish.some((line) => line.startsWith('if printf ') && line.includes('sk-ant-') && line.includes('gh[opsu]_'))).toBe(true);
    expect(publish.some((line) => line.startsWith('printf ') && line.includes('gh pr comment'))).toBe(true);
    // Nada de `${{ }}` DENTRO do script: o valor entraria no texto do shell antes de ele ler (aspa vira comando)
    const script = publish.slice(publish.indexOf('run: |') + 1);
    expect(script.length).toBeGreaterThan(0);
    expect(script.some((line) => line.includes('${{'))).toBe(false);
    // A trava vem ANTES da publicação
    const guard = publish.findIndex((line) => line.startsWith('if printf '));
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
});
