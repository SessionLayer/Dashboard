/**
 * A JSON parser (RFC 8259) that rejects an object with two members of the same
 * name, as I-JSON requires (RFC 7493 Section 2.3).
 *
 * `JSON.parse` silently keeps the last of two duplicate members, so two
 * readers of the same SLREC2 header record could see different recording IDs
 * (`contracts/recording/slrec-v2.md` Section 12.1, R3). Names are compared
 * after escape decoding: `"a"` and `"a"` are the same name.
 */

export class StrictJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StrictJsonError';
  }
}

/** The input nests deeper than this parser accepts: a local limit, not a format error. */
export class StrictJsonLimitError extends Error {
  constructor() {
    super('JSON nesting deeper than the parser accepts');
    this.name = 'StrictJsonLimitError';
  }
}

const MAX_DEPTH = 512;

const WS = new Set([0x20, 0x09, 0x0a, 0x0d]);
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const ESCAPES = new Map<string, string>([
  ['"', '"'],
  ['\\', '\\'],
  ['/', '/'],
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
]);

export function parseStrictJson(text: string): unknown {
  let pos = 0;

  const fail = (what: string): never => {
    throw new StrictJsonError(`${what} at offset ${String(pos)}`);
  };
  const skipWs = () => {
    while (pos < text.length && WS.has(text.charCodeAt(pos))) pos++;
  };
  const expect = (ch: string) => {
    if (text[pos] !== ch) fail(`expected '${ch}'`);
    pos++;
  };

  const parseString = (): string => {
    expect('"');
    let out = '';
    for (;;) {
      if (pos >= text.length) fail('unterminated string');
      const c = text.charCodeAt(pos);
      if (c === 0x22) {
        pos++;
        return out;
      }
      if (c < 0x20) fail('control character in string');
      if (c !== 0x5c) {
        out += text.charAt(pos);
        pos++;
        continue;
      }
      const e = text.charAt(pos + 1);
      const simple = ESCAPES.get(e);
      if (e === 'u') {
        const hex = text.slice(pos + 2, pos + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('bad \\u escape');
        out += String.fromCharCode(parseInt(hex, 16));
        pos += 6;
      } else if (simple !== undefined) {
        out += simple;
        pos += 2;
      } else {
        fail('bad escape');
      }
    }
  };

  let depth = 0;
  const parseValue = (): unknown => {
    skipWs();
    const c = text[pos];
    if ((c === '{' || c === '[') && ++depth > MAX_DEPTH) {
      throw new StrictJsonLimitError();
    }
    if (c === '{') {
      pos++;
      const obj: Record<string, unknown> = Object.create(null) as Record<
        string,
        unknown
      >;
      const seen = new Set<string>();
      skipWs();
      if (text[pos] === '}') {
        pos++;
        depth--;
        return obj;
      }
      for (;;) {
        skipWs();
        const name = parseString();
        if (seen.has(name)) fail(`duplicate member name "${name}"`);
        seen.add(name);
        skipWs();
        expect(':');
        obj[name] = parseValue();
        skipWs();
        if (text[pos] === ',') {
          pos++;
          continue;
        }
        expect('}');
        depth--;
        return obj;
      }
    }
    if (c === '[') {
      pos++;
      const arr: unknown[] = [];
      skipWs();
      if (text[pos] === ']') {
        pos++;
        depth--;
        return arr;
      }
      for (;;) {
        arr.push(parseValue());
        skipWs();
        if (text[pos] === ',') {
          pos++;
          continue;
        }
        expect(']');
        depth--;
        return arr;
      }
    }
    if (c === '"') return parseString();
    for (const [word, value] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const) {
      if (text.startsWith(word, pos)) {
        pos += word.length;
        return value;
      }
    }
    NUMBER.lastIndex = pos;
    const m = NUMBER.exec(text);
    if (m === null) return fail('unexpected token');
    pos += m[0].length;
    return Number(m[0]);
  };

  const value = parseValue();
  skipWs();
  if (pos !== text.length) fail('trailing characters');
  return value;
}
