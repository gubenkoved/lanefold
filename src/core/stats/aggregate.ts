import { authorNames, type AuthorFilter } from '../../shared/models';
import { ACTIVITY_UNITS, personKey } from '../../shared/stats';
import type {
  ActivityBucket,
  ActivityInterval,
  ActivityUnit,
  AuthorProfile,
  Contributor,
  ContributorSort,
  DateBasis,
  Hotspot,
  HotspotGroup,
  StatsRange,
  StatsResult,
} from '../../shared/stats';
import {
  activityUnit,
  civilFromDays,
  daysFromCivil,
  finestActivityUnit,
  isoDate,
  periodDays,
  periodOf,
  weekdayOf,
} from './calendar';
import type { CommitStore, LineStore } from './store';

/** What turns a time (seconds) into a calendar day (days since 1970-01-01): the viewer's zone. */
export interface DayCalendar {
  dayOf(seconds: number): number;
}

/** A scope's commits, ready to be counted in one calendar (kept until either changes). */
export interface PreparedScope {
  readonly basis: DateBasis;
  /** Commit numbers, newest first (git's order). */
  readonly ids: Int32Array;
  /** Each one's calendar day, by position. */
  readonly days: Int32Array;
  /** Positions by day, the oldest first. */
  readonly byDay: Int32Array;
  /**
   * The positions before this one hold the newest commits whose changed lines are counted
   * (the merges among them aside: they have no lines of their own).
   */
  readonly linesEnd: number;
  /** The commits that are not merges: what counting every commit's lines covers. */
  readonly nonMerges: number;
}

/**
 * Orders a scope's commits by day (a counting sort: days are few) and marks its line window: the
 * newest `lineLimit` commits that are not merges (Infinity: all of them).
 */
export function prepareScope(
  commits: CommitStore,
  ids: Int32Array,
  calendar: DayCalendar,
  lineLimit: number,
  basis: DateBasis = 'authored',
): PreparedScope {
  const times = basis === 'authored' ? commits.time : commits.commitTime;
  const n = ids.length;
  const days = new Int32Array(n);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const day = calendar.dayOf(times[ids[i]!]!);
    days[i] = day;
    if (day < min) min = day;
    if (day > max) max = day;
  }
  const byDay = new Int32Array(n);
  if (n > 0 && max - min < 4_000_000) {
    const starts = new Int32Array(max - min + 2);
    for (let i = 0; i < n; i++) starts[days[i]! - min + 1]! += 1;
    for (let d = 1; d < starts.length; d++) starts[d]! += starts[d - 1]!;
    for (let i = 0; i < n; i++) byDay[starts[days[i]! - min]!++] = i;
  } else {
    for (let i = 0; i < n; i++) byDay[i] = i;
    byDay.sort((a, b) => days[a]! - days[b]!);
  }
  let linesEnd = lineLimit > 0 ? n : 0;
  let nonMerges = 0;
  for (let i = 0; i < n; i++) {
    if (commits.isMerge(ids[i]!)) continue;
    // The window ends with the `lineLimit`th commit that is not a merge.
    if (++nonMerges === lineLimit) linesEnd = i + 1;
  }
  return { basis, ids, days, byDay, linesEnd, nonMerges };
}

export function firstPosition({ days, byDay }: PreparedScope, startDay: number): number {
  let from = 0;
  for (let high = byDay.length; from < high;) {
    const middle = (from + high) >> 1;
    if (days[byDay[middle]!]! < startDay) from = middle + 1;
    else high = middle;
  }
  return from;
}

/** First included day. Rolling periods include today and all time starts at -Infinity. */
export function rangeStartDay(range: StatsRange, today: number): number {
  if (range === 'all') return -Infinity;
  if (typeof range === 'object' && range.kind === 'dates') return Date.parse(range.start) / 86_400_000;
  if (range === '30d') return today - 29;
  let months: number;
  if (typeof range === 'object') {
    if (range.unit === 'days') return today - range.count + 1;
    if (range.unit === 'weeks') return today - range.count * 7 + 1;
    months = range.count * (range.unit === 'years' ? 12 : 1);
  } else months = range === '2y' ? 24 : range === '12m' ? 12 : 3;
  const { year, month, day } = civilFromDays(today);
  // The same day the requested number of months ago (the end of a shorter month), not included.
  const monthStart = daysFromCivil(year, month - months, 1);
  const { year: y, month: m } = civilFromDays(monthStart);
  return Math.min(monthStart + day - 1, daysFromCivil(y, m + 1, 1) - 1) + 1;
}

