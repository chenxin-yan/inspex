// JSON-RPC 2.0 framing (LSP-style `Content-Length` headers) and typed request dispatch for the mapper.

import type { Mapper } from './mapper.ts';
import { isRecord } from './options.ts';
import type {
  CloseProjectParams,
  InitializeParams,
  OpenProjectParams,
  PositionEncoding,
  TransformParams,
} from './protocol.ts';

const separator = '\r\n\r\n';
const maxHeaderBytes = 64 * 1024;
const maxMessageBytes = 128 * 1024 * 1024;

export interface RpcMessage {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

/**
 * Returns a chunk handler that calls `onMessage` once per complete message body. Chunks are joined once
 * per message: joining on every chunk is quadratic, and a large spec arrives in thousands of chunks.
 */
export function createMessageReader(onMessage: (body: string) => void): (chunk: Buffer) => void {
  let chunks: Buffer[] = [];
  let size = 0;
  let bodyLength = -1;
  const join = (): Buffer => {
    const [only] = chunks;
    const buffer = chunks.length === 1 && only ? only : Buffer.concat(chunks, size);
    chunks = [buffer];
    return buffer;
  };
  const keep = (buffer: Buffer): void => {
    if (!buffer.length) {
      chunks = [];
      size = 0;
      return;
    }
    // Copy a small remainder out of a much larger backing slab so the slab can be collected.
    const retained =
      buffer.buffer.byteLength > 64 * 1024 && buffer.buffer.byteLength > buffer.length * 4
        ? Buffer.from(buffer)
        : buffer;
    chunks = [retained];
    size = retained.length;
  };
  return chunk => {
    chunks.push(chunk);
    size += chunk.length;
    for (;;) {
      if (bodyLength < 0) {
        const buffer = join();
        const headerEnd = buffer.indexOf(separator);
        // With no separator yet, the header is at least all of this but a separator cut short: the same
        // header gets the same answer however it is split into chunks.
        if ((headerEnd < 0 ? size - separator.length + 1 : headerEnd) > maxHeaderBytes) {
          throw new Error('Header exceeds maximum size');
        }
        if (headerEnd < 0) return;
        const header = buffer.toString('ascii', 0, headerEnd);
        const match = /^Content-Length:\s*(\d+)\s*$/im.exec(header);
        if (!match) throw new Error(`Missing Content-Length header: ${header}`);
        const parsedLength = Number(match[1]);
        if (!Number.isSafeInteger(parsedLength) || parsedLength < 0 || parsedLength > maxMessageBytes) {
          throw new Error(`Invalid Content-Length header: ${match[1]}`);
        }
        bodyLength = parsedLength;
        keep(buffer.subarray(headerEnd + separator.length));
      }
      if (size < bodyLength) return;
      const buffer = join();
      const body = buffer.toString('utf8', 0, bodyLength);
      keep(buffer.subarray(bodyLength));
      bodyLength = -1;
      onMessage(body);
    }
  };
}

export function encodeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}${separator}`, 'ascii'), body]);
}

/** Thrown for a request the client should not have sent; answered with its JSON-RPC error code. */
class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

type RpcRequest =
  | { method: 'initialize'; params: InitializeParams }
  | { method: 'openProject'; params: OpenProjectParams }
  | { method: 'transform'; params: TransformParams }
  | { method: 'closeProject'; params: CloseProjectParams };

const isString = (value: unknown): value is string => typeof value === 'string';
const isPositionEncoding = (value: unknown): value is PositionEncoding => value === 'utf-8' || value === 'utf-16';

function parseInitializeParams(p: Record<string, unknown>): InitializeParams | undefined {
  if (!Array.isArray(p.positionEncodings) || !p.positionEncodings.every(isString)) {
    return undefined;
  }
  if (p.locale !== undefined && !isString(p.locale)) return undefined;
  return {
    positionEncodings: p.positionEncodings.filter(isPositionEncoding),
    ...(p.locale !== undefined ? { locale: p.locale } : {}),
  };
}

function parseOpenProjectParams(p: Record<string, unknown>): OpenProjectParams | undefined {
  if (!isString(p.configFileName) || !isString(p.projectHandle)) return undefined;
  if (!isRecord(p.compilerOptions)) return undefined;
  return {
    configFileName: p.configFileName,
    projectHandle: p.projectHandle,
    options: p.options,
    compilerOptions: p.compilerOptions,
  };
}

function parseTransformParams(p: Record<string, unknown>): TransformParams | undefined {
  if (!isString(p.fileName) || !isString(p.content) || !isString(p.projectHandle)) {
    return undefined;
  }
  return { fileName: p.fileName, content: p.content, projectHandle: p.projectHandle };
}

function parseCloseProjectParams(p: Record<string, unknown>): CloseProjectParams | undefined {
  if (!isString(p.projectHandle)) return undefined;
  return { projectHandle: p.projectHandle };
}

function parseRequest(method: string, params: unknown): RpcRequest {
  switch (method) {
    case 'initialize': {
      const parsed = isRecord(params) ? parseInitializeParams(params) : undefined;
      if (!parsed) throw new RpcError(-32_602, `Invalid params for ${method}`);
      return { method, params: parsed };
    }
    case 'openProject': {
      const parsed = isRecord(params) ? parseOpenProjectParams(params) : undefined;
      if (!parsed) throw new RpcError(-32_602, `Invalid params for ${method}`);
      return { method, params: parsed };
    }
    case 'transform': {
      const parsed = isRecord(params) ? parseTransformParams(params) : undefined;
      if (!parsed) throw new RpcError(-32_602, `Invalid params for ${method}`);
      return { method, params: parsed };
    }
    case 'closeProject': {
      const parsed = isRecord(params) ? parseCloseProjectParams(params) : undefined;
      if (!parsed) throw new RpcError(-32_602, `Invalid params for ${method}`);
      return { method, params: parsed };
    }
    default:
      throw new RpcError(-32_601, `Method not found: ${method}`);
  }
}

function dispatch(mapper: Mapper, request: RpcRequest): unknown {
  switch (request.method) {
    case 'initialize':
      return mapper.initialize(request.params);
    case 'openProject':
      return mapper.openProject(request.params);
    case 'transform':
      return mapper.transform(request.params);
    case 'closeProject':
      mapper.closeProject(request.params.projectHandle);
      return null;
    default: {
      const _exhaustive: never = request;
      return _exhaustive;
    }
  }
}

/**
 * Handles one JSON-RPC 2.0 request body: validates envelope and params, dispatches to `mapper`,
 * and calls `send` with the reply (notifications without an `id` receive no reply per JSON-RPC 2.0 §4.1).
 */
export function createRpcHandler(mapper: Mapper, send: (message: RpcMessage) => void): (body: string) => void {
  return body => {
    let request: unknown;
    try {
      request = JSON.parse(body);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32_700, message: 'Parse error' } });
      return;
    }
    if (!isRecord(request)) {
      send({ jsonrpc: '2.0', id: null, error: { code: -32_600, message: 'Invalid request' } });
      return;
    }
    // JSON-RPC 2.0 §4.1: a request object without an `id` member is a notification; never reply. Without
    // a method it is no request at all, which the specification answers with a null id.
    if (!('id' in request)) {
      if (!isString(request.method)) {
        send({ jsonrpc: '2.0', id: null, error: { code: -32_600, message: 'Invalid request' } });
        return;
      }
      try {
        dispatch(mapper, parseRequest(request.method, request.params));
      } catch (error) {
        // No reply can carry it. What the client got wrong (RpcError) is its to ignore; a failure of the
        // mapper's own must leave a trace, and stdout is for replies. `console.error`, not a write to
        // `process.stderr`: a write to a closed stderr is an unhandled error, which ends the process.
        if (!(error instanceof RpcError)) {
          console.error(
            `inspex: notification ${request.method} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      return;
    }
    // JSON-RPC allows a null id. The `jsonrpc` member is not checked: inspex answers whatever the compiler
    // sends, and refusing it would only make the mapper more fragile.
    const id = request.id;
    const validId = isString(id) || typeof id === 'number' || id === null;
    if (!validId || !isString(request.method)) {
      send({
        jsonrpc: '2.0',
        id: validId ? id : null,
        error: { code: -32_600, message: 'Invalid request' },
      });
      return;
    }
    try {
      const parsed = parseRequest(request.method, request.params);
      send({ jsonrpc: '2.0', id, result: dispatch(mapper, parsed) });
    } catch (error) {
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: error instanceof RpcError ? error.code : -32_603,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  };
}
