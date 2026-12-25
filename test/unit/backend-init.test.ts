import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../../src/core/backend/backend';
import type { Platform } from '../../src/core/backend/platform';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import type { Repository } from '../../src/core/repo/repository';
import { DEFAULT_SETTINGS } from '../../src/shared/models';
import type { HostApi, HostEvents, WebviewApi, WebviewEvents } from '../../src/shared/protocol';
import { createTransportPair, RpcEndpoint } from '../../src/shared/rpc';

const summary = { id: '/work/aurora', root: '/work/aurora', name: 'aurora' };
const aurora = { ...summary, summary: () => summary } as unknown as Repository;

describe('what a view starts from', () => {
  let stored: Record<string, unknown>;
  let registry: RepositoryRegistry;
  let backend: Backend;
  let view: RpcEndpoint<WebviewApi, HostApi, WebviewEvents, HostEvents>;

  beforeEach(() => {
    stored = {};
    registry = new RepositoryRegistry();
    const platform = {
      getSettings: () => DEFAULT_SETTINGS,
      onDidChangeSettings: () => ({ dispose: () => undefined }),
      storageGet: (key: string) => stored[key],
    } as unknown as Platform;
    backend = new Backend({ platform, registry, console: new ConsoleLog() });
    const [host, webview] = createTransportPair();
    view = new RpcEndpoint(webview);
    backend.connect(host);
  });
  afterEach(() => {
    backend.dispose();
    registry.dispose();
  });

  it('comes in one answer: repositories, settings, tabs and the console', async () => {
    stored['ui:tabs:/work/aurora'] = 'its tabs';
    stored['ui:tabs:shared'] = 'the shared tab';
    registry.add(aurora);
    expect(await view.call('app.init')).toMatchObject({
      repos: [summary],
      activeRepoId: summary.id,
      searching: false,
      settings: DEFAULT_SETTINGS,
      tabs: 'its tabs',
      sharedTab: 'the shared tab',
      consoleEntries: [],
    });
  });

  it('says whether repositories are still looked for, and when that is over', async () => {
    const said: string[] = [];
    view.on('repos.changed', ({ repos }) => said.push(`open: ${repos.length}`));
    view.on('repos.searching', ({ searching }) => said.push(`searching: ${searching}`));
    backend.setSearching(true);
    expect(await view.call('app.init')).toMatchObject({ repos: [], searching: true });
    registry.add(aurora);
    backend.setSearching(false);
    backend.setSearching(false);
    // The list of repositories is not sent again for it: views would load what they show anew.
    await expect.poll(() => said).toEqual(['searching: true', 'open: 1', 'searching: false']);
  });
});
