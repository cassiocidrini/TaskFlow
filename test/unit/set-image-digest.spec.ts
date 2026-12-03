/**
 * O script que troca o digest no overlay (`scripts/k8s/set-image-digest.sh`, Módulo 02, 2.6b).
 *
 * Protege o passo que abre o PR de deploy a cada imagem nova: ele precisa trocar SÓ a linha do digest da imagem pedida
 * (os comentários do overlay ficam), e falhar em vez de gerar um arquivo quebrado (digest fora do formato, imagem que
 * não está no arquivo). Um PR de deploy com o overlay errado poria no cluster uma versão que ninguém escolheu.
 *
 * Roda o script de verdade (bash) sobre uma cópia temporária do overlay local.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'k8s', 'set-image-digest.sh');
const OVERLAY = join(ROOT, 'k8s', 'overlays', 'local', 'kustomization.yaml');
const APP = 'ghcr.io/cassiocidrini/taskflow';
const MIGRATE = 'ghcr.io/cassiocidrini/taskflow-migrate';
const NEW_DIGEST = `sha256:${'a'.repeat(64)}`;

describe('set-image-digest.sh', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'overlay-'));
    file = join(dir, 'kustomization.yaml');
    copyFileSync(OVERLAY, file);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (image: string, digest: string) => execFileSync('bash', [SCRIPT, file, image, digest], { stdio: 'pipe' });

  it('troca só a linha do digest da imagem pedida; o resto do arquivo (comentários inclusive) fica igual', () => {
    const before = readFileSync(file, 'utf8').split('\n');
    run(APP, NEW_DIGEST);
    const after = readFileSync(file, 'utf8').split('\n');

    const changed = after.map((line, i) => [before[i], line]).filter(([a, b]) => a !== b);
    expect(after).toHaveLength(before.length);
    expect(changed).toHaveLength(1);
    expect(changed[0][1].trim()).toBe(`digest: ${NEW_DIGEST}`);
    // A linha trocada é a de baixo do `- name:` da API, não a da migração
    const at = after.findIndex((line) => line.trim() === `- name: ${APP}`);
    expect(after[at + 1].trim()).toBe(`digest: ${NEW_DIGEST}`);
  });

  it('não confunde a API com a migração (um nome é prefixo do outro)', () => {
    run(MIGRATE, NEW_DIGEST);
    const lines = readFileSync(file, 'utf8').split('\n').map((line) => line.trim());

    expect(lines[lines.indexOf(`- name: ${MIGRATE}`) + 1]).toBe(`digest: ${NEW_DIGEST}`);
    expect(lines[lines.indexOf(`- name: ${APP}`) + 1]).not.toBe(`digest: ${NEW_DIGEST}`);
  });

  it.each([
    ['digest fora do formato', APP, 'sha256:curto'],
    ['imagem que não está no arquivo', 'ghcr.io/outro/projeto', NEW_DIGEST],
  ])('falha sem mexer no arquivo: %s', (_, image, digest) => {
    const before = readFileSync(file, 'utf8');

    expect(() => run(image, digest)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
});
