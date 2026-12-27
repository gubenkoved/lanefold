import { create } from 'zustand';
import {
  DEFAULT_SETTINGS,
  isLineRange,
  viewShowsWorkingTree,
  type ConsoleEntry,
  type GitInfo,
  type HeadInfo,
  type RefScope,
  type RepoSummary,
  type Settings,
} from '../../shared/models';
import { errorText } from '../bridge/errorText';
import type { HostConnection } from '../bridge/host';
import { isWorkingTreeSha } from '../graph/format';
import { forgetHistory } from '../graph/historyCache';
import { mark } from '../perf';
import { requestReveal, type RevealShow } from './reveal';
import { adoptSharedTab, noteSharedTab, SHARED_TAB_KEY, withSharedTab } from './sharedTab';
import {
  compareTitle,
  CONSOLE_TAB_ID,
  consoleTab,
  defaultTabs,
  newTabId,
  plainLogTab,
  restoreTabs,
  type TabModel,
  type TabsState,
} from './tabs';
import { focusWhenShown } from './viewFocus';

const MAX_CONSOLE_ENTRIES = 1000;

/** Window event asking every view to reload (toolbar button, `lanefold.refresh` command). */
export const REFRESH_EVENT = 'lanefold:refresh';

export function refreshView(): void {
  const { activeRepoId, repos, tabs } = useApp.getState();
  const tab = tabs.tabs.find((item) => item.id === tabs.activeTabId);
  const repoIds =
    tab?.kind === 'repos'
      ? repos.filter((repo) => !tab.hiddenRepos?.includes(repo.id)).map((repo) => repo.id)
      : activeRepoId
        ? [activeRepoId]
        : [];
  for (const id of repoIds) forgetHistory(id);
  hostRpc().emit('ui.refresh', { repoIds });
  window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
}

/** A file's, folder's or lines' history in a new tab (asked for by the host). */
function openHistoryFromHost(command: string, args: unknown): void {
  const { repoId, path, start, end, rev } = (args ?? {}) as Record<string, unknown>;
  if (typeof repoId !== 'string' || repoId !== useApp.getState().activeRepoId) return;
  if (typeof path !== 'string' || (rev !== undefined && typeof rev !== 'string')) return;
  const scope: RefScope = rev ? { type: 'refs', refs: [rev] } : { type: 'head' };
  const name = path.slice(path.lastIndexOf('/') + 1) || 'Repository';
  if (command === 'openFileHistory') {
    useApp.getState().addTab({ kind: 'log', title: name, view: { scope, paths: path ? [path] : undefined } });
    return;
  }
  const lines = { path, start, end };
  if (!isLineRange(lines)) return;
  useApp.getState().addTab({
    kind: 'log',
    title: lines.start === lines.end ? `${name}:${lines.start}` : `${name}:${lines.start}–${lines.end}`,
    view: { scope, lines },
  });
}

/**
 * Shows a commit in a log tab: the active one, else the first one, else a new "All" tab. The
 * uncommitted changes (the all-zero ID) go to a tab that has their row: the history of chosen
 * branches, of a file or of lines has none. `show` says how much of it to bring into view.
 */
export function showInLog(repoId: string, sha: string, show?: RevealShow): void {
  const { tabs, activateTab, addTab } = useApp.getState();
  const uncommitted = isWorkingTreeSha(sha);
  const fits = (tab: TabModel | undefined): boolean =>
    tab?.kind === 'log' && !(uncommitted && tab.view && !viewShowsWorkingTree(tab.view));
  if (!fits(tabs.tabs.find((tab) => tab.id === tabs.activeTabId))) {
    const log = tabs.tabs.find(fits);
    if (log) activateTab(log.id);
    // Without one the reveal would wait, then happen whenever a log tab next opens.
    else addTab({ kind: 'log', title: 'All', view: { scope: { type: 'all' } } });
  }
  requestReveal(repoId, sha, show);
}

/** Keep the filtered tab intact. A typed search can also filter an otherwise plain All tab. */
export function revealInAll(repoId: string, sha: string, backTo?: string): void {
  const { tabs, activateTab, addTab } = useApp.getState();
  const scope = { type: 'all' } as const;
  const existing =
    !backTo &&
    plainLogTab(
      tabs.tabs.filter((t) => t.id !== tabs.activeTabId && !t.view?.firstParent && !t.view?.noMerges),
      scope,
    );
  if (existing) activateTab(existing.id);
  else addTab({ kind: 'log', title: 'All', view: { scope } });
  requestReveal(repoId, sha, 'blame', backTo ?? tabs.activeTabId);
}

