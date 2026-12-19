// The content mapper process (package.json: typescript.contentMapper.exec). TypeScript writes JSON-RPC
// requests to stdin and reads the replies from stdout, so nothing else may be written to stdout.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Mapper } from './mapper/mapper.ts';
import { createMessageReader, createRpcHandler, encodeMessage, type RpcMessage } from './mapper/rpc.ts';

const mapper = new Mapper(
  createHash('sha256')
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .digest('hex'),
);

let outputClosed = false;
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  outputClosed = true;
  if (error.code !== 'EPIPE') {
    process.stderr.write(`inspex: failed to write reply: ${error.message}\n`);
    process.exitCode = 1;
  }
  process.stdin.destroy();
});

const send = (message: RpcMessage): void => {
  if (outputClosed) return;
  try {
    process.stdout.write(encodeMessage(message));
  } catch (error) {
    outputClosed = true;
    process.stderr.write(`inspex: failed to write reply: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
    process.stdin.destroy();
  }
};

const read = createMessageReader(createRpcHandler(mapper, send));
process.stdin.on('data', (chunk: Buffer) => {
  try {
    read(chunk);
  } catch (error) {
    // The stream cannot be resynchronized after a framing error. Stop reading, and let the pending
    // replies flush before the process exits with an error (process.exit could cut them off).
    process.stderr.write(
      `inspex: malformed message from TypeScript: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
    process.stdin.destroy();
  }
});
