/**
 * @module-tag windows
 * @module-tag macos
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vite-plus/test';

import { type MappedSpec, ProblemCode } from '../problems.ts';
import { createProjectCache } from './cache.ts';

const root = mkdtempSync(join(tmpdir(), 'inspex-cache-unit-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let projectSeq = 0;
function makeProject(): { dir: string; configFileName: string; cacheDir: string } {
  const dir = join(root, `p-${++projectSeq}`);
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    configFileName: join(dir, 'tsconfig.json'),
    cacheDir: join(dir, 'node_modules', '.cache', 'inspex'),
  };
}

/** An entry in the stored format: a header line with the key and the payload's checksum, then the payload. */
function entryText(key: string, payload: string): string {
  const checksum = createHash('sha256').update(payload).digest('hex');
  return `${JSON.stringify({ key, checksum })}\n${payload}`;
}

function keyFor(codeIdentity: string, format: string, settings: string, content: string): string {
  return createHash('sha256').update(`${codeIdentity}\0${format}\0${settings}\0`).update(content).digest('hex');
}

it('lives in node_modules/.cache/inspex beside tsconfig.json, and passes through without one', () => {
  const { configFileName, cacheDir } = makeProject();
  const cached = createProjectCache({ configFileName, codeIdentity: 'v1' });
  expect(cached.directory).toBe(cacheDir);

  const uncached = createProjectCache({ configFileName: '', codeIdentity: 'v1' });
  expect(uncached.directory).toBeUndefined();
  const generate = vi.fn<() => MappedSpec>(() => ({ text: 'export {};\n', problems: [] }));
  expect(uncached.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: 'c' }, generate)).toEqual({
    text: 'export {};\n',
    problems: [],
  });
  expect(uncached.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: 'c' }, generate)).toEqual({
    text: 'export {};\n',
    problems: [],
  });
  expect(generate).toHaveBeenCalledTimes(2);
});

it('keys by codeIdentity, format, settings, and content, leaving no temporary file', () => {
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'code' });
  const spec: MappedSpec = {
    text: 'export interface paths {}\n',
    problems: [{ start: 1, length: 2, message: 'm', code: ProblemCode.UnresolvableRef }],
  };
  const gen = vi.fn<() => MappedSpec>(() => spec);

  expect(cache.getOrGenerate({ format: '.openapi.jsonc', settings: 'settings', content: 'content' }, gen)).toEqual(
    spec,
  );
  expect(cache.getOrGenerate({ format: '.openapi.jsonc', settings: 'settings', content: 'content' }, gen)).toEqual(
    spec,
  );
  expect(gen).toHaveBeenCalledTimes(1);

  // Changing any part of the key misses the cache.
  cache.getOrGenerate({ format: '.other', settings: 'settings', content: 'content' }, gen);
  cache.getOrGenerate({ format: '.openapi.jsonc', settings: 'settings2', content: 'content' }, gen);
  cache.getOrGenerate({ format: '.openapi.jsonc', settings: 'settings', content: 'content2' }, gen);
  // Separator prevents boundary collision between settings and content.
  cache.getOrGenerate({ format: '.openapi.jsonc', settings: 'settingsc', content: 'ontent' }, gen);
  expect(gen).toHaveBeenCalledTimes(5);

  const otherCode = createProjectCache({ configFileName, codeIdentity: 'code2' });
  otherCode.getOrGenerate({ format: '.openapi.jsonc', settings: 'settings', content: 'content' }, gen);
  expect(gen).toHaveBeenCalledTimes(6);

  expect(readdirSync(cacheDir).every(f => /^[0-9a-f]{64}\.json$/.test(f))).toBe(true);
});

it('does not cache failed parses (text === undefined)', () => {
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'v1' });
  const failed: MappedSpec = {
    text: undefined,
    problems: [{ start: 0, length: 1, message: 'bad', code: ProblemCode.InvalidSyntax }],
  };
  const gen = vi.fn<() => MappedSpec>(() => failed);

  expect(cache.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: '{' }, gen)).toEqual(failed);
  expect(cache.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: '{' }, gen)).toEqual(failed);
  expect(gen).toHaveBeenCalledTimes(2);
  expect(existsSync(cacheDir)).toBe(false);
});

