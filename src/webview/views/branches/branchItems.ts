import type { BranchAuthor, BranchStandings, BranchTips } from '../../../shared/branches';
import type { BranchesOf } from '../../../shared/fetchChoice';
import type { RefInfo, RefsSnapshot } from '../../../shared/models';
import { within, wordMatcher, type Span } from '../../../shared/searchMatch';
import { remoteOfName } from '../log/upstreams';
import { isOfAge, type Age } from './ages';

/** The branches the Branches view lists: finding, filtering, counting and sorting them. */

/** A branch: here, on a remote, or both (a local branch with the one of its name it tracks). */
export interface BranchItem {
  /** The full name of its ref: the local one's, if it is here. */
  readonly id: string;
  /** Its name, without the remote's. */
  readonly name: string;
  readonly local?: RefInfo;
  /** The remote branch, as last fetched. */
  readonly tracking?: RefInfo;
  /** The remote that has it. */
  readonly remote?: string;
  /** Its latest commit, here or there. */
  readonly tip: string;
  /** When that was made, in seconds. */
  readonly date: number;
  /** The remote has it and its fetches leave it out: its name is all that is known here. */
  readonly unfetched?: boolean;
}

/**
 * The repository's branches. A local branch and the remote branch it tracks are one item when they
 * have the same name; one that tracks a branch of another name stays apart from it, as neither
 * name says what the other is.
 */
export function branchItems(refs: readonly RefInfo[], remotes: readonly string[]): BranchItem[] {
  const onRemote = new Map<string, { ref: RefInfo; remote: string; name: string }>();
  for (const ref of refs) {
    if (ref.kind !== 'remote' || ref.short.endsWith('/HEAD')) continue;
    const remote = remoteOfName(ref.short, remotes) ?? ref.remote ?? '';
    onRemote.set(ref.short, { ref, remote, name: ref.short.slice(remote.length + 1) });
  }
  const items: BranchItem[] = [];
  for (const local of refs) {
    if (local.kind !== 'branch') continue;
    const upstream = local.upstream && !local.gone ? onRemote.get(local.upstream) : undefined;
    const same = upstream?.name === local.short ? upstream : undefined;
    if (same) onRemote.delete(local.upstream!);
    // What the remote has beyond it is the latest there is of the branch.
    const latest = same && local.behind && !local.ahead ? same.ref : local;
    items.push({
      id: local.name,
      name: local.short,
      local,
      tracking: same?.ref,
      remote: same?.remote,
      tip: latest.target,
      date: latest.date ?? 0,
    });
  }
  for (const { ref, remote, name } of onRemote.values())
    items.push({ id: ref.name, name, tracking: ref, remote, tip: ref.target, date: ref.date ?? 0 });
  return items;
}

/**
 * What a remote has beyond the branches fetched from it (`names`: every branch it has), as items
 * with the name their ref would have here: one that is fetched keeps its place in the selection.
 */
export function unfetchedItems(
  remote: string,
  names: readonly string[],
  items: readonly BranchItem[],
): BranchItem[] {
  const here = new Set(items.flatMap((item) => (item.remote === remote ? [item.name] : [])));
  return names
    .filter((name) => !here.has(name))
    .map((name) => ({
      id: `refs/remotes/${remote}/${name}`,
      name,
      remote,
      tip: '',
      date: 0,
      unfetched: true,
    }));
}

/** Its refs, here and on the remote. */
export function refsOfItem(item: BranchItem): RefInfo[] {
  return [item.local, item.tracking].filter((ref) => ref !== undefined);
}

/**
 * Where it is on a remote, in the fewest words: the remote, or the branch there when that has
 * another name or is gone. Undefined for one that is only here.
 */
export function placeOnRemote({ local, remote }: BranchItem): string | undefined {
  return remote ?? (local?.upstreamTarget ? local.upstream : undefined);
}

/** The ref that stands for it: the local branch, if it is here. */
export function refOfItem(item: BranchItem): RefInfo {
  return (item.local ?? item.tracking)!;
}

/**
 * The branch the others are compared with until one is chosen: the repository's main branch, as
 * its remote has it (the local one is often behind).
 */
