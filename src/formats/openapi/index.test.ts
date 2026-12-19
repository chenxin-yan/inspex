/**
 * Type shapes are compared with openapi-typescript in tests/differential.test.ts; these tests cover what
 * the oracle cannot: problems, and the places where inspex deliberately differs.
 *
 * @module-tag windows
 * @module-tag macos
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { parseJsonc } from '../../jsonc.ts';
import { ProblemCode } from '../../problems.ts';
import { generateOpenApiTypes } from './index.ts';

const doc = (extra: Record<string, unknown>) => ({
  openapi: '3.1.0',
  info: { title: 't', version: '1' },
  ...extra,
});
const get = (operationId?: string) => ({
  get: { operationId, responses: { 200: { description: 'ok' } } },
});

describe('documents that cannot be typed', () => {
  it.each([
    [[], [[], 'An OpenAPI document must be a JSON object.']],
    [{ swagger: '2.0' }, [['swagger'], 'Swagger 2.0 is not supported: convert the document to OpenAPI 3.0 or 3.1.']],
    [{ openapi: '3.2.0' }, [['openapi'], 'Unsupported OpenAPI version "3.2.0": inspex supports OpenAPI 3.0 and 3.1.']],
    [{ info: {} }, [[], 'Unsupported OpenAPI version null: inspex supports OpenAPI 3.0 and 3.1.']],
  ])('%j', (input, [pointer, message]) => {
    expect(generateOpenApiTypes(input)).toEqual({
      text: undefined,
      problems: [{ pointer, message, code: ProblemCode.UnsupportedDocument }],
    });
  });
});

describe('a broken part of a spec', () => {
  it('keeps the first of two operations with one operationId in operations', () => {
    const { text, problems } = generateOpenApiTypes(doc({ paths: { '/a': get('same'), '/b': get('same') } }));
    expect(problems).toEqual([
      {
        pointer: ['paths', '/b', 'get', 'operationId'],
        code: ProblemCode.DuplicateOperationId,
        message:
          'Duplicate operationId "same", first used at #/paths/~1a/get/operationId; this operation is typed inline in paths and left out of operations (at #/paths/~1b/get/operationId)',
      },
    ]);
    expect(text).toContain('get: operations["same"];');
    expect(text?.match(/^same: \{/gm)).toHaveLength(1);
  });

  it.each([
    ['#/components/schemas/Missing', ProblemCode.UnresolvableRef, 'Cannot resolve $ref "#/components/schemas/Missing"'],
    ['other.json#/A', ProblemCode.UnsupportedRef, 'External $ref "other.json#/A" is not supported'],
    ['#/paths/~1a', ProblemCode.UnsupportedRef, '$ref "#/paths/~1a" does not point to a schema'],
    [
      '#/components/schemas/A/type',
      ProblemCode.UnsupportedRef,
      '$ref "#/components/schemas/A/type" does not point to a schema',
    ],
  ])('types $ref %s as unknown and reports it', (ref, code, message) => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        paths: { '/a': get('a') },
        components: {
          schemas: {
            A: { type: 'array', items: {} },
            B: { type: 'object', properties: { x: { $ref: ref } } },
          },
        },
      }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]?.pointer).toEqual(['components', 'schemas', 'B', 'properties', 'x', '$ref']);
    expect(problems[0]?.code).toBe(code);
    expect(problems[0]?.message).toContain(message);
    expect(text).toContain('x?: unknown;');
  });

  it('leaves out a parameter whose $ref cannot be resolved', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        paths: {
          '/a': { get: { parameters: [{ $ref: '#/components/parameters/Nope' }], responses: {} } },
        },
      }),
    );
    expect(problems.map(p => p.pointer)).toEqual([['paths', '/a', 'get', 'parameters', '0', '$ref']]);
    expect(text).toContain('query?: never;');
  });

  it('reports a path item that is not an object', () => {
    const { text, problems } = generateOpenApiTypes(doc({ paths: { '/bad': 42, '/a': get('a') } }));
    expect(problems.map(p => [p.pointer, p.code])).toEqual([[['paths', '/bad'], ProblemCode.InvalidValue]]);
    expect(text).toContain('"/a": {');
    expect(text).not.toContain('"/bad"');
  });

  it('reports every unresolved parameter reference, and a parameter without a name or location', () => {
    const { problems } = generateOpenApiTypes(
      doc({
        paths: {
          '/a': {
            parameters: [{ $ref: '#/components/parameters/One' }],
            get: {
              parameters: [
                { $ref: '#/components/parameters/Two' },
                { $ref: '#/components/parameters/Three' },
                { name: 'x', in: 'body', schema: { type: 'string' } },
              ],
              responses: {},
            },
          },
        },
      }),
    );
    expect(problems.map(p => [p.pointer.join('/'), p.code])).toEqual([
      ['paths//a/parameters/0/$ref', ProblemCode.UnresolvableRef],
      ['paths//a/get/parameters/0/$ref', ProblemCode.UnresolvableRef],
      ['paths//a/get/parameters/1/$ref', ProblemCode.UnresolvableRef],
      ['paths//a/get/parameters/2', ProblemCode.InvalidValue],
    ]);
  });

  it('reports a value that is not a schema and types it as unknown', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({ components: { schemas: { A: { type: 'object', properties: { x: 'string' } } } } }),
    );
    expect(problems.map(p => [p.pointer, p.code])).toEqual([
      [['components', 'schemas', 'A', 'properties', 'x'], ProblemCode.InvalidValue],
    ]);
    expect(text).toContain('x?: unknown;');
  });
});

describe('deliberate differences from openapi-typescript', () => {
  it('gives schemas on an eager reference cycle a type alias, so they are not circular', () => {
    const { text } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Json: {
              anyOf: [{ type: 'array', items: { $ref: '#/components/schemas/Json' } }, { type: 'string' }],
            },
            A: { type: 'array', items: { $ref: '#/components/schemas/B' } },
            B: { oneOf: [{ $ref: '#/components/schemas/A' }, { type: 'number' }] },
            Tree: {
              type: 'object',
              properties: {
                children: { type: 'array', items: { $ref: '#/components/schemas/Tree' } },
              },
            },
          },
        },
      }),
    );
    expect(text).toContain('Json: $schema_Json;');
    expect(text).toContain('type $schema_Json = $schema_Json[] | string;');
    expect(text).toContain('type $schema_A = $schema_B[];');
    expect(text).toContain('type $schema_B = $schema_A | number;');
    // Through an object property, recursion is lazy and needs no alias.
    expect(text).toContain('children?: components["schemas"]["Tree"][];');
  });
});

describe('limits inherited from openapi-typescript', () => {
  it('ignores the siblings of a 3.1 $ref', () => {
    const { text } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            A: { type: 'object', properties: { id: { type: 'string' } } },
            B: {
              $ref: '#/components/schemas/A',
              required: ['id'],
              properties: { name: { type: 'string' } },
            },
          },
        },
      }),
    );
    expect(text).toContain('B: components["schemas"]["A"];');
  });

  it('types { const: null } as unknown', () => {
    const { text } = generateOpenApiTypes(doc({ components: { schemas: { N: { const: null } } } }));
    expect(text).toContain('N: unknown;');
  });
});

it('tags a schema emitted under its own pointer with an inherited discriminator, once, by its decoded name', () => {
  const extendsPet = () => ({ allOf: [{ $ref: '#/components/schemas/Pet' }] });
  const { text, problems } = generateOpenApiTypes(
    doc({
      components: {
        schemas: {
          Pet: {
            type: 'object',
            required: ['kind'],
            properties: { kind: { type: 'string' } },
            discriminator: { propertyName: 'kind' },
          },
          // An inline schema has no name: a tag from `Pets` beside its own `kind` would make it `never`.
          Pets: {
            type: 'array',
            items: { ...extendsPet(), properties: { kind: { const: 'cat' } } },
          },
          '50%': extendsPet(),
          // One segment that reads as three: `a`, `properties`, `b`.
          'a\0properties\0b': extendsPet(),
          a: { type: 'object', properties: { b: { anyOf: [{ type: 'string' }] } } },
          // A named `$defs` entry is emitted under its own pointer, like a component.
          Holder: { $defs: { Cat: extendsPet() } },
          // A schema that declares the property is not given it a second time: that does not compile.
          Lion: { ...extendsPet(), properties: { kind: { const: 'lion' } } },
          // A mapping names a schema by its whole pointer, not by a last segment it shares.
          Tiger: {
            allOf: [
              {
                discriminator: {
                  propertyName: 'stripes',
                  mapping: { nested: '#/components/schemas/Holder/$defs/Tiger' },
                },
              },
            ],
          },
          Dog: { type: 'object' },
          Animal: {
            oneOf: [{ $ref: '#/components/schemas/%44og' }],
            discriminator: { propertyName: 'species' },
          },
        },
      },
    }),
  );
  expect(problems).toEqual([]);
  expect(text).toContain('kind?: "cat";');
  expect(text).not.toContain('kind: "Pets";');
  expect(text).toContain('kind: "50%";');
  expect(text).not.toContain('kind: "b";');
  expect(text).toContain('Cat: {\nkind: "Cat";\n}');
  expect(text).toContain('Lion: {\nkind: "lion";\n}');
  expect(text).toContain('stripes: "Tiger";');
  expect(text).toContain('species: "Dog";');
});

it('keeps apart problems whose pointers differ only by a separator inside a key', () => {
  const { problems } = generateOpenApiTypes(
    doc({
      components: {
        schemas: {
          S: {
            type: 'object',
            properties: { a: { type: 'object', properties: { b: 5 } }, 'a\0properties\0b': 6 },
          },
        },
      },
    }),
  );
  const s = ['components', 'schemas', 'S', 'properties'];
  expect(problems.map(p => p.pointer)).toEqual([
    [...s, 'a', 'properties', 'b'],
    [...s, 'a\0properties\0b'],
  ]);
});

it('exports the read/write helpers only with readWriteMarkers', () => {
  const input = () =>
    doc({
      components: {
        schemas: { A: { type: 'object', properties: { id: { type: 'string', readOnly: true } } } },
      },
    });
  const plain = generateOpenApiTypes(input()).text;
  const markers = generateOpenApiTypes(input(), { readWriteMarkers: true }).text;
  expect(plain).toContain('readonly id?: string;');
  expect(plain).not.toContain('$Read');
  expect(markers).toContain('id?: $Read<string>;');
  expect(markers).toContain('export type Readable<T>');
  expect(markers).toContain('export type Writable<T>');
});

function fixture(name: string): unknown {
  const parsed = parseJsonc(
    readFileSync(
      join(import.meta.dirname, '..', '..', '..', 'tests', 'fixtures', 'openapi', 'generator', name),
      'utf8',
    ),
  );
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

/** The type of each component schema, as emitted on its member line. */
function schemaTypes(text: string | undefined): Map<string, string> {
  const start = text?.indexOf('export interface components {') ?? -1;
  const schemas = text?.slice(start, text.indexOf('\nresponses:', start)) ?? '';
  const entries: [string, string][] = [];
  for (const match of schemas.matchAll(/^("?[\w$]+"?): ([^\n]*);$/gm)) {
    const [, name, type] = match;
    if (name !== undefined && type !== undefined) entries.push([name, type]);
  }
  return new Map(entries);
}

