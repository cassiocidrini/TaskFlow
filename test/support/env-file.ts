import { readFileSync } from 'node:fs';

/**
 * Lê um arquivo `.env` como o `configMapGenerator` do Kustomize o lê (Módulo 02, 2.6a): `CHAVE=valor` por linha,
 * comentários (`#`) e linhas vazias ignorados, e o valor como texto, sem aspas, como o `envFrom` o entrega ao container.
 * Usado pelos testes de manifesto para validar a configuração do cluster nos schemas de ambiente da aplicação.
 */
export function readEnvFile(path: string): Record<string, string> {
  const entries = readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const separator = line.indexOf('=');
      return [line.slice(0, separator), line.slice(separator + 1)] as const;
    });
  return Object.fromEntries(entries);
}