export interface AggregateInput {
  readonly commits: CommitStore;
  readonly lines: LineStore;
  readonly scope: PreparedScope;
  readonly calendar: DayCalendar;
  /** The newest commits (merges aside) whose lines are counted at most, unless `allLines`. */
  readonly lineLimit: number;
  /** Every commit's lines are counted: the scope was prepared without a limit. */
  readonly allLines?: boolean;
}

export interface AggregateQuery {
  readonly range: StatsRange;
  readonly interval?: ActivityInterval;
  /** Contributor names, or `<email>` (see `Contributor.author`). */
  readonly author?: AuthorFilter;
  readonly sort: ContributorSort;
  readonly hotspots: HotspotGroup;
  /** How many contributors and hotspots to list. */
  readonly contributors: number;
  readonly files: number;
  readonly fileOffset?: number;
  /** Now, in seconds since the epoch. */
  readonly now: number;
}

/**
 * Everything about a range's commits but their lines: one pass over all of them, the slow part
 * on a large history. It depends on the scope, calendar, range, interval, author and day, so it can
 * be kept while lines are being counted, or another order or more rows are asked for.
 */
export interface CommitTotals {
  readonly startDay: number;
  readonly endDay: number;
  readonly historyStart: number;
  /** Selected person IDs, or undefined for all contributors. */
  readonly authors: ReadonlySet<number> | undefined;
  readonly unit: ActivityUnit;
  readonly finest: ActivityUnit;
  /** The first period of the chart, and how many there are. */
  readonly base: number;
  readonly periods: number;
  readonly periodCommits: Int32Array;
  readonly periodMerges: Int32Array;
  /** Commits per weekday (Monday first) and hour, in each commit's own time zone. */
  readonly punch: Int32Array;
  /** Commits in the range, by everyone. */
  readonly rangeCommits: number;
  /** Commits shown (in the range, by the author filtered to). */
  readonly commits: number;
  readonly merges: number;
  readonly contributors: number;
  readonly activeDays: number;
  readonly first: number;
  readonly last: number;
  /** Per person, in the range (whatever the author filter). */
  readonly personCommits: Int32Array;
  /** Their commits that are not merges (the ones with lines to count). */
  readonly personCountable: Int32Array;
  readonly personFirst: Float64Array;
  readonly personLast: Float64Array;
  /** The identity of their latest commit. */
  readonly personLatest: Int32Array;
  readonly personDays: Int32Array;
}

