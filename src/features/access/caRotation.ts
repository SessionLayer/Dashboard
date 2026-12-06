/** Whole minutes between `since` and `now`, or undefined when unknown. */
export function trustedMinutes(
  since: string | undefined,
  now: number,
): number | undefined {
  if (since === undefined) return undefined;
  const ms = Date.parse(since);
  if (Number.isNaN(ms)) return undefined;
  return Math.max(0, Math.floor((now - ms) / 60_000));
}

/** "45 min", "3 h 5 min" or "2 d 4 h": how long a key has been trusted. */
export function formatTrustedFor(minutes: number | undefined): string {
  if (minutes === undefined) return 'unknown';
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${String(hours)} h ${String(minutes % 60)} min`;
  return `${String(Math.floor(hours / 24))} d ${String(hours % 24)} h`;
}
