import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import type { Repository } from '../../src/core/repo/repository';
import { VscodePlatform } from '../../src/extension/vscodePlatform';
import { WebviewTransport } from '../../src/extension/webviews/transport';
import type { HostApi, HostEvents, WebviewApi, WebviewEvents } from '../../src/shared/protocol';
import { RpcEndpoint, type RpcMessage } from '../../src/shared/rpc';

// The extension's own platform and message path, with the little of VS Code they use here.
vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
    onDidChangeConfiguration: () => ({ dispose: () => undefined }),
  },
}));

const summary = { id: '/work/aurora', root: '/work/aurora', name: 'aurora' };
const aurora = { ...summary, summary: () => summary } as unknown as Repository;
const repoId = summary.id;

/** The workspace's storage: it is what outlives a window. */
function workspaceStorage() {
  const values = new Map<string, unknown>();
  return {
    values,
    get: (key: string) => values.get(key),
    update: (key: string, value: unknown) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
      return Promise.resolve();
    },
  };
}

/** The extension in a window: its backend, and views connected as VS Code connects them. */
function openWindow(storage: ReturnType<typeof workspaceStorage>) {
  const registry = new RepositoryRegistry();
  registry.add(aurora);
  const context = {
    workspaceState: storage,
    asAbsolutePath: (path: string) => path,
  } as unknown as vscode.ExtensionContext;
  const backend = new Backend({ platform: new VscodePlatform(context), registry, console: new ConsoleLog() });

  const openView = () => {
    const toPage = new Set<(message: RpcMessage) => void>();
    const toHost = new Set<(message: unknown) => void>();
    const shown = new Set<() => void>();
    const visibility = {
      visible: true,
      onDidChangeVisibility: (listener: () => void) => {
        shown.add(listener);
        return { dispose: () => shown.delete(listener) };
      },
    };
    const webview = {
      // As VS Code does it: a message arrives later, as a copy.
      postMessage: (message: RpcMessage) => {
        const copy = structuredClone(message);
        queueMicrotask(() => toPage.forEach((listener) => listener(copy)));
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        toHost.add(listener);
        return { dispose: () => toHost.delete(listener) };
      },
    } as unknown as vscode.Webview;
    backend.connect(new WebviewTransport(webview, visibility as never));
    const page = new RpcEndpoint<WebviewApi, HostApi, WebviewEvents, HostEvents>({
      send: (message) => {
        const copy = structuredClone(message);
        queueMicrotask(() => toHost.forEach((listener) => listener(copy)));
      },
      onMessage: (listener) => {
        toPage.add(listener);
        return () => toPage.delete(listener);
      },
    });
    const heard: string[] = [];
    page.on('draft.changed', (changed) => heard.push(`${changed.repoId}: ${changed.message}`));
    return {
      page,
      heard,
      setVisible: (visible: boolean) => {
        visibility.visible = visible;
        shown.forEach((listener) => listener());
      },
    };
  };
  const close = () => {
    backend.dispose();
    registry.dispose();
  };
  return { openView, close };
}

describe('the commit message the extension keeps', () => {
  const windows: { close(): void }[] = [];
  const open = (storage: ReturnType<typeof workspaceStorage>) => {
    const window = openWindow(storage);
    windows.push(window);
    return window;
  };
  afterEach(() => windows.splice(0).forEach((window) => window.close()));

  it('outlives the window, and goes once it is empty', async () => {
    const storage = workspaceStorage();
    const before = open(storage).openView();
    expect(await before.page.call('draft.get', { repoId })).toBe('');
    await before.page.call('draft.set', { repoId, message: 'Give the grid\n\nsome room' });

    const after = open(storage).openView();
    expect(await after.page.call('draft.get', { repoId })).toBe('Give the grid\n\nsome room');
    await after.page.call('draft.set', { repoId, message: '' });
    expect(await after.page.call('draft.get', { repoId })).toBe('');
    expect([...storage.values.keys()].filter((key) => key.includes('draft'))).toEqual([]);
  });

  it('is told to the other views, to a hidden one once it shows, and never to its writer', async () => {
    const window = open(workspaceStorage());
    const [panel, editor] = [window.openView(), window.openView()];
    editor.setVisible(false);
    await panel.page.call('draft.set', { repoId, message: 'One' });
    await panel.page.call('draft.set', { repoId, message: 'One two' });
    expect(editor.heard).toEqual([]);
    editor.setVisible(true);
    await expect.poll(() => editor.heard).toEqual([`${repoId}: One`, `${repoId}: One two`]);
    await editor.page.call('draft.set', { repoId, message: 'One two three' });
    await expect.poll(() => panel.heard).toEqual([`${repoId}: One two three`]);
    expect(editor.heard).toHaveLength(2);
  });

  it('answers its writer after what others wrote before, even while the storage is slow', async () => {
    const storage = workspaceStorage();
    storage.update = () => new Promise<void>(() => undefined);
    const window = open(storage);
    const [panel, editor] = [window.openView(), window.openView()];
    const order: string[] = [];
    editor.page.on('draft.changed', ({ message }) => order.push(message));
    void panel.page.call('draft.set', { repoId, message: 'Older' });
    await editor.page.call('draft.set', { repoId, message: 'Newer' }).then(() => order.push('answered'));
    expect(order).toEqual(['Older', 'answered']);
  });

  it('is text of a repository that is open', async () => {
    const view = open(workspaceStorage()).openView();
    await expect(view.page.call('draft.set', { repoId: '/elsewhere', message: 'x' })).rejects.toThrow();
    await expect(view.page.call('draft.set', { repoId, message: 7 as never })).rejects.toThrow('Not text');
  });
});
