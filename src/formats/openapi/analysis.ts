// Passes before emission: discriminator patching, then $ref cycles and recursion aliases.

import { ProblemCode } from '../../problems.ts';
import {
  type ComponentKind,
  componentKinds,
  type ComponentNodeKey,
  type Discriminator,
  type DocumentAnalysis,
  isArray,
  isLiteralEnum,
  isObject,
  type Json,
  parseDiscriminator,
  type PointerKey,
  type ReportProblem,
} from './context.ts';
import {
  at,
  componentNodeKey,
  componentOf,
  parsePointer,
  reachesSchema,
  refToPointerKey,
  resolvePointer,
  resolveRefLoosely,
  segments,
  toPointerKey,
} from './refs.ts';

/**
 * Runs pre-emission passes in required order (discriminator patching mutates `doc` in place before
 * `$ref` cycle analysis reads it) and returns a read-only query interface over the results.
 */
export function analyzeDocument(doc: Json, report: ReportProblem): DocumentAnalysis {
  const { discriminators, handled } = scanDiscriminators(doc);
  const { schemaAliases, refCycles, effectiveSchemas } = analyzeRefCycles(doc, report);

  return {
    discriminatorAtRef(ref: string): Discriminator | undefined {
      const key = refToPointerKey(ref);
      return key ? discriminators.get(key) : undefined;
    },
    discriminatorAtLocation(location): Discriminator | undefined {
      return discriminators.get(toPointerKey(segments(location)));
    },
    isDiscriminatorHandledRef(ref: string): boolean {
      const key = refToPointerKey(ref);
      return key !== undefined && handled.has(key);
    },
    isDiscriminatorHandledLocation(location): boolean {
      return handled.has(toPointerKey(segments(location)));
    },
    schemaAlias(name: string): string | undefined {
      return schemaAliases.get(name);
    },
    isRefCycle(kind: ComponentKind, name: string): boolean {
      return refCycles.has(componentNodeKey(kind, name));
    },
    effectiveSchema(name: string): Json | undefined {
      return effectiveSchemas.get(name);
    },
  };
}

// TypeScript resolves union and intersection members, array elements and type alias targets eagerly, and
// object members lazily. So components that refer to each other only through `$ref`s, unions and
// intersections (`A: B; B: A`, or `C: C | string`) have no type (TS2502, TS2456): they are reported and
// typed `unknown`. Through an array, recursion has a type, but not as an indexed access
// (`X: components["schemas"]["X"][]` is TS2502): those schemas get a type alias, which may refer to itself
// there, and references to them use it.
function analyzeRefCycles(
  doc: Json,
  report: ReportProblem,
): {
  schemaAliases: Map<string, string>;
  refCycles: Set<ComponentNodeKey>;
  effectiveSchemas: Map<string, Json>;
} {
  const schemaAliases = new Map<string, string>();
  const refCycles = new Set<ComponentNodeKey>();
  const effectiveSchemas = new Map<string, Json>();

  const components = isObject(doc.components) ? doc.components : {};
  const direct = new Map<ComponentNodeKey, Set<ComponentNodeKey>>();
  const eager = new Map<ComponentNodeKey, Set<ComponentNodeKey>>();
  const names = new Map<ComponentNodeKey, { kind: ComponentKind; name: string }>();
  for (const kind of componentKinds) {
    const group = components[kind];
    if (!isObject(group)) continue;
    for (const [name, item] of Object.entries(group)) {
      const node = componentNodeKey(kind, name);
      names.set(node, { kind, name });
      const directRefs = new Set<ComponentNodeKey>();
      if (kind === 'schemas') {
        collectSchemaRefs({ doc, schema: item, throughArrays: false, out: directRefs });
        const eagerRefs = new Set<ComponentNodeKey>();
        collectSchemaRefs({ doc, schema: item, throughArrays: true, out: eagerRefs });
        eager.set(node, eagerRefs);
      } else if (isObject(item) && '$ref' in item) {
        const target = componentOf(parsePointer(item.$ref));
        if (target?.kind === kind) directRefs.add(componentNodeKey(kind, target.name));
      }
      direct.set(node, directRefs);
    }
  }
  const schemas = isObject(components.schemas) ? components.schemas : {};
  // A = { x } & A is just { x }: a shaped schema's composition $refs to itself are left out. A cycle
  // through other components stays one: leaving those out would lose their members.
  for (const cycle of cycles(direct)) {
    for (const node of cycle) {
      const info = names.get(node);
      if (info?.kind !== 'schemas') continue;
      const schema = schemas[info.name];
      if (!isObject(schema) || !hasOwnShape(schema)) continue;
      const effective: Json = { ...schema };
      for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
        const list = schema[key];
        if (!isArray(list)) continue;
        const kept = list.filter(member => {
          const target = isObject(member) ? componentOf(parsePointer(member.$ref)) : undefined;
          return !(target?.kind === 'schemas' && target.name === info.name);
        });
        if (kept.length) effective[key] = kept;
        else delete effective[key];
      }
      effectiveSchemas.set(info.name, effective);
      const directRefs = new Set<ComponentNodeKey>();
      collectSchemaRefs({ doc, schema: effective, throughArrays: false, out: directRefs });
      direct.set(node, directRefs);
      const eagerRefs = new Set<ComponentNodeKey>();
      collectSchemaRefs({ doc, schema: effective, throughArrays: true, out: eagerRefs });
      eager.set(node, eagerRefs);
    }
  }
  for (const cycle of cycles(direct)) {
    const members = cycle.flatMap(node => {
      const info = names.get(node);
      return info ? [info.name] : [];
    });
    for (const node of cycle) {
      const info = names.get(node);
      if (!info) continue;
      refCycles.add(node);
      report(
        at(undefined, 'components', info.kind, info.name),
        ProblemCode.RefCycle,
        `${members.length === 1 ? 'This component includes itself' : `These components include each other (${members.join(', ')})`} through $ref, allOf, anyOf or oneOf with no object or array in between, which TypeScript cannot express; typed as unknown`,
      );
    }
  }
  const used = new Set<string>();
  for (const cycle of cycles(eager)) {
    for (const node of cycle) {
      if (refCycles.has(node)) continue;
      const info = names.get(node);
      if (!info) continue;
      let alias = `$schema_${info.name.replaceAll(/[^\w$]/g, '_')}`;
      while (used.has(alias)) alias += '_';
      used.add(alias);
      schemaAliases.set(info.name, alias);
    }
  }
  return { schemaAliases, refCycles, effectiveSchemas };
}