it('ignores an entry whose declarations were altered or re-serialized', () => {
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'v1' });
  const req = { format: '.openapi.jsonc', settings: 's', content: 'c' };
  const spec: MappedSpec = { text: 'export interface paths {}\n', problems: [] };
  const gen = vi.fn<() => MappedSpec>(() => spec);

  cache.getOrGenerate(req, gen);
  const [name] = readdirSync(cacheDir);
  expect(name).toBeDefined();
  const file = join(cacheDir, name ?? '');

  // Altered declarations
  writeFileSync(file, readFileSync(file, 'utf8').replace('export interface paths {}', 'export type planted = 1;'));
  expect(cache.getOrGenerate(req, gen)).toEqual(spec);
  expect(gen).toHaveBeenCalledTimes(2);

  // Equivalent re-serialization with extra whitespace
  const stored = readFileSync(file, 'utf8');
  const end = stored.lastIndexOf('}');
  writeFileSync(file, `${stored.slice(0, end)} ${stored.slice(end)}`);
  expect(cache.getOrGenerate(req, gen)).toEqual(spec);
  expect(gen).toHaveBeenCalledTimes(3);
});

it('treats a deeply nested payload as a miss, whatever its checksum', () => {
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'v1' });
  const req = { format: '.openapi.jsonc', settings: 's', content: 'deep' };
  const key = keyFor('v1', req.format, req.settings, req.content);
  mkdirSync(cacheDir, { recursive: true });
  const file = join(cacheDir, `${key}.json`);
  const payload = `{"text":null,"problems":${'['.repeat(20_000)}${']'.repeat(20_000)}}`;
  const gen = vi.fn<() => MappedSpec>(() => ({ text: 'export {};\n', problems: [] }));

  writeFileSync(file, `{"key":"${key}","checksum":"wrong"}\n${payload}`);
  cache.getOrGenerate(req, gen);
  expect(gen).toHaveBeenCalledTimes(1);

  writeFileSync(file, entryText(key, payload));
  cache.getOrGenerate(req, gen);
  expect(gen).toHaveBeenCalledTimes(2);
});

it.each([
  ['corrupt', () => '{ not json'],
  ['another key', () => entryText('0'.repeat(64), '{"text":"","problems":[]}')],
  ['a wrong shape', (key: string) => entryText(key, '{"text":1,"problems":[]}')],
  ['a wrong problem shape', (key: string) => entryText(key, '{"text":"","problems":[{"start":"0"}]}')],
  [
    'an unknown ProblemCode',
    (key: string) => entryText(key, '{"text":"","problems":[{"start":0,"length":1,"message":"x","code":999}]}'),
  ],
  [
    'a negative problem offset',
    (key: string) => entryText(key, '{"text":"","problems":[{"start":-1,"length":1,"message":"x","code":4}]}'),
  ],
])('ignores an entry with %s', (_label, makeContent) => {
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'v1' });
  const req = { format: '.openapi.jsonc', settings: 's', content: 'bad' };
  const key = keyFor('v1', req.format, req.settings, req.content);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(cacheDir, `${key}.json`), makeContent(key));

  const fresh: MappedSpec = { text: 'export type ok = 1;\n', problems: [] };
  const gen = vi.fn<() => MappedSpec>(() => fresh);
  expect(cache.getOrGenerate(req, gen)).toEqual(fresh);
  expect(gen).toHaveBeenCalledTimes(1);
});

it('prunes oldest entries past maxBytes, and does not store an entry larger than maxBytes', () => {
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'v1', maxBytes: 1024 });
  const put = (content: string, size: number) =>
    cache.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content }, () => ({
      text: 'x'.repeat(size),
      problems: [],
    }));

  put('1', 600);
  const [first] = readdirSync(cacheDir);
  const old = new Date('2000-01-01T00:00:00Z');
  utimesSync(join(cacheDir, first ?? ''), old, old);
  put('2', 600);
  const kept = readdirSync(cacheDir);
  expect(kept).toHaveLength(1);
  expect(kept).not.toContain(first);

  put('3', 2000);
  expect(readdirSync(cacheDir)).toEqual(kept);
});

it('prunes oldest entries when exceeding maxEntries', () => {
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'v1', maxEntries: 2 });
  const make = (n: number): MappedSpec => ({ text: `export type T${n} = ${n};\n`, problems: [] });

  cache.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: '1' }, () => make(1));
  const [first] = readdirSync(cacheDir);
  const old = new Date('2000-01-01T00:00:00Z');
  utimesSync(join(cacheDir, first ?? ''), old, old);

  cache.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: '2' }, () => make(2));
  cache.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: '3' }, () => make(3));

  const remaining = readdirSync(cacheDir);
  expect(remaining).toHaveLength(2);
  expect(remaining).not.toContain(first);
});