describe("$refs into schemas follow the document's structure, not segment names", () => {
  const { text, problems } = generateOpenApiTypes(fixture('schema-positions.openapi.jsonc'));
  const types = schemaTypes(text);

  it.each([
    ['RefSchemaItems', 'string'],
    ['RefSchemaProperties', 'number'],
    ['RefPropertiesItems', 'boolean'],
    ['RefItemsSchema', 'number'],
    ['RefResponse', 'string'],
    ['RefParameter', 'string'],
    ['RefParameterContent', 'number'],
    ['RefHeader', 'boolean'],
    ['RefRequestBody', 'string'],
    ['RefPathItem', 'number'],
    ['RefPathParameter', 'string'],
    ['RefExample', 'unknown'],
    ['RefParameterObject', 'unknown'],
    ['RefParameterName', 'unknown'],
    ['RefSchemaPropertiesMap', 'unknown'],
  ])('%s is %s', (name, type) => {
    expect(types.get(name)).toBe(type);
  });

  it('reports each $ref that does not reach a schema', () => {
    expect(problems.map(p => [p.pointer.join('/'), p.code])).toEqual(
      ['RefExample', 'RefParameterObject', 'RefParameterName', 'RefSchemaPropertiesMap'].map(name => [
        `components/schemas/${name}/$ref`,
        ProblemCode.UnsupportedRef,
      ]),
    );
  });
});