/** Whether a schema has a type of its own beside its composition keywords. */
function hasOwnShape(schema: Json): boolean {
  return (
    schema.type !== undefined ||
    (isObject(schema.properties) && Object.keys(schema.properties).length > 0) ||
    !!schema.additionalProperties ||
    isObject(schema.patternProperties)
  );
}

/**
 * Adds the component schemas `schema` refers to eagerly: through `$ref`s (following those into other
 * schemas, which are inlined), unions and intersections, and with `throughArrays` also array items.
 */
function collectSchemaRefs(params: {
  doc: Json;
  schema: unknown;
  throughArrays: boolean;
  out: Set<ComponentNodeKey>;
}): void {
  const { doc, throughArrays, out } = params;
  const inlined = new Set<PointerKey>();
  const keys = throughArrays
    ? (['allOf', 'anyOf', 'oneOf', 'prefixItems', 'items'] as const)
    : (['allOf', 'anyOf', 'oneOf'] as const);

  const visit = (schema: unknown): void => {
    if (!isObject(schema)) return;
    if ('$ref' in schema) {
      const pointer = parsePointer(schema.$ref);
      const component = componentOf(pointer);
      if (component?.kind === 'schemas') out.add(componentNodeKey('schemas', component.name));
      else if (pointer && !component && reachesSchema(doc, pointer)) {
        const key = toPointerKey(pointer);
        if (inlined.has(key)) return;
        inlined.add(key);
        visit(resolvePointer(doc, pointer));
      }
      return;
    }
    // As in `schemaType`: a constant or an enum has no references.
    if (schema.const !== null && schema.const !== undefined) return;
    if (isLiteralEnum(schema)) return;
    for (const key of keys) {
      const value = schema[key];
      for (const item of isArray(value) ? value : [value]) {
        visit(item);
      }
    }
  };

  visit(params.schema);
}

/** Strongly connected components that are cycles (two nodes or more, or a self-reference), by Tarjan. */
function cycles<T>(edges: Map<T, Set<T>>): T[][] {
  const index = new Map<T, number>();
  const stack: T[] = [];
  const onStack = new Set<T>();
  const out: T[][] = [];
  const order = new Map([...edges.keys()].map((node, i) => [node, i]));

  const visit = (node: T): number => {
    const nodeIndex = index.size;
    index.set(node, nodeIndex);
    let nodeLow = nodeIndex;
    stack.push(node);
    onStack.add(node);
    for (const next of edges.get(node) ?? []) {
      if (!edges.has(next)) continue;
      const nextIndex = index.get(next);
      if (nextIndex === undefined) {
        nodeLow = Math.min(nodeLow, visit(next));
      } else if (onStack.has(next)) {
        nodeLow = Math.min(nodeLow, nextIndex);
      }
    }
    if (nodeLow === nodeIndex) {
      const component: T[] = [];
      for (;;) {
        const member = stack.pop();
        if (member === undefined) break;
        onStack.delete(member);
        component.push(member);
        if (member === node) break;
      }
      if (component.length > 1 || edges.get(node)?.has(node)) {
        out.push(component.toSorted((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)));
      }
    }
    return nodeLow;
  };

  for (const node of edges.keys()) if (!index.has(node)) visit(node);
  return out;
}

type DiscriminatorMappingEntry =
  | { kind: 'inferred'; ref: string; value: string }
  | { kind: 'defined'; ref: string; values: string[] };

