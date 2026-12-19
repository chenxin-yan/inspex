// The subset of typescript/schemas/contentmapper.schema.json that inspex uses over JSON-RPC 2.0.

export type PositionEncoding = 'utf-8' | 'utf-16';

export interface InitializeParams {
  positionEncodings: PositionEncoding[];
  locale?: string;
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

export const SpanMapKind = { Atom: 1 } as const;

interface MappedOutput {
  text: string;
  extension: '.ts';
  mappings?: [
    virtualStart: number,
    virtualLength: number,
    originalStart: number,
    originalLength: number,
    kind: typeof SpanMapKind.Atom,
    features: 0,
  ][];
}

export interface TransformResult extends MappedOutput {
  diagnostics?: { start: number; length: number; code: number; messageText: string }[];
  supplemental?: MappedOutput[];
}
