// The shared types, guards, and OpenAPI constants every part of the OpenAPI format uses.

import { ProblemCode } from '../../problems.ts';

export interface Problem {
  /** JSON pointer segments of the offending value. */
  pointer: string[];
  message: string;
  code: ProblemCode;
}

export interface GenerateOptions {
  /** Mirrors openapi-typescript's `readWriteMarkers`. */
  readWriteMarkers?: boolean;
}

export interface GenerateResult {
  /** Declarations; undefined when the document cannot be typed at all. */
  text: string | undefined;
  problems: Problem[];
}

export const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
export const parameterLocations = ['query', 'header', 'path', 'cookie'] as const;
export type ParameterLocation = (typeof parameterLocations)[number];

export const componentKinds = ['schemas', 'responses', 'parameters', 'requestBodies', 'headers', 'pathItems'] as const;
export type ComponentKind = (typeof componentKinds)[number];

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Narrows `unknown` to `readonly unknown[]` (unlike `Array.isArray`, which narrows to `any[]`). */
export function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

const componentKindSet: ReadonlySet<string> = new Set<string>(componentKinds);
export function isComponentKind(value: unknown): value is ComponentKind {
  return typeof value === 'string' && componentKindSet.has(value);
}

const parameterLocationSet: ReadonlySet<string> = new Set<string>(parameterLocations);
export function isParameterLocation(value: unknown): value is ParameterLocation {
  return typeof value === 'string' && parameterLocationSet.has(value);
}

/** The JSON pointer of a value, built only when a problem needs it. */
export type Location = { readonly up: Location; readonly key: string } | undefined;

export interface Discriminator {
  readonly propertyName: string;
  readonly mapping?: Readonly<Record<string, string>>;
}

/** Validates a raw JSON discriminator object; returns undefined if `propertyName` is not a non-empty string. */
export function parseDiscriminator(value: unknown): Discriminator | undefined {
  if (!isObject(value) || typeof value.propertyName !== 'string' || !value.propertyName) {
    return undefined;
  }
  if (!isObject(value.mapping)) return { propertyName: value.propertyName };
  const mapping: Record<string, string> = Object.create(null);
  for (const [key, ref] of Object.entries(value.mapping)) {
    if (typeof ref === 'string') mapping[key] = ref;
  }
  return { propertyName: value.propertyName, mapping };
}

/** Whether `schema` is a non-object literal `enum` (no object properties or additionalProperties). */
export function isLiteralEnum(schema: Json): schema is Json & { enum: readonly unknown[] } {
  return (
    isArray(schema.enum) && schema.type !== 'object' && !('properties' in schema) && !('additionalProperties' in schema)
  );
}

export type ComponentNodeKey = string & { readonly __brand: 'ComponentNodeKey' };
export type PointerKey = string & { readonly __brand: 'PointerKey' };

export type ReportProblem = (location: Location, code: ProblemCode, message: string) => void;

/** Read-only query interface over pre-emission discriminator and `$ref` cycle analysis. */
export interface DocumentAnalysis {
  /** Discriminator recorded for the target of a local `$ref`, if any. */
  discriminatorAtRef(ref: string): Discriminator | undefined;
  /** Discriminator recorded for the schema at `location`, if any. */
  discriminatorAtLocation(location: Location): Discriminator | undefined;
  /** Whether the target of a local `$ref` already had its discriminator property patched. */
  isDiscriminatorHandledRef(ref: string): boolean;
  /** Whether the schema at `location` already had its discriminator property patched. */
  isDiscriminatorHandledLocation(location: Location): boolean;
  /** Synthetic `$schema_*` alias name for a component schema on an eager recursion cycle. */
  schemaAlias(name: string): string | undefined;
  /** Whether a component is on a direct `$ref` cycle with no object or array in between. */
  isRefCycle(kind: ComponentKind, name: string): boolean;
  /** Effective schema for a component schema after removing self-composition `$ref`s. */
  effectiveSchema(name: string): Json | undefined;
}

export interface Context {
  readonly doc: Json;
  readonly readWriteMarkers: boolean;
  readonly analysis: DocumentAnalysis;
  readonly report: ReportProblem;
}

/**
 * The property keys of the type `schemaType` emits for `schema`, mirroring its structure: "all" when the
 * type has a string index signature (any key is in `keyof`), and no keys where unsure, so a promotion is
 * left out rather than emitted where it would not compile.
 */
export type Keys = Set<string> | 'all';
