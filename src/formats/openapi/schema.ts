// Schema Objects and the $refs inside them, to types; and which property keys an emitted type has.

import { ProblemCode } from '../../problems.ts';
import {
  type ComponentKind,
  type Context,
  type Discriminator,
  type DocumentAnalysis,
  isArray,
  isLiteralEnum,
  isObject,
  type Json,
  type Keys,
  type Location,
  parseDiscriminator,
  type PointerKey,
} from './context.ts';
import {
  at,
  componentOf,
  escapePointer,
  formatPointer,
  parsePointer,
  reachesSchema,
  refToPointerKey,
  resolvePointer,
  resolveRefLoosely,
  segments,
  toPointerKey,
} from './refs.ts';
import {
  arrayOf,
  atom,
  BOOLEAN,
  intersection,
  jsDoc,
  literal,
  NEVER,
  NULL,
  NUMBER,
  objectType,
  primitiveTexts,
  propertyKey,
  STRING,
  type Type,
  union,
  UNKNOWN,
} from './type-text.ts';

/** Where a `$ref` is: in a schema, an operation, or in place of a component of one kind. */
export type RefPlace = 'schema' | 'operation' | Exclude<ComponentKind, 'schemas'>;

const noKeys: Keys = new Set();
const maxInlineExpansions = 10_000;

export type RefOutcome = 'typed as unknown' | 'left out';

export class SchemaEmitter {
  readonly #ctx: Context;
  readonly #inlining = new Set<PointerKey>();
  readonly #componentKeys = new Map<string, Keys>();
  readonly #pointerKeys = new Map<PointerKey, Keys>();
  /**
   * Inlined schemas by pointer, with the number of expansions each took. Only those that met no cycle and
   * no limit: such a type depends on its pointer alone, not on where it was asked for.
   */
  readonly #inlined = new Map<PointerKey, { type: Type; expansions: number }>();
  /** Expansions under the outermost `$ref` being inlined; a reused one counts as many as it took. */
  #inlineExpansions = 0;
  /** How many expansions a cycle or the limit has cut short. */
  #cutExpansions = 0;
  /** How many key walks `seen` has cut short: a walk during which it grows is right only on its own path. */
  #cutKeyWalks = 0;
  #usesWithRequired = false;

  constructor(ctx: Context) {
    this.#ctx = ctx;
  }

  get usesWithRequired(): boolean {
    return this.#usesWithRequired;
  }

