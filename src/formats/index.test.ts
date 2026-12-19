/**
 * @module-tag windows
 * @module-tag macos
 */
import { describe, expect, it } from 'vite-plus/test';

import { ProblemCode } from '../problems.ts';
import { formatOf } from './index.ts';

describe('formatOf', () => {
  it.each([
    ['/a/acme.openapi.jsonc', 'acme'],
    ['C:\\specs\\Acme.OpenAPI.JSONC', 'Acme'],
    ['/a/my.api.v2.openapi.jsonc', 'my.api.v2'],
  ])('names %s %s', (fileName, name) => {
    expect(formatOf(fileName)?.name).toBe(name);
  });

  it.each([
    '/a/acme.openapi.yaml',
    '/a/acme.openapi.yml',
    '/a/acme.jsonc',
    '/a/acme.openapi.json',
    '.openapi.jsonc',
    '/a/.openapi.jsonc',
    'C:\\specs\\.openapi.jsonc',
  ])('has no format for %s', fileName => {
    expect(formatOf(fileName)).toBeUndefined();
  });

  it('emits module augmentation registration text that looks up no name in the augmented module', () => {
    const spec = formatOf('dir/billing.openapi.jsonc');
    expect(spec).toBeDefined();
    expect(
      spec?.format.registration({
        fileName: 'dir/billing.openapi.jsonc',
        name: spec.name,
        register: { module: '@acme/client', interface: 'Specs' },
      }).text,
    ).toBe(
      `declare module "@acme/client" {
interface Specs {
"billing": { paths: import("./billing.openapi.jsonc").paths; components: import("./billing.openapi.jsonc").components; operations: import("./billing.openapi.jsonc").operations };
}
}
`,
    );
  });
});

describe('the .openapi.jsonc format', () => {
  const map = (content: string) => formatOf('x.openapi.jsonc')?.format.map(content, { readWriteMarkers: false });

  it('reports a JSONC syntax error at its offset, without types', () => {
    expect(map('{ "openapi": }')).toEqual({
      text: undefined,
      problems: [
        {
          start: 13,
          length: 1,
          code: ProblemCode.InvalidSyntax,
          message: "Invalid JSONC: Unexpected character '}': expected a value.",
        },
      ],
    });
  });

  it('does not turn recoverable problems into file diagnostics', () => {
    const content = `{
	"openapi": "3.1.0",
	"paths": { "/a": { "get": { "responses": { "200": { "$ref": "#/nope" } } } } },
	"components": { "schemas": { "A": { "properties": { "x": 5 } } } }
}`;
    const result = map(content);
    expect(result?.text).toContain('unknown');
    expect(result?.problems).toEqual([]);
  });
});
