/*
 * Which branches a remote's fetches bring: all of them (git's default), only some, or all but
 * some, by name or by pattern. Git keeps it as the remote's fetch refspecs.
 */

export interface FetchChoice {
  /** 'only': the branches in `patterns`, without those in `except`; 'except': all but `patterns`. */
  readonly mode: 'all' | 'only' | 'except';
  /** Names of branches, or patterns with one "*" ("release/*"). */
  readonly patterns: readonly string[];
  /** With 'only': what a pattern would bring and is left out all the same. */
  readonly except?: readonly string[];
}

/** Branches of a remote, by their names there. */
export interface BranchesOf {
  readonly remote: string;
  readonly names: readonly string[];
}

/** What a remote's fetches bring, as its settings say. */
export interface FetchedBranches {
  readonly choice: FetchChoice;
  /**
   * With 'only', the branches fetched whatever is listed: those the local branches pull from, and
   * the remote's main branch.
   */
  readonly kept: readonly string[];
  /** The remote's main branch (its HEAD), when it is known. */
  readonly main?: string;
  /** Fetch settings of another kind, set by hand (refspecs): they stay as they are. */
  readonly others: readonly string[];
}

/** What choosing changes here, for the review. */
export interface FetchChoicePreview extends Omit<FetchedBranches, 'choice'> {
  /** The remote's branches here that stay, and that leave this repository. */
  readonly stay: number;
  readonly leave: number;
  /** Local branches that would have nothing to pull from any more. */
  readonly cutOff: readonly string[];
  /** What the remote has that is not here yet: known once it was asked for all its branches. */
  readonly away?: BranchesAway;
}

/** The branches of a remote that are not here yet, as they stand to a choice of what to fetch. */
export interface BranchesAway {
  /** How many come with the fetch that follows (none does when nothing more is chosen). */
  readonly come: number;
  /** How many each name or pattern that is listed takes (left out here: those that take none). */
  readonly taken: Readonly<Record<string, number>>;
  /** What says the same as the names listed, in one. */
  readonly pattern?: SharedPattern;
}

/** A pattern in place of the names it takes. */
export interface SharedPattern {
  readonly pattern: string;
  /** They are all the branches that fit it (or else the others are here already). */
  readonly all: boolean;
}

/** The most names and patterns a choice lists: git keeps, and reads, one setting for each. */
export const MAX_FETCH_PATTERNS = 1000;

/** Why a name or pattern cannot be one of a choice's, or undefined. */
export function patternError(pattern: string): string | undefined {
  if (/\s/.test(pattern)) return 'A branch name has no spaces.';
  if (pattern.split('*').length > 2) return 'Git takes one * in a pattern.';
  return undefined;
}

/** Tells whether any of the names or patterns takes a branch, as git matches them. */
export function matcher(patterns: readonly string[]): (name: string) => boolean {
  const names = new Set(patterns.filter((pattern) => !pattern.includes('*')));
  const globs = patterns
    .filter((pattern) => pattern.includes('*'))
    .map((pattern) => {
      const star = pattern.indexOf('*');
      return [pattern.slice(0, star), pattern.slice(star + 1)] as const;
    });
  return (name) =>
    names.has(name) ||
    globs.some(
      ([before, after]) =>
        name.length >= before.length + after.length && name.startsWith(before) && name.endsWith(after),
    );
}

/** Tells whether a choice fetches a branch. */
export function fetches({ mode, patterns, except }: FetchChoice): (name: string) => boolean {
  if (mode === 'all') return () => true;
  const listed = matcher(patterns);
  if (mode === 'except') return (name) => !listed(name);
  const left = matcher(except ?? []);
  return (name) => listed(name) && !left(name);
}

const unique = (names: readonly string[]) => [...new Set(names)];

/** The choice that leaves these branches (names or patterns) out as well. */
export function withoutBranches(choice: FetchChoice, branches: readonly string[]): FetchChoice {
  if (choice.mode !== 'only')
    return {
      mode: 'except',
      patterns: unique([...(choice.mode === 'except' ? choice.patterns : []), ...branches]),
    };
  // The names listed go from the list; what a pattern of it brings has to be left out by name.
  const gone = matcher(branches);
  const patterns = choice.patterns.filter((pattern) => !branches.includes(pattern) && !gone(pattern));
  const brings = matcher(patterns);
  return {
    mode: 'only',
    patterns,
    except: unique([
      ...(choice.except ?? []),
      ...branches.filter((branch) => brings(branch.replace('*', 'x'))),
    ]),
  };
}

/**
 * The choice that fetches these branches as well. `all`: every branch the remote has, where that is
 * known. A pattern that leaves out these and no others is taken back; one that leaves out more stays.
 */
export function withBranches(
  choice: FetchChoice,
  branches: readonly string[],
  all: readonly string[] = [],
): FetchChoice {
  const taken = new Set(branches);
  const isTaken = (pattern: string) => {
    if (taken.has(pattern)) return true;
    const those = pattern.includes('*') ? all.filter(matcher([pattern])) : [];
    return those.length > 0 && those.every((name) => taken.has(name));
  };
  const left = (names: readonly string[]) => names.filter((name) => !isTaken(name));
  if (choice.mode === 'all') return choice;
  if (choice.mode === 'except') return { ...choice, patterns: left(choice.patterns) };
  const except = left(choice.except ?? []);
  const has = fetches({ ...choice, except });
  return {
    mode: 'only',
    patterns: unique([...choice.patterns, ...branches.filter((name) => !has(name))]),
    except,
  };
}

/**
 * Names of branches, those of a folder picked whole as its pattern ("bot/*" for all that start
 * with "bot/"). `all`: every branch there is.
 */
export function folded(picked: readonly string[], all: readonly string[]): string[] {
  const chosen = new Set(picked);
  const total = new Map<string, number>();
  const taken = new Map<string, number>();
  for (const name of all)
    for (let slash = name.indexOf('/'); slash > 0; slash = name.indexOf('/', slash + 1)) {
      const folder = name.slice(0, slash + 1);
      total.set(folder, (total.get(folder) ?? 0) + 1);
      if (chosen.has(name)) taken.set(folder, (taken.get(folder) ?? 0) + 1);
    }
  const whole = (name: string) => {
    for (let slash = name.indexOf('/'); slash > 0; slash = name.indexOf('/', slash + 1)) {
      const folder = name.slice(0, slash + 1);
      const count = total.get(folder) ?? 0;
      if (count > 1 && taken.get(folder) === count) return `${folder}*`;
    }
    return name;
  };
  return unique(picked.map(whole));
}

/** Where a name can be cut for a pattern: after a part of it. */
const PARTS = ['/', '-', '_', '.'];

/**
 * The pattern that says the same as these names in one ("carol/*"): what they all start with, when
 * no other branch does (`all`: every one there is), or only such as are `here` already.
 */
export function sharedPattern(
  names: readonly string[],
  all: readonly string[],
  here: (name: string) => boolean,
): SharedPattern | undefined {
  if (names.length < 2) return undefined;
  let start = names[0]!;
  for (const name of names) while (!name.startsWith(start)) start = start.slice(0, -1);
  start = start.slice(0, Math.max(...PARTS.map((part) => start.lastIndexOf(part))) + 1);
  if (start === '') return undefined;
  const picked = new Set(names);
  const others = all.filter((name) => name.startsWith(start) && !picked.has(name));
  return others.every(here) ? { pattern: `${start}*`, all: others.length === 0 } : undefined;
}
