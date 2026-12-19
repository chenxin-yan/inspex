// Generated declarations, cached across compiler runs in `<tsconfig dir>/node_modules/.cache/inspex`.
//
// Entries are keyed by a hash of the file's content, not its size and modification time: the editor sends
// unsaved content, and a same-size edit within the file system's time resolution would otherwise be served
// stale. Hashing is cheap next to parsing. The key also covers the generator's own code, format and options.
// An entry is used only if it parses, carries its own key and its payload matches its checksum, so a stale,
// foreign or damaged entry is regenerated. The checksum does not protect against someone who can write to
// the cache: they can rewrite it too.
//
// Symbolic links are not followed: if `node_modules`, `.cache`, the cache directory or an entry is a link
// when the cache looks, the cache is not used. The look and the read or write after it are separate calls
// (Node has no `openat`), so this covers a link left in place, not one swapped in between them.

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { isProblemCode, type MappedSpec, type SpecProblem } from '../problems.ts';
import { isRecord } from './options.ts';

const defaultMaxEntries = 200;
const defaultMaxBytes = 128 * 1024 * 1024;

interface CacheLimits {
  maxEntries: number;
  maxBytes: number;
}

export interface ProjectCache {
  readonly directory: string | undefined;
  getOrGenerate(params: { format: string; settings: string; content: string }, generate: () => MappedSpec): MappedSpec;
}

export function createProjectCache(params: {
  configFileName: string;
  codeIdentity: string;
  maxEntries?: number;
  maxBytes?: number;
}): ProjectCache {
  const directory = params.configFileName
    ? join(dirname(params.configFileName), 'node_modules', '.cache', 'inspex')
    : undefined;
  const limits: CacheLimits = {
    maxEntries: params.maxEntries ?? defaultMaxEntries,
    maxBytes: params.maxBytes ?? defaultMaxBytes,
  };
  return {
    directory,
    getOrGenerate({ format, settings, content }, generate) {
      if (!directory) return generate();
      const key = computeKey(params.codeIdentity, format, settings, content);
      const cached = readCache(directory, key);
      if (cached) return cached;
      const mapped = generate();
      // Failed parses (e.g. half-typed JSONC in an editor) are cheap to fail and shouldn't bloat the cache.
      if (mapped.text !== undefined) writeCache(directory, key, mapped, limits);
      return mapped;
    },
  };
}

function computeKey(codeIdentity: string, format: string, settings: string, content: string): string {
  return createHash('sha256').update(`${codeIdentity}\0${format}\0${settings}\0`).update(content).digest('hex');
}

// What a writer leaves in the directory: `<key>.json`, written as `<key>.json.<random>.tmp` and renamed.
// Nothing else there is the cache's to count or remove.
const entryName = /^[0-9a-f]{64}\.json$/;
const temporaryName = /^[0-9a-f]{64}\.json\.[0-9a-f]{16}\.tmp$/;
/** Past this age a temporary file belongs to a writer that died; a live one renames it within moments. */
const abandonedTemporaryMs = 60 * 60 * 1000;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Whether `path` is a symbolic link (or a junction); false when it does not exist. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Whether any cache-owned directory segment (`node_modules`, `.cache`, `inspex`) is a symbolic link. */
function hasLinkInCachePath(directory: string): boolean {
  const dotCache = dirname(directory);
  const nodeModules = dirname(dotCache);
  return isLink(nodeModules) || isLink(dotCache) || isLink(directory);
}

// An entry is a header line, `{"key":…,"checksum":…}`, then the payload `{"text":…,"problems":[…]}`. The
// checksum is over the payload exactly as stored, so checking it walks no parsed (possibly damaged) value.

/**
 * The cache can never fail or change a transform: anything that goes wrong while reading, checking or
 * parsing an entry is a miss, and the next write replaces the entry.
 */
function readCache(directory: string, key: string): MappedSpec | undefined {
  try {
    return readEntry(directory, key);
  } catch {
    return undefined;
  }
}

