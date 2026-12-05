/**
 * Todo job de todo workflow (`.github/workflows/*.yml`) com `timeout-minutes`.
 *
 * Protege contra o job que trava e segura o PR: sem o campo, o GitHub espera o padrão de 6 HORAS antes de matar o job.
 * Aconteceu: um `npm ci` que terminou a instalação e não saiu segurou o E2E de um PR de deploy por mais de 14 min, até
 * ser cancelado à mão (Módulo 03, problema 26). O critério do valor (~5x o máximo medido, piso de 5 min) está no
 * comentário do `ci.yml`; este teste garante que um job NOVO não nasça sem ele, o que nenhuma revisão pega sempre.
 *
 * Lê o YAML como texto, por linha (sem regex: a lição do CodeQL nos testes do Módulo 02): os jobs são as chaves com 2
 * espaços abaixo de `jobs:`, e o campo é uma chave com 4 espaços dentro do bloco do job. Comentário no fim da linha
 * (`timeout-minutes: 10 # ...`) e fim de linha CRLF são aceitos; um arquivo sem a linha `jobs:` reprova, em vez de ser
 * lido inteiro como se fosse a lista de jobs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOWS = join(__dirname, '..', '..', '.github', 'workflows');
const files = readdirSync(WORKFLOWS).filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'));

const indentOf = (line: string) => line.length - line.trimStart().length;

/** A linha sem o comentário do fim (` # ...`) e sem os espaços (e o `\r` do CRLF) das pontas. */
const content = (line: string) => {
  const comment = line.indexOf(' #');
  return (comment === -1 ? line : line.slice(0, comment)).trimEnd();
};

/** Cada job do workflow, com o valor do `timeout-minutes` (ou `undefined`, se não tiver). */
function jobTimeouts(text: string): Map<string, number | undefined> {
  const lines = text.split('\n');
  const jobs = new Map<string, number | undefined>();
  const start = lines.findIndex((line) => content(line) === 'jobs:');
  // Sem `jobs:`, o `slice(start + 1)` leria o arquivo inteiro: chaves de outros blocos virariam "jobs"
  if (start === -1) throw new Error('workflow sem a linha `jobs:`');
  let current: string | undefined;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (indentOf(line) === 0) break;
    const text = content(line).trim();
    if (indentOf(line) === 2 && text.endsWith(':')) {
      current = text.slice(0, -1);
      jobs.set(current, undefined);
    } else if (current && indentOf(line) === 4 && text.startsWith('timeout-minutes:')) {
      jobs.set(current, Number(text.slice('timeout-minutes:'.length)));
    }
  }
  return jobs;
}

describe('timeout-minutes em todo job dos workflows', () => {
  // Números fixos de propósito: a trava contra o teste passar VAZIO (um diretório errado, um parser que não acha nada).
  // Juntar ou remover jobs obriga a mexer aqui, e isso é barato perto de um teste que não confere nada
  it('há workflows e jobs para conferir (o teste não passa vazio)', () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
    const total = files.reduce((sum, file) => sum + jobTimeouts(readFileSync(join(WORKFLOWS, file), 'utf8')).size, 0);
    expect(total).toBeGreaterThanOrEqual(11);
  });

  it.each(files)('%s: todo job tem timeout-minutes entre 5 e 30', (file) => {
    const jobs = jobTimeouts(readFileSync(join(WORKFLOWS, file), 'utf8'));
    expect(jobs.size).toBeGreaterThan(0);
    for (const [job, timeout] of jobs) {
      // O nome do job na mensagem: a falha diz QUAL job ficou sem timeout
      expect({ job, timeout }).toEqual({ job, timeout: expect.any(Number) });
      // Piso de 5 min (menos que isso mata job legítimo com cache frio); teto de 30 (mais que isso já é quase não ter)
      expect(timeout).toBeGreaterThanOrEqual(5);
      expect(timeout).toBeLessThanOrEqual(30);
    }
  });

  it('lê comentário no fim da linha e CRLF, e recusa um arquivo sem `jobs:`', () => {
    const yaml = ['on: push', 'jobs: # os jobs', '  a:', '    timeout-minutes: 10 # ~5x o medido', '  b:', '    runs-on: x'];
    expect([...jobTimeouts(yaml.join('\r\n'))]).toEqual([['a', 10], ['b', undefined]]);
    expect(() => jobTimeouts('on: push\nsteps:\n  a:\n    timeout-minutes: 10\n')).toThrow('jobs:');
  });
});
