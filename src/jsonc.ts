// JSON with comments and trailing commas (the `.jsonc` dialect editors use for tsconfig.json).

export type JsoncResult =
  | { ok: true; value: unknown }
  | { ok: false; error: { message: string; start: number; length: number } };

/** Parses JSONC text. Offsets in errors are UTF-16 indices into `text`. */
export function parseJsonc(text: string): JsoncResult {
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const body = bom ? text.slice(1) : text;
  // Most specs are plain JSON; the native parser is much faster than stripping first.
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {}
  const stripped = stripJsonc(body);
  if (stripped !== undefined) {
    try {
      return { ok: true, value: JSON.parse(stripped) };
    } catch {}
  }
  const error = findSyntaxError(body);
  return { ok: false, error: { ...error, start: error.start + bom } };
}

export type JsoncRange = { start: number; length: number };

const MAX_NESTING = 512;
const literalToken = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;

/**
 * Replaces comments and trailing commas with spaces, keeping every offset and line break,
 * or returns undefined for an unterminated string or block comment, or when there is nothing to replace
 * (parsing the same text again would only fail again).
 */
function stripJsonc(text: string): string | undefined {
  // Ranges to blank, in text order: a trailing comma is found only after the comments behind it.
  const blanks: [start: number, end: number, multiline: boolean][] = [];
  let pendingComma = -1;
  // True right after `{`, `[`, `:`, or `,` so leading (`{,}`, `[,]`) or doubled (`[1,,]`) commas are not stripped.
  let expectValue = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x22 /* " */) {
      pendingComma = -1;
      expectValue = false;
      i = skipString(text, i);
      if (i < 0) return undefined;
    } else if (c === 0x2f /* / */ && text.charCodeAt(i + 1) === 0x2f) {
      const end = lineEnd(text, i);
      blanks.push([i, end, false]);
      i = end - 1;
    } else if (c === 0x2f && text.charCodeAt(i + 1) === 0x2a /* * */) {
      const close = text.indexOf('*/', i + 2);
      if (close < 0) return undefined;
      blanks.push([i, close + 2, true]);
      i = close + 1;
    } else if (c === 0x7b /* { */ || c === 0x5b /* [ */ || c === 0x3a /* : */) {
      pendingComma = -1;
      expectValue = true;
    } else if (c === 0x2c /* , */) {
      if (!expectValue) {
        pendingComma = i;
        expectValue = true;
      } else {
        pendingComma = -1;
      }
    } else if (c === 0x7d /* } */ || c === 0x5d /* ] */) {
      if (pendingComma >= 0) blanks.push([pendingComma, pendingComma + 1, false]);
      pendingComma = -1;
      expectValue = false;
    } else if (!isWhitespace(c)) {
      pendingComma = -1;
      expectValue = false;
    }
  }
  if (!blanks.length) return undefined;
  blanks.sort((a, b) => a[0] - b[0]);
  const parts: string[] = [];
  let copied = 0;
  for (const [start, end, multiline] of blanks) {
    if (start > copied) parts.push(text.slice(copied, start));
    parts.push(multiline ? text.slice(start, end).replaceAll(/[^\r\n]/g, ' ') : ' '.repeat(end - start));
    copied = end;
  }
  if (copied < text.length) parts.push(text.slice(copied));
  return parts.join('');
}

/** Index of the closing quote of the string starting at `start`, or -1. */
function skipString(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x5c /* \ */) i++;
    else if (c === 0x22) return i;
    else if (c === 0x0a || c === 0x0d) return -1;
  }
  return -1;
}

function lineEnd(text: string, start: number): number {
  for (let i = start; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x0a || c === 0x0d) return i;
  }
  return text.length;
}

function isWhitespace(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
}

class JsoncSyntaxError extends Error {
  readonly start: number;
  readonly length: number;
  constructor(message: string, start: number, length: number) {
    super(message);
    this.start = start;
    this.length = length;
  }
}

/**
 * Walks JSONC text. With `visit`, it calls `visit(pointer, start, length)` for every value, and descends
 * only into values for which `descend(pointer)` is true. Throws JsoncSyntaxError on invalid text.
 */
class Scanner {
  pos = 0;
  depth = 0;
  readonly text: string;
  readonly descend: (pointer: string[]) => boolean;
  readonly visit: ((pointer: string[], start: number, length: number) => void) | undefined;
  constructor(
    text: string,
    descend: (pointer: string[]) => boolean,
    visit?: (pointer: string[], start: number, length: number) => void,
  ) {
    this.text = text;
    this.descend = descend;
    this.visit = visit;
  }

  fail(message: string, start = this.pos, length = 1): never {
    throw new JsoncSyntaxError(message, start, Math.max(0, Math.min(length, this.text.length - start)));
  }

  skipTrivia(): void {
    const { text } = this;
    while (this.pos < text.length) {
      const c = text.charCodeAt(this.pos);
      if (isWhitespace(c)) this.pos++;
      else if (c === 0x2f && text.charCodeAt(this.pos + 1) === 0x2f) this.pos = lineEnd(text, this.pos);
      else if (c === 0x2f && text.charCodeAt(this.pos + 1) === 0x2a) {
        const close = text.indexOf('*/', this.pos + 2);
        if (close < 0) this.fail('Unterminated block comment.', this.pos, 2);
        this.pos = close + 2;
      } else return;
    }
  }

