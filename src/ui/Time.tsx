import { useState } from 'react';

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000_000],
  ['month', 2_592_000_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
  ['second', 1000],
];

// Built once, when the module loads: constructing an Intl formatter costs
// tens of milliseconds the first time and tens of microseconds after that,
// and a table used to construct one per timestamp on every render.
const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function relative(from: number, now: number): string {
  const diff = from - now;
  const abs = Math.abs(diff);
  for (const [unit, ms] of UNITS) {
    if (abs >= ms || unit === 'second') {
      return formatter.format(Math.round(diff / ms), unit);
    }
  }
  return 'just now';
}

export function Time({ value }: { value: string | undefined | null }) {
  // Snapshot the clock once per mount: reading Date.now() during render is
  // impure. This is a point-in-time relative label, not a ticking one.
  const [now] = useState(() => Date.now());
  if (value === undefined || value === null || value === '') {
    return <span className="muted">—</span>;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return <span className="muted">—</span>;
  }
  return (
    <time dateTime={value} title={new Date(ms).toISOString()}>
      {relative(ms, now)}
    </time>
  );
}
