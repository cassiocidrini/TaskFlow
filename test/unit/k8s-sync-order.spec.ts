/**
 * A ordem de sincronização no Argo CD (Módulo 02, 2.6b): as ondas (`sync-wave`) e os dois Jobs como hooks.
 *
 * Protege a ordem que substituiu o `kubectl wait` à mão:
 *   Namespace < NetworkPolicies < Postgres/Kafka < hooks (migração, tópicos) < API e workers
 * Invertida, a API nova sobe antes da migração (código novo sobre o schema velho), ou um pod sobe antes da rede
 * fechada. E os dois Jobs precisam continuar hooks com `BeforeHookCreation`: sem isso, o template imutável do Job
 * travaria a sincronização seguinte (o problema que obrigava o nome por commit).
 *
 * Lê o texto do `kustomization.yaml` (as ondas são patches por tipo, num lugar só) e dos Jobs, como os outros testes de
 * manifesto. A renderização e o schema são validados no job `manifests` do CI.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = join(__dirname, '..', '..', 'k8s', 'base');
const read = (file: string) => readFileSync(join(BASE, file), 'utf8');

/**
 * O valor de uma anotação numa linha (`chave: valor`), por prefixo fixo e sem regex: as chaves têm cara de endereço
 * (`argocd.argoproj.io/...`), e uma regex de endereço sem âncora é o padrão que o CodeQL reprova
 * (js/regex/missing-regexp-anchor, problema 34 do Módulo 02).
 */
function annotation(text: string, key: string): string | undefined {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith(`${key}: `));
  return line?.slice(key.length + 2).replaceAll("'", '');
}

/** `tipo → onda` dos patches de onda do kustomization.yaml (cada `- target:` com `kind` e `sync-wave`). */
function wavesByKind(): Record<string, number> {
  const waves: Record<string, number> = {};
  for (const block of read('kustomization.yaml').split('  - target:').slice(1)) {
    const kind = annotation(block, 'kind');
    const wave = annotation(block, 'argocd.argoproj.io/sync-wave');
    if (kind && wave !== undefined) waves[kind] = Number(wave);
  }
  return waves;
}

/** A onda e o tipo de hook de um Job (anotados no próprio arquivo). */
function hookOf(file: string): { hook?: string; deletePolicy?: string; wave: number } {
  const job = read(file);
  return {
    hook: annotation(job, 'argocd.argoproj.io/hook'),
    deletePolicy: annotation(job, 'argocd.argoproj.io/hook-delete-policy'),
    wave: Number(annotation(job, 'argocd.argoproj.io/sync-wave')),
  };
}

describe('ordem de sincronização no Argo CD (k8s/base)', () => {
  const waves = wavesByKind();
  const migrate = hookOf('migrate-job.yaml');
  const topics = hookOf('kafka-topics-job.yaml');

  it('Namespace antes da rede, a rede antes das dependências', () => {
    expect(waves.Namespace).toBeLessThan(waves.NetworkPolicy);
    expect(waves.NetworkPolicy).toBeLessThan(waves.StatefulSet);
  });

  it('a migração e os tópicos depois do Postgres e do Kafka, e antes da API e dos workers', () => {
    for (const job of [migrate, topics]) {
      expect(job.wave).toBeGreaterThan(waves.StatefulSet);
      expect(job.wave).toBeLessThan(waves.Deployment);
    }
  });

  it('o que recebe tráfego ou escala vem na mesma onda da API', () => {
    for (const kind of ['HorizontalPodAutoscaler', 'PodDisruptionBudget', 'Gateway', 'HTTPRoute']) {
      expect(waves[kind]).toBe(waves.Deployment);
    }
  });

  it.each([
    ['migração', migrate],
    ['tópicos', topics],
  ])('o Job de %s é um hook recriado a cada sincronização', (_, job) => {
    expect(job.hook).toBe('Sync');
    expect(job.deletePolicy).toBe('BeforeHookCreation');
  });
});
