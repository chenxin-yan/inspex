// OpenAPI 3.0 / 3.1 document -> declarations for `paths`, `components` and `operations`.
//
// The output equals what openapi-typescript 7 emits with its default options (so tools built on them, such
// as openapi-fetch, work unchanged), except where upstream's output is wrong or does not compile: there it
// is the correct type, or `unknown` and a problem. Each difference is named in tests/differential.test.ts
// and in docs/reference.md. Upstream quirks that do not make types wrong (the `path` strings below, discriminator
// patching) are mirrored on purpose.

import { locateJsonPointers, parseJsonc } from '../../jsonc.ts';
import { type MappedSpec, ProblemCode } from '../../problems.ts';
import { analyzeDocument } from './analysis.ts';
import {
  type ComponentKind,
  componentKinds,
  type Context,
  type GenerateOptions,
  type GenerateResult,
  isObject,
  type Json,
  type Location,
} from './context.ts';
import { OperationEmitter } from './operations.ts';
import { at, createProblemReporter, escapePointer } from './refs.ts';
import { SchemaEmitter } from './schema.ts';
import { atom, jsDoc, objectType, propertyKey, type Type, UNKNOWN } from './type-text.ts';

// The exact text openapi-typescript emits for `readWriteMarkers: true`, so both outputs are the same types.
const readWriteHelpers = `export type $Read<T> = { readonly $read: T };
export type $Write<T> = { readonly $write: T };
export type Readable<T> = T extends $Write<any> ? never : T extends $Read<infer U> ? Readable<U> : T extends (infer E)[] ? Readable<E>[] : T extends object ? { [K in keyof T as NonNullable<T[K]> extends $Write<any> ? never : K]: Readable<T[K]> } : T;
export type Writable<T> = T extends $Read<any> ? never : T extends $Write<infer U> ? Writable<U> : T extends (infer E)[] ? Writable<E>[] : T extends object ? { [K in keyof T as NonNullable<T[K]> extends $Read<any> ? never : K]: Writable<T[K]> } & { [K in keyof T as NonNullable<T[K]> extends $Read<any> ? K : never]?: never } : T;
`;

const withRequiredHelper = 'type WithRequired<T, K extends keyof T> = T & { [P in K]-?: T[P] };\n';

/** Like upstream, patches discriminator properties into `doc` in place: pass a fresh parse. */
export function generateOpenApiTypes(doc: unknown, options: GenerateOptions = {}): GenerateResult {
  const fatal = (pointer: string[], message: string): GenerateResult => ({
    text: undefined,
    problems: [{ pointer, message, code: ProblemCode.UnsupportedDocument }],
  });
  if (!isObject(doc)) return fatal([], 'An OpenAPI document must be a JSON object.');
  if ('swagger' in doc) {
    return fatal(['swagger'], 'Swagger 2.0 is not supported: convert the document to OpenAPI 3.0 or 3.1.');
  }
  if (typeof doc.openapi !== 'string' || !/^3\.[01]\.\d+/.test(doc.openapi)) {
    return fatal(
      'openapi' in doc ? ['openapi'] : [],
      `Unsupported OpenAPI version ${JSON.stringify(doc.openapi ?? null)}: inspex supports OpenAPI 3.0 and 3.1.`,
    );
  }
  const { problems, report } = createProblemReporter();
  const analysis = analyzeDocument(doc, report);
  const ctx: Context = {
    doc,
    readWriteMarkers: options.readWriteMarkers === true,
    analysis,
    report,
  };
  const schema = new SchemaEmitter(ctx);
  const operationEmitter = new OperationEmitter(ctx, schema);

  let paths = 'export type paths = Record<string, never>;\n';
  if (isObject(doc.paths)) {
    const members: string[] = [];
    for (const [url, item] of Object.entries(doc.paths)) {
      const location = at(undefined, 'paths', url);
      if (!isObject(item)) {
        ctx.report(location, ProblemCode.InvalidValue, 'Expected a path item object; left out');
        continue;
      }
      const type =
        '$ref' in item
          ? schema.refType(item.$ref, at(location, '$ref'), 'pathItems')
          : operationEmitter.pathItem(item, `#/paths/${escapePointer(url)}`, location);
      members.push(`${jsDoc(item)}${propertyKey(url)}: ${type.text};`);
    }
    if (members.length) paths = `export interface paths {\n${members.join('\n')}\n}\n`;
  }
  if (isObject(doc.webhooks)) {
    // Only for their operations, as upstream does; the `webhooks` type itself is not exported.
    for (const [name, item] of Object.entries(doc.webhooks)) {
      if (isObject(item) && !('$ref' in item)) {
        operationEmitter.pathItem(item, `#/webhooks/${escapePointer(name)}`, at(undefined, 'webhooks', name));
      }
    }
  }
  const aliasDeclarations: string[] = [];
  const componentsObject = isObject(doc.components) ? doc.components : {};
  const components = `export interface components {\n${componentsMembers(ctx, schema, operationEmitter, componentsObject, aliasDeclarations).join('\n')}\n}\n`;
  const operations = operationEmitter.operations.length
    ? `export interface operations {\n${operationEmitter.operations.join('\n')}\n}\n`
    : 'export interface operations {}\n';
  const text =
    (ctx.readWriteMarkers ? readWriteHelpers : '') +
    paths +
    components +
    operations +
    aliasDeclarations.join('') +
    (schema.usesWithRequired ? withRequiredHelper : '');
  return { text, problems };
}

