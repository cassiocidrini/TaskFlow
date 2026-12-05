/**
 * Portão do `npm audit` com exceções com prazo (ADR-0016): `npm run security:audit`. O CI roda este no lugar do
 * `npm audit --omit=dev --audit-level=high`, que não aceita lista de exceções.
 *
 * Reprova (código 1) se houver aviso HIGH/CRITICAL de dependência de PRODUÇÃO sem exceção, com exceção vencida, ou se
 * o arquivo de exceções for inválido. Avisa (sem reprovar) quando uma exceção não é mais necessária: o upstream
 * corrigiu, e ela deve sair no próximo PR. A lógica está em `vulnerability-exceptions.ts`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluate, type ExceptionsFile, findingsFrom, validateExceptions } from './vulnerability-exceptions';

const ROOT = join(__dirname, '..', '..');
const EXCEPTIONS_PATH = join(ROOT, 'security', 'vulnerability-exceptions.json');

function main(): number {
  const file = JSON.parse(readFileSync(EXCEPTIONS_PATH, 'utf8')) as ExceptionsFile;
  const errors = validateExceptions(file);
  if (errors.length > 0) {
    console.error(`Arquivo de exceções inválido (${EXCEPTIONS_PATH}):\n- ${errors.join('\n- ')}`);
    return 1;
  }

  // O npm audit sai com código ≠ 0 quando HÁ vulnerabilidade: o código dele não é erro de execução, o JSON é o dado
  const audit = spawnSync('npm', ['audit', '--omit=dev', '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (!audit.stdout) {
    console.error(`npm audit não devolveu resultado: ${audit.stderr}`);
    return 1;
  }

  const today = new Date().toISOString().slice(0, 10);
  const result = evaluate(findingsFrom(JSON.parse(audit.stdout)), file, today);
  // Tudo no MESMO fluxo (stdout), na ordem do relatório: o log do GitHub Actions intercala stdout e stderr, e com
  // `console.error` no meio o cabeçalho "SEM exceção" caía no meio da lista das aceitas (05/12: 1 aviso bloqueado
  // parecia 8). Quem decide se reprova é o código de saída, não o fluxo
  const report: string[] = [];
  const line = (f: { package: string; advisory: string; severity: string; title: string }) =>
    `  ${f.severity.toUpperCase().padEnd(8)} ${f.package}  ${f.advisory}  ${f.title}`;

  if (result.accepted.length > 0) {
    report.push(`Aceitas com prazo (${result.accepted.length}), ver security/vulnerability-exceptions.json:`, ...result.accepted.map(line));
  }
  if (result.stale.length > 0) {
    report.push(`Exceções que o npm audit não acusa mais (remova-as): ${result.stale.join(', ')}`);
  }
  if (result.expired.length > 0) {
    report.push('Exceção VENCIDA: revise (o upstream corrigiu?) ou renove com nova análise:', ...result.expired.map(line));
  }
  if (result.blocked.length > 0) {
    report.push('Vulnerabilidade HIGH/CRITICAL de produção SEM exceção:', ...result.blocked.map(line));
  }
  const failed = result.blocked.length + result.expired.length > 0;
  report.push(failed ? 'Portão do npm audit: REPROVADO' : 'Portão do npm audit: aprovado');
  console.log(report.join('\n'));
  return failed ? 1 : 0;
}

process.exitCode = main();