it('regenerates an entry that is not a regular file, without opening it', ({ skip }) => {
  if (process.platform === 'win32') skip();
  const { configFileName, cacheDir } = makeProject();
  const cache = createProjectCache({ configFileName, codeIdentity: 'v1' });
  const req = { format: '.openapi.jsonc', settings: 's', content: 'fifo' };
  mkdirSync(cacheDir, { recursive: true });
  // Opening a FIFO to read blocks until something writes to it: the mapper would hang.
  const entry = join(cacheDir, `${keyFor('v1', req.format, req.settings, req.content)}.json`);
  execFileSync('mkfifo', [entry]);
  const fresh: MappedSpec = { text: 'export type ok = 1;\n', problems: [] };
  expect(cache.getOrGenerate(req, () => fresh)).toEqual(fresh);
  // Left as it is, like a link: the write does not replace it either.
  expect(lstatSync(entry).isFIFO()).toBe(true);
});

it('removes a temporary file a dead writer left, and nothing it did not write', () => {
  const { configFileName, cacheDir } = makeProject();
  mkdirSync(cacheDir, { recursive: true });
  const abandoned = `${'0'.repeat(64)}.json.${'a'.repeat(16)}.tmp`;
  const live = `${'0'.repeat(64)}.json.${'b'.repeat(16)}.tmp`;
  for (const name of [abandoned, live, 'notes.json']) writeFileSync(join(cacheDir, name), 'x');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(join(cacheDir, abandoned), old, old);
  // Older than the entry about to be written: the first to go if it counted as one.
  utimesSync(join(cacheDir, 'notes.json'), old, old);

  const cache = createProjectCache({ configFileName, codeIdentity: 'v1', maxEntries: 1 });
  const req = { format: '.openapi.jsonc', settings: 's', content: '1' };
  cache.getOrGenerate(req, () => ({ text: '', problems: [] }));
  expect(readdirSync(cacheDir).toSorted()).toEqual(
    [`${keyFor('v1', req.format, req.settings, req.content)}.json`, live, 'notes.json'].toSorted(),
  );
});

/** Creates a symbolic link, or reports that this host does not allow it (Windows without the privilege). */
function link(target: string, path: string, type: 'file' | 'junction'): boolean {
  try {
    symlinkSync(target, path, type);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  }
}

describe('symbolic links', () => {
  const spec: MappedSpec = { text: 'export interface paths {}\n', problems: [] };

  it('never writes through a link at the entry path', ({ skip }) => {
    const { configFileName, cacheDir } = makeProject();
    const elsewhere = mkdtempSync(join(tmpdir(), 'inspex-cache-elsewhere-'));
    try {
      const req = { format: '.openapi.jsonc', settings: 's', content: 'linked' };
      const key = keyFor('v1', req.format, req.settings, req.content);
      const target = join(elsewhere, `${key}.json`);
      const before = entryText(key, JSON.stringify({ text: 'export type other = 1;\n', problems: [] }));
      writeFileSync(target, before);
      mkdirSync(cacheDir, { recursive: true });
      if (!link(target, join(cacheDir, `${key}.json`), 'file')) skip();

      const cache = createProjectCache({ configFileName, codeIdentity: 'v1' });
      const gen = vi.fn<() => MappedSpec>(() => spec);
      expect(cache.getOrGenerate(req, gen)).toEqual(spec);
      expect(gen).toHaveBeenCalledTimes(1);
      expect(readFileSync(target, 'utf8')).toBe(before);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('refuses to use a cache directory or .cache ancestor that is a link', ({ skip }) => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'inspex-cache-elsewhere-'));
    try {
      // Case 1: `node_modules/.cache/inspex` is a symlink
      const p1 = makeProject();
      mkdirSync(join(p1.dir, 'node_modules', '.cache'), { recursive: true });
      if (!link(elsewhere, p1.cacheDir, 'junction')) skip();
      const cache1 = createProjectCache({ configFileName: p1.configFileName, codeIdentity: 'v1' });
      cache1.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: 'a' }, () => spec);
      expect(readdirSync(elsewhere)).toEqual([]);

      // Case 2: `node_modules/.cache` itself is a symlink (checked before mkdirSync)
      const p2 = makeProject();
      mkdirSync(join(p2.dir, 'node_modules'), { recursive: true });
      if (!link(elsewhere, join(p2.dir, 'node_modules', '.cache'), 'junction')) skip();
      const cache2 = createProjectCache({ configFileName: p2.configFileName, codeIdentity: 'v1' });
      cache2.getOrGenerate({ format: '.openapi.jsonc', settings: 's', content: 'b' }, () => spec);
      expect(readdirSync(elsewhere)).toEqual([]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
