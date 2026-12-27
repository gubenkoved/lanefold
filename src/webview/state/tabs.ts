import {
  isHideableRef,
  isLineRange,
  parseRefScope,
  type DefaultTabTemplate,
  type RefScope,
  type ViewConfig,
} from '../../shared/models';
import { isObjectId } from '../../shared/oid';
import { isStatsConfig, type StatsConfig } from '../../shared/stats';

/** 'repos': the history of every open repository together ("All repositories"). */
export type TabKind = 'log' | 'compare' | 'console' | 'branches' | 'stashes' | 'reflog' | 'repos' | 'stats';

/**
 * How two revisions are compared: what one has changed since they parted, the direct difference,
 * or commit by commit, `a` being what `b` was before it was rewritten.
 */
export type CompareMode = 'three-dot' | 'two-dot' | 'rewrite';

/** What a compare tab compares: two revisions (ref names or commit hashes). */
export interface CompareConfig {
  readonly a: string;
  readonly b: string;
  readonly mode: CompareMode;
  /**
   * As a rewrite, when an operation made it: the commit it replayed the branch onto (`sha`),
   * said of the commit it made (`tip`). It tells each side's own commits apart while `tip` is
   * still one of the two.
   */
  readonly onto?: { readonly sha: string; readonly tip: string };
}

export interface TabModel {
  readonly id: string;
  readonly kind: TabKind;
  readonly title: string;
  /** Log tabs only. */
  readonly view?: ViewConfig;
  /** Compare tabs only. */
  readonly compare?: CompareConfig;
  /** "All repositories" tabs only: the repositories left out (ids). */
  readonly hiddenRepos?: readonly string[];
  /** Statistics tabs only: what they show (defaults for what is not said). */
  readonly stats?: Partial<StatsConfig>;
  /** Log tabs only: the search the tab opened with (an author's commits); kept until cleared. */
  readonly search?: string;
  /** A drill-down starts filtered, without changing ordinary tabs. */
  readonly searchFilter?: boolean;
  /** Log and "All repositories" tabs: their search box takes regular expressions (its switch). */
  readonly searchRegex?: boolean;
  /**
   * Reflog tabs only: the branch whose reflog it shows, by its full name ("refs/heads/main",
   * "refs/remotes/origin/main"); HEAD's when none.
   */
  readonly reflog?: string;
  /** Branches tabs only: what the branches are compared with; the main branch when not said. */
  readonly branches?: { readonly base?: string };
}

export interface TabsState {
  readonly tabs: readonly TabModel[];
  readonly activeTabId: string;
}

let counter = 0;
export function newTabId(): string {
  counter += 1;
  return `t${Date.now().toString(36)}${counter.toString(36)}`;
}

export const CONSOLE_TAB_ID = 'console';

export function consoleTab(): TabModel {
  return { id: CONSOLE_TAB_ID, kind: 'console', title: 'Console' };
}

export function defaultTabs(templates: readonly DefaultTabTemplate[]): TabsState {
  const tabs: TabModel[] = templates.map((template) => ({
    id: newTabId(),
    kind: 'log',
    title: template.name,
    view: { scope: parseRefScope(template.refs) },
  }));
  tabs.push(consoleTab());
  return { tabs, activeTabId: tabs[0]!.id };
}

/** The automatic title of a current-branch view (what the scope is called until renamed). */
export const HEAD_TITLE = 'HEAD';

/** Default tab title for a scope (used until the user renames the tab). */
export function scopeTitle(scope: RefScope): string {
  switch (scope.type) {
    case 'all':
      return 'All';
    case 'head':
      return HEAD_TITLE;
    case 'local':
      return 'Local';
    case 'refs':
      return scope.refs.length === 1 ? scope.refs[0]! : `${scope.refs[0]} +${scope.refs.length - 1}`;
  }
}

/**
 * What a tab is called on screen: a current-branch view still titled automatically is named
 * after the branch checked out ("HEAD" while detached), every other tab after its title.
 */
export function tabTitle(tab: TabModel, branch: string | undefined): string {
  return tab.kind === 'log' && tab.view?.scope.type === 'head' && tab.title === HEAD_TITLE
    ? (branch ?? HEAD_TITLE)
    : tab.title;
}

/**
 * Each tab's title on screen, no two alike: a later tab of the same name is numbered ("All 2"),
 * with a number no other tab is called by.
 */
export function tabTitles(
  tabs: readonly TabModel[],
  branch: string | undefined,
): ReadonlyMap<string, string> {
  const names = tabs.map((tab) => tabTitle(tab, branch));
  const given = new Set(names);
  const taken = new Set<string>();
  const titles = new Map<string, string>();
  tabs.forEach((tab, index) => {
    const name = names[index]!;
    let title = name;
    for (let n = 2; taken.has(title) || (title !== name && given.has(title)); n++) title = `${name} ${n}`;
    taken.add(title);
    titles.set(tab.id, title);
  });
  return titles;
}

function sameScope(a: RefScope, b: RefScope): boolean {
  if (a.type !== 'refs' || b.type !== 'refs') return a.type === b.type;
  return a.refs.length === b.refs.length && a.refs.every((ref, index) => ref === b.refs[index]);
}