/** Counts the commits of a range (see {@link CommitTotals}). */
export function countCommits(
  input: Pick<AggregateInput, 'commits' | 'scope' | 'calendar'>,
  range: StatsRange,
  filter: AuthorFilter | undefined,
  now: number,
  interval: ActivityInterval = 'auto',
): CommitTotals {
  const { commits, scope, calendar } = input;
  const { ids, days, byDay } = scope;
  const n = ids.length;
  const today = calendar.dayOf(now);
  const historyStart = n > 0 ? days[byDay[0]!]! : today;
  const lastDay = n > 0 ? days[byDay[n - 1]!]! : today;
  const startDay = range === 'all' ? historyStart : rangeStartDay(range, today);
  const endDay =
    range === 'all'
      ? lastDay
      : typeof range === 'object' && range.kind === 'dates'
        ? Date.parse(range.end) / 86_400_000
        : today;
  const authors =
    filter === undefined
      ? undefined
      : new Set(authorNames(filter).map((name) => commits.personId(personKey(name))));

  // The first commit in the range (by day).
  const from = firstPosition(scope, startDay);

  const finest = finestActivityUnit(startDay, endDay);
  const unit =
    interval === 'auto'
      ? activityUnit(startDay, endDay)
      : ACTIVITY_UNITS.indexOf(interval) < ACTIVITY_UNITS.indexOf(finest)
        ? finest
        : interval;
  const base = periodOf(unit, startDay);
  const periods = periodOf(unit, endDay) - base + 1;
  const periodCommits = new Int32Array(periods);
  const periodMerges = new Int32Array(periods);
  const times = scope.basis === 'authored' ? commits.time : commits.commitTime;
  const offsets = scope.basis === 'authored' ? commits.offset : commits.commitOffset;

  const people = commits.people.length;
  const personCommits = new Int32Array(people);
  const personCountable = new Int32Array(people);
  const personFirst = new Float64Array(people).fill(Infinity);
  const personLast = new Float64Array(people).fill(-Infinity);
  const personLatest = new Int32Array(people).fill(-1);
  const personDays = new Int32Array(people);
  const personLastDay = new Float64Array(people).fill(NaN);
  const shown = new Uint8Array(people);
  const punch = new Int32Array(7 * 24);

  let rangeCommits = 0;
  let shownCommits = 0;
  let merges = 0;
  let contributors = 0;
  let activeDays = 0;
  let previousDay = NaN;
  let first = Infinity;
  let last = -Infinity;
  let periodDay = NaN;
  let period = 0;
  for (let k = from; k < n; k++) {
    const position = byDay[k]!;
    const id = ids[position]!;
    const day = days[position]!;
    if (day > endDay) break;
    const person = commits.personOf(id);
    const time = times[id]!;
    rangeCommits++;
    const merge = commits.isMerge(id);
    if (person >= 0) {
      personCommits[person]! += 1;
      if (!merge) personCountable[person]! += 1;
      if (time < personFirst[person]!) personFirst[person] = time;
      if (time >= personLast[person]!) {
        personLast[person] = time;
        personLatest[person] = commits.identity[id]!;
      }
      if (personLastDay[person] !== day) {
        personLastDay[person] = day;
        personDays[person]! += 1;
      }
    }
    if (authors && !authors.has(person)) continue;

    shownCommits++;
    if (merge) merges++;
    if (person >= 0 && !shown[person]) {
      shown[person] = 1;
      contributors++;
    }
    if (day !== previousDay) {
      activeDays++;
      previousDay = day;
    }
    if (time < first) first = time;
    if (time > last) last = time;
    // Commits come by day: the period changes rarely.
    if (day !== periodDay) {
      periodDay = day;
      period = Math.min(periods - 1, Math.max(0, periodOf(unit, day) - base));
    }
    periodCommits[period]! += 1;
    if (merge) periodMerges[period]! += 1;
    // The punch card reads each commit's clock where it was made.
    const local = time + offsets[id]! * 60;
    const localDay = Math.floor(local / 86_400);
    const hour = Math.min(23, Math.floor((local - localDay * 86_400) / 3600));
    punch[weekdayOf(localDay) * 24 + hour]! += 1;
  }

  return {
    startDay,
    endDay,
    historyStart,
    authors,
    unit,
    finest,
    base,
    periods,
    periodCommits,
    periodMerges,
    punch,
    rangeCommits,
    commits: shownCommits,
    merges,
    contributors,
    activeDays,
    first,
    last,
    personCommits,
    personCountable,
    personFirst,
    personLast,
    personLatest,
    personDays,
  };
}

export type Aggregate = Omit<StatsResult, 'head'>;

