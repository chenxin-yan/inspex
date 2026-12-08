import { describe, expect, it } from "vite-plus/test";

import { ProblemCode } from "../problems.ts";
import { formatOf } from "./index.ts";

describe("formatOf", () => {
	it.each([
		["/a/acme.openapi.jsonc", "acme"],
		["C:\\specs\\Acme.OpenAPI.JSONC", "Acme"],
		["/a/my.api.v2.openapi.jsonc", "my.api.v2"],
	])("names %s %s", (fileName, name) => {
		expect(formatOf(fileName)?.name).toBe(name);
	});

	it.each([
		"/a/acme.openapi.yaml",
		"/a/acme.openapi.yml",
		"/a/acme.jsonc",
		"/a/acme.openapi.json",
		".openapi.jsonc",
		"/a/.openapi.jsonc",
		"C:\\specs\\.openapi.jsonc",
	])("has no format for %s", (fileName) => {
		expect(formatOf(fileName)).toBeUndefined();
	});

	it("emits module augmentation registration text without shadowing interface names", () => {
		const spec = formatOf("dir/billing.openapi.jsonc");
		expect(spec).toBeDefined();
		expect(
			spec?.format.registrationText({
				fileName: "dir/billing.openapi.jsonc",
				name: spec.name,
				register: { module: "@acme/client", interface: "Specs" },
			}),
		).toBe(
			`import type { paths as $paths, components as $components, operations as $operations } from "./billing.openapi.jsonc";
declare module "@acme/client" {
interface Specs {
"billing": { paths: $paths; components: $components; operations: $operations };
}
}
`,
		);
		// Interface named `paths` or `$paths` must not shadow the imported type alias.
		const pathsInterface = spec?.format.registrationText({
			fileName: "dir/billing.openapi.jsonc",
			name: spec.name,
			register: { module: "@acme/client", interface: "paths" },
		});
		expect(pathsInterface).toContain('interface paths {\n"billing": { paths: $paths;');
		const dollarPathsInterface = spec?.format.registrationText({
			fileName: "dir/billing.openapi.jsonc",
			name: spec.name,
			register: { module: "@acme/client", interface: "$paths" },
		});
		expect(dollarPathsInterface).toContain("paths as $$paths");
		expect(dollarPathsInterface).toContain('interface $paths {\n"billing": { paths: $$paths;');
	});
});

describe("the .openapi.jsonc format", () => {
	const map = (content: string) =>
		formatOf("x.openapi.jsonc")?.format.map(content, { readWriteMarkers: false });

	it("reports a JSONC syntax error at its offset, without types", () => {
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

	it("locates a problem at the value its pointer names, and an object by its opening bracket", () => {
		const content = `{
	"openapi": "3.1.0",
	"paths": { "/a": { "get": { "responses": { "200": { "$ref": "#/nope" } } } } },
	// comments do not move positions
	"components": { "schemas": { "A": { "properties": { "x": 5 } } } }
}`;
		const problems = map(content)?.problems ?? [];
		expect(
			problems.map(({ start, length, code }) => [content.slice(start, start + length), code]),
		).toEqual([
			['"#/nope"', ProblemCode.UnresolvableRef],
			["5", ProblemCode.InvalidValue],
		]);
	});
});
