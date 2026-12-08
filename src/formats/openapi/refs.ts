// JSON pointers and locations: parsing, resolving, whether a pointer reaches a schema, and reporting problems.

import {
	type ComponentKind,
	type ComponentNodeKey,
	isArray,
	isComponentKind,
	isObject,
	type Json,
	type Location,
	methods,
	type PointerKey,
	type Problem,
	type ReportProblem,
} from "./context.ts";

export function at(location: Location, ...keys: (string | number)[]): Location {
	let result = location;
	for (const key of keys) result = { up: result, key: String(key) };
	return result;
}
export function segments(location: Location): string[] {
	const out: string[] = [];
	for (let l = location; l; l = l.up) out.push(l.key);
	return out.toReversed();
}

export function formatPointer(pointer: readonly string[]): string {
	return `#${pointer.map((s) => `/${escapePointer(s)}`).join("")}`;
}
export function escapePointer(segment: string): string {
	return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}
/** The segments of a local `$ref` ("#/...") decoded per RFC 6901 §6, or undefined for anything else. */
export function parsePointer(ref: unknown): string[] | undefined {
	if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined;
	let pointer: string;
	try {
		// A URI fragment is percent-decoded before its JSON Pointer escapes are read (RFC 6901 §6).
		pointer = decodeURIComponent(ref.slice(2));
	} catch {
		return undefined;
	}
	return pointer.split("/").map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function asComponentNodeKey(raw: string): raw is ComponentNodeKey {
	return raw.includes("\0");
}

/** Canonical branded key for a `(ComponentKind, name)` component node. */
export function componentNodeKey(kind: ComponentKind, name: string): ComponentNodeKey {
	const key = `${kind}\0${name}`;
	if (!asComponentNodeKey(key)) throw new Error("Unreachable: missing separator");
	return key;
}

function asPointerKey(_raw: string): _raw is PointerKey {
	return true;
}

/** Canonical branded key for a decoded JSON pointer segment sequence. */
export function toPointerKey(pointer: readonly string[]): PointerKey {
	// Not a join: a separator can occur in a segment, and two pointers would then share a key.
	const key = JSON.stringify(pointer);
	if (!asPointerKey(key)) throw new Error("Unreachable");
	return key;
}

/** Canonical branded key for a local JSON pointer string or URI-fragment `$ref` (normalizes `%`-encoding). */
export function refToPointerKey(ref: string): PointerKey | undefined {
	if (ref === "#") return toPointerKey([]);
	const pointer = parsePointer(ref);
	return pointer ? toPointerKey(pointer) : undefined;
}

/** `#/components/<kind>/<name>` as kind and name, or undefined. */
export function componentOf(
	pointer: readonly string[] | undefined,
): { kind: ComponentKind; name: string } | undefined {
	if (pointer?.length !== 3 || pointer[0] !== "components") return undefined;
	const [, kind, name] = pointer;
	return isComponentKind(kind) && name !== undefined ? { kind, name } : undefined;
}

const arrayIndexPattern = /^(?:0|[1-9]\d*)$/;

/** Steps one RFC 6901 segment into a JSON object or array without treating array properties (like `"length"`) as elements. */
function stepJsonPointer(
	node: unknown,
	key: string,
): { found: true; value: unknown } | { found: false } {
	if (isArray(node)) {
		if (!arrayIndexPattern.test(key)) return { found: false };
		const index = Number(key);
		return index < node.length ? { found: true, value: node[index] } : { found: false };
	}
	if (isObject(node) && Object.hasOwn(node, key)) {
		return { found: true, value: node[key] };
	}
	return { found: false };
}

const schemaMaps = new Set([
	"properties",
	"patternProperties",
	"$defs",
	"definitions",
	"dependentSchemas",
]);
const schemaLists = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const schemaValues = new Set([
	"additionalProperties",
	"not",
	"contains",
	"if",
	"then",
	"else",
	"propertyNames",
	"unevaluatedItems",
	"unevaluatedProperties",
	"additionalItems",
]);

/** What the value at a position of an OpenAPI document is, as far as schema positions go. */
type Position =
	| "root"
	| "components"
	| "callback"
	| "pathItem"
	| "operation"
	| "parameter"
	| "requestBody"
	| "response"
	| "media"
	| "schema"
	/** A map or list whose every member is the given position. */
	| { each: Position };

const positionSteps: Partial<Record<Exclude<Position, object>, Record<string, Position>>> = {
	root: { components: "components", paths: { each: "pathItem" }, webhooks: { each: "pathItem" } },
	components: {
		schemas: { each: "schema" },
		parameters: { each: "parameter" },
		headers: { each: "parameter" },
		responses: { each: "response" },
		requestBodies: { each: "requestBody" },
		pathItems: { each: "pathItem" },
		callbacks: { each: "callback" },
	},
	pathItem: {
		parameters: { each: "parameter" },
		...Object.fromEntries(methods.map((method) => [method, "operation"])),
	},
	operation: {
		parameters: { each: "parameter" },
		requestBody: "requestBody",
		responses: { each: "response" },
		callbacks: { each: "callback" },
	},
	// A parameter or a header.
	parameter: { schema: "schema", content: { each: "media" } },
	requestBody: { content: { each: "media" } },
	response: { headers: { each: "parameter" }, content: { each: "media" } },
	media: { schema: "schema" },
};

/**
 * Whether a pointer reaches a Schema Object, by walking the document's structure from its root (never by
 * how a segment is spelled: a response may be named "schema").
 */
export function reachesSchema(doc: Json, pointer: readonly string[]): boolean {
	let position: Position = "root";
	let node: unknown = doc;
	for (const key of pointer) {
		if (typeof position === "object") position = position.each;
		else if (position === "callback") position = "pathItem";
		else if (position === "schema") {
			if (schemaMaps.has(key) || schemaLists.has(key)) position = { each: "schema" };
			else if (key === "items") {
				position = isArray(isObject(node) ? node.items : undefined) ? { each: "schema" } : "schema";
			} else if (schemaValues.has(key)) position = "schema";
			else return false;
		} else {
			const steps: Record<string, Position> | undefined = positionSteps[position];
			const next: Position | undefined =
				steps && Object.hasOwn(steps, key) ? steps[key] : undefined;
			if (next === undefined) return false;
			position = next;
		}
		const step = stepJsonPointer(node, key);
		if (!step.found) return false;
		node = step.value;
	}
	return position === "schema" && (isObject(node) || typeof node === "boolean");
}

export function createProblemReporter(): { problems: Problem[]; report: ReportProblem } {
	const problems: Problem[] = [];
	const keys = new Set<string>();
	const report: ReportProblem = (location, code, message) => {
		const pointer = segments(location);
		const key = `${code}\0${pointer.join("\0")}`;
		if (keys.has(key)) return;
		keys.add(key);
		problems.push({ pointer, code, message: `${message} (at ${formatPointer(pointer)})` });
	};
	return { problems, report };
}

export function resolvePointer(doc: unknown, pointer: readonly string[]): unknown {
	let node = doc;
	for (const key of pointer) {
		const step = stepJsonPointer(node, key);
		if (!step.found) return undefined;
		node = step.value;
	}
	return node;
}

/**
 * Resolves a local `$ref` chain to its target value, stopping on cycles, missing keys, or falsy intermediates.
 */
export function resolveRefLoosely(doc: Json, ref: unknown, visited: string[] = []): unknown {
	const pointer = parsePointer(ref);
	if (!pointer) return undefined;
	let node: unknown = doc;
	for (const key of pointer) {
		const step = stepJsonPointer(node, key);
		if (!step.found || !step.value) return undefined;
		node = step.value;
	}
	if (isObject(node) && typeof node.$ref === "string") {
		if (visited.includes(node.$ref)) return undefined;
		return resolveRefLoosely(doc, node.$ref, [...visited, node.$ref]);
	}
	return node;
}

export function lastSegment(ref: string): string {
	const parts = (parsePointer(ref.slice(ref.indexOf("#"))) ?? []).filter(Boolean);
	return parts.at(-1) ?? "";
}
