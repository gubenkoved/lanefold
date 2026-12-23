import { isHideableRef, type RefInfo, type ViewConfig } from '../../../shared/models';

/**
 * Which refs a log view shows (the eyes in the branches pane), and the view that shows more or
 * fewer of them. Every scope keeps its kind: 'all' and 'local' leave refs out with `hidden`,
 * 'head' and 'local' add refs with `extra`, and a view of chosen refs lists them. Also how views
 * and lists name and order refs.
 */

/** Whether a view shows a ref (its commits); `fixed`: why that cannot change from here. */
export interface RefShown {
  readonly shown: boolean;
  readonly fixed?: string;
}

/** The names a view of chosen refs may list a ref by. */
function namesOf(ref: RefInfo): string[] {
  return ref.isHead ? [ref.short, ref.name, 'HEAD'] : [ref.short, ref.name];
}

function isPattern(entry: string): boolean {
  return entry.includes('*') || entry.includes('?');
}

/** The full names a pattern of a view of chosen refs takes (`feature/*`, as git's --glob reads it). */
function patternNames(pattern: string): RegExp {
  const full = pattern.startsWith('refs/') ? pattern : `refs/heads/${pattern}`;
  const source = full
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${source}$`);
}

/**
 * Tells of any ref whether `view` shows it, and whether its eye can change that. For many refs,
 * ask the same one: the view's own lists may be long, and are only read once.
 */
export function shownIn(view: ViewConfig): (ref: RefInfo) => RefShown {
  const { scope } = view;
  const hidden = new Set(view.hidden);
  const extra = new Set(view.extra);
  const listed = new Set(scope.type === 'refs' ? scope.refs : []);
  const patterns = [...listed].filter(isPattern).map((entry) => ({ entry, names: patternNames(entry) }));
  // HEAD is part of these views: its branch's commits stay, whatever its eye would say.
  const head = { shown: true, fixed: 'The branch checked out is always shown here' };
  return (ref) => {
    if (!isHideableRef(ref.name)) return { shown: false, fixed: 'Lanefold cannot show this ref by itself' };
    if (scope.type === 'refs') {
      const names = namesOf(ref).filter((name) => listed.has(name));
      if (names.length > 0)
        return listed.size > names.length ? { shown: true } : { shown: true, fixed: LAST_ONE };
      const pattern = patterns.find((candidate) => candidate.names.test(ref.name));
      return pattern ? { shown: true, fixed: `Shown for the pattern ${pattern.entry}` } : { shown: false };
    }
    if (ref.isHead) return head;
    return { shown: shownByScope(view, ref) ? !hidden.has(ref.name) : extra.has(ref.name) };
  };
}

const LAST_ONE = 'A view shows one branch at least';

/** Whether `view` shows `ref`, and whether its eye can change that. */
export function refShown(view: ViewConfig, ref: RefInfo): RefShown {
  return shownIn(view)(ref);
}

/** Whether a view shows refs of this kind unless they are hidden (it shows others only when added). */
export function shownByScope({ scope }: ViewConfig, ref: RefInfo): boolean {
  return scope.type === 'all' || (scope.type === 'local' && ref.kind === 'branch');
}

/** Several refs in a view: those it shows and those it does not, of the ones that can change. */
export interface RefsShown {
  readonly shown: readonly RefInfo[];
  readonly left: readonly RefInfo[];
  /** Why none of them can change. */
  readonly fixed?: string;
}

export function refsShown(view: ViewConfig, refs: readonly RefInfo[]): RefsShown {
  const stateOf = shownIn(view);
  const shown: RefInfo[] = [];
  const left: RefInfo[] = [];
  let fixed: string | undefined;
  for (const ref of refs) {
    const state = stateOf(ref);
    if (state.fixed) fixed ??= state.fixed;
    else (state.shown ? shown : left).push(ref);
  }
  // Hiding all the refs a view lists would leave it none.
  if (shown.length > 0 && withRefs(view, shown, false, refs) === view)
    return { shown: [], left, fixed: left.length > 0 ? undefined : LAST_ONE };
  return { shown, left, fixed: shown.length + left.length > 0 ? undefined : fixed };
}

/** A list with `names` in it or not (undefined when it ends up empty). */
function withNames(
  list: readonly string[] | undefined,
  names: readonly string[],
  present: boolean,
): string[] | undefined {
  const next = new Set(list);
  for (const name of names) {
    if (present) next.add(name);
    else next.delete(name);
  }
  return next.size > 0 ? [...next].sort() : undefined;
}

/**
 * `view` with `refs` shown or not (the same view when nothing changes: they are fixed, or are so
 * already). `all`: every ref of the repository, to name refs unambiguously in a view of chosen
 * refs.
 */
export function withRefs(
  view: ViewConfig,
  refs: readonly RefInfo[],
  show: boolean,
  all: readonly RefInfo[],
): ViewConfig {
  const stateOf = shownIn(view);
  const changing = refs.filter((ref) => {
    const state = stateOf(ref);
    return !state.fixed && state.shown !== show;
  });
  if (changing.length === 0) return view;
  if (view.scope.type === 'refs') {
    const gone = new Set(changing.flatMap(namesOf));
    const kept = view.scope.refs.filter((entry) => !gone.has(entry));
    if (!show && kept.length === 0) return view;
    return { ...view, scope: { type: 'refs', refs: show ? [...kept, ...refNames(changing, all)] : kept } };
  }
  const own = changing.filter((ref) => shownByScope(view, ref)).map((ref) => ref.name);
  const others = changing.filter((ref) => !shownByScope(view, ref)).map((ref) => ref.name);
  return {
    ...view,
    ...(own.length > 0 ? { hidden: withNames(view.hidden, own, !show) } : {}),
    ...(others.length > 0 ? { extra: withNames(view.extra, others, show) } : {}),
  };
}

/** `view` with one ref shown or not (see {@link withRefs}). */
export function withRef(view: ViewConfig, ref: RefInfo, show: boolean, all: readonly RefInfo[]): ViewConfig {
  return withRefs(view, [ref], show, all);
}

/** Each ref by its short name, or its full one where another of `all` has the same. */
export function refNames(refs: readonly RefInfo[], all: readonly RefInfo[]): string[] {
  const fullNames = new Map<string, Set<string>>();
  for (const ref of all) {
    const known = fullNames.get(ref.short);
    if (known) known.add(ref.name);
    else fullNames.set(ref.short, new Set([ref.name]));
  }
  return refs.map((ref) => ((fullNames.get(ref.short)?.size ?? 0) > 1 ? ref.name : ref.short));
}

/** The refs left out of a view by hand: it would show them otherwise. */
export function hiddenRefs(view: ViewConfig, refs: readonly RefInfo[]): RefInfo[] {
  if (!view.hidden?.length || view.scope.type === 'refs') return [];
  const stateOf = shownIn(view);
  return refs.filter((ref) => shownByScope(view, ref) && !stateOf(ref).shown);
}

/** `view` with nothing left out of it by hand any more (names of branches since deleted go too). */
export function withoutHidden(view: ViewConfig): ViewConfig {
  // Local branches never had the others: what is hidden of those is for "All branches".
  const kept =
    view.scope.type === 'local' ? view.hidden?.filter((name) => !name.startsWith('refs/heads/')) : [];
  return { ...view, hidden: kept?.length ? kept : undefined };
}

/** A ref's name as views list it ("main", "origin/main", "v1.0"), from its full name. */
export function shortRefName(name: string): string {
  return name.replace(/^refs\/(?:heads|remotes|tags)\//, '');
}

const SCOPE_LABELS = { all: 'All branches', head: 'Current branch', local: 'Local branches' } as const;

/**
 * What a view shows, in a few words: "Current branch + main", "Local branches +3", "main, dev".
 * With `refs` (the repository's), also how many are left out of it by hand: "All branches, 4 hidden".
 */
export function viewLabel(view: ViewConfig, refs: readonly RefInfo[] = []): string {
  const { scope } = view;
  if (scope.type === 'refs') {
    const names = scope.refs.map((entry) => (isPattern(entry) ? shortRefName(entry) : entry));
    return names.length <= 2 ? names.join(', ') : `${names[0]} +${names.length - 1} more`;
  }
  const extra = scope.type === 'all' ? [] : (view.extra ?? []);
  const added =
    extra.length === 0 ? '' : extra.length === 1 ? ` + ${shortRefName(extra[0]!)}` : ` +${extra.length}`;
  const hidden = hiddenRefs(view, refs).length;
  return `${SCOPE_LABELS[scope.type]}${added}${hidden > 0 ? `, ${hidden.toLocaleString()} hidden` : ''}`;
}

/**
 * Branches in the order they are looked for: the current one, the trunk, the other local
 * branches, then remote branches (the trunk's first); each by name.
 */
export function orderBranches(refs: readonly RefInfo[], trunk: string | undefined): RefInfo[] {
  const rank = (ref: RefInfo) =>
    ref.kind === 'branch'
      ? ref.isHead
        ? 0
        : ref.short === trunk
          ? 1
          : 2
      : trunk && ref.short.endsWith(`/${trunk}`)
        ? 3
        : 4;
  return refs
    .filter((ref) => ref.kind !== 'tag')
    .sort((a, b) => rank(a) - rank(b) || a.short.localeCompare(b.short));
}
