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
	// Import types, not imported names: inside the augmentation a name resolves to the augmented module's
	// own export of that name first (or to `register.interface` itself), whatever the import is called.
	const spec = `import(${JSON.stringify(`./${win32.basename(params.fileName)}`)})`;
	return `declare module ${JSON.stringify(params.register.module)} {
interface ${params.register.interface} {
${JSON.stringify(params.name)}: { paths: ${spec}.paths; components: ${spec}.components; operations: ${spec}.operations };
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