  /** The referenced type, or `unknown` after reporting why it cannot be referenced. */
  refType(value: unknown, location: Location, place: RefPlace, outcome: RefOutcome = 'typed as unknown'): Type {
    if (typeof value !== 'string') {
      this.#ctx.report(location, ProblemCode.InvalidValue, `$ref must be a string; ${outcome}`);
      return UNKNOWN;
    }
    if (!value.startsWith('#/')) {
      this.#ctx.report(
        location,
        ProblemCode.UnsupportedRef,
        value.startsWith('#')
          ? `Unsupported local $ref "${value}" (expected a JSON Pointer starting with "#/"); ${outcome}`
          : `External $ref "${value}" is not supported (inspex reads one file); ${outcome}`,
      );
      return UNKNOWN;
    }
    const pointer = parsePointer(value);
    const target = pointer && resolvePointer(this.#ctx.doc, pointer);
    if (!pointer || target === undefined) {
      this.#ctx.report(location, ProblemCode.UnresolvableRef, `Cannot resolve $ref "${value}"; ${outcome}`);
      return UNKNOWN;
    }
    const component = componentOf(pointer);
    const kind = place === 'schema' ? 'schemas' : place;
    if (component?.kind === kind) {
      const alias = kind === 'schemas' ? this.#ctx.analysis.schemaAlias(component.name) : undefined;
      return atom(alias ?? `components[${JSON.stringify(kind)}][${JSON.stringify(component.name)}]`);
    }
    // Upstream indexes the component type along the pointer, which does not compile through optional
    // properties, `items` and the like; the schema the pointer reaches is inlined instead.
    if (place === 'schema' && !component && reachesSchema(this.#ctx.doc, pointer)) {
      const key = toPointerKey(pointer);
      if (this.#inlining.has(key)) {
        this.#cutExpansions++;
        this.#ctx.report(
          location,
          ProblemCode.RefCycle,
          `$ref "${value}" points inside a schema to a schema that refers to itself; inspex cannot name it, so it is ${outcome} (move it to components.schemas to give it a type)`,
        );
        return UNKNOWN;
      }
      // The limit is on what one $ref expands into (the size of its type), not on how many a document has.
      if (!this.#inlining.size) this.#inlineExpansions = 0;
      const inlined = this.#inlined.get(key);
      if (this.#inlineExpansions + (inlined?.expansions ?? 1) > maxInlineExpansions) {
        this.#cutExpansions++;
        this.#ctx.report(
          location,
          ProblemCode.UnsupportedRef,
          `$ref "${value}" exceeded the inline expansion limit; ${outcome} (move shared sub-schemas to components.schemas)`,
        );
        return UNKNOWN;
      }
      if (inlined) {
        this.#inlineExpansions += inlined.expansions;
        return inlined.type;
      }
      const before = this.#inlineExpansions++;
      const cut = this.#cutExpansions;
      this.#inlining.add(key);
      try {
        const type = this.schemaType(target, `#/${pointer.map(escapePointer).join('/')}`, at(undefined, ...pointer));
        if (cut === this.#cutExpansions) {
          this.#inlined.set(key, { type, expansions: this.#inlineExpansions - before });
        }
        return type;
      } finally {
        this.#inlining.delete(key);
      }
    }
    this.#ctx.report(
      location,
      ProblemCode.UnsupportedRef,
      place === 'schema'
        ? `$ref "${value}" does not point to a schema; ${outcome}`
        : place === 'operation'
          ? `An operation cannot be a $ref ("${value}"); ${outcome}`
          : `$ref "${value}" must point to #/components/${place}/<name> here; ${outcome}`,
    );
    return UNKNOWN;
  }

  schemaType(schema: unknown, path: string, location: Location): Type {
    if (schema === true) return UNKNOWN;
    if (schema === false) return NEVER;
    if (!isObject(schema)) {
      this.#ctx.report(location, ProblemCode.InvalidValue, 'Expected a schema object; typed as unknown');
      return UNKNOWN;
    }
    if ('$ref' in schema) return this.refType(schema.$ref, at(location, '$ref'), 'schema');
    if (schema.const !== null && schema.const !== undefined) return literal(schema.const);
    if (isLiteralEnum(schema)) {
      const members = schema.enum.map(literal);
      if ((isArray(schema.type) && schema.type.includes('null')) || schema.nullable) members.push(NULL);
      return union(members);
    }

    let final: Type | undefined;
    const core = this.#schemaCore(schema, path, location);
    const allOf = this.#allOfTypes(schema, path, location);
    if (core || allOf.length) {
      const allOfType = allOf.length ? intersection(allOf) : undefined;
      final = intersection([...(core ? [core] : []), ...(allOfType ? [allOfType] : [])]);
    }
    const unionItems = (key: 'anyOf' | 'oneOf' | 'enum', items: unknown): Type[] =>
      isArray(items) ? items.map((item, i) => this.schemaType(item, `${path}/${key}/${i}`, at(location, key, i))) : [];
    const anyOf = unionItems('anyOf', schema.anyOf);
    if (anyOf.length) final = union([...(final ? [final] : []), ...anyOf]);
    const oneOf = unionItems(
      schema.oneOf ? 'oneOf' : 'enum',
      schema.oneOf || (schema.type === 'object' && schema.enum) || [],
    );
    if (oneOf.length) {
      final = oneOf.every(t => primitiveTexts.has(t.text))
        ? union([...(final ? [final] : []), ...oneOf])
        : intersection([...(final ? [final] : []), union(oneOf)]);
    }
    // Upstream gives `Record<string, never>` here, which makes every read of such an object `never`.
    final ??= 'type' in schema ? atom('Record<string, unknown>') : UNKNOWN;
    if (final !== UNKNOWN && schema.nullable) final = union([final, NULL]);
    return final;
  }

  #allOfTypes(schema: Json, path: string, location: Location): Type[] {
    if (!isArray(schema.allOf)) return [];
    const required = isArray(schema.required) ? schema.required : [];
    return schema.allOf.map((item, i) => {
      const itemLocation = at(location, 'allOf', i);
      let type: Type;
      if (isObject(item) && '$ref' in item) {
        type = this.schemaType(item, path, itemLocation);
        const resolved = resolveRefLoosely(this.#ctx.doc, item.$ref);
        if (
          // A $ref that fell back to `unknown` has no keys to promote.
          type !== UNKNOWN &&
          isObject(resolved) &&
          'properties' in resolved &&
          !(typeof item.$ref === 'string' && this.#ctx.analysis.isDiscriminatorHandledRef(item.$ref))
        ) {
          const properties = isObject(resolved.properties) ? resolved.properties : {};
          // Upstream promotes by the target's `properties` alone; `WithRequired<T, K extends keyof T>`
          // then does not compile when the type emitted for T lacks K (nullable, a union, a literal).
          const emitted = this.#emittedKeys(item, new Set());
          const keys = required.filter(
            (k): k is string =>
              typeof k === 'string' &&
              Object.hasOwn(properties, k) &&
              !!properties[k] &&
              (emitted === 'all' || emitted.has(k)),
          );
          if (keys.length) {
            this.#usesWithRequired = true;
            type = atom(`WithRequired<${type.text}, ${union(keys.map(literal)).text}>`);
          }
        }
      } else if (isObject(item)) {
        const itemRequired = [...required, ...(isArray(item.required) ? item.required : [])];
        type = this.schemaType({ ...item, required: itemRequired }, path, itemLocation);
      } else {
        type = this.schemaType(item, path, itemLocation);
      }
      const discriminator = allOfDiscriminator(this.#ctx.analysis, item);
      if (discriminator) {
        return atom(`Omit<${type.text}, ${literal(discriminator.propertyName).text}>`);
      }
      return type;
    });
  }

  #schemaCore(schema: Json, path: string, location: Location): Type | undefined {
    // A type array of one is that type, spelled differently.
    const type = isArray(schema.type) && schema.type.length === 1 ? schema.type[0] : schema.type;
    if (type) {
      if (type === 'null') return NULL;
      if (type === 'string') return STRING;
      if (type === 'number' || type === 'integer') return NUMBER;
      if (type === 'boolean') return BOOLEAN;
      if (type === 'array') return this.#arrayType(schema, path, location);
      if (isArray(type)) {
        const oneOf = isArray(schema.oneOf) ? schema.oneOf : undefined;
        // What an object with no shape of its own adds to the union: any object where allOf or oneOf then
        // narrow it (a record would add an index signature to them); nothing beside `anyOf`, whose members
        // are the alternatives (a record beside them admits `{}`); a record on its own.
        const shapeless =
          schema.allOf || schema.oneOf ? atom('object') : schema.anyOf ? undefined : atom('Record<string, unknown>');
        let dropped = false;
        const members: Type[] = [];
        for (const t of type) {
          if (
            oneOf &&
            typeof t === 'string' &&
            ['boolean', 'string', 'number', 'integer', 'null'].includes(t) &&
            oneOf.some(o => isObject(o) && o.type === t)
          ) {
            continue;
          }
          // The core alone: `schemaType` applies allOf, anyOf and oneOf once, to the union of the types.
          const member =
            t === 'null' || t === null ? NULL : (this.#schemaCore({ ...schema, type: t }, path, location) ?? shapeless);
          if (member) members.push(member);
          else dropped = true;
        }
        return dropped && !members.length ? undefined : union(members);
      }
    }

    const members: string[] = [];
    const properties = isObject(schema.properties) ? schema.properties : {};
    const required = new Set<unknown>(isArray(schema.required) ? schema.required : []);
    if ((schema.allOf || schema.anyOf) && !schema.discriminator) {
      // As upstream, a schema is tagged only where it is emitted under its own pointer (a component, a
      // `$defs` entry): the `path` of an inline schema (`items`, a property) is its parent's, whose name
      // it would be tagged with.
      const pointer = segments(location);
      const discriminator =
        path === formatPointer(pointer) &&
        !this.#ctx.analysis.isDiscriminatorHandledLocation(location) &&
        this.#ctx.analysis.discriminatorAtLocation(location);
      if (discriminator) {
        // A schema that declares the property says itself what its tag is. Upstream emits both members,
        // which does not compile.
        if (Object.hasOwn(properties, discriminator.propertyName)) {
          required.add(discriminator.propertyName);
        } else {
          members.push(discriminatorProperty(discriminator, pointer));
        }
      }
    }
    const additional = schema.additionalProperties;
    const patterns = isObject(schema.patternProperties) ? schema.patternProperties : undefined;
    const hasAdditional = additional === true || isObject(additional);
    const hasPatterns = patterns !== undefined && Object.keys(patterns).length > 0;
    const hasDefs = isObject(schema.$defs) && Object.keys(schema.$defs).length > 0;
    if (!(Object.keys(properties).length || hasAdditional || hasPatterns || hasDefs)) {
      return members.length ? objectType(members) : undefined;
    }
    for (const [name, value] of Object.entries(properties)) {
      const propertyLocation = at(location, 'properties', name);
      if (!isObject(value) && typeof value !== 'boolean') {
        this.#ctx.report(propertyLocation, ProblemCode.InvalidValue, 'Expected a schema object; typed as unknown');
      }
      const hasDefault = isObject(value) && value.default !== undefined;
      // Upstream's default `defaultNonNullable`: a property with a default is present in responses.
      const optional = !(
        required.has(name) ||
        (hasDefault && !path.includes('parameters') && !path.includes('requestBody') && !path.includes('requestBodies'))
      );
      const valueType = isObject(value)
        ? this.schemaType(value, `${path}/${escapePointer(name)}`, propertyLocation)
        : typeof value === 'boolean'
          ? this.schemaType(value, path, propertyLocation)
          : UNKNOWN;
      members.push(this.#propertySignature({ schema: value, name, optional, type: valueType }));
    }
    if (isObject(schema.$defs) && Object.keys(schema.$defs).length) {
      const defs = Object.entries(schema.$defs).map(([name, value]) =>
        this.#propertySignature({
          schema: value,
          name,
          optional: false,
          type: this.schemaType(value, `${path}/$defs/${escapePointer(name)}`, at(location, '$defs', name)),
        }),
      );
      members.push(`$defs: ${objectType(defs).text};`);
    }
    const indexTypes: Type[] = [];
    if (isObject(additional) && Object.keys(additional).length) {
      indexTypes.push(this.schemaType(additional, path, at(location, 'additionalProperties')));
    }
    if (additional === true || (isObject(additional) && !Object.keys(additional).length)) {
      indexTypes.push(UNKNOWN);
    }
    if (patterns) {
      for (const [pattern, value] of Object.entries(patterns)) {
        indexTypes.push(this.schemaType(value, path, at(location, 'patternProperties', pattern)));
      }
    }
    if (!indexTypes.length) return members.length ? objectType(members) : undefined;
    return intersection([
      ...(members.length ? [objectType(members)] : []),
      atom(`{\n[key: string]: ${union(indexTypes).text};\n}`),
    ]);
  }

  #propertySignature(params: { schema: unknown; name: string; optional: boolean; type: Type }): string {
    const { schema, name, optional, type } = params;
    const readOnly = isObject(schema) && !!schema.readOnly;
    const writeOnly = isObject(schema) && !!schema.writeOnly;
    let valueType = type.text;
    if (this.#ctx.readWriteMarkers && readOnly !== writeOnly) {
      valueType = `${readOnly ? '$Read' : '$Write'}<${valueType}>`;
    }
    const modifier = !this.#ctx.readWriteMarkers && readOnly ? 'readonly ' : '';
    return `${jsDoc(schema)}${modifier}${propertyKey(name)}${optional ? '?' : ''}: ${valueType};`;
  }

  #arrayType(schema: Json, path: string, location: Location): Type {
    const prefixItems = schema.prefixItems ?? (isArray(schema.items) ? schema.items : undefined);
    if (isArray(prefixItems)) {
      const key = schema.prefixItems ? 'prefixItems' : 'items';
      const members = prefixItems.map((p, i) => this.schemaType(p, path, at(location, key, i)).text);
      return { text: `[${members.join(', ')}]`, kind: 'tuple' };
    }
    if (schema.items !== undefined) {
      return arrayOf(this.schemaType(schema.items, path, at(location, 'items')));
    }
    return arrayOf(UNKNOWN);
  }

  #emittedKeys(schema: unknown, seen: Set<unknown>): Keys {
    if (!isObject(schema)) return noKeys;
    if (seen.has(schema)) {
      this.#cutKeyWalks++;
      return noKeys;
    }
    seen.add(schema);
    try {
      if ('$ref' in schema) {
        const pointer = parsePointer(schema.$ref);
        const component = componentOf(pointer);
        if (component?.kind === 'schemas') {
          if (this.#ctx.analysis.isRefCycle('schemas', component.name)) return noKeys;
          const cached = this.#componentKeys.get(component.name);
          if (cached) return cached;
          const schemas = isObject(this.#ctx.doc.components) ? this.#ctx.doc.components.schemas : undefined;
          const target =
            this.#ctx.analysis.effectiveSchema(component.name) ??
            (isObject(schemas) && Object.hasOwn(schemas, component.name) ? schemas[component.name] : undefined);
          const cut = this.#cutKeyWalks;
          const keys = this.#emittedKeys(target, seen);
          if (cut === this.#cutKeyWalks) this.#componentKeys.set(component.name, keys);
          return keys;
        }
        if (pointer && !component && reachesSchema(this.#ctx.doc, pointer)) {
          const key = toPointerKey(pointer);
          const cached = this.#pointerKeys.get(key);
          if (cached) return cached;
          const cut = this.#cutKeyWalks;
          const keys = this.#emittedKeys(resolvePointer(this.#ctx.doc, pointer), seen);
          if (cut === this.#cutKeyWalks) this.#pointerKeys.set(key, keys);
          return keys;
        }
        return noKeys;
      }
      if (schema.const !== null && schema.const !== undefined) return noKeys;
      if (isLiteralEnum(schema)) return noKeys;
      // An intersection has the keys of all its members; a union only those every member has.
      let keys: Keys | undefined = coreKeys(schema);
      if (isArray(schema.allOf)) {
        for (const member of schema.allOf) {
          let memberKeys = this.#emittedKeys(member, seen);
          const discriminator = allOfDiscriminator(this.#ctx.analysis, member);
          if (discriminator && memberKeys !== 'all') {
            memberKeys = new Set([...memberKeys].filter(k => k !== discriminator.propertyName));
          }
          keys = keys === undefined ? memberKeys : unionKeys(keys, memberKeys);
        }
      }
      const anyOf = isArray(schema.anyOf) ? schema.anyOf : [];
      if (anyOf.length) {
        keys = [...(keys ? [keys] : []), ...anyOf.map(m => this.#emittedKeys(m, seen))].reduce(commonKeys);
      }
      const oneOf = isArray(schema.oneOf) ? schema.oneOf : [];
      if (oneOf.length) {
        const common = oneOf.map(m => this.#emittedKeys(m, seen)).reduce(commonKeys);
        // All members without keys may be primitives, whose union with the rest has no keys either.
        keys = common !== 'all' && !common.size ? noKeys : unionKeys(keys ?? noKeys, common);
      }
      if (keys === undefined) return 'type' in schema ? 'all' : noKeys;
      return schema.nullable ? noKeys : keys;
    } finally {
      seen.delete(schema);
    }
  }
}

function allOfDiscriminator(analysis: DocumentAnalysis, item: unknown): Discriminator | undefined {
  if (!isObject(item)) return undefined;
  if (typeof item.$ref === 'string') {
    const referenced = analysis.discriminatorAtRef(item.$ref);
    if (referenced) return referenced;
  }
  return parseDiscriminator(item.discriminator);
}

/** The tag of the schema at `pointer`: the value a mapping gives it (by $ref or by bare name), or its name. */
function discriminatorProperty(discriminator: Discriminator, pointer: readonly string[]): string {
  const name = pointer.at(-1) ?? '';
  const key = toPointerKey(pointer);
  const mapped = Object.entries(discriminator.mapping ?? {}).find(([, target]) =>
    target.startsWith('#') ? refToPointerKey(target) === key : target === name,
  );
  return `${propertyKey(discriminator.propertyName)}: ${literal(mapped ? mapped[0] : name).text};`;
}

/** The keys of `#schemaCore`'s type, or undefined where it emits none. */
function coreKeys(schema: Json): Keys | undefined {
  if (schema.type && schema.type !== 'object') return noKeys;
  // `#schemaCore` may also add a discriminator property, found by the schema's path; left out here, so a
  // promotion of that property alone is left out too (the discriminator's own patch makes it required).
  const keys = new Set<string>();
  const properties = isObject(schema.properties) ? Object.keys(schema.properties) : [];
  const hasIndexSignature =
    schema.additionalProperties === true ||
    isObject(schema.additionalProperties) ||
    (isObject(schema.patternProperties) && Object.keys(schema.patternProperties).length > 0);
  const hasDefs = isObject(schema.$defs) && Object.keys(schema.$defs).length > 0;
  if (!(properties.length || hasIndexSignature || hasDefs)) return undefined;
  if (hasIndexSignature) return 'all';
  for (const key of properties) keys.add(key);
  if (hasDefs) keys.add('$defs');
  return keys;
}

function unionKeys(a: Keys, b: Keys): Keys {
  return a === 'all' || b === 'all' ? 'all' : a.union(b);
}

function commonKeys(a: Keys, b: Keys): Keys {
  if (a === 'all') return b;
  if (b === 'all') return a;
  return a.intersection(b);
}
