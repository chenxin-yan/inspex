/**
 * @module-tag windows
 * @module-tag macos
 */
import { describe, expect, it, vi } from 'vite-plus/test';

import { ProblemCode } from '../problems.ts';
import { Mapper } from './mapper.ts';
import { createMessageReader, createRpcHandler, encodeMessage, type RpcMessage } from './rpc.ts';

describe('message framing', () => {
  it('reads messages split across chunks, split separators, multi-byte UTF-8, and several in one chunk', () => {
    const bodies: string[] = [];
    const read = createMessageReader(body => bodies.push(body));
    const first = encodeMessage({ id: 1, text: 'héllo🚀' });
    const second = encodeMessage({ id: 2 });
    const third = encodeMessage({ id: 3 });
    // Byte-by-byte splits `\r\n\r\n` and multi-byte UTF-8 characters across chunk boundaries.
    for (let i = 0; i < first.length; i++) read(first.subarray(i, i + 1));
    read(Buffer.concat([second, third]));
    expect(bodies.map(b => JSON.parse(b))).toEqual([{ id: 1, text: 'héllo🚀' }, { id: 2 }, { id: 3 }]);
  });

  it('accepts extra headers and case-insensitive Content-Length', () => {
    const bodies: string[] = [];
    const read = createMessageReader(body => bodies.push(body));
    read(Buffer.from('Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: 2\r\n\r\n{}', 'utf8'));
    expect(bodies).toEqual(['{}']);
  });

  it('counts Content-Length in bytes', () => {
    expect(encodeMessage('é').toString()).toBe('Content-Length: 4\r\n\r\n"é"');
  });

  it('rejects missing, oversized Content-Length, and oversized headers', () => {
    expect(() => createMessageReader(() => {})(Buffer.from('Content-Type: text/plain\r\n\r\n{}'))).toThrow(
      /Missing Content-Length/,
    );
    expect(() => createMessageReader(() => {})(Buffer.from(`Content-Length: ${200 * 1024 * 1024}\r\n\r\n`))).toThrow(
      /Invalid Content-Length/,
    );
    expect(() => createMessageReader(() => {})(Buffer.from(`Content-Length: ${'9'.repeat(30)}\r\n\r\n`))).toThrow(
      /Invalid Content-Length/,
    );
    expect(() => createMessageReader(() => {})(Buffer.alloc(65 * 1024, 'a'))).toThrow(/Header exceeds maximum size/);
  });

  it('applies the header limit to a complete header, the same however it is split', () => {
    const framed = (headerBytes: number): Buffer => {
      const length = 'Content-Length: 2\r\nX: ';
      return Buffer.from(`${length}${'a'.repeat(headerBytes - length.length)}\r\n\r\n{}`);
    };
    const accepts = (message: Buffer, split: number): boolean => {
      const bodies: string[] = [];
      const read = createMessageReader(body => bodies.push(body));
      try {
        read(message.subarray(0, split));
        read(message.subarray(split));
      } catch {
        return false;
      }
      return bodies.length === 1;
    };
    const limit = 64 * 1024;
    // Split nowhere, inside the header, and inside the separator.
    for (const split of [limit + 10, 100, limit + 2]) {
      expect(accepts(framed(limit), split)).toBe(true);
      expect(accepts(framed(limit + 1), split)).toBe(false);
    }
  });
});