/** Brings a log tab to the front (the history editor shows in one), opening one if there is none. */
export function showLogTab(): void {
  const { tabs, activateTab, addTab } = useApp.getState();
  if (tabs.tabs.find((tab) => tab.id === tabs.activeTabId)?.kind === 'log') return;
  const log = tabs.tabs.find((tab) => tab.kind === 'log');
  if (log) activateTab(log.id);
  else addTab({ kind: 'log', title: 'All', view: { scope: { type: 'all' } } });
}

/** Activates the Branches tab, opening one if there is none; its search box takes keyboard focus. */
export function showBranches(): void {
  focusWhenShown('branches');
  const { tabs, activateTab, addTab } = useApp.getState();
  const existing = tabs.tabs.find((tab) => tab.kind === 'branches');
  if (existing) activateTab(existing.id);
  else addTab({ kind: 'branches', title: 'Branches' });
}

/** Activates the Stashes tab, opening one if there is none; its list takes keyboard focus. */
export function showStashes(): void {
  focusWhenShown('stashes');
  const { tabs, activateTab, addTab } = useApp.getState();
  const existing = tabs.tabs.find((tab) => tab.kind === 'stashes');
  if (existing) activateTab(existing.id);
  else addTab({ kind: 'stashes', title: 'Stashes' });
}

/**
 * Activates the Reflog tab, opening one if there is none; its list takes keyboard focus. With
 * `ref` (a branch's full name), the tab shows that branch's reflog; without, what it showed.
 */
export function showReflog(ref?: string): void {
  focusWhenShown('reflog');
  const { tabs, activateTab, addTab, updateTab } = useApp.getState();
  const existing = tabs.tabs.find((tab) => tab.kind === 'reflog');
  if (!existing) addTab({ kind: 'reflog', title: 'Reflog', reflog: ref });
  else {
    if (ref !== undefined) updateTab(existing.id, { reflog: ref });
    activateTab(existing.id);
  }
}

/** Brings the Console forward, with the cursor in its input: where a git command is typed. */
export function showConsoleInput(): void {
  focusWhenShown('console');
  useApp.getState().showConsole();
}

/** The host connection, for components outside the React tree (graph engine, menus). */
export function hostRpc(): HostConnection['rpc'] {
  if (!host) throw new Error('Not connected');
  return host.rpc;
}

export interface AppStore {
  readonly phase: 'connecting' | 'ready' | 'error';
  readonly error?: string;
  readonly git?: GitInfo;
  readonly gitError?: string;
  readonly repos: readonly RepoSummary[];
  readonly activeRepoId?: string;
  /** The host still looks for repositories: none so far does not mean there is none. */
  readonly searching: boolean;
  readonly settings: Settings;
  readonly heads: Readonly<Record<string, HeadInfo>>;
  readonly consoleEntries: readonly ConsoleEntry[];
  readonly tabs: TabsState;
  /** The repository `tabs` belong to (after a switch, until its own tabs are loaded, another). */
  readonly tabsRepoId?: string;

  selectRepo(repoId: string): void;
  activateTab(tabId: string): void;
  closeTab(tabId: string): void;
  addTab(tab: Omit<TabModel, 'id'>): void;
  /** Changes a tab in place (its view options, comparison or title). */
  updateTab(tabId: string, patch: Partial<Omit<TabModel, 'id' | 'kind'>>): void;
  moveTab(tabId: string, toIndex: number): void;
  setTabOrder(order: readonly TabModel[]): void;
  showConsole(): void;
  /** Activates the Statistics tab (there is one at most), opening it if there is none. */
  showStatistics(): void;
  clearConsole(): void;
}

let host: HostConnection | undefined;

function persistTabs(repoId: string | undefined, tabs: TabsState): void {
  if (!host || !repoId) return;
  void host.rpc.call('storage.set', { key: `tabs:${repoId}`, value: tabs }).catch(() => undefined);
}

