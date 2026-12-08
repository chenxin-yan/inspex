/**
 * @module-tag windows
 * @module-tag macos
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { ProblemCode } from "../problems.ts";
import { Mapper } from "./mapper.ts";

const spec = JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: {} });
const register = { module: "@acme/client", interface: "Specs" };
const work = mkdtempSync(join(tmpdir(), "inspex-mapper-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A mapper with one project without a tsconfig, so nothing is cached. */
function open(options?: Record<string, unknown>): Mapper {
	const mapper = new Mapper("test");
	mapper.openProject({ configFileName: "", projectHandle: "p", options, compilerOptions: {} });
	return mapper;
}

describe("transform", () => {
	it("returns @ts-nocheck declarations and no supplemental output for a clean spec without register", () => {
		const result = open().transform({
			fileName: "/a/acme.openapi.jsonc",
			content: spec,
			projectHandle: "p",
		});
		expect(result.text.startsWith("// @ts-nocheck\nexport type paths")).toBe(true);
		expect(result.supplemental).toBeUndefined();
	});

	it("reports problems as unused Expect directives in a supplemental output", () => {
		const content = '{ "swagger": "2.0" }';
		const result = open().transform({
			fileName: "/a/acme.openapi.jsonc",
			content,
			projectHandle: "p",
		});
		expect(result.text).toBe("export {};\n");
		expect(result.supplemental).toEqual([
			{
				text: "export {};\n",
				extension: ".ts",
				diagnosticDirectives: {
					unusedExpectDirectiveDiagnostics: [
						{
							code: ProblemCode.UnsupportedDocument,
							messageText:
								"Swagger 2.0 is not supported: convert the document to OpenAPI 3.0 or 3.1.",
						},
					],
					directives: [[content.indexOf('"2.0"'), 5, 0, 0, 1, 0]],
				},
			},
		]);
	});

	it("registers each spec; an edit, or a registered file that is gone, is no clash", () => {
		const mapper = open({ register });
		const transform = (fileName: string) =>
			mapper.transform({ fileName, content: spec, projectHandle: "p" });
		const first = join(work, "a", "users.openapi.jsonc");
		// On disk: a registered file that is gone is replaced whatever the other one is called.
		mkdirSync(join(work, "a"));
		writeFileSync(first, spec);
		const firstResult = transform(first);
		expect(firstResult.supplemental?.[0]?.text).toContain("declare module");
		expect(firstResult.supplemental?.[0]?.text).toContain('import("./users.openapi.jsonc").paths');
		expect(firstResult.supplemental?.[0]?.diagnosticDirectives).toBeUndefined();
		// Same file via non-canonical path is not a clash (`join` would normalize the dot segment away).
		const sameNormalized = `${join(work, "a")}${sep}.${sep}users.openapi.jsonc`;
		expect(sameNormalized).not.toBe(first);
		expect(transform(sameNormalized).supplemental?.[0]?.diagnosticDirectives).toBeUndefined();
		// `first` is gone from disk (renamed or deleted in an editor), so `second` takes the name.
		rmSync(first);
		const second = join(work, "b", "users.openapi.jsonc");
		expect(transform(second).supplemental?.[0]?.text).toContain("declare module");
		expect(transform(second).supplemental?.[0]?.diagnosticDirectives).toBeUndefined();
	});

	it("takes names that differ only in case for one file only where the volume does", () => {
		const mapper = open({ register });
		const lower = join(work, "case", "pets.openapi.jsonc");
		const upper = join(work, "CASE", "pets.openapi.jsonc");
		mkdirSync(join(work, "case"));
		writeFileSync(lower, spec);
		const oneFile = existsSync(upper);
		if (!oneFile) {
			mkdirSync(join(work, "CASE"));
			writeFileSync(upper, spec);
		}
		mapper.transform({ fileName: lower, content: spec, projectHandle: "p" });
		const result = mapper.transform({ fileName: upper, content: spec, projectHandle: "p" });
		expect(result.supplemental?.[0]?.diagnosticDirectives === undefined).toBe(oneFile);
	});

	it("releases a registration when its file becomes unparseable", () => {
		const mapper = open({ register });
		const first = join(work, "stale-a.openapi.jsonc");
		const secondDir = join(work, "stale-dir");
		mkdirSync(secondDir, { recursive: true });
		const second = join(secondDir, "stale-a.openapi.jsonc");
		writeFileSync(first, spec);
		writeFileSync(second, spec);

		expect(
			mapper.transform({ fileName: first, content: spec, projectHandle: "p" }).supplemental?.[0]
				?.text,
		).toContain("declare module");
		// Now `first` breaks: its registration is released so `second` can claim the name without clashing.
		mapper.transform({ fileName: first, content: "{", projectHandle: "p" });
		const secondResult = mapper.transform({
			fileName: second,
			content: spec,
			projectHandle: "p",
		});
		expect(secondResult.supplemental?.[0]?.text).toContain("declare module");
		expect(secondResult.supplemental?.[0]?.diagnosticDirectives).toBeUndefined();
	});

	it("reports a clash naming both files when both exist", () => {
		const mapper = open({ register });
		const first = join(work, "one.openapi.jsonc");
		const second = join(work, "nested", "..", "x", "one.openapi.jsonc");
		writeFileSync(first, spec);
		mapper.transform({ fileName: first, content: spec, projectHandle: "p" });
		const result = mapper.transform({ fileName: second, content: spec, projectHandle: "p" });
		const [message] =
			result.supplemental?.[0]?.diagnosticDirectives?.unusedExpectDirectiveDiagnostics ?? [];
		expect(message?.code).toBe(ProblemCode.DuplicateRegisteredName);
		expect(message?.messageText).toContain(first.replaceAll("\\", "/"));
		expect(message?.messageText).toContain(second.replaceAll("\\", "/"));
		expect(result.supplemental?.[0]?.text).toBe("export {};\n");
	});

	it("reports a file whose name has no known format or has an empty spec name", () => {
		for (const fileName of ["/a/acme.openapi.yaml", "/a/.openapi.jsonc"]) {
			const result = open().transform({ fileName, content: "", projectHandle: "p" });
			expect(
				result.supplemental?.[0]?.diagnosticDirectives?.unusedExpectDirectiveDiagnostics[0]
					?.messageText,
			).toBe(
				"inspex reads files named <name>.openapi.jsonc; register only that extension for inspex.",
			);
		}
	});

	it("caches generated declarations for projects with a tsconfig and clears state on closeProject", () => {
		const projectDir = join(work, "cached-proj");
		mkdirSync(projectDir, { recursive: true });
		const configFileName = join(projectDir, "tsconfig.json");
		const mapper = new Mapper("code-v1");
		mapper.openProject({
			configFileName,
			projectHandle: "proj1",
			options: { register },
			compilerOptions: {},
		});
		const file = join(projectDir, "api.openapi.jsonc");
		const first = mapper.transform({ fileName: file, content: spec, projectHandle: "proj1" });
		expect(first.supplemental?.[0]?.text).toContain("declare module");
		const cacheDir = join(projectDir, "node_modules", ".cache", "inspex");
		expect(readdirSync(cacheDir).filter((f) => f.endsWith(".json"))).toHaveLength(1);

		// Closing the project drops its options/registrations so subsequent transforms use defaults.
		mapper.closeProject("proj1");
		const afterClose = mapper.transform({ fileName: file, content: spec, projectHandle: "proj1" });
		expect(afterClose.supplemental).toBeUndefined();
	});
});