export function mainBranch({ refs, trunk }: RefsSnapshot): RefInfo | undefined {
  const named = (name: string | undefined) =>
    refs.find((ref) => ref.kind === 'branch' && ref.short === name) ??
    refs.find((ref) => ref.kind === 'remote' && ref.short === name);
  const main = trunk === undefined ? undefined : named(trunk);
  if (main?.kind !== 'branch' || !main.upstream || main.gone) return main;
  return refs.find((ref) => ref.kind === 'remote' && ref.short === main.upstream) ?? main;
}

/** Whether a branch is the one others are compared with (`base`: a ref's name, short or full). */
export function isBase(item: BranchItem, base: string | undefined): boolean {
  return base !== undefined && refsOfItem(item).some((ref) => ref.name === base || ref.short === base);
}

// ---- where a branch stands ------------------------------------------------------------------

/** The commits a branch has of its own, and those of the base it lacks (unknown: not counted yet). */
export interface Standing {
  readonly merged: boolean;
  readonly own?: number;
  readonly behind?: number;
}

/** Where branches stand, by their latest commits; undefined while it is not known. */
export function standingsOf(
  standings: BranchStandings | undefined,
  counted: BranchStandings['counts'] = {},
): (tip: string) => Standing | undefined {
  if (!standings) return () => undefined;
  const merged = standings.merged && new Set(standings.merged);
  return (tip) => {
    const count = standings.counts[tip] ?? counted[tip];
    if (count) return { merged: count[0] === 0, own: count[0], behind: count[1] };
    // Without the counts: git said which ones are merged, so the others are not.
    return merged ? { merged: merged.has(tip) } : undefined;
  };
}

// ---- finding --------------------------------------------------------------------------------

/** Where branches are: here, or on one of the remotes. */
export type Source = 'local' | `on:${string}`;

const sourcesOfItem = ({ local, remote }: BranchItem): Source[] => [
  ...(local ? (['local'] as const) : []),
  ...(remote === undefined ? [] : ([`on:${remote}`] as const)),
];

export interface SourceCount {
  readonly source: Source;
  /** The remote's name (none: the local branches). */
  readonly remote?: string;
  readonly count: number;
}

/** The places there are branches to list from, and how many each has. */
export function branchSources(items: readonly BranchItem[], remotes: readonly string[]): SourceCount[] {
  const counts = new Map<Source, number>([
    ['local', 0],
    ...remotes.map((name) => [`on:${name}`, 0] as const),
  ]);
  // (A remote that was removed can have left branches behind.)
  for (const item of items)
    for (const source of sourcesOfItem(item)) counts.set(source, (counts.get(source) ?? 0) + 1);
  return [...counts].map(([source, count]) => ({
    source,
    remote: source === 'local' ? undefined : source.slice('on:'.length),
    count,
  }));
}

export type Merged = 'merged' | 'own';

export interface BranchFilter {
  readonly text: string;
  /** The sources that are not checked: what is on none of the others is left out. */
  readonly unchecked: readonly Source[];
  /** Only local branches that are on no remote, or only those of a remote with no local branch. */
  readonly only?: 'local' | 'remote';
  readonly age?: Age;
  /** The names of those who made the latest commit (none: anyone). */
  readonly authors: readonly string[];
  /** Everyone but these authors. */
  readonly exceptAuthors?: boolean;
  readonly merged?: Merged;
}

export const NO_FILTER: BranchFilter = { text: '', unchecked: [], authors: [] };

/** What a filter says of where branches are. */
export type Where = Pick<BranchFilter, 'unchecked' | 'only'>;

const isChecked = ({ unchecked }: Where, source: Source) => !unchecked.includes(source);

/** Whether some source can give what `only` asks for. */
const canGive = (where: Where, sources: readonly Source[]) =>
  sources.some(
    (source) =>
      isChecked(where, source) &&
      (where.only === undefined || (source === 'local') === (where.only === 'local')),
  );

