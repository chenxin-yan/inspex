// Spec formats, chosen by the file name's suffix. Each one turns file content into declarations
// and knows how to emit a module-augmentation registration for its exports.

import { win32 } from "node:path";

import type { MappedSpec } from "../problems.ts";
import type { GenerateOptions } from "./openapi/context.ts";
import { mapOpenApiJsonc } from "./openapi/index.ts";

export interface FormatRegistration {
	module: string;
	interface: string;
}

export interface Format {
	readonly suffix: string;
	map(content: string, options: GenerateOptions): MappedSpec;
	registrationText(params: {
		fileName: string;
		name: string;
		register: FormatRegistration;
	}): string;
}

function openApiRegistrationText(params: {
	fileName: string;
	name: string;
	register: FormatRegistration;
}): string {
	const file = win32.basename(params.fileName);
	// Alias imports away from `paths`/`components`/`operations` (and from `register.interface` itself)
	// so `register: { interface: "paths" }` does not shadow the imported type with the augmented interface.
	const alias = (base: string): string => {
		let candidate = `$${base}`;
		while (candidate === params.register.interface) candidate = `$${candidate}`;
		return candidate;
	};
	const paths = alias("paths");
	const components = alias("components");
	const operations = alias("operations");
	return `import type { paths as ${paths}, components as ${components}, operations as ${operations} } from ${JSON.stringify(`./${file}`)};
declare module ${JSON.stringify(params.register.module)} {
interface ${params.register.interface} {
${JSON.stringify(params.name)}: { paths: ${paths}; components: ${components}; operations: ${operations} };
}
}
`;
}

const formats: readonly Format[] = [
	{
		suffix: ".openapi.jsonc",
		map: mapOpenApiJsonc,
		registrationText: openApiRegistrationText,
	},
];

export const unsupportedDocumentMessage: string =
	"inspex reads files named <name>.openapi.jsonc; register only that extension for inspex.";

/** The format of a file and the spec's non-empty name (the file name before the format suffix). */
export function formatOf(fileName: string): { format: Format; name: string } | undefined {
	// `win32.basename` splits on both `/` and `\` across all platforms.
	const base = win32.basename(fileName);
	const lower = base.toLowerCase();
	const format = formats.find((f) => lower.endsWith(f.suffix));
	if (!format) return undefined;
	const name = base.slice(0, -format.suffix.length);
	return name.length > 0 ? { format, name } : undefined;
}
