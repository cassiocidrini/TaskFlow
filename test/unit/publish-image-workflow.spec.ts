/**
 * Quando o `publish-image.yml` publica uma imagem (Etapa E.3, Módulo 03): o filtro `paths` do `push`.
 *
 * O build não é bit a bit reproduzível: cada execução gera um digest novo, e cada digest novo abre um PR de deploy.
 * Por isso o workflow só roda quando muda algo que ENTRA na imagem, ou o pipeline que a publica. Protege:
 * - cobertura: todo item da allowlist do `.dockerignore` (e o `Dockerfile`) está no filtro. Um arquivo novo na
 *   allowlist sem entrada aqui mudaria a imagem sem publicá-la;
 * - o pipeline: todo script de `scripts/` que o workflow executa está no filtro, e o próprio workflow também;
 * - o ciclo: nada em `k8s/` casa. O PR de deploy muda só um overlay; se ele publicasse, abriria outro PR de deploy,
 *   para sempre;
 * - a forma: `paths` (lista do que publica), não `paths-ignore`. A lista do que ignorar deixava cada bump do
 *   Dependabot no docker-compose ou no ci.yml publicar uma imagem igual (etapa 10 da execução guiada).
 *
 * Lê o YAML como texto, por linha e com comparações fixas, como os outros testes de workflow (sem regex: a lição do
 * CodeQL no Módulo 02). Quem confere a sintaxe é o `actionlint`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const lines = readFileSync(join(ROOT, '.github', 'workflows', 'publish-image.yml'), 'utf8').split('\n');

/** As linhas sem indentação, sem as vazias e sem os comentários. */
const config = lines.map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));

/** Os itens da lista `paths:` (o primeiro `paths:` do arquivo é o do `push`), sem as aspas. */
function pushPaths(): string[] {
  const start = config.indexOf('paths:');
  if (start === -1) return [];
  const items: string[] = [];
  for (const line of config.slice(start + 1)) {
    if (!line.startsWith('- ')) break;
    items.push(line.slice(2).trim().replaceAll("'", ''));
  }
  return items;
}

/** Os itens liberados pela allowlist do `.dockerignore` (`!src/` → `src/`). */
function dockerAllowlist(): string[] {
  return readFileSync(join(ROOT, '.dockerignore'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('!'))
    .map((line) => line.slice(1));
}

describe('publish-image.yml: o filtro de quando publicar', () => {
  const paths = pushPaths();

  it('usa a lista do que publica (paths), não a do que ignorar (paths-ignore)', () => {
    expect(paths.length).toBeGreaterThan(0);
    expect(config).not.toContain('paths-ignore:');
  });

  it('cobre toda a allowlist do .dockerignore (pasta → pasta/**) e o Dockerfile', () => {
    const allowlist = dockerAllowlist();
    expect(allowlist).toContain('src/');
    const expected = allowlist.map((item) => (item.endsWith('/') ? `${item}**` : item));
    expect(paths).toEqual(expect.arrayContaining([...expected, 'Dockerfile', '.dockerignore']));
  });

  it('cobre o próprio workflow e todo script que ele executa', () => {
    const scripts = config
      .flatMap((line) => line.split(' '))
      .filter((word) => word.startsWith('scripts/'));
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    expect(paths).toEqual(expect.arrayContaining([...new Set(scripts), '.github/workflows/publish-image.yml']));
  });

  it('nada em k8s/ casa: o PR de deploy não publica outra imagem (sem ciclo)', () => {
    expect(paths.filter((path) => path.startsWith('k8s') || path.startsWith('**'))).toEqual([]);
  });
});
