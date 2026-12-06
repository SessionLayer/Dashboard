import { describe, expect, it } from 'vitest';

import { markerLabel, parseAsciicast } from './asciicast';

const HEADER =
  '{"version":2,"width":100,"height":40,"timestamp":1700000000,"sessionlayer":{"recording_id":"r-1","session_id":"s-1"}}\n';

describe('parseAsciicast', () => {
  it('parses the header, output/input/resize/marker events, and duration', () => {
    const text =
      HEADER +
      '[0.1,"o","hi"]\n' +
      '[0.2,"i","x"]\n' +
      '[0.3,"r","120x50"]\n' +
      '[1.5,"m","{\\"type\\":\\"file-transfer\\",\\"operation\\":\\"write\\",\\"path\\":\\"/tmp/x\\",\\"size\\":3}"]\n';
    const cast = parseAsciicast(text);
    expect(cast.header.width).toBe(100);
    expect(cast.header.height).toBe(40);
    expect(cast.events).toHaveLength(4);
    expect(cast.markers).toEqual([
      { time: 1.5, label: 'write /tmp/x (3 bytes)' },
    ]);
    expect(cast.duration).toBe(1.5);
    expect(cast.problems).toEqual([]);
  });

  it('ignores events with an unknown code, as R7 requires', () => {
    const cast = parseAsciicast(`${HEADER}[0.1,"z","nope"]\n[0.2,"o","ok"]\n`);
    expect(cast.events).toEqual([{ time: 0.2, code: 'o', data: 'ok' }]);
    expect(cast.problems).toEqual([]);
  });

  it('accepts every JSON number form for time', () => {
    const cast = parseAsciicast(`${HEADER}[1,"o","a"]\n[1.5e0,"o","b"]\n`);
    expect(cast.events.map((e) => e.time)).toEqual([1, 1.5]);
  });

  it('names a non-conforming record and plays the ones around it (R8)', () => {
    const cast = parseAsciicast(
      `${HEADER}[0.1,"o","a"]\nnot json\n[0.3,"o","c"]\n["x","o","d"]\n`,
    );
    expect(cast.events.map((e) => e.data)).toEqual(['a', 'c']);
    expect(cast.problems).toEqual([
      'record 3: not valid JSON',
      'record 5: not a [time, code, data] event',
    ]);
  });

  it('flags a header without the recording ID or with a duplicate member', () => {
    expect(
      parseAsciicast('{"version":2,"width":80,"height":24}\n').problems,
    ).toEqual(['record 1: no sessionlayer.recording_id']);
    expect(
      parseAsciicast('{"version":2,"version":2,"width":80,"height":24}\n')
        .problems[0],
    ).toMatch(/duplicate member name/);
  });

  it('flags time that goes backwards', () => {
    const cast = parseAsciicast(`${HEADER}[2,"o","a"]\n[1,"o","b"]\n`);
    expect(cast.problems).toEqual(['record 3: time goes backwards']);
  });

  it('returns an empty cast for an empty payload', () => {
    const cast = parseAsciicast('');
    expect(cast.events).toEqual([]);
    expect(cast.duration).toBe(0);
  });
});

describe('markerLabel', () => {
  it('labels the marker types of the payload profile', () => {
    expect(
      markerLabel(
        '{"type":"port_forward.opened","direction":"local","capability":"port_forward_local","target":"db:5432"}',
      ),
    ).toBe('port_forward.opened db:5432');
    expect(markerLabel('{"type":"something-new","x":1}')).toBe('something-new');
  });

  it('falls back to the raw data for a marker that is not a JSON object', () => {
    expect(markerLabel('free text')).toBe('free text');
  });
});