/** Checks a source, or leaves it out: with none left to give them, "only" those is taken back. */
export function toggleSource(where: Where, source: Source, sources: readonly Source[]): Where {
  const next: Where = {
    unchecked: isChecked(where, source)
      ? [...where.unchecked, source]
      : where.unchecked.filter((one) => one !== source),
    only: where.only,
  };
  return canGive(next, sources) ? next : { ...next, only: undefined };
}

/** Leaves out every source but one. */
export const justSource = (source: Source, sources: readonly Source[]): Where => ({
  unchecked: sources.filter((one) => one !== source),
  only: undefined,
});

/** Asks for only the local or only the remote ones, or no longer does: from a source that has them. */
export function toggleOnly(where: Where, only: 'local' | 'remote', sources: readonly Source[]): Where {
  if (where.only === only) return { ...where, only: undefined };
  const next: Where = { ...where, only };
  if (canGive(next, sources)) return next;
  return { unchecked: where.unchecked.filter((source) => (source === 'local') !== (only === 'local')), only };
}

/** Whether a filter leaves out any of these sources, or some of what they have. */
export const limitsWhere = (where: Where, sources: readonly Source[]) =>
  where.only !== undefined || sources.some((source) => !isChecked(where, source));

/** Whether a filter lists what a remote has beyond what is fetched. */
export const listsRemote = (where: Where, remote: string) =>
  where.only !== 'local' && isChecked(where, `on:${remote}`);

/** Whether a branch is where a filter wants it, of all there are. */
function isWhere(where: Where, all: readonly BranchItem[]): (item: BranchItem) => boolean {
  const checked = (item: BranchItem) => sourcesOfItem(item).some((source) => isChecked(where, source));
  if (where.only === undefined) return where.unchecked.length === 0 ? () => true : checked;
  if (where.only === 'local') {
    const names = new Set(all.flatMap((item) => (item.tracking ? [item.name] : [])));
    // One that tracks a branch of another name is there under that name.
    return (item) =>
      !!item.local &&
      !names.has(item.name) &&
      !(item.local.upstream && (!item.local.gone || item.local.unfetched)) &&
      checked(item);
  }
  const locals = all.flatMap((item) => (item.local ? [item.local] : []));
  const names = new Set(locals.map((ref) => ref.short));
  const tracked = new Set(locals.map((ref) => ref.upstream));
  return (item) =>
    !item.local && !names.has(item.name) && !tracked.has(item.tracking?.short) && checked(item);
}

export type SortKey = 'name' | 'remote' | 'author' | 'date' | 'standing';
export interface Sort {
  readonly key: SortKey;
  /** The other way round: Z first, the oldest first, the fewest commits first. */
  readonly reverse?: boolean;
}

/** What a click on a column's heading makes of the order: by it, the other way round, as it was. */
export function nextSort(sort: Sort | undefined, key: SortKey): Sort | undefined {
  if (sort?.key !== key) return { key };
  return sort.reverse ? undefined : { key, reverse: true };
}

/**
 * How well a name fits what was typed, best first: it is just that, starts with it, has a part
 * that does (after a "/", then after a "-"), or has it anywhere.
 */
function rank(name: string, word: string): number {
  if (name === word) return 0;
  if (name.startsWith(word)) return 1;
  if (name.includes(`/${word}`)) return 2;
  return name.includes(`-${word}`) || name.includes(`_${word}`) ? 3 : 4;
}

/** What the view knows of the branches beside their refs, as far as it was read. */
export interface BranchFacts {
  readonly tips?: BranchTips;
  readonly standing: (tip: string) => Standing | undefined;
  /** The one others are compared with: neither merged nor not. */
  readonly base?: string;
  /** In seconds. */
  readonly now: number;
}

export function authorOf(item: BranchItem, tips: BranchTips | undefined): BranchAuthor | undefined {
  const commit = tips?.commits[item.tip];
  return commit && tips.authors[commit[0]];
}

