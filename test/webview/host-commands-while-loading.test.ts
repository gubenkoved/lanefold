import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/models';
import type { HostConnection } from '../../src/webview/bridge/host';
import type * as Store from '../../src/webview/state/store';

/*
 * The host sends a command as soon as a view says it is ready ("ui.ready"), which the view says
 * the moment its script starts: before its first load (app.init) has answered. That is how the
 * first File History in a window reaches the panel it just opened. The command must still land
 * once the view has loaded, not be dropped or replaced by the tabs the load restores.
 *
 * The same goes for what the host finds out meanwhile: a repository it opens while the view loads
 * is newer than the load's answer, which must not take it away again.
 */

type Handler = (payload: unknown) => void;

/** A host the test answers by hand: what the view asked for waits until then. */
function fakeHost() {
  const handlers = new Map<string, Handler[]>();
  const waiting = new Map<string, ((value: unknown) => void)[]>();
  const rpc = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return { dispose: () => undefined };
    },
    emit: () => undefined,
    call: (method: string) =>
      new Promise((resolve) => waiting.set(method, [...(waiting.get(method) ?? []), resolve])),
  };
  return {
    connection: {
      kind: 'vscode',
      bootstrap: { host: 'vscode' },
      rpc,
      getState: () => undefined,
      setState: () => undefined,
    } as unknown as HostConnection,
    /** An event from the host, such as a command. */
    send(event: string, payload: unknown) {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
    /** Answers every call to `method` made so far. */
    answer(method: string, value: unknown) {
      for (const resolve of waiting.get(method)?.splice(0) ?? []) resolve(value);
    },
  };
}

/** The view's first load answered: repository `repo` is the active one, its tabs the defaults. */
function load(host: ReturnType<typeof fakeHost>) {
  host.answer('app.init', { ...INIT, activeRepoId: 'repo' });
  host.answer('storage.get', undefined);
}

/** The load's answer while no repository is open yet. */
const INIT = { repos: [], searching: true, settings: DEFAULT_SETTINGS, consoleEntries: [] };

/** A fresh store module per test: its state (and the host it talks to) is module-wide. */
let store: typeof Store;

beforeEach(async () => {
  vi.resetModules();
  store = await import('../../src/webview/state/store');
});

const activeTab = () => {
  const { tabs } = store.useApp.getState().tabs;
  return tabs.find((tab) => tab.id === store.useApp.getState().tabs.activeTabId);
};

describe('a command the host sends while the view is still loading', () => {
  it("opens a file's history once the view has loaded", async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    host.send('command.run', { command: 'openFileHistory', args: { repoId: 'repo', path: 'src/a.ts' } });
    load(host);
    await connected;
    await vi.waitFor(() => expect(activeTab()).toMatchObject({ kind: 'log', title: 'a.ts' }));
    expect(activeTab()?.view?.paths).toEqual(['src/a.ts']);
    // The restored tabs are all there too: the history tab came after them, not instead.
    expect(store.useApp.getState().tabs.tabs.map((tab) => tab.title)).toEqual([
      'All',
      'HEAD',
      'a.ts',
      'Console',
    ]);
  });

  it('opens the history of lines once the view has loaded', async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    host.send('command.run', {
      command: 'openLineHistory',
      args: { repoId: 'repo', path: 'src/a.ts', start: 3, end: 7 },
    });
    load(host);
    await connected;
    await vi.waitFor(() => expect(activeTab()).toMatchObject({ kind: 'log', title: 'a.ts:3–7' }));
  });

  it('shows the statistics once the view has loaded', async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    host.send('command.run', { command: 'showStatistics' });
    load(host);
    await connected;
    await vi.waitFor(() => expect(activeTab()).toMatchObject({ kind: 'stats' }));
  });

  it('shows the Git Console once the view has loaded', async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    host.send('command.run', { command: 'showConsole' });
    load(host);
    await connected;
    await vi.waitFor(() => expect(activeTab()).toMatchObject({ title: 'Console' }));
  });

  it('waits for a reload the host asks for meanwhile (git found after the view loaded)', async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    load(host);
    await connected;
    host.send('app.resync', {});
    host.send('command.run', { command: 'openFileHistory', args: { repoId: 'repo', path: 'src/b.ts' } });
    load(host);
    await vi.waitFor(() => expect(activeTab()).toMatchObject({ kind: 'log', title: 'b.ts' }));
  });

  it('is dropped when it names a repository that is not the active one', async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    host.send('command.run', { command: 'openFileHistory', args: { repoId: 'other', path: 'src/a.ts' } });
    load(host);
    await connected;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.useApp.getState().tabs.tabs.map((tab) => tab.title)).toEqual(['All', 'HEAD', 'Console']);
  });
});

describe('a repository the host finds while the view is still loading', () => {
  const found = {
    repos: [{ id: 'repo', root: '/repo', name: 'repo', gitDir: '/repo/.git', commonDir: '/repo/.git' }],
    activeRepoId: 'repo',
  };
  const shown = () => {
    const { phase, repos, activeRepoId } = store.useApp.getState();
    return { phase, repos: repos.map((repo) => repo.id), activeRepoId };
  };
  const opened = { phase: 'ready', repos: ['repo'], activeRepoId: 'repo' };

  it('stays when it is found right after the load was answered', async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    host.answer('app.init', INIT);
    // The answer has arrived; whatever else the view may have asked for has not.
    await new Promise((resolve) => setTimeout(resolve));
    host.send('repos.changed', found);
    host.answer('console.history', []);
    host.answer('storage.get', undefined);
    await connected;
    expect(shown()).toEqual(opened);
  });

  it('stays when git was found after the view loaded, and the view loads once more', async () => {
    const host = fakeHost();
    const connected = store.connectStore(host.connection);
    host.answer('app.init', INIT);
    host.answer('console.history', []);
    host.answer('storage.get', undefined);
    await connected;
    expect(store.useApp.getState()).toMatchObject({ phase: 'ready', repos: [], searching: true });

    host.send('app.resync', {});
    host.answer('app.init', INIT);
    await new Promise((resolve) => setTimeout(resolve));
    host.send('repos.changed', found);
    host.answer('console.history', []);
    host.answer('storage.get', undefined);
    await store.tabsLoaded();
    expect(shown()).toEqual(opened);
    host.send('repos.searching', { searching: false });
    expect(store.useApp.getState().searching).toBe(false);
  });
});
