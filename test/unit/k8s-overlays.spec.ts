/**
 * Os ambientes do Kustomize (`k8s/overlays/*`, Módulo 02, 2.6a) e o lugar ÚNICO da versão da aplicação.
 *
 * Protege a regra que tirou o digest de cinco manifestos e o pôs em duas linhas por ambiente:
 * - a base NÃO fixa a imagem da aplicação (sem `@sha256` nem tag nos manifestos): um digest esquecido num deles
 *   deixaria um processo numa versão e o resto em outra, sem o overlay perceber;
 * - todo overlay fixa as DUAS imagens da aplicação (API e migração) por digest: um overlay sem `images:` rodaria a
 *   imagem sem versão nenhuma (`:latest`, a que estiver no registry);
 * - o prod tira a liberação das cargas de medição com um `op: test` antes do `remove`: se a ordem das regras da
 *   NetworkPolicy mudar, o Kustomize falha em vez de remover a regra errada (a do Envoy).
 *
 * A renderização completa e o schema do Kubernetes são validados no job `manifests` do CI (`npm run k8s:validate`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const K8S = join(__dirname, '..', '..', 'k8s');
const APP_IMAGES = ['ghcr.io/cassiocidrini/taskflow', 'ghcr.io/cassiocidrini/taskflow-migrate'];
const read = (...path: string[]) => readFileSync(join(K8S, ...path), 'utf8');

const overlays = readdirSync(join(K8S, 'overlays'));

describe('ambientes do Kustomize (k8s/overlays)', () => {
  it('existem o local (aplicado) e o prod (só validado)', () => {
    expect(overlays.sort()).toEqual(['local', 'prod']);
  });

  it('a base não fixa a versão das imagens da aplicação: só o nome, sem tag nem digest', () => {
    const base = readdirSync(join(K8S, 'base'))
      .filter((file) => file.endsWith('.yaml'))
      .map((file) => read('base', file))
      .join('\n');
    // Por linha e prefixo FIXO (`startsWith`), sem regex: uma regex que procura um endereço sem âncora (`^`) é o padrão
    // que o CodeQL reprova (js/regex/missing-regexp-anchor), porque casaria o endereço em qualquer ponto do texto
    const appImages = base
      .split('\n')
      .map((line) => line.trim())
      .flatMap((line) => (line.startsWith('image: ') || line.startsWith('value: ') ? [line.split(': ')[1].trim()] : []))
      .filter((image) => image.startsWith('ghcr.io/cassiocidrini/'));

    expect(appImages.length).toBeGreaterThanOrEqual(3);
    for (const image of appImages) {
      expect(APP_IMAGES).toContain(image);
    }
  });

  it.each(overlays)('o overlay %s fixa a API e a migração por digest', (overlay) => {
    const kustomization = read('overlays', overlay, 'kustomization.yaml');

    // `- name: <imagem>` e, na linha de baixo, `digest: <valor>`. Por comparação de linhas, sem montar regex com o nome
    // da imagem (o CodeQL reprovou esse padrão na 2.2: js/incomplete-sanitization)
    const lines = kustomization.split('\n').map((line) => line.trim());
    for (const image of APP_IMAGES) {
      const at = lines.indexOf(`- name: ${image}`);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toMatch(/^digest: sha256:[0-9a-f]{64}$/);
    }
  });

  it('o prod confere a regra antes de removê-la da NetworkPolicy da API (op: test antes do remove)', () => {
    const prod = read('overlays', 'prod', 'kustomization.yaml');

    expect(prod).toMatch(/op: test\n\s+path: \/spec\/ingress\/0\/from\/1\/[^\n]+\n\s+value: load-test\n\s+- op: remove/);
  });
});