describe('createRpcHandler', () => {
  function setup(): { send: (body: string) => RpcMessage[]; replies: RpcMessage[] } {
    const replies: RpcMessage[] = [];
    const handle = createRpcHandler(new Mapper('test'), msg => replies.push(msg));
    return {
      replies,
      send(body: string) {
        const before = replies.length;
        handle(body);
        return replies.slice(before);
      },
    };
  }

  it('handles initialize, openProject, transform, and closeProject', () => {
    const { send } = setup();
    expect(
      send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { positionEncodings: ['utf-32', 'utf-16'], locale: 'en' },
        }),
      ),
    ).toEqual([{ jsonrpc: '2.0', id: 1, result: { positionEncoding: 'utf-16', diagnosticSource: 'inspex' } }]);

    expect(
      send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'openProject',
          params: {
            configFileName: '',
            projectHandle: 'p',
            compilerOptions: {},
            options: { readWriteMarkers: false },
          },
        }),
      ),
    ).toEqual([{ jsonrpc: '2.0', id: 2, result: {} }]);

    const spec = JSON.stringify({
      openapi: '3.1.0',
      info: { title: 't', version: '1' },
      paths: {},
    });
    const [transformed] = send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'transform',
        params: { fileName: '/a/api.openapi.jsonc', content: spec, projectHandle: 'p' },
      }),
    );
    expect(transformed?.result).toEqual(
      expect.objectContaining({
        extension: '.ts',
        text: expect.stringContaining('export type paths'),
      }),
    );

    expect(
      send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'closeProject',
          params: { projectHandle: 'p' },
        }),
      ),
    ).toEqual([{ jsonrpc: '2.0', id: 4, result: null }]);

    // Unknown projectHandle falls back gracefully to default options.
    const [unknownProj] = send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'transform',
        params: { fileName: '/a/api.openapi.jsonc', content: spec, projectHandle: 'missing' },
      }),
    );
    expect(unknownProj).toMatchObject({
      id: 5,
      result: { text: expect.stringContaining('export type paths') },
    });
  });

  it('forwards non-object openProject.options to parseOptions so inspex9 is reachable over RPC', () => {
    const { send } = setup();
    expect(
      send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'openProject',
          params: { configFileName: '', projectHandle: 'p', compilerOptions: {}, options: ['bad'] },
        }),
      ),
    ).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
        result: {
          optionDiagnostics: [
            {
              path: [],
              code: ProblemCode.InvalidOption,
              messageText: 'inspex options must be an object.',
            },
          ],
        },
      },
    ]);
  });

  it('silently handles JSON-RPC 2.0 notifications without replying', () => {
    const { send } = setup();
    expect(send(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }))).toEqual([]);
    expect(send(JSON.stringify({ jsonrpc: '2.0', method: 'closeProject', params: { projectHandle: 'p' } }))).toEqual(
      [],
    );
  });

  it('leaves a trace on stderr when the mapper fails a notification, not when the client got it wrong', () => {
    const { send } = setup();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(send(JSON.stringify({ method: 'initialize', params: {} }))).toEqual([]);
      expect(stderr).not.toHaveBeenCalled();
      const params = { positionEncodings: ['utf-8'] };
      expect(send(JSON.stringify({ method: 'initialize', params }))).toEqual([]);
      expect(stderr).toHaveBeenCalledExactlyOnceWith(
        'inspex: notification initialize failed: inspex needs the utf-16 position encoding.',
      );
    } finally {
      stderr.mockRestore();
    }
  });

  it('returns standard JSON-RPC errors for parse error, invalid request, prototype methods, bad params, and missing utf-16', () => {
    const { send } = setup();
    expect(send('{ bad')).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32_700, message: 'Parse error' } }]);
    expect(send('null')).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32_600, message: 'Invalid request' } }]);
    // No `id` and no method: not a notification, so it is answered.
    expect(send(JSON.stringify({ jsonrpc: '2.0', method: 1 }))).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32_600, message: 'Invalid request' } },
    ]);
    expect(send(JSON.stringify({ id: 1, method: 'toString', params: {} }))).toEqual([
      { jsonrpc: '2.0', id: 1, error: { code: -32_601, message: 'Method not found: toString' } },
    ]);
    expect(send(JSON.stringify({ id: 2, method: '__proto__', params: {} }))).toEqual([
      { jsonrpc: '2.0', id: 2, error: { code: -32_601, message: 'Method not found: __proto__' } },
    ]);
    expect(
      send(
        JSON.stringify({
          id: 3,
          method: 'initialize',
          params: { positionEncodings: ['utf-16'], locale: 123 },
        }),
      ),
    ).toEqual([{ jsonrpc: '2.0', id: 3, error: { code: -32_602, message: 'Invalid params for initialize' } }]);
    expect(
      send(
        JSON.stringify({
          id: 4,
          method: 'openProject',
          params: { configFileName: '', projectHandle: 'p' },
        }),
      ),
    ).toEqual([
      {
        jsonrpc: '2.0',
        id: 4,
        error: { code: -32_602, message: 'Invalid params for openProject' },
      },
    ]);
    expect(
      send(
        JSON.stringify({
          id: 5,
          method: 'initialize',
          params: { positionEncodings: ['utf-8'] },
        }),
      ),
    ).toEqual([
      {
        jsonrpc: '2.0',
        id: 5,
        error: { code: -32_603, message: 'inspex needs the utf-16 position encoding.' },
      },
    ]);
  });
});