function readNoFollow(file: string): string {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(file, flags);
  try {
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function parseProblem(value: unknown): SpecProblem | undefined {
  if (!isRecord(value)) return undefined;
  const { start, length, message, code } = value;
  if (
    typeof start !== 'number' ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    typeof message !== 'string' ||
    !isProblemCode(code)
  ) {
    return undefined;
  }
  return { start, length, message, code };
}

function readEntry(directory: string, key: string): MappedSpec | undefined {
  const file = join(directory, `${key}.json`);
  // A regular file only: a link is not followed, and opening a FIFO would block the mapper.
  if (hasLinkInCachePath(directory) || !lstatSync(file).isFile()) return undefined;
  const stored = readNoFollow(file);
  const newline = stored.indexOf('\n');
  if (newline < 0) return undefined;
  const header: unknown = JSON.parse(stored.slice(0, newline));
  const payload = stored.slice(newline + 1);
  if (
    !isRecord(header) ||
    header.key !== key ||
    typeof header.checksum !== 'string' ||
    header.checksum !== sha256(payload)
  ) {
    return undefined;
  }
  const entry: unknown = JSON.parse(payload);
  if (!isRecord(entry) || !(typeof entry.text === 'string' || entry.text === null) || !Array.isArray(entry.problems)) {
    return undefined;
  }
  const problems: SpecProblem[] = [];
  for (const raw of entry.problems) {
    const problem = parseProblem(raw);
    if (!problem) return undefined;
    problems.push(problem);
  }
  return { text: entry.text ?? undefined, problems };
}

/** The cache can never fail a transform: anything that goes wrong while writing or cleaning up is ignored. */
function writeCache(directory: string, key: string, spec: MappedSpec, limits: CacheLimits): void {
  try {
    writeEntry(directory, key, spec, limits);
  } catch {}
}

function writeEntry(directory: string, key: string, spec: MappedSpec, limits: CacheLimits): void {
  if (hasLinkInCachePath(directory)) return;
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${key}.json`);
  if (hasLinkInCachePath(directory)) return;
  // As for reading: an entry that is anything but a regular file (a link, a FIFO) is left as it is.
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() === false) return;
  const payload = JSON.stringify({ text: spec.text ?? null, problems: spec.problems });
  const stored = `${JSON.stringify({ key, checksum: sha256(payload) })}\n${payload}`;
  // Pruning to fit an entry larger than the whole budget would evict every other entry, then this one.
  if (Buffer.byteLength(stored) > limits.maxBytes) return;
  // Written aside and renamed, so a concurrent compiler never reads half an entry. The temporary name is
  // unpredictable and created exclusively, so nothing planted under it is followed or overwritten.
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, stored, { flag: 'wx' });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  pruneEntries(directory, limits);
}

function pruneEntries(directory: string, limits: CacheLimits): void {
  const files: { path: string; size: number; mtimeMs: number }[] = [];
  let totalBytes = 0;
  const abandonedBefore = Date.now() - abandonedTemporaryMs;
  for (const name of readdirSync(directory)) {
    const temporary = temporaryName.test(name);
    if (!temporary && !entryName.test(name)) continue;
    const path = join(directory, name);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) continue;
      if (temporary) {
        // Never renamed, so never an entry: it would stay, uncounted, for good.
        if (stat.mtimeMs < abandonedBefore) rmSync(path, { force: true });
        continue;
      }
      files.push({ path, size: stat.size, mtimeMs: stat.mtimeMs });
      totalBytes += stat.size;
    } catch {}
  }
  if (files.length <= limits.maxEntries && totalBytes <= limits.maxBytes) return;
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let remaining = files.length;
  for (const file of files) {
    if (remaining <= limits.maxEntries && totalBytes <= limits.maxBytes) break;
    try {
      rmSync(file.path, { force: true });
      remaining--;
      totalBytes -= file.size;
    } catch {}
  }
}