  string(): string {
    const start = this.pos;
    const end = skipString(this.text, start);
    if (end < 0) this.fail('Unterminated string.', start);
    this.pos = end + 1;
    try {
      return JSON.parse(this.text.slice(start, end + 1)) as string;
    } catch {
      return this.fail('Invalid string.', start, end + 1 - start);
    }
  }

  /** `pointer` is undefined while skipping a value nobody asked for. */
  value(pointer: string[] | undefined): void {
    this.skipTrivia();
    const start = this.pos;
    const c = this.text.charCodeAt(start);
    const wanted = pointer !== undefined && this.descend(pointer);
    if (this.visit && !wanted && (c === 0x7b || c === 0x5b)) this.skipContainer();
    else if (c === 0x7b /* { */) this.members(pointer, wanted, 0x7d, true);
    else if (c === 0x5b /* [ */) this.members(pointer, wanted, 0x5d, false);
    else if (c === 0x22) this.string();
    else {
      literalToken.lastIndex = start;
      const literal = literalToken.exec(this.text);
      if (!literal) {
        if (start >= this.text.length) this.fail('Unexpected end of file: a value is missing.', start, 0);
        this.fail(`Unexpected character '${this.text[start]}': expected a value.`);
      }
      this.pos += literal[0].length;
    }
    if (wanted) this.visit?.(pointer, start, this.pos - start);
  }

  /**
   * Skips an object or array without checking its syntax and without recursing, so that nesting deeper
   * than MAX_NESTING in a value nobody asked for does not stop the scan before the values after it.
   */
  skipContainer(): void {
    let depth = 0;
    do {
      this.skipTrivia();
      const c = this.text.charCodeAt(this.pos);
      if (c === 0x22) {
        const end = skipString(this.text, this.pos);
        if (end < 0) this.fail('Unterminated string.');
        this.pos = end;
      } else if (c === 0x7b || c === 0x5b) depth++;
      else if (c === 0x7d || c === 0x5d) depth--;
      else if (this.pos >= this.text.length) this.fail('Unexpected end of file.', this.pos, 0);
      this.pos++;
    } while (depth > 0);
  }

  members(pointer: string[] | undefined, wanted: boolean, close: number, isObject: boolean): void {
    const open = this.pos;
    this.depth++;
    // Locating descends only along the pointers asked for, in text that has parsed: no limit applies.
    if (!this.visit && this.depth > MAX_NESTING) this.fail('JSON nesting is too deep.', open);
    this.pos++;
    let index = 0;
    try {
      for (;;) {
        this.skipTrivia();
        if (this.text.charCodeAt(this.pos) === close) {
          this.pos++;
          return;
        }
        if (this.pos >= this.text.length) {
          this.fail(`Unexpected end of file: '${String.fromCharCode(close)}' is missing.`, open);
        }
        let key = String(index++);
        if (isObject) {
          if (this.text.charCodeAt(this.pos) !== 0x22) this.fail('Expected a property name in double quotes.');
          key = this.string();
          this.skipTrivia();
          if (this.text.charCodeAt(this.pos) !== 0x3a /* : */) this.fail("Expected ':' after a property name.");
          this.pos++;
        }
        this.value(wanted && pointer ? [...pointer, key] : undefined);
        this.skipTrivia();
        const next = this.text.charCodeAt(this.pos);
        if (next === 0x2c) this.pos++;
        else if (next !== close) {
          if (this.pos >= this.text.length) {
            this.fail(`Unexpected end of file: '${String.fromCharCode(close)}' is missing.`, open);
          }
          this.fail(`Expected ',' or '${String.fromCharCode(close)}'.`);
        }
      }
    } finally {
      this.depth--;
    }
  }

  document(): void {
    this.value([]);
    this.skipTrivia();
    if (this.pos < this.text.length) this.fail('Unexpected text after the end of the document.');
  }
}

function findSyntaxError(text: string): { message: string; start: number; length: number } {
  try {
    new Scanner(text, () => false).document();
  } catch (error) {
    if (error instanceof JsoncSyntaxError) {
      return { message: error.message, start: error.start, length: error.length };
    }
    throw error;
  }
  // Valid for the scanner but not for JSON.parse: not expected, but never report nothing.
  return { message: 'Invalid JSON.', start: 0, length: 0 };
}

/**
 * Finds the ranges of the values at the given JSON pointers (as segment arrays) in one pass.
 * Returns an array aligned with `pointers`, with `undefined` where a pointer does not exist.
 */
export function locateJsonPointers(text: string, pointers: readonly (readonly string[])[]): (JsoncRange | undefined)[] {
  const wanted = new Set<string>();
  const prefixes = new Set<string>();
  const keys = pointers.map(pointer => {
    const key = pointerKey(pointer);
    wanted.add(key);
    for (let i = 0; i <= pointer.length; i++) prefixes.add(pointerKey(pointer.slice(0, i)));
    return key;
  });
  const found = new Map<string, JsoncRange>();
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const scanner = new Scanner(
    text,
    pointer => prefixes.has(pointerKey(pointer)),
    (pointer, start, length) => {
      const key = pointerKey(pointer);
      if (wanted.has(key)) found.set(key, { start, length });
    },
  );
  scanner.pos = bom;
  try {
    scanner.document();
  } catch {}
  return keys.map(key => found.get(key));
}

function pointerKey(pointer: readonly string[]): string {
  // Not a join: a separator can occur in a key, and two pointers would then share a key.
  return JSON.stringify(pointer);
}
