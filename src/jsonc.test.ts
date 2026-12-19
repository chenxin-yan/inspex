import { describe, expect, it, vi } from 'vite-plus/test';

import { locateJsonPointers, parseJsonc } from './jsonc.ts';

describe('parseJsonc', () => {
  it('parses plain JSON', () => {
    expect(parseJsonc('{ "a": [1, "x"] }')).toEqual({ ok: true, value: { a: [1, 'x'] } });
  });

  it('allows comments and trailing commas, but not inside strings', () => {
    const text = `// head
{
	/* block
	   comment */ "a": "// not a comment, /* nor this */",
	"b": [1, 2, /* x */ ], // tail
	"c": { "d": "\\" , }", },
}`;
    expect(parseJsonc(text)).toEqual({
      ok: true,
      value: { a: '// not a comment, /* nor this */', b: [1, 2], c: { d: '" , }' } },
    });
  });

  it('skips a byte order mark and preserves error offsets past it', () => {
    expect(parseJsonc('\uFEFF{ "a": 1, }')).toEqual({ ok: true, value: { a: 1 } });
    const bad = '\uFEFF{\n\t"a": 1\n\t"b": 2\n}';
    expect(parseJsonc(bad)).toEqual({
      ok: false,
      error: { message: "Expected ',' or '}'.", start: bad.indexOf('"b"'), length: 1 },
    });
  });

  it('reports a syntax error with its offset', () => {
    const text = '{\n\t"a": 1\n\t"b": 2\n}';
    expect(parseJsonc(text)).toEqual({
      ok: false,
      error: { message: "Expected ',' or '}'.", start: text.indexOf('"b"'), length: 1 },
    });
  });

  it('rejects leading and doubled commas instead of stripping them', () => {
    for (const bad of ['{,}', '[,]', '{ /* c */ , }', '[1,,]', '{ "a": , }']) {
      expect(parseJsonc(bad).ok).toBe(false);
    }
  });

  it('handles deeply nested malformed JSONC without overflowing the stack', () => {
    const result = parseJsonc('['.repeat(6000));
    expect(result).toEqual({
      ok: false,
      error: { message: 'JSON nesting is too deep.', start: 512, length: 1 },
    });
  });

  it('does not parse text again that had nothing to strip', () => {
    const parse = vi.spyOn(JSON, 'parse');
    // Whole-document parses: the scanner that finds the error also parses each string it passes.
    const documentParses = (text: string): number => {
      parse.mockClear();
      expect(parseJsonc(text).ok).toBe(false);
      return parse.mock.calls.filter(([parsed]) => parsed.length === text.length).length;
    };
    try {
      expect(documentParses('{ "a": {,} }')).toBe(1);
      expect(documentParses('{ "a": 1, // c\n "b": }')).toBe(2);
    } finally {
      parse.mockRestore();
    }
  });

  it('parses numbers longer than 400 characters', () => {
    const longNumber = `0.${'0'.repeat(450)}1`;
    const text = `{ "n": ${longNumber}, "a": "ok", }`;
    expect(parseJsonc(text)).toEqual({ ok: true, value: { n: 0, a: 'ok' } });
  });

  it.each([
    ['/* open', 'Unterminated block comment.'],
    ['{ "a": "open', 'Unterminated string.'],
    ['{ "a": "\\q" }', 'Invalid string.'],
    ['{ "a": 1', "Unexpected end of file: '}' is missing."],
    ['{ a: 1 }', 'Expected a property name in double quotes.'],
    ['{ "a": tru }', "Unexpected character 't': expected a value."],
    ['{ "a": 1 } x', 'Unexpected text after the end of the document.'],
    ['', 'Unexpected end of file: a value is missing.'],
  ])('reports %j', (text, message) => {
    const result = parseJsonc(text);
    expect(result.ok ? undefined : result.error.message).toBe(message);
  });
});

describe('locateJsonPointers', () => {
  it('finds values by pointer in one pass, skipping comments and trailing commas', () => {
    const aObj = '{ "b/c": [10, { "d": "x", },], }';
    const text = `{ /* "a": 0 */ "a": ${aObj}, }`;
    const found = locateJsonPointers(text, [['a', 'b/c', '1', 'd'], ['a'], ['missing'], []]);
    expect(found).toEqual([
      { start: text.indexOf('"x"'), length: 3 },
      { start: text.indexOf(aObj), length: aObj.length },
      undefined,
      { start: 0, length: text.length },
    ]);
  });

  it('locates pointers accurately after BOM and >400-char numbers', () => {
    const longNumber = `0.${'0'.repeat(450)}1`;
    const text = `\uFEFF{ "n": ${longNumber}, "target": "hit" }`;
    const [range] = locateJsonPointers(text, [['target']]);
    expect(range).toEqual({ start: text.indexOf('"hit"'), length: 5 });
  });

  it('locates values in and after a value nested deeper than the syntax scan allows', () => {
    const text = `{ "x-example": ${'['.repeat(600)}"]"${']'.repeat(600)}, "target": "hit" }`;
    const deep = ['x-example', ...Array.from({ length: 600 }, () => '0')];
    expect(locateJsonPointers(text, [['target']])).toEqual([{ start: text.indexOf('"hit"'), length: 5 }]);
    expect(locateJsonPointers(text, [deep, ['target']])).toEqual([
      { start: text.indexOf('"]"'), length: 3 },
      { start: text.indexOf('"hit"'), length: 5 },
    ]);
  });

  it('tells a key containing the separator from a longer pointer', () => {
    const text = '{ "a": { "b": 1 }, "a\\u0000b": 2 }';
    expect(locateJsonPointers(text, [['a', 'b'], ['a\0b']])).toEqual([
      { start: text.indexOf('1'), length: 1 },
      { start: text.indexOf('2'), length: 1 },
    ]);
  });
});
