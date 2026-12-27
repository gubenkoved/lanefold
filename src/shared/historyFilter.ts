/** A civil time encoded as if UTC. Compare against epoch seconds + the viewer's offset.
 * This handles 23 and 25 hour days, including both occurrences of a repeated hour. */
export interface CivilRange {
  readonly from: number;
  readonly until: number; // exclusive
}

function precision(value: string): CivilRange {
  const match = /^([1-9]\d{3})(?:-(\d{1,2})(?:-(\d{1,2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?)?)?$/.exec(
    value,
  );
  if (!match) throw new Error('Use YYYY, YYYY-MM, YYYY-MM-DD or YYYY-MM-DD HH:MM[:SS].');
  const [, y, m, d, h, min, s] = match;
  const year = Number(y),
    month = Number(m ?? 1) - 1,
    day = Number(d ?? 1),
    hour = Number(h ?? 0),
    minute = Number(min ?? 0),
    second = Number(s ?? 0);
  // Date.UTC rolls February 30 into March. Check each component before using it.
  if (month < 0 || month > 11) throw new Error('Use a month from 1 to 12.');
  if (day < 1) throw new Error('Days start at 1.');
  if (day > 28) {
    const last = new Date(Date.UTC(year, month + 1, 0));
    if (day > last.getUTCDate()) {
      const label = last.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      throw new Error(label + ' has ' + last.getUTCDate() + ' days.');
    }
  }
  if (hour > 23 || minute > 59 || second > 59) throw new Error('Use a time from 00:00:00 to 23:59:59.');
  const from = Date.UTC(year, month, day, hour, minute, second) / 1000;
  const until = !m
    ? Date.UTC(year + 1, 0, 1) / 1000
    : !d
      ? Date.UTC(year, month + 1, 1) / 1000
      : from + (s ? 1 : h ? 60 : 86400);
  return { from, until };
}

/** Intersect repeated operators. The last day (or minute, month, etc.) is included. */
export function dateRangeOf(values: readonly string[]): CivilRange {
  let from = -Infinity,
    until = Infinity;
  for (const value of values) {
    const comparison = /^(>=|<=|>|<)(.*)$/.exec(value);
    if (comparison) {
      const span = precision(comparison[2]!);
      switch (comparison[1]) {
        case '>=':
          from = Math.max(from, span.from);
          break;
        case '>':
          from = Math.max(from, span.until);
          break;
        case '<=':
          until = Math.min(until, span.until);
          break;
        case '<':
          until = Math.min(until, span.from);
          break;
      }
    } else {
      const [a, b, ...rest] = value.split('..');
      if (rest.length) throw new Error('Use one date or two dates separated by ..');
      const start = precision(a!);
      from = Math.max(from, start.from);
      until = Math.min(until, b === undefined ? start.until : precision(b).until);
    }
  }
  if (until <= from) throw new Error('The date filters do not overlap. Check the start and end dates.');
  return { from, until };
}

/** Quoted values round-trip with spaces, quotes, and literal backslashes. */
export function searchTerm(key: string, value: string): string {
  return key + ':' + (/^[^\s"\\]+$/.test(value) ? value : JSON.stringify(value));
}

export function searchPeriod(basis: 'authored' | 'committed', start: string, end: string): string {
  return searchTerm(basis, start === end ? start : start + '..' + end);
}