it('reports a recursive schema reached by a $ref into another schema as unknown, with an accurate message', () => {
  const { text, problems } = generateOpenApiTypes(fixture('inline-recursion.openapi.jsonc'));
  expect(problems.map(p => [p.pointer.join('/'), p.code])).toEqual([
    ['components/schemas/A/$defs/Node/properties/next/$ref', ProblemCode.RefCycle],
  ]);
  expect(problems[0]?.message).toBe(
    '$ref "#/components/schemas/A/$defs/Node" points inside a schema to a schema that refers to itself; inspex cannot name it, so it is typed as unknown (move it to components.schemas to give it a type) (at #/components/schemas/A/$defs/Node/properties/next/$ref)',
  );
  expect(text).toContain('next?: components["schemas"]["Node"];');
});

describe('correctness and edge cases', () => {
  it('types non-finite numbers in const and enum as number instead of Infinity', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Huge: { const: Number.POSITIVE_INFINITY },
            NegHuge: { const: Number.NEGATIVE_INFINITY },
            Mixed: { enum: [1, Number.POSITIVE_INFINITY, Number.NaN, -2] },
          },
        },
      }),
    );
    expect(problems).toEqual([]);
    const types = schemaTypes(text);
    expect(types.get('Huge')).toBe('number');
    expect(types.get('NegHuge')).toBe('number');
    expect(types.get('Mixed')).toBe('1 | number | -2');
    expect(text).not.toContain('Infinity');
    expect(text).not.toContain('NaN');
  });

  it('preserves outer array brackets for inlined array $refs, tuple consts, type arrays, and items: false', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Container: {
              type: 'object',
              $defs: { Row: { type: 'array', items: { type: 'number' } } },
            },
            Matrix: { type: 'array', items: { $ref: '#/components/schemas/Container/$defs/Row' } },
            TupleList: { type: 'array', items: { const: [1, 2] } },
            TypeArrayMatrix: {
              type: 'array',
              items: { type: ['array'], items: { type: 'string' } },
            },
            EmptyOnly: { type: 'array', items: false },
          },
        },
      }),
    );
    expect(problems).toEqual([]);
    const types = schemaTypes(text);
    expect(types.get('Matrix')).toBe('number[][]');
    expect(types.get('TupleList')).toBe('[1, 2][]');
    expect(types.get('TypeArrayMatrix')).toBe('string[][]');
    expect(types.get('EmptyOnly')).toBe('never[]');
  });

  it('handles boolean false schemas as never and reports non-boolean falsy values as InvalidValue', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        paths: {
          '/x': {
            get: {
              parameters: [{ name: 'q', in: 'query', schema: false }],
              responses: {
                200: {
                  description: 'ok',
                  headers: { 'X-Never': { schema: false } },
                  content: { 'application/json': { schema: false } },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            NullSchema: null,
            ZeroSchema: 0,
            EmptyStrSchema: '',
          },
        },
      }),
    );
    expect(text).toContain('q?: never;');
    expect(text).toContain('"X-Never"?: never;');
    expect(text).toContain('"application/json": never;');
    expect(problems.map(p => [p.pointer.join('/'), p.code])).toEqual([
      ['components/schemas/NullSchema', ProblemCode.InvalidValue],
      ['components/schemas/ZeroSchema', ProblemCode.InvalidValue],
      ['components/schemas/EmptyStrSchema', ProblemCode.InvalidValue],
    ]);
    const types = schemaTypes(text);
    expect(types.get('NullSchema')).toBe('unknown');
    expect(types.get('ZeroSchema')).toBe('unknown');
    expect(types.get('EmptyStrSchema')).toBe('unknown');
  });

  it('does not double-apply allOf or anyOf on 3.1 type arrays', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Base: { type: 'object', properties: { b: { type: 'number' } } },
            WithAllOf: {
              type: ['object', 'null'],
              properties: { a: { type: 'string' } },
              allOf: [{ $ref: '#/components/schemas/Base' }],
            },
            WithAnyOf: {
              type: ['string', 'null'],
              anyOf: [{ type: 'number' }],
            },
          },
        },
      }),
    );
    expect(problems).toEqual([]);
    const baseRefs = text?.match(/components\["schemas"\]\["Base"\]/g) ?? [];
    expect(baseRefs).toHaveLength(1);
    expect(schemaTypes(text).get('WithAnyOf')).toBe('string | null | number');
  });

  it('continues scanning allOf for discriminators after a non-discriminated $ref', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Plain: { type: 'object', properties: { id: { type: 'string' } } },
            Pet: {
              type: 'object',
              required: ['kind'],
              properties: { kind: { type: 'string' } },
              discriminator: {
                propertyName: 'kind',
                mapping: { cat: '#/components/schemas/Cat' },
              },
            },
            Cat: {
              allOf: [
                { $ref: '#/components/schemas/Plain' },
                { $ref: '#/components/schemas/Pet' },
                { type: 'object', properties: { meow: { type: 'boolean' } } },
              ],
            },
          },
        },
      }),
    );
    expect(problems).toEqual([]);
    expect(text).toContain('Omit<components["schemas"]["Pet"], "kind">');
    expect(text).toContain('kind: "cat";');
  });

  it('handles schema names with percent signs in discriminator scanning without throwing URIError', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            '100%Pure': {
              type: 'object',
              required: ['kind'],
              properties: { kind: { type: 'string' } },
              discriminator: { propertyName: 'kind' },
              oneOf: [{ $ref: '#/components/schemas/Leaf%25A' }],
            },
            'Leaf%A': {
              type: 'object',
              properties: { v: { type: 'number' } },
            },
          },
        },
      }),
    );
    expect(problems).toEqual([]);
    expect(text).toContain('"100%Pure":');
    expect(text).toContain('"Leaf%A":');
  });

  it('follows RFC 6901 for array indices and empty pointer segments', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Arr: { allOf: [{ type: 'string' }] },
            BadArrLength: { $ref: '#/components/schemas/Arr/allOf/length' },
            EmptyKeyHolder: { type: 'object', properties: { '': { type: 'boolean' } } },
            EmptyKeyRef: { $ref: '#/components/schemas/EmptyKeyHolder/properties/' },
          },
        },
      }),
    );
    expect(problems.map(p => [p.pointer.join('/'), p.code])).toEqual([
      ['components/schemas/BadArrLength/$ref', ProblemCode.UnresolvableRef],
    ]);
    const types = schemaTypes(text);
    expect(types.get('BadArrLength')).toBe('unknown');
    expect(types.get('EmptyKeyRef')).toBe('boolean');
  });

  it('does not emit dead $schema_* aliases for broken refCycles', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            A: { $ref: '#/components/schemas/B' },
            B: { $ref: '#/components/schemas/A' },
          },
        },
      }),
    );
    expect(problems.map(p => p.code)).toEqual([ProblemCode.RefCycle, ProblemCode.RefCycle]);
    expect(text).not.toContain('type $schema_');
  });

  it('deduplicates path-item parameters with the same (in, name)', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        paths: {
          '/dup': {
            parameters: [
              { name: 'q', in: 'query', schema: { type: 'string' } },
              { name: 'q', in: 'query', required: true, schema: { type: 'number' } },
            ],
            get: { responses: { 200: { description: 'ok' } } },
          },
        },
      }),
    );
    expect(problems).toEqual([]);
    // Path-item parameters and get parameters each emit `q: number;` once (not duplicated with `q?: string;`).
    expect(text).not.toContain('q?: string;');
    expect(text?.match(/\bq: number;/g)).toHaveLength(2);
  });

  it('reports a parameter $ref that cannot be used though a later parameter replaces it, and an operation that is not an object', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        'x-param': { name: 'q', in: 'query', schema: { type: 'number' } },
        paths: {
          '/x': {
            parameters: [{ $ref: '#/x-param' }, { name: 'q', in: 'query', schema: { type: 'string' } }],
            get: false,
          },
        },
      }),
    );
    expect(problems.map(p => [p.pointer.join('/'), p.code])).toEqual([
      ['paths//x/parameters/0/$ref', ProblemCode.UnsupportedRef],
      ['paths//x/get', ProblemCode.InvalidValue],
    ]);
    expect(text).toContain('q?: string;');
    expect(text).toContain('get?: never;');
  });

  it('bounds exponential sub-schema $ref inlining (Billion Laughs DAG)', () => {
    const defs: Record<string, unknown> = { L0: { type: 'string' } };
    for (let i = 1; i <= 25; i++) {
      defs[`L${i}`] = {
        type: 'object',
        properties: {
          a: { $ref: `#/components/schemas/Bomb/$defs/L${i - 1}` },
          b: { $ref: `#/components/schemas/Bomb/$defs/L${i - 1}` },
        },
      };
    }
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Bomb: { $defs: defs },
            Trigger: { $ref: '#/components/schemas/Bomb/$defs/L25' },
          },
        },
      }),
    );
    expect(text).toBeDefined();
    expect(
      problems.some(p => p.code === ProblemCode.UnsupportedRef && p.message.includes('inline expansion limit')),
    ).toBe(true);

    // The limit is on what one $ref expands into: any number of small ones is no bomb.
    const row = Object.fromEntries(
      Array.from({ length: 10_001 }, (_, i) => [`p${i}`, { $ref: '#/components/schemas/H/$defs/Id' }]),
    );
    const many = generateOpenApiTypes(
      doc({
        components: {
          schemas: { H: { $defs: { Id: { type: 'string' } } }, Row: { properties: row } },
        },
      }),
    );
    expect(many.problems).toEqual([]);
    expect(many.text).toContain('p10000?: string;');
  });

  it('reports accurate diagnostics for local anchors, non-string $ref, malformed %, operation $ref, and object enum', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        paths: {
          '/op': {
            get: { $ref: '#/components/pathItems/Existing' },
            post: 'not-an-op',
          },
        },
        components: {
          pathItems: {
            Existing: { get: { responses: { 200: { description: 'ok' } } } },
          },
          schemas: {
            Anchor: { $ref: '#anchor' },
            RootRef: { $ref: '#' },
            NonString: { $ref: 123 },
            BadPercent: { $ref: '#/components/schemas/%E0%A4%A' },
            ObjEnum: { type: 'object', enum: ['bad'] },
          },
        },
      }),
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pointer: ['paths', '/op', 'get', '$ref'],
          code: ProblemCode.UnsupportedRef,
          message: expect.stringContaining('An operation cannot be a $ref'),
        }),
        expect.objectContaining({
          pointer: ['paths', '/op', 'post'],
          code: ProblemCode.InvalidValue,
          message: expect.stringContaining('left out'),
        }),
        expect.objectContaining({
          pointer: ['components', 'schemas', 'Anchor', '$ref'],
          code: ProblemCode.UnsupportedRef,
          message: expect.stringContaining('Unsupported local $ref'),
        }),
        expect.objectContaining({
          pointer: ['components', 'schemas', 'RootRef', '$ref'],
          code: ProblemCode.UnsupportedRef,
          message: expect.stringContaining('Unsupported local $ref'),
        }),
        expect.objectContaining({
          pointer: ['components', 'schemas', 'NonString', '$ref'],
          code: ProblemCode.InvalidValue,
        }),
        expect.objectContaining({
          pointer: ['components', 'schemas', 'BadPercent', '$ref'],
          code: ProblemCode.UnresolvableRef,
        }),
        expect.objectContaining({
          pointer: ['components', 'schemas', 'ObjEnum', 'enum', '0'],
          code: ProblemCode.InvalidValue,
        }),
      ]),
    );
    expect(text).toContain('export interface operations {}\n');
  });

  it('disambiguates colliding $schema_* alias names and handles falsy consts, readOnly+writeOnly, jsDoc, and empty patternProperties', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            'A-B': { type: 'array', items: { $ref: '#/components/schemas/A-B' } },
            A_B: { type: 'array', items: { $ref: '#/components/schemas/A_B' } },
            FalsyConsts: {
              type: 'object',
              properties: {
                f: { const: false },
                z: { const: 0 },
                e: { const: '' },
                a: { const: [] },
                o: { const: {} },
              },
            },
            DocAndMarkers: {
              type: 'object',
              properties: {
                both: {
                  title: 'Title',
                  description: 'Ends comment */ safely\nnext line',
                  format: 'uuid',
                  deprecated: true,
                  default: 'abc',
                  type: 'string',
                  readOnly: true,
                  writeOnly: true,
                },
              },
            },
            // A union: `a` is a key of it only if every member has `a`, and one member has just `b`,
            // unless its empty patternProperties counted as an index signature.
            EmptyPatternBase: {
              properties: { a: { type: 'string' } },
              anyOf: [{ properties: { b: { type: 'string' } }, patternProperties: {} }],
            },
            ExtendsEmptyPattern: {
              allOf: [{ $ref: '#/components/schemas/EmptyPatternBase' }],
              required: ['a'],
            },
          },
        },
      }),
      { readWriteMarkers: true },
    );
    expect(problems).toEqual([]);
    expect(text).toContain('type $schema_A_B = $schema_A_B[];');
    expect(text).toContain('type $schema_A_B_ = $schema_A_B_[];');
    expect(text).toContain('f?: false;');
    expect(text).toContain('z?: 0;');
    expect(text).toContain('e?: "";');
    expect(text).toContain('a?: never[];');
    expect(text).toContain('o?: Record<string, never>;');
    // Both readOnly and writeOnly cancel out marker wrapping.
    expect(text).toContain('both: string;');
    expect(text).not.toContain('$Read<string>');
    expect(text).not.toContain('$Write<string>');
    // JSDoc escapes `*/` and formats multiline comments.
    expect(text).toContain('Ends comment *\\/ safely\n * next line');
    expect(text).toContain('@deprecated');
    expect(text).toContain('@default "abc"');
    // Empty patternProperties is no index signature: `a` is not promoted with WithRequired.
    expect(text).not.toContain('WithRequired');
  });

  it('composes the object member of a 3.1 type array once, tagged and without a record beside a composition', () => {
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Base: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
            OnlyAnyOf: { type: ['object'], anyOf: [{ $ref: '#/components/schemas/Base' }] },
            NullableAnyOf: {
              type: ['object', 'null'],
              anyOf: [{ $ref: '#/components/schemas/Base' }],
            },
            OnlyAllOf: { type: ['object'], allOf: [{ $ref: '#/components/schemas/Base' }] },
            NullableAllOf: {
              type: ['object', 'null'],
              allOf: [{ $ref: '#/components/schemas/Base' }],
            },
            Pet: {
              type: 'object',
              required: ['kind'],
              properties: { kind: { type: 'string' } },
              discriminator: { propertyName: 'kind' },
            },
            Cat: {
              type: ['object'],
              properties: { purr: { type: 'boolean' } },
              allOf: [{ $ref: '#/components/schemas/Pet' }],
            },
          },
        },
      }),
    );
    expect(problems).toEqual([]);
    const types = schemaTypes(text);
    expect(types.get('OnlyAnyOf')).toBe('components["schemas"]["Base"]');
    expect(types.get('NullableAnyOf')).toBe('null | components["schemas"]["Base"]');
    // No record beside allOf either: its index signature would make every key a key of Base.
    expect(types.get('OnlyAllOf')).toBe('components["schemas"]["Base"]');
    expect(types.get('NullableAllOf')).toBe('(object | null) & components["schemas"]["Base"]');
    expect(text).toContain('kind: "Cat";\npurr?: boolean;\n} & Omit<components["schemas"]["Pet"], "kind">');
  });

  it('promotes required keys the same whichever schema on a cycle is asked first', () => {
    const def = (name: string) => ({ $ref: `#/components/schemas/H/$defs/${name}` });
    const x = { properties: { x: { type: 'string' } } };
    const H = {
      $defs: { A: { ...x, allOf: [{ anyOf: [def('B')] }] }, B: { ...x, anyOf: [def('A')] } },
    };
    const first = { allOf: [def('A')], required: ['x'] };
    const second = { allOf: [def('B')], required: ['x'] };
    for (const schemas of [
      { H, First: first, Second: second },
      { H, Second: second, First: first },
    ]) {
      const { text } = generateOpenApiTypes(structuredClone(doc({ components: { schemas } })));
      // The walk for A is cut short inside B; that partial answer is not B's.
      expect(text?.match(/^(First|Second): WithRequired</gm)).toHaveLength(2);
    }
  });

  it('does not promote required keys on a $ref that fell back to unknown', () => {
    const node = '#/components/schemas/Holder/properties/node';
    const { text, problems } = generateOpenApiTypes(
      doc({
        components: {
          schemas: {
            Holder: {
              type: 'object',
              properties: {
                node: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    next: { required: ['id'], allOf: [{ $ref: node }] },
                  },
                },
              },
            },
          },
        },
      }),
    );
    expect(problems.map(p => p.code)).toEqual([ProblemCode.RefCycle]);
    // `WithRequired<unknown, "id">` does not compile: `keyof unknown` is `never`.
    expect(text).not.toContain('WithRequired<unknown');
  });
});