// Mirrors openapi-typescript's `scanDiscriminators`: it records every discriminator by the canonical JSON
// pointer of its schema, and patches the mapped schemas' discriminator property into an enum of mapped values.
function scanDiscriminators(doc: Json): {
  discriminators: Map<PointerKey, Discriminator>;
  handled: Set<PointerKey>;
} {
  const discriminators = new Map<PointerKey, Discriminator>();
  const handled = new Set<PointerKey>();

  walkObjects(doc, [], (node, pathSegments) => {
    const discriminator = parseDiscriminator(node.discriminator);
    if (!discriminator) return;
    discriminators.set(toPointerKey(pathSegments), discriminator);
    if (!isArray(node.oneOf)) return;

    const mapping = new Map<PointerKey, DiscriminatorMappingEntry>();
    for (const item of node.oneOf) {
      if (isObject(item) && typeof item.$ref === 'string') {
        // The decoded name, not the $ref's spelling of it (`%44og`, `a~1b`).
        const pointer = parsePointer(item.$ref);
        const value = pointer?.at(-1);
        if (pointer && value) {
          const key = toPointerKey(pointer);
          const existing = mapping.get(key);
          if (!existing) mapping.set(key, { kind: 'inferred', ref: item.$ref, value });
        }
      }
    }
    if (discriminator.mapping) {
      for (const [mappedValue, mappedRef] of Object.entries(discriminator.mapping)) {
        if (!mappedRef) continue;
        const key = refToPointerKey(mappedRef);
        if (!key) continue;
        const existing = mapping.get(key);
        if (existing?.kind === 'defined') {
          existing.values.push(mappedValue);
        } else {
          mapping.set(key, { kind: 'defined', ref: mappedRef, values: [mappedValue] });
        }
      }
    }
    for (const [key, entry] of mapping) {
      if (handled.has(key)) continue;
      const values = entry.kind === 'defined' ? entry.values : [entry.value];
      const target = resolveRefLoosely(doc, entry.ref);
      if (patchDiscriminatorEnum(target, values, discriminator.propertyName)) {
        handled.add(key);
      }
    }
  });

  if (!discriminators.size) return { discriminators, handled };

  // A base's mapped values by the schema they map to, built once: every child of the base asks.
  const mappedByTarget = new Map<Discriminator, Map<PointerKey, string[]>>();
  const mappedValuesOf = (base: Discriminator, target: PointerKey): string[] => {
    let byTarget = mappedByTarget.get(base);
    if (!byTarget) {
      byTarget = new Map();
      for (const [value, mappedRef] of Object.entries(base.mapping ?? {})) {
        const key = refToPointerKey(mappedRef);
        if (!key) continue;
        const values = byTarget.get(key);
        if (values) values.push(value);
        else byTarget.set(key, [value]);
      }
      mappedByTarget.set(base, byTarget);
    }
    return byTarget.get(target) ?? [];
  };

  walkObjects(doc, [], (node, pathSegments) => {
    if (!isArray(node.allOf)) return;
    const currentKey = toPointerKey(pathSegments);
    for (const item of node.allOf) {
      if (isObject(item) && '$ref' in item) {
        const baseKey = typeof item.$ref === 'string' ? refToPointerKey(item.$ref) : undefined;
        const base = baseKey ? discriminators.get(baseKey) : undefined;
        if (!base) continue;
        const mappedValues = mappedValuesOf(base, currentKey);
        if (
          mappedValues.length &&
          patchDiscriminatorEnum(resolvePointer(doc, pathSegments), mappedValues, base.propertyName)
        ) {
          handled.add(currentKey);
        }
        discriminators.set(currentKey, base);
      } else if (isObject(item)) {
        const inline = parseDiscriminator(item.discriminator);
        if (inline) discriminators.set(currentKey, inline);
      }
    }
  });

  return { discriminators, handled };
}

function patchDiscriminatorEnum(schema: unknown, values: string[], propertyName: string): boolean {
  const property = { type: 'string', enum: values };
  if (isObject(schema) && Array.isArray(schema.allOf)) {
    schema.allOf.push({
      type: 'object',
      required: [propertyName],
      properties: { [propertyName]: property },
    });
    return true;
  }
  if (isObject(schema) && schema.type === 'object') {
    if (!isObject(schema.properties)) schema.properties = {};
    if (!Array.isArray(schema.required)) schema.required = [propertyName];
    else if (!schema.required.includes(propertyName)) schema.required.push(propertyName);
    // Not `properties[name] = …`: for "__proto__" that sets the prototype (upstream's bug).
    Object.defineProperty(schema.properties, propertyName, {
      value: property,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return true;
  }
  return false;
}

function walkObjects(node: unknown, path: string[], visit: (node: Json, path: readonly string[]) => void): void {
  if (isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const child = node[i];
      if (typeof child !== 'object' || child === null) continue;
      path.push(String(i));
      walkObjects(child, path, visit);
      path.pop();
    }
  } else if (isObject(node)) {
    visit(node, path);
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (typeof child !== 'object' || child === null) continue;
      path.push(key);
      walkObjects(child, path, visit);
      path.pop();
    }
  }
}