export const useApp = create<AppStore>()((set, get) => {
  const updateTabs = (next: TabsState) => {
    set({ tabs: next });
    persistTabs(get().tabsRepoId, next);
    // The tab every repository shows is saved apart, for all of them.
    noteSharedTab(next, (tab) => {
      void host?.rpc.call('storage.set', { key: SHARED_TAB_KEY, value: tab }).catch(() => undefined);
    });
  };

  return {
    phase: 'connecting',
    repos: [],
    searching: false,
    settings: DEFAULT_SETTINGS,
    heads: {},
    consoleEntries: [],
    tabs: defaultTabs(DEFAULT_SETTINGS.defaultTabs),

    selectRepo(repoId) {
      void host?.rpc.call('repo.select', { repoId });
    },

    activateTab(tabId) {
      const { tabs } = get();
      if (tabs.activeTabId !== tabId && tabs.tabs.some((tab) => tab.id === tabId)) {
        updateTabs({ ...tabs, activeTabId: tabId });
      }
    },

    closeTab(tabId) {
      const { tabs } = get();
      const index = tabs.tabs.findIndex((tab) => tab.id === tabId);
      if (index < 0 || tabs.tabs.length === 1) return;
      const remaining = tabs.tabs.filter((tab) => tab.id !== tabId);
      const activeTabId =
        tabs.activeTabId === tabId ? remaining[Math.min(index, remaining.length - 1)]!.id : tabs.activeTabId;
      updateTabs({ tabs: remaining, activeTabId });
    },

    addTab(tab) {
      const { tabs } = get();
      const created: TabModel = { ...tab, id: newTabId() };
      const consoleIndex = tabs.tabs.findIndex((t) => t.id === CONSOLE_TAB_ID);
      const list = [...tabs.tabs];
      list.splice(consoleIndex < 0 ? list.length : consoleIndex, 0, created);
      updateTabs({ tabs: list, activeTabId: created.id });
    },

    updateTab(tabId, patch) {
      const { tabs } = get();
      if (!tabs.tabs.some((tab) => tab.id === tabId)) return;
      updateTabs({
        ...tabs,
        tabs: tabs.tabs.map((tab) => (tab.id === tabId ? { ...tab, ...patch } : tab)),
      });
    },

    moveTab(tabId, toIndex) {
      const { tabs } = get();
      const from = tabs.tabs.findIndex((tab) => tab.id === tabId);
      if (from < 0) return;
      const list = [...tabs.tabs];
      const [moved] = list.splice(from, 1);
      list.splice(Math.max(0, Math.min(toIndex, list.length)), 0, moved!);
      updateTabs({ ...tabs, tabs: list });
    },

    setTabOrder(order) {
      const { tabs } = get();
      const ids = new Set(tabs.tabs.map((tab) => tab.id));
      if (order.length !== ids.size || !order.every((tab) => ids.has(tab.id))) return;
      updateTabs({ ...tabs, tabs: order });
    },

    showConsole() {
      const { tabs } = get();
      if (tabs.tabs.some((tab) => tab.id === CONSOLE_TAB_ID))
        updateTabs({ ...tabs, activeTabId: CONSOLE_TAB_ID });
      else updateTabs({ tabs: [...tabs.tabs, consoleTab()], activeTabId: CONSOLE_TAB_ID });
    },

    showStatistics() {
      const { tabs, activateTab, addTab } = get();
      const existing = tabs.tabs.find((tab) => tab.kind === 'stats');
      if (existing) activateTab(existing.id);
      else addTab({ kind: 'stats', title: 'Statistics' });
    },

    clearConsole() {
      set({ consoleEntries: [] });
      void host?.rpc.call('console.clear');
    },
  };
});

/**
 * Settles once the active repository's tabs are in place: those the view restores when it
 * loads (or reloads), or those of a repository switched to. Host commands wait for it: the host
 * sends one as soon as the view is ready, before its first load has answered.
 */
let tabsReady: Promise<void> = Promise.resolve();

/**
 * Settles once the active repository's tabs are loaded: after a switch, the new one's; after a
 * load that started while this waited, that one's too.
 */
export async function tabsLoaded(): Promise<void> {
  let loading: Promise<void>;
  do {
    loading = tabsReady;
    await loading;
  } while (loading !== tabsReady);
}

async function loadTabs(repoId: string | undefined): Promise<void> {
  const { settings } = useApp.getState();
  const stored =
    host && repoId
      ? await host.rpc.call('storage.get', { key: `tabs:${repoId}` }).catch(() => undefined)
      : undefined;
  // A quicker switch to yet another repository made these tabs moot.
  if (useApp.getState().activeRepoId !== repoId) return;
  useApp.setState({
    tabs: withSharedTab(restoreTabs(stored) ?? defaultTabs(settings.defaultTabs)),
    tabsRepoId: repoId,
  });
}

async function refreshHead(repoId: string): Promise<void> {
  if (!host) return;
  try {
    const { head } = await host.rpc.call('repo.state', { repoId });
    useApp.setState((state) => ({ heads: { ...state.heads, [repoId]: head } }));
  } catch {
    // The repository may have been closed meanwhile.
  }
}