/** A growable list of number pairs. */
class Pairs {
  data = new Int32Array(1024);
  length = 0;
  push(a: number, b: number): void {
    if (this.length + 2 > this.data.length) {
      const grown = new Int32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
  }
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  values.sort((a, b) => a - b);
  const middle = values.length >> 1;
  return values.length % 2 === 1 ? values[middle]! : Math.round((values[middle - 1]! + values[middle]!) / 2);
}

/**
 * Feed every counted commit in history order, including ones outside the selection:
 * a later rename by a different author still determines a file's name. Reuse the
 * scratch array and apply simultaneous renames only after resolving the whole commit.
 */
export class CanonicalNames {
  private readonly alias: Int32Array;
  private readonly names: number[] = [];
  constructor(count: number) {
    this.alias = new Int32Array(count).fill(-1);
  }
  resolve(entries: Int32Array): readonly number[] {
    const { alias, names } = this;
    names.length = 0;
    for (let e = 0; e < entries.length; e += 4) {
      const path = entries[e]!;
      names.push(alias[path]! >= 0 ? alias[path]! : path);
    }
    for (let e = 0, i = 0; e < entries.length; e += 4, i++) {
      const old = entries[e + 1]!;
      if (old >= 0) alias[old] = names[i]!;
    }
    return names;
  }
}

/** The top-level folder of a path ('' for a file at the top level). */
export function folderOf(path: string): string {
  const slash = path.indexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/**
 * The Statistics view's numbers for a scope: the summary, activity, punch card and hotspots of
 * the commits in the range (and of the author, with a filter), and every author's share of the
 * range. Lines come from the commits in the line window whose numstat is known; renamed files
 * are counted under their newest name. `totals` may be kept from an earlier call with the same
 * scope, calendar, range, author and day (see {@link countCommits}).
 */
export function aggregateStats(
  input: AggregateInput,
  query: AggregateQuery,
  totals: CommitTotals = countCommits(input, query.range, query.author, query.now, query.interval),
): Aggregate {
  const { commits, lines, scope } = input;
  const { ids, days, linesEnd } = scope;
  const { startDay, endDay, authors, unit, base, periods } = totals;
  const n = ids.length;
  const people = commits.people.length;
  const personAdded = new Float64Array(people);
  const personRemoved = new Float64Array(people);
  const personCounted = new Int32Array(people);
  const personCounting = new Int32Array(people);
  const periodCounted = new Int32Array(periods);
  const periodAdded = new Float64Array(periods);
  const periodRemoved = new Float64Array(periods);
  const sizes: number[] = [];
  let counted = 0;
  let added = 0;
  let removed = 0;
  const nonMerges = totals.commits - totals.merges;

  // ---- lines and files: the line window, newest first, so renames can be followed back -------
  const paths = lines.paths;
  const names = new CanonicalNames(paths.length);
  const stamp = new Int32Array(paths.length).fill(-1);
  const fileCommits = new Int32Array(paths.length);
  const fileAdded = new Float64Array(paths.length);
  const fileRemoved = new Float64Array(paths.length);
  const folders = query.hotspots === 'folders';
  const folderIds = new Map<string, number>();
  const folderNames: string[] = [];
  const folderOfPath = new Int32Array(folders ? paths.length : 0).fill(-1);
  const folderStamp: number[] = [];
  const folderCommits: number[] = [];
  const folderAdded: number[] = [];
  const folderRemoved: number[] = [];
  const touched = new Pairs();

  let files = 0;
  let missing = 0;
  let nonMergePosition = 0;
  const windows: string[] = [];
  let run = 0;
  const closeRun = () => {
    if (run) windows.push(run + '..' + nonMergePosition);
    run = 0;
  };
  for (let position = 0; position < linesEnd; position++) {
    const id = ids[position]!;
    if (commits.isMerge(id)) continue;
    const person = commits.personOf(id);
    const day = days[position]!;
    const inRange = day >= startDay && day <= endDay;
    const commitLines = lines.get(id);
    if (!commitLines) {
      closeRun();
      nonMergePosition++;
      missing++;
      if (inRange && person >= 0) personCounting[person]! += 1;
      continue;
    }
    nonMergePosition++;
    if (!run) run = nonMergePosition;
    if (inRange && person >= 0) {
      personAdded[person]! += commitLines.added;
      personRemoved[person]! += commitLines.removed;
      personCounted[person]! += 1;
    }
    const included = inRange && (!authors || authors.has(person));
    if (included) {
      counted++;
      added += commitLines.added;
      removed += commitLines.removed;
      const period = Math.min(periods - 1, Math.max(0, periodOf(unit, day) - base));
      periodCounted[period]! += 1;
      periodAdded[period]! += commitLines.added;
      periodRemoved[period]! += commitLines.removed;
      sizes.push(commitLines.added + commitLines.removed);
    }
    const entries = commitLines.files;
    const canonical = names.resolve(entries);
    if (!included) continue;
    for (let e = 0; e < entries.length; e += 4) {
      const name = canonical[e / 4]!;
      const fileAdds = Math.max(0, entries[e + 2]!);
      const fileRemoves = Math.max(0, entries[e + 3]!);
      if (stamp[name] !== position) {
        stamp[name] = position;
        if (fileCommits[name] === 0) files++;
        fileCommits[name]! += 1;
        if (!folders) touched.push(name, person);
      }
      fileAdded[name]! += fileAdds;
      fileRemoved[name]! += fileRemoves;
      if (folders) {
        let folder = folderOfPath[name]!;
        if (folder < 0) {
          const folderName = folderOf(paths[name]!);
          folder = folderIds.get(folderName) ?? -1;
          if (folder < 0) {
            folder = folderNames.length;
            folderIds.set(folderName, folder);
            folderNames.push(folderName);
            folderStamp.push(-1);
            folderCommits.push(0);
            folderAdded.push(0);
            folderRemoved.push(0);
          }
          folderOfPath[name] = folder;
        }
        if (folderStamp[folder] !== position) {
          folderStamp[folder] = position;
          folderCommits[folder]! += 1;
          touched.push(folder, person);
        }
        folderAdded[folder]! += fileAdds;
        folderRemoved[folder]! += fileRemoves;
      }
    }
  }

  closeRun();
  // ---- hotspots -----------------------------------------------------------------------------
  const candidates: number[] = [];
  if (folders) {
    for (let folder = 0; folder < folderNames.length; folder++)
      if (folderCommits[folder]! > 0) candidates.push(folder);
  } else {
    for (let path = 0; path < paths.length; path++) if (fileCommits[path]! > 0) candidates.push(path);
  }
  const spotCommits = (i: number) => (folders ? folderCommits[i]! : fileCommits[i]!);
  const spotAdded = (i: number) => (folders ? folderAdded[i]! : fileAdded[i]!);
  const spotRemoved = (i: number) => (folders ? folderRemoved[i]! : fileRemoved[i]!);
  const spotName = (i: number) => (folders ? folderNames[i]! : paths[i]!);
  candidates.sort(
    (a, b) =>
      spotCommits(b) - spotCommits(a) ||
      spotAdded(b) + spotRemoved(b) - spotAdded(a) - spotRemoved(a) ||
      (spotName(a) < spotName(b) ? -1 : spotName(a) > spotName(b) ? 1 : 0),
  );
  // A refresh can shrink the list past the requested page. Return the first page then.
  const offset = query.fileOffset && query.fileOffset < candidates.length ? query.fileOffset : 0;
  const top = candidates.slice(offset, offset + Math.max(0, query.files));
  const authorsOf = new Map<number, Set<number>>(top.map((index) => [index, new Set<number>()]));
  for (let i = 0; i < touched.length; i += 2) authorsOf.get(touched.data[i]!)?.add(touched.data[i + 1]!);
  const hotspots: Hotspot[] = top.map((index) => ({
    path: spotName(index),
    commits: spotCommits(index),
    added: spotAdded(index),
    removed: spotRemoved(index),
    authors: authorsOf.get(index)!.size,
  }));

  // ---- contributors -------------------------------------------------------------------------
  const { personCommits, personCountable, personFirst, personLast, personLatest, personDays, rangeCommits } =
    totals;
  // People who first appeared after the totals were counted have no commits in them.
  const commitsOf = (person: number) => (person < personCommits.length ? personCommits[person]! : 0);
  const authorFilter = (person: number) => {
    const key = commits.people[person]!;
    return key.startsWith('<') ? key : commits.identities[personLatest[person]!]!.name || key;
  };
  // Index emails once for the searchable picker, including people beyond the visible rows.
  const emailsByPerson = new Map<number, Set<string>>();
  for (const { person, email } of commits.identities) {
    if (!email || !commitsOf(person)) continue;
    let emails = emailsByPerson.get(person);
    if (!emails) {
      emails = new Set<string>();
      const latest = commits.identities[personLatest[person]!]!.email;
      if (latest) emails.add(latest);
      emailsByPerson.set(person, emails);
    }
    emails.add(email);
  }
  const emailsOf = (person: number) => Array.from(emailsByPerson.get(person) ?? []);
  const contributorRow = (person: number): Contributor => {
    const latest = commits.identities[personLatest[person]!]!;
    return {
      author: authorFilter(person),
      name: latest.name || latest.email,
      email: latest.email,
      emails: emailsOf(person).slice(0, 5),
      commits: commitsOf(person),
      share: rangeCommits > 0 ? commitsOf(person) / rangeCommits : 0,
      added: personAdded[person]!,
      removed: personRemoved[person]!,
      countable: personCountable[person]!,
      counted: personCounted[person]!,
      counting: personCounting[person]!,
      first: personFirst[person]!,
      last: personLast[person]!,
      activeDays: personDays[person]!,
    };
  };
  const active: number[] = [];
  for (let person = 0; person < personCommits.length; person++)
    if (personCommits[person]! > 0) active.push(person);
  const lineTotal = (person: number) => personAdded[person]! + personRemoved[person]!;
  const byKey = (a: number, b: number) => (commits.people[a]! < commits.people[b]! ? -1 : 1);
  active.sort((a, b) => {
    if (query.sort === 'lines')
      return lineTotal(b) - lineTotal(a) || commitsOf(b) - commitsOf(a) || byKey(a, b);
    if (query.sort === 'recent') return personLast[b]! - personLast[a]! || byKey(a, b);
    return commitsOf(b) - commitsOf(a) || lineTotal(b) - lineTotal(a) || byKey(a, b);
  });

  let profile: AuthorProfile | undefined;
  const author = authors?.size === 1 ? authors.values().next().value : undefined;
  if (author !== undefined && author >= 0 && commitsOf(author) > 0) {
    const { punch } = totals;
    const weekdays = Array.from({ length: 7 }, (_, weekday) => {
      let sum = 0;
      for (let hour = 0; hour < 24; hour++) sum += punch[weekday * 24 + hour]!;
      return sum;
    });
    const hours = Array.from({ length: 24 }, (_, hour) => {
      let sum = 0;
      for (let weekday = 0; weekday < 7; weekday++) sum += punch[weekday * 24 + hour]!;
      return sum;
    });
    // A weekday only when one stands out; the two hours around the busiest one (the earlier
    // pair only when it holds more), when they hold a third of the commits at least.
    const top = Math.max(...weekdays);
    const weekday =
      weekdays.filter((value) => value === top).length === 1 ? weekdays.indexOf(top) : undefined;
    const peak = hours.indexOf(Math.max(...hours));
    const before = (peak + 23) % 24;
    const after = (peak + 1) % 24;
    const start = hours[before]! > hours[after]! ? before : peak;
    const held = hours[start]! + hours[(start + 1) % 24]!;
    profile = {
      ...contributorRow(author),
      weekday,
      hours: held * 3 >= totals.commits ? [start, (start + 2) % 24] : undefined,
    };
  }

  // ---- where line counts stop, for the chart -------------------------------------------------
  let linesFrom: number | undefined;
  if (counted < nonMerges) {
    // The newest commit shown whose lines are not counted: the periods before its own have none.
    for (let position = 0; position < n; position++) {
      const id = ids[position]!;
      if (commits.isMerge(id) || days[position]! < startDay || days[position]! > endDay) continue;
      if (authors && !authors.has(commits.personOf(id))) continue;
      if (position < linesEnd && lines.has(id)) continue;
      linesFrom = Math.min(periods - 1, Math.max(0, periodOf(unit, days[position]!) - base));
      // Author dates need not follow git's traversal order.
      const firstKnown = periodCounted.findIndex((value) => value > 0);
      if (firstKnown >= 0) linesFrom = Math.min(linesFrom, firstKnown);
      break;
    }
  }

  const buckets: ActivityBucket[] = Array.from({ length: n > 0 ? periods : 0 }, (_, index) => {
    const [start, end] = periodDays(unit, base + index);
    return {
      // A drill-down into a partial week or month must stay inside the selected dates.
      start: isoDate(query.range === 'all' ? start : Math.max(startDay, start)),
      end: isoDate(query.range === 'all' ? end : Math.min(endDay, end)),
      commits: totals.periodCommits[index]!,
      merges: totals.periodMerges[index]!,
      counted: periodCounted[index]!,
      added: periodAdded[index]!,
      removed: periodRemoved[index]!,
    };
  });

  return {
    countedWindow: missing ? windows.join(',') : input.allLines ? 'all' : 'latest',
    scopeCommits: n,
    summary: {
      share: authors && rangeCommits ? totals.commits / rangeCommits : undefined,
      commits: totals.commits,
      merges: totals.merges,
      contributors: totals.contributors,
      added,
      removed,
      files,
      activeDays: totals.activeDays,
      first: totals.commits > 0 ? totals.first : undefined,
      last: totals.commits > 0 ? totals.last : undefined,
      medianLines: median(sizes),
    },
    activity: {
      unit,
      finest: totals.finest,
      buckets,
      linesFrom,
      start: isoDate(startDay),
      end: isoDate(endDay),
      historyStart: isoDate(totals.historyStart),
    },
    contributors: {
      total: active.length,
      authors: active.map((person) => ({ author: authorFilter(person), emails: emailsOf(person) })),
      rows: active.slice(0, Math.max(0, query.contributors)).map(contributorRow),
    },
    author: profile,
    punchCard: Array.from(totals.punch),
    hotspots: { total: candidates.length, offset, rows: hotspots },
    lines: {
      counted,
      total: nonMerges,
      limit: input.lineLimit,
      all: input.allLines === true,
      scopeTotal: scope.nonMerges,
      pending: missing > 0,
    },
  };
}
