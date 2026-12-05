/**
 * Todo job de todo workflow (`.github/workflows/*.yml`) com `timeout-minutes`.
 *
 * Protege contra o job que trava e segura o PR: sem o campo, o GitHub espera o padrão de 6 HORAS antes de matar o job.
 * Aconteceu: um `npm ci` que terminou a instalação e não saiu segurou o E2E de um PR de deploy por mais de 14 min, até
 * ser cancelado à mão (Módulo 03, problema 26). O critério do valor (~5x o máximo medido, piso de 5 min) está no
 * comentário do `ci.yml`; este teste garante que um job NOVO não nasça sem ele, o que nenhuma revisão pega sempre.
 *
 * Lê o YAML como texto, por linha (sem regex: a lição do CodeQL nos testes do Módulo 02): os jobs são as chaves com 2
 * espaços abaixo de `jobs:`, e o campo é uma chave com 4 espaços dentro do bloco do job.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOWS = join(__dirname, '..', '..', '.github', 'workflows');
const files = readdirSync(WORKFLOWS).filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'));

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Cada job do workflow, com o valor do `timeout-minutes` (ou `undefined`, se não tiver). */
function jobTimeouts(text: string): Map<string, number | undefined> {
  const lines = text.split('\n');
  const jobs = new Map<string, number | undefined>();
  const start = lines.indexOf('jobs:');
  let current: string | undefined;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (indentOf(line) === 0) break;
    if (indentOf(line) === 2 && line.trimEnd().endsWith(':')) {
      current = line.trim().slice(0, -1);
      jobs.set(current, undefined);
    } else if (current && indentOf(line) === 4 && line.trim().startsWith('timeout-minutes:')) {
      jobs.set(current, Number(line.trim().slice('timeout-minutes:'.length)));
    }
  }
  return jobs;
}

describe('timeout-minutes em todo job dos workflows', () => {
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
});
