import { describe, expect, it } from 'vitest';

import { parseStrictJson, StrictJsonError } from './strictJson';

describe('parseStrictJson', () => {
  it('parses what JSON.parse parses', () => {
    const text =
      '{"a":[1,-2.5e3,true,false,null],"b":{"c":"\\u00e9\\n\\"\\\\\\/"},"d":""}';
    expect(parseStrictJson(text)).toEqual(JSON.parse(text));
  });

  it('rejects a duplicate member name at any depth', () => {
    expect(() => parseStrictJson('{"a":1,"a":2}')).toThrow(StrictJsonError);
    expect(() => parseStrictJson('{"x":{"a":1,"a":2}}')).toThrow(
      /duplicate member name "a"/,
    );
    expect(() => parseStrictJson('[{"a":1},{"a":2}]')).not.toThrow();
  });

  it('compares names after decoding escapes', () => {
    expect(() => parseStrictJson('{"a":1,"\\u0061":2}')).toThrow(
      StrictJsonError,
    );
  });

  it.each([
    '{"a":1,}',
    '[1,]',
    '{"a" 1}',
    '01',
    '"\u0001"',
    '"\\x"',
    '{"a":1} x',
    '',
  ])('rejects invalid JSON %j', (text) => {
    expect(() => parseStrictJson(text)).toThrow(StrictJsonError);
  });

  it('builds objects without a prototype, so __proto__ is only a name', () => {
    const v = parseStrictJson('{"__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(v.__proto__).toEqual({ polluted: true });
  });
});