function upsertConsole(entry: ConsoleEntry): void {
  useApp.setState((state) => {
    const entries = state.consoleEntries;
    const index = entries.findIndex((existing) => existing.id === entry.id);
    let next: ConsoleEntry[];
    if (index >= 0) {
      next = entries.slice();
      next[index] = entry;
    } else {
      next =
        entries.length >= MAX_CONSOLE_ENTRIES
          ? entries.slice(entries.length - MAX_CONSOLE_ENTRIES + 1)
          : entries.slice();
      next.push(entry);
    }
    return { consoleEntries: next };
  });
}

/** Connects the store to the host: initial load plus live events. */
export async function connectStore(connection: HostConnection): Promise<void> {
  host = connection;
  const { rpc } = connection;

  rpc.on('repos.changed', ({ repos, activeRepoId }) => {
    const previous = useApp.getState().activeRepoId;
    const open = new Set(repos.map((repo) => repo.id));
    for (const repo of useApp.getState().repos) if (!open.has(repo.id)) forgetHistory(repo.id);
    useApp.setState({ repos, activeRepoId });
    if (activeRepoId && activeRepoId !== previous) {
      tabsReady = loadTabs(activeRepoId);
      void refreshHead(activeRepoId);
    }
  });
  rpc.on('repos.searching', ({ searching }) => useApp.setState({ searching }));
  rpc.on('repo.changed', ({ repoId, kinds }) => {
    if (kinds.includes('history') || kinds.includes('config') || kinds.includes('mailmap'))
      forgetHistory(repoId);
    if (kinds.includes('head') || kinds.includes('refs')) void refreshHead(repoId);
  });
  rpc.on('console.entry', upsertConsole);
  rpc.on('settings.changed', (settings) => useApp.setState({ settings }));
  rpc.on('command.run', ({ command, args }) => {
    if (command === 'showConsole') void tabsLoaded().then(() => useApp.getState().showConsole());
    else if (command === 'runGitCommand') void tabsLoaded().then(showConsoleInput);
    else if (command === 'showStatistics') void tabsLoaded().then(() => useApp.getState().showStatistics());
    else if (command === 'refresh') refreshView();
    else if (command === 'revealCommit') {
      const { repoId, sha } = (args ?? {}) as { repoId?: string; sha?: string };
      if (typeof repoId !== 'string' || typeof sha !== 'string') return;
      void tabsLoaded().then(() => {
        if (useApp.getState().activeRepoId === repoId) showInLog(repoId, sha, 'blame');
      });
    } else if (command === 'openFileHistory' || command === 'openLineHistory') {
      void tabsLoaded().then(() => openHistoryFromHost(command, args));
    } else if (command === 'openCompare') {
      const { repoId, a, b } = (args ?? {}) as { repoId?: unknown; a?: unknown; b?: unknown };
      if (typeof repoId !== 'string' || typeof a !== 'string' || typeof b !== 'string') return;
      void tabsLoaded().then(() => {
        if (useApp.getState().activeRepoId !== repoId) return;
        const compare = { a, b, mode: 'three-dot' as const };
        useApp.getState().addTab({ kind: 'compare', title: compareTitle(compare), compare });
      });
    }
  });
  // A (re)load restores the tabs: commands that come meanwhile wait for it (see tabsLoaded).
  rpc.on('app.resync', () => {
    tabsReady = initialize();
  });

  async function initialize(): Promise<void> {
    mark('init');
    try {
      // Nothing else is waited for: what the host says from now on (a repository it found) is
      // newer, and must not be replaced by this answer afterwards.
      const init = await rpc.call('app.init');
      if (init.activeRepoId) void refreshHead(init.activeRepoId);
      adoptSharedTab(init.sharedTab);
      // Views mount once, with the restored tabs (mounting the defaults first would start a
      // log load that is thrown away a moment later).
      const tabs = withSharedTab(restoreTabs(init.tabs) ?? defaultTabs(init.settings.defaultTabs));
      useApp.setState({
        phase: 'ready',
        git: init.git,
        gitError: init.gitError,
        repos: init.repos,
        activeRepoId: init.activeRepoId,
        searching: init.searching,
        settings: init.settings,
        consoleEntries: init.consoleEntries.slice(-MAX_CONSOLE_ENTRIES),
        tabs,
        tabsRepoId: init.activeRepoId,
      });
      mark('ready');
    } catch (error) {
      useApp.setState({ phase: 'error', error: errorText(error) });
    }
  }

  tabsReady = initialize();
  await tabsReady;
}
