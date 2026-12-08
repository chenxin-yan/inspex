// The parts of TypeScript's content mapper protocol (microsoft/typescript-go#4712, amended by
// microsoft/TypeScript#63936) that inspex uses. TypeScript sends JSON-RPC 2.0 requests over stdio.

export type PositionEncoding = "utf-8" | "utf-16";

export interface InitializeParams {
	positionEncodings: PositionEncoding[];
	locale?: string;
	protocolVersion?: string;
}

export interface InitializeResult {
	positionEncoding: PositionEncoding;
	diagnosticSource: string;
}

export interface OpenProjectParams {
	/** Absolute tsconfig path, or "" for a project without a config file. */
	configFileName: string;
	projectHandle: string;
	/** Raw `options` from tsconfig; validated by `parseOptions` so malformed values report `inspex9`. */
	options?: unknown;
	compilerOptions: Record<string, unknown>;
}

export interface OptionDiagnostic {
	/** Property names and array indexes relative to the entry's `options` object. */
	path: (string | number)[];
	messageText: string;
	code: number;
}

export interface OpenProjectResult {
	optionDiagnostics?: OptionDiagnostic[];
}

export interface TransformParams {
	fileName: string;
	content: string;
	projectHandle: string;
}

export interface CloseProjectParams {
	projectHandle: string;
}

export const DiagnosticDirectivePolicy = { Ignore: 0, Expect: 1 } as const;
export type DiagnosticDirectivePolicy =
	(typeof DiagnosticDirectivePolicy)[keyof typeof DiagnosticDirectivePolicy];

export type MappedDiagnosticDirective = [
	originalStart: number,
	originalLength: number,
	virtualStart: number,
	virtualEnd: number,
	policy: DiagnosticDirectivePolicy,
	unusedExpectDirectiveIndex: number,
];

export interface DiagnosticDirectives {
	unusedExpectDirectiveDiagnostics: { code: number; messageText: string }[];
	directives: MappedDiagnosticDirective[];
}

export interface MappedOutput {
	text: string;
	extension: ".ts";
	diagnosticDirectives?: DiagnosticDirectives;
}

export interface TransformResult extends MappedOutput {
	supplemental?: MappedOutput[];
}
