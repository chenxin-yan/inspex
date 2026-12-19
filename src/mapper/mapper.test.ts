/**
 * @module-tag windows
 * @module-tag macos
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vite-plus/test';

import { ProblemCode } from '../problems.ts';
import { Mapper } from './mapper.ts';

const spec = JSON.stringify({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: {} });
const register = { module: '@acme/client', interface: 'Specs' };
const work = mkdtempSync(join(tmpdir(), 'inspex-mapper-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A mapper with one project without a tsconfig, so nothing is cached. */
function open(options?: Record<string, unknown>): Mapper {
  const mapper = new Mapper('test');
  mapper.openProject({ configFileName: '', projectHandle: 'p', options, compilerOptions: {} });
  return mapper;
}

describe('transform', () => {
  it('returns @ts-nocheck declarations and no supplemental output for a clean spec without register', () => {
    const result = open().transform({
      fileName: '/a/acme.openapi.jsonc',
      content: spec,
      projectHandle: 'p',
    });
    expect(result.text.startsWith('// @ts-nocheck\nexport type paths')).toBe(true);
    expect(result.supplemental).toBeUndefined();
  });

  it('reports an unsupported document at its original source range without registering it', () => {
    const content = '{ "swagger": "2.0" }';
    const result = open({ register }).transform({
      fileName: '/a/acme.openapi.jsonc',
      content,
      projectHandle: 'p',
    });
    expect(result.text).toBe('export {};\n');
    expect(result.supplemental).toBeUndefined();
    expect(result.diagnostics).toEqual([
      {
        start: content.indexOf('"2.0"'),
        length: 5,
        code: ProblemCode.UnsupportedDocument,
        messageText: 'Swagger 2.0 is not supported: convert the document to OpenAPI 3.0 or 3.1.',
      },
    ]);
  });

  it('reports a file whose name has no known format or has an empty spec name', () => {
    for (const fileName of ['/a/acme.openapi.yaml', '/a/.openapi.jsonc']) {
      const result = open().transform({ fileName, content: '', projectHandle: 'p' });
      expect(result.diagnostics?.[0]?.messageText).toBe(
        'inspex reads files named <name>.openapi.jsonc; register only that extension for inspex.',
      );
    }
  });

  it('caches generated declarations for projects with a tsconfig and clears state on closeProject', () => {
    const projectDir = join(work, 'cached-proj');
    mkdirSync(projectDir, { recursive: true });
    const configFileName = join(projectDir, 'tsconfig.json');
    const mapper = new Mapper('code-v1');
    mapper.openProject({
      configFileName,
      projectHandle: 'proj1',
      options: { register },
      compilerOptions: {},
    });
    const file = join(projectDir, 'api.openapi.jsonc');
    const first = mapper.transform({ fileName: file, content: spec, projectHandle: 'proj1' });
    expect(first.supplemental?.[0]?.text).toContain('declare module');
    const cacheDir = join(projectDir, 'node_modules', '.cache', 'inspex');
    expect(readdirSync(cacheDir).filter(f => f.endsWith('.json'))).toHaveLength(1);

    // Closing the project drops its options so subsequent transforms use defaults.
    mapper.closeProject('proj1');
    const afterClose = mapper.transform({ fileName: file, content: spec, projectHandle: 'proj1' });
    expect(afterClose.supplemental).toBeUndefined();
  });
});
