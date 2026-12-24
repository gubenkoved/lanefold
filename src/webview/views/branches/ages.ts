/** How old the latest commit of a branch may be: the usual ages to pick from, and any that is typed. */

const DAY = 86_400;

/** A moment: so many days before now, or a time in seconds. */
type Moment = { readonly daysAgo: number } | { readonly at: number };

export interface Age {
  /** Says all there is to know of it: two ages of one label are the same. */
  readonly label: string;
  /** Not older than this (none: however old). */
  readonly from?: Moment;
  /** Older than this (none: however new, a clock ahead of this one included). */
  readonly to?: Moment;
}

const UNITS = { day: 1, week: 7, month: 365 / 12, year: 365 } as const;
type Unit = keyof typeof UNITS;

const ago = (n: number, unit: Unit): Moment => ({ daysAgo: Math.round(n * UNITS[unit]) });
const amount = (n: number, unit: Unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;

const past = (n: number, unit: Unit): Age => ({
  label: `Past ${n === 1 ? unit : amount(n, unit)}`,
  from: ago(n, unit),
});
const over = (n: number, unit: Unit): Age => ({
  label: `Over ${n === 1 ? `a ${unit}` : amount(n, unit)} ago`,
  to: ago(n, unit),
});
function between(n: number, unit: Unit, m: number, other: Unit): Age | undefined {
  const order = Math.round(n * UNITS[unit]) - Math.round(m * UNITS[other]);
  if (order === 0) return undefined;
  if (order > 0) return between(m, other, n, unit);
  return {
    label: `${unit === other ? n : amount(n, unit)} to ${amount(m, other)} ago`,
    from: ago(m, other),
    to: ago(n, unit),
  };
}

/** The ages there are to pick from: the newer ones, then the older. */
export const USUAL_AGES: readonly (readonly Age[])[] = [
  [past(1, 'week'), past(1, 'month'), past(3, 'month'), past(1, 'year')],
  [over(3, 'month'), over(6, 'month'), over(1, 'year'), over(3, 'year')],
];

/** Every age there is, in four parts: how old the branches of a list are. */
export const AGE_PARTS: readonly Age[] = [
  past(1, 'month'),
  between(1, 'month', 12, 'month')!,
  between(1, 'year', 3, 'year')!,
  over(3, 'year'),
];

/** Whether a time (in seconds) is of an age, counted from `now`; without an age, any is. */
export function isOfAge(age: Age | undefined, now: number): (date: number) => boolean {
  // Days are whole ones: 30 days ago to the second is over a month ago.
  const seconds = (moment: Moment) => ('at' in moment ? moment.at : now - moment.daysAgo * DAY + 1);
  const from = age?.from ? seconds(age.from) : -Infinity;
  const to = age?.to ? seconds(age.to) : Infinity;
  return (date) => date >= from && date < to;
}

// ---- what is typed --------------------------------------------------------------------------

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const SHORT: Readonly<Record<string, Unit>> = {
  wk: 'week',
  wks: 'week',
  mth: 'month',
  mths: 'month',
  mos: 'month',
  yr: 'year',
  yrs: 'year',
};

/** A unit by its name or how that starts ("m" is a month: nothing here is counted in minutes). */
const unitOf = (word: string): Unit | undefined =>
  (Object.keys(UNITS) as Unit[]).find((unit) => `${unit}s`.startsWith(word)) ?? SHORT[word];

/** "6 months", "2y", "a week", "month"; a number alone has no unit yet. */
function amountOf(text: string): { readonly n: number; readonly unit?: Unit } | undefined {
  const [, count, word] = /^(\d{1,3}|an?\b|one\b)?\s*([a-z]*)$/.exec(text) ?? [];
  if (count === undefined && !word) return undefined;
  const n = count && /\d/.test(count) ? Number(count) : 1;
  const unit = word ? unitOf(word) : undefined;
  return n === 0 || (word && !unit) ? undefined : { n, unit };
}

/** A stretch of the calendar: a year, a month or a day, by this computer's clock. */
interface Period {
  readonly name: string;
  readonly in: 'In' | 'On';
  readonly from: number;
  readonly to: number;
}

const at = (year: number, month: number, day = 1) => new Date(year, month, day).getTime() / 1000;

const yearPeriod = (year: number): Period => ({
  name: `${year}`,
  in: 'In',
  from: at(year, 0),
  to: at(year + 1, 0),
});

function monthPeriod(year: number, month: number): Period | undefined {
  const name = MONTHS[month];
  return name && { name: `${name} ${year}`, in: 'In', from: at(year, month), to: at(year, month + 1) };
}

function dayPeriod(year: number, month: number, day: number): Period | undefined {
  const name = MONTHS[month];
  // (There is no February 30.)
  if (!name || new Date(year, month, day).getDate() !== day) return undefined;
  return {
    name: `${name.slice(0, 3)} ${day}, ${year}`,
    in: 'On',
    from: at(year, month, day),
    to: at(year, month, day + 1),
  };
}

const monthOf = (word: string) =>
  word.length < 3 ? -1 : MONTHS.findIndex((name) => name.toLowerCase().startsWith(word));

const YEAR = '((?:19|20)\\d\\d)';
const NUMBERS = new RegExp(`^${YEAR}(?:-(\\d\\d?)(?:-(\\d\\d?))?)?$`);
const MONTH_FIRST = new RegExp(`^([a-z]{3,9})\\.?(?: (\\d\\d?))?(?:,? ${YEAR})?$`);
const DAY_FIRST = new RegExp(`^(\\d\\d?) ([a-z]{3,9})\\.?(?:,? ${YEAR})?$`);

/** "2024", "2025-03", "2025-03-14", "Mar 2025", "14 March": without a year, the last there was. */
function periodOf(text: string, now: number): Period | undefined {
  const numbers = NUMBERS.exec(text);
  if (numbers) {
    const [year, month, day] = numbers.slice(1).map(Number) as [number, number, number];
    if (!numbers[2]) return yearPeriod(year);
    return numbers[3] ? dayPeriod(year, month - 1, day) : monthPeriod(year, month - 1);
  }
  const monthFirst = MONTH_FIRST.exec(text);
  const [, day, word = '', year] = monthFirst
    ? [undefined, monthFirst[2], monthFirst[1], monthFirst[3]]
    : (DAY_FIRST.exec(text) ?? []);
  const month = monthOf(word);
  if (month < 0) return undefined;
  const of = (y: number) => (day === undefined ? monthPeriod(y, month) : dayPeriod(y, month, Number(day)));
  if (year !== undefined) return of(Number(year));
  const thisYear = new Date(now * 1000).getFullYear();
  const period = of(thisYear);
  return period && period.from > now ? of(thisYear - 1) : period;
}

const since = (period: Period): Age => ({ label: `Since ${period.name}`, from: { at: period.from } });
const after = (period: Period): Age => ({ label: `After ${period.name}`, from: { at: period.to } });
const before = (period: Period): Age => ({ label: `Before ${period.name}`, to: { at: period.from } });
const within = (period: Period): Age => ({
  label: `${period.in} ${period.name}`,
  from: { at: period.from },
  to: { at: period.to },
});

/** What can be between two ends; "2025-03" has a hyphen of its own, so that comes last. */
const GAPS = [/\s*(?:\bto\b|\band\b|\.\.+|–|\s-\s)\s*/, /-/];

/** The units a number alone is said with, the likeliest first. */
const unitsFor = (n: number): readonly Unit[] =>
  n > 12 ? ['day', 'week', 'month'] : ['month', 'week', 'year'];

function rangesOf(text: string, now: number): readonly Age[] {
  for (const gap of GAPS) {
    const [first, last, ...rest] = text.split(gap);
    if (!first || !last || rest.length > 0) continue;
    const [a, b] = [amountOf(first), amountOf(last)];
    if (a && b) {
      const unit = b.unit ?? a.unit;
      return (unit ? [unit] : unitsFor(b.n))
        .map((one) => between(a.n, a.unit ?? one, b.n, one))
        .filter((age) => age !== undefined);
    }
    // "Mar to Jun 2025": both of that year.
    const year = /\d{4}$/.exec(last)?.[0];
    const x = (year && periodOf(`${first} ${year}`, now)) || periodOf(first, now);
    const y = periodOf(last, now);
    if (!x || !y) continue;
    const [early, late] = x.from <= y.from ? [x, y] : [y, x];
    return [{ label: `${early.name} to ${late.name}`, from: { at: early.from }, to: { at: late.to } }];
  }
  return [];
}

const NEWER = /^(?:(?:in the )?(?:past|last)|within|less than|under|since|<) (.+)$/;
const NEWER_THAN = /^(?:after|newer than) (.+)$/;
const OLDER = /^(?:over|more than|older than|before|>) (.+)$/;

/** What was typed can mean these ages, the likeliest first; none: it says no age. */
export function agesOf(typed: string, now: number): readonly Age[] {
  const text = typed
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^([<>]) ?/, '$1 ')
    .replace(/ ago$/, '')
    .replace(/^(?:in|on|from|between) (?!the )/, '');
  const newer = NEWER.exec(text)?.[1];
  const newerThan = NEWER_THAN.exec(text)?.[1];
  const older = OLDER.exec(text)?.[1];
  const rest = newer ?? newerThan ?? older ?? text;

  const period = periodOf(rest, now);
  if (period) {
    if (newer !== undefined) return [since(period)];
    if (newerThan !== undefined) return [after(period)];
    if (older !== undefined) return [before(period)];
    return [within(period), since(period), before(period)];
  }
  const ranges = rest === text ? rangesOf(text, now) : [];
  if (ranges.length > 0) return ranges;
  const found = amountOf(rest);
  if (!found) return [];
  const { n, unit } = found;
  return (unit ? [unit] : unitsFor(n)).flatMap((one) => [
    ...(older === undefined ? [past(n, one)] : []),
    ...(newer === undefined && newerThan === undefined ? [over(n, one)] : []),
  ]);
}