export interface FoundBranches {
  readonly items: readonly BranchItem[];
  /** What was searched for, in lower case. */
  readonly words: readonly string[];
  /*
   * What there is to choose from in each filter, of the branches that every other filter finds: the
   * choice made in it does not hide the rest.
   */
  /** When the latest commits were made, for how many are of an age. */
  readonly dates: readonly number[];
  /** How many there are by each author. */
  readonly authors: ReadonlyMap<string, number>;
  /** How many are merged and not, and all of them (with those that are neither, or not known yet). */
  readonly merged: Readonly<Record<Merged | 'any', number>>;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const wordsOf = (text: string) => text.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** What a search looks in: a branch's name, after its remote's where it is on one. */
const searchedName = (item: BranchItem) =>
  item.unfetched || item.tracking ? `${item.remote}/${item.name}` : item.name;

/** Whether a branch's name has all the words; its remote may be typed as well. */
const nameMatches = (words: readonly string[]) => (item: BranchItem) => {
  if (words.length === 0) return true;
  const name = searchedName(item).toLowerCase();
  return words.every((word) => name.includes(word));
};

/** Of branches that are not fetched, those a search finds by name, the best match first. */
export function findUnfetched(items: readonly BranchItem[], text: string): BranchItem[] {
  const words = wordsOf(text);
  return sorted(items.filter(nameMatches(words)), words, undefined, { standing: () => undefined, now: 0 });
}

/**
 * The branches a remote has and this repository does not fetch, in the list after those it does:
 * the remote is asked for them only when someone wants to know.
 */
export interface Unfetched {
  readonly remote: string;
  readonly state: 'ask' | 'asking' | 'known' | 'failed';
  /** Those the search finds, once they are known. */
  readonly items: readonly BranchItem[];
  readonly error?: string;
}

/** A line of the list: a branch, or what comes before those of a remote that are not fetched. */
export type Line =
  { readonly id: string; readonly item: BranchItem } | { readonly id: string; readonly unfetched: Unfetched };

export function linesOf(items: readonly BranchItem[], unfetched: readonly Unfetched[]): Line[] {
  const line = (item: BranchItem): Line => ({ id: item.id, item });
  return [
    ...items.map(line),
    ...unfetched.flatMap((group): Line[] => [
      { id: `unfetched:${group.remote}`, unfetched: group },
      ...group.items.map(line),
    ]),
  ];
}

/** Whether the keyboard stops at a line: at a branch, and at what asks a remote for more of them. */
export const stopsAt = (line: Line) => 'item' in line || line.unfetched.state !== 'asking';

/** The branches a filter finds, in the order asked for (the best match first, else the latest). */
export function findBranches(
  all: readonly BranchItem[],
  filter: BranchFilter,
  sort: Sort | undefined,
  facts: BranchFacts,
): FoundBranches {
  const words = wordsOf(filter.text);
  const dates: number[] = [];
  const authors = new Map<string, number>();
  const merged = { any: 0, merged: 0, own: 0 };
  const isAged = isOfAge(filter.age, facts.now);
  const chosen = new Set(filter.authors);
  const matches = nameMatches(words);
  const placed = isWhere(filter, all);
  const items = all.filter((item) => {
    if (!matches(item) || !placed(item)) return false;
    const author = authorOf(item, facts.tips)?.name;
    const standing = isBase(item, facts.base) ? undefined : facts.standing(item.tip);
    const state = standing && (standing.merged ? 'merged' : 'own');
    const aged = isAged(item.date);
    const by = chosen.size === 0 || (author !== undefined && chosen.has(author)) !== !!filter.exceptAuthors;
    const stated = filter.merged === undefined || filter.merged === state;
    if (by && stated) dates.push(item.date);
    if (aged && stated && author !== undefined) authors.set(author, (authors.get(author) ?? 0) + 1);
    if (aged && by) {
      merged.any++;
      if (state) merged[state]++;
    }
    return aged && by && stated;
  });
  return { items: sorted(items, words, sort, facts), words, dates, authors, merged };
}

function sorted(
  items: readonly BranchItem[],
  words: readonly string[],
  sort: Sort | undefined,
  { tips, standing }: BranchFacts,
): BranchItem[] {
  const latest = (a: BranchItem, b: BranchItem) => b.date - a.date || names.compare(a.name, b.name);
  const word = words[0];
  if (!sort) {
    if (word === undefined) return items.toSorted(latest);
    const ranks = new Map(items.map((item) => [item, rank(item.name.toLowerCase(), word)]));
    return items.toSorted((a, b) => ranks.get(a)! - ranks.get(b)! || latest(a, b));
  }
  const by: Record<SortKey, (a: BranchItem, b: BranchItem) => number> = {
    name: (a, b) => names.compare(a.name, b.name),
    // The most to push first, then the most to pull, then by where they are; last, those only here.
    remote: (a, b) => {
      const [x, y] = [placeOnRemote(a), placeOnRemote(b)];
      return (
        (b.local?.ahead ?? 0) - (a.local?.ahead ?? 0) ||
        (b.local?.behind ?? 0) - (a.local?.behind ?? 0) ||
        Number(x === undefined) - Number(y === undefined) ||
        names.compare(x ?? '', y ?? '')
      );
    },
    author: (a, b) => names.compare(authorOf(a, tips)?.name ?? '', authorOf(b, tips)?.name ?? ''),
    date: latest,
    // The most commits of its own first, then the closest to the base.
    standing: (a, b) => {
      const [x, y] = [standing(a.tip), standing(b.tip)];
      return (y?.own ?? -1) - (x?.own ?? -1) || (x?.behind ?? 0) - (y?.behind ?? 0);
    },
  };
  const order = by[sort.key];
  const way = sort.reverse ? -1 : 1;
  return items.toSorted((a, b) => way * order(a, b) || latest(a, b));
}

/** Where a branch matches what was searched for. */
export interface NameMarks {
  readonly name: readonly Span[];
  /** In its remote's name, which may be typed too. */
  readonly remote: readonly Span[];
  /** Its own name does not have all the words: the remote's has to show, to say why it is here. */
  readonly byRemote: boolean;
}

export function nameMarks(item: BranchItem, words: readonly string[]): NameMarks | undefined {
  if (words.length === 0) return undefined;
  const full = searchedName(item);
  const at = full.length - item.name.length;
  const marks = wordMatcher(words)(full);
  const name = item.name.toLowerCase();
  return {
    name: within(marks, at, full.length),
    remote: within(marks, 0, Math.max(0, at - 1)),
    byRemote: at > 0 && !words.every((word) => name.includes(word)),
  };
}

// ---- choosing several -----------------------------------------------------------------------

/*
 * Branches are chosen together with others of their kind: those that are here, or those that are not
 * fetched. Next to nothing can be done with both.
 */

export const sameKind = (a: BranchItem, b: BranchItem) => !a.unfetched === !b.unfetched;

/** The names of branches that are on remotes, by remote. */
export function byRemote(items: readonly BranchItem[]): BranchesOf[] {
  const names = new Map<string, string[]>();
  for (const { remote, name } of items) {
    if (remote === undefined) continue;
    const some = names.get(remote);
    if (some) some.push(name);
    else names.set(remote, [name]);
  }
  return [...names].map(([remote, some]) => ({ remote, names: some }));
}

/**
 * Where a key that goes to line `to` takes the end of a selection that is at line `at`: past the
 * lines between, and no further than the branches of its kind go (undefined: it is there already).
 */
export function extendedTo(lines: readonly Line[], at: number, to: number): BranchItem | undefined {
  const line = lines[at];
  if (!line || !('item' in line)) return undefined;
  const fits = (other: Line) => 'item' in other && sameKind(other.item, line.item);
  const next =
    to < at
      ? (lines.slice(to, at).find(fits) ?? lines.slice(0, to).findLast(fits))
      : to > at
        ? (lines.slice(at + 1, to + 1).findLast(fits) ?? lines.slice(to + 1).find(fits))
        : undefined;
  return next && 'item' in next ? next.item : undefined;
}

/** The branches from one to another in the list, whichever comes first (without the first: one). */
export function idsBetween(items: readonly BranchItem[], from: string | undefined, to: string): string[] {
  const end = items.findIndex((item) => item.id === to);
  if (end < 0) return [];
  const start = from === undefined ? -1 : items.findIndex((item) => item.id === from);
  if (start < 0) return [to];
  return items.slice(Math.min(start, end), Math.max(start, end) + 1).map((item) => item.id);
}
