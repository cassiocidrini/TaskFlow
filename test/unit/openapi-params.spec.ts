/**
 * Parâmetros do contrato da API (`docs/api/openapi.json`) sem IDs de exemplo.
 *
 * Protege quem usa o Swagger: o "Try it out" preenche o campo com o `example` do parâmetro. Um UUID inventado ali vira
 * uma requisição para um recurso que não existe, e a resposta é um 404 "não encontrado" que parece bug da API.
 * Exemplos em corpos e respostas são inofensivos, e um valor que funciona (o `limit=20`) também.
 *
 * Lê o arquivo versionado: o `npm run openapi:check` do CI garante que ele é igual ao contrato do código.
 */
import { readFileSync } from 'node:fs';

interface Parameter {
  name: string;
  example?: unknown;
  schema?: { example?: unknown };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

describe('Parâmetros do contrato da API', () => {
  const document = JSON.parse(readFileSync('docs/api/openapi.json', 'utf8')) as {
    paths: Record<string, Record<string, { parameters?: Parameter[] }>>;
  };
  const parameters = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods).flatMap(([method, operation]) =>
      (operation.parameters ?? []).map((parameter) => ({ route: `${method.toUpperCase()} ${path}`, ...parameter })),
    ),
  );

  it('encontra os parâmetros de ID (sem isto, um contrato vazio passaria)', () => {
    expect(parameters.map(({ name }) => name)).toEqual(expect.arrayContaining(['projectId', 'taskId', 'cursor']));
  });

  it('nenhum parâmetro vem preenchido com um ID inventado', () => {
    const invented = parameters.filter(({ example, schema }) =>
      [example, schema?.example].some((value) => typeof value === 'string' && UUID.test(value)),
    );

    expect(invented.map(({ route, name }) => `${route}: ${name}`)).toEqual([]);
  });
});