/** The log tab that shows a scope as it comes (no branches hidden, no paths, no search), if any. */
export function plainLogTab(tabs: readonly TabModel[], scope: RefScope): TabModel | undefined {
  return tabs.find(
    (tab) =>
      tab.kind === 'log' &&
      !!tab.view &&
      sameScope(tab.view.scope, scope) &&
      !tab.view.hidden?.length &&
      !tab.view.extra?.length &&
      !tab.view.paths?.length &&
      !tab.view.lines &&
      !tab.search,
  );
}

/** Short display form of a revision: branch names as they are, hashes abbreviated. */
export function revLabel(rev: string): string {
  return /^[0-9a-f]{40,64}$/i.test(rev) ? rev.slice(0, 8) : rev;
}

/** Written out for text-only surfaces and accessible names. The strip renders the two ends separately. */
export function compareTitle({ a, b, mode }: CompareConfig): string {
  if (!a || !b) return 'Compare';
  return mode === 'rewrite' ? `Rewrite from ${a} to ${b}` : `${a} compared with ${b}`;
}

/** Upgrade only exact generated titles from older versions. A custom name can itself contain arrows. */
function restoreComparisonTitle(tab: TabModel): TabModel {
  if (tab.kind !== 'compare' || !tab.compare?.a || !tab.compare.b) return tab;
  const { a, b, mode } = tab.compare;
  const old = `${revLabel(a)} ${mode === 'rewrite' ? '→' : '↔'} ${revLabel(b)}`;
  return tab.title === old ? { ...tab, title: compareTitle(tab.compare) } : tab;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function validView(view: unknown): view is ViewConfig {
  if (!view || typeof view !== 'object') return false;
  const { hidden, extra, paths, follow, lines } = view as {
    hidden?: unknown;
    extra?: unknown;
    paths?: unknown;
    follow?: unknown;
    lines?: unknown;
  };
  if (hidden !== undefined && !isStringArray(hidden)) return false;
  if (extra !== undefined && !(isStringArray(extra) && extra.every(isHideableRef))) return false;
  if (paths !== undefined && !isStringArray(paths)) return false;
  if (follow !== undefined && typeof follow !== 'boolean') return false;
  if (lines !== undefined && !isLineRange(lines)) return false;
  const scope = (view as ViewConfig).scope as unknown;
  if (!scope || typeof scope !== 'object') return false;
  const type = (scope as { type?: unknown }).type;
  if (type === 'refs') return isStringArray((scope as { refs?: unknown }).refs);
  return type === 'all' || type === 'head' || type === 'local';
}

/** A view of several repositories: their whole, local or current branches (no paths or names). */
function validReposView(view: unknown): view is ViewConfig {
  const type = validView(view) ? view.scope.type : undefined;
  return type === 'all' || type === 'local' || type === 'head';
}

/** The longest search a log tab keeps. */
const MAX_TAB_SEARCH = 64 * 1024;

function validSearch(search: unknown): boolean {
  return search === undefined || (typeof search === 'string' && search.length <= MAX_TAB_SEARCH);
}

/** A switch a tab keeps (set, or never touched). */
function validFlag(flag: unknown): boolean {
  return flag === undefined || typeof flag === 'boolean';
}

/** A reflog tab's branch: none (HEAD's reflog), or a local or remote branch's full name. */
function validReflog(ref: unknown): boolean {
  return ref === undefined || (typeof ref === 'string' && /^refs\/(?:heads|remotes)\/./.test(ref));
}

function validCompare(compare: unknown): compare is CompareConfig {
  if (!compare || typeof compare !== 'object') return false;
  const { a, b, mode, onto } = compare as Partial<CompareConfig>;
  if (onto !== undefined && !(isObjectId(onto?.sha) && isObjectId(onto.tip))) return false;
  return (
    typeof a === 'string' &&
    typeof b === 'string' &&
    (mode === 'three-dot' || mode === 'two-dot' || mode === 'rewrite')
  );
}

function validBranches(value: unknown): boolean {
  if (value === undefined) return true;
  const base = (value as { base?: unknown } | null)?.base;
  return !!value && typeof value === 'object' && (base === undefined || typeof base === 'string');
}

/** Validates persisted tabs (they come from storage and may be from an older version). */
export function restoreTabs(value: unknown): TabsState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { tabs, activeTabId } = value as Partial<TabsState>;
  if (!Array.isArray(tabs) || tabs.length === 0 || typeof activeTabId !== 'string') return undefined;
  const valid = tabs.filter(
    (tab): tab is TabModel =>
      !!tab &&
      typeof tab.id === 'string' &&
      typeof tab.title === 'string' &&
      ((tab.kind === 'log' &&
        validView(tab.view) &&
        validSearch(tab.search) &&
        validFlag(tab.searchFilter) &&
        validFlag(tab.searchRegex)) ||
        (tab.kind === 'compare' && validCompare(tab.compare)) ||
        (tab.kind === 'repos' &&
          validReposView(tab.view) &&
          validFlag(tab.searchRegex) &&
          (tab.hiddenRepos === undefined || isStringArray(tab.hiddenRepos))) ||
        tab.kind === 'console' ||
        (tab.kind === 'branches' && validBranches(tab.branches)) ||
        tab.kind === 'stashes' ||
        (tab.kind === 'reflog' && validReflog(tab.reflog)) ||
        (tab.kind === 'stats' && (tab.stats === undefined || isStatsConfig(tab.stats)))),
  );
  if (valid.length === 0) return undefined;
  return {
    tabs: valid.map(restoreComparisonTitle),
    activeTabId: valid.some((tab) => tab.id === activeTabId) ? activeTabId : valid[0]!.id,
  };
}