function componentsMembers(
  ctx: Context,
  schema: SchemaEmitter,
  operationEmitter: OperationEmitter,
  components: Json,
  aliasDeclarations: string[],
): string[] {
  const out: string[] = [];
  for (const kind of componentKinds) {
    const items: string[] = [];
    const group = components[kind];
    if (isObject(group)) {
      for (const [name, item] of Object.entries(group)) {
        const path = `#/components/${kind}/${escapePointer(name)}`;
        const location = at(undefined, 'components', kind, name);
        const effective = kind === 'schemas' ? (ctx.analysis.effectiveSchema(name) ?? item) : item;
        let type = ctx.analysis.isRefCycle(kind, name)
          ? UNKNOWN
          : componentType(ctx, schema, operationEmitter, kind, effective, path, location);
        const alias = kind === 'schemas' ? ctx.analysis.schemaAlias(name) : undefined;
        if (alias) {
          aliasDeclarations.push(`type ${alias} = ${type.text};\n`);
          type = atom(alias);
        }
        items.push(`${jsDoc(item)}${propertyKey(name)}: ${type.text};`);
      }
    }
    out.push(`${kind}: ${items.length ? objectType(items).text : 'never'};`);
  }
  return out;
}

function componentType(
  ctx: Context,
  schema: SchemaEmitter,
  operationEmitter: OperationEmitter,
  kind: ComponentKind,
  item: unknown,
  path: string,
  location: Location,
): Type {
  if (kind === 'schemas') return schema.schemaType(item, path, location);
  // An alias of another component has its target's type.
  if (isObject(item) && '$ref' in item) return schema.refType(item.$ref, at(location, '$ref'), kind);
  if (!isObject(item)) {
    ctx.report(location, ProblemCode.InvalidValue, `Expected an object in components.${kind}; typed as unknown`);
    return UNKNOWN;
  }
  switch (kind) {
    case 'responses':
      return operationEmitter.responseType(item, path, location);
    case 'parameters':
      return operationEmitter.parameterType(item, path, location);
    case 'requestBodies':
      return operationEmitter.requestBodyType(item, path, location);
    case 'headers':
      return operationEmitter.headerType(item, path, location);
    case 'pathItems':
      return operationEmitter.pathItem(item, path, location);
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** A `.openapi.jsonc` file: JSONC text in, declarations and located problems out. */
export function mapOpenApiJsonc(content: string, options: GenerateOptions): MappedSpec {
  let result;
  try {
    const parsed = parseJsonc(content);
    if (!parsed.ok) {
      const { message, start, length } = parsed.error;
      return {
        text: undefined,
        problems: [{ start, length, code: ProblemCode.InvalidSyntax, message: `Invalid JSONC: ${message}` }],
      };
    }
    result = generateOpenApiTypes(parsed.value, options);
  } catch (error) {
    const message = `inspex failed to type this spec: ${error instanceof Error ? error.message : String(error)}`;
    return {
      text: undefined,
      problems: [{ start: 0, length: 0, code: ProblemCode.InternalError, message }],
    };
  }
  // TypeScript reserves mapper diagnostics for parse errors. Recoverable problems only affect types.
  if (result.text !== undefined) return { text: result.text, problems: [] };
  const ranges = locateJsonPointers(
    content,
    result.problems.map(p => p.pointer),
  );
  const problems = result.problems.map(({ message, code }, index) => {
    const range = ranges[index] ?? { start: 0, length: 0 };
    // Underline an object or array by its opening bracket, not its whole extent.
    const bracket = /[[{]/.test(content.charAt(range.start));
    return { start: range.start, length: bracket ? 1 : range.length, message, code };
  });
  return { text: result.text, problems };
}
