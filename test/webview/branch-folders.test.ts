import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as BranchFolders from '../../src/webview/state/branchFolders';

const KEY = 'branch-folders:repo';
const NPM = 'remote:origin:/npm';

/** What the host keeps, and an answer to the first question for it that can be held back. */
let stored: Record<string, unknown>;
let answer: Promise<void>;
let folders: typeof BranchFolders;

const call = vi.fn(async (method: string, { key, value }: { key: string; value?: unknown }) => {
  if (method === 'storage.set') stored[key] = value;
  else {
    const before = stored[key];
    await answer;
    return before;
  }
});
vi.mock('../../src/webview/state/store', () => ({ hostRpc: () => ({ call }) }));

/** The page's storage, with what was folded when all repositories shared it. */
const shared = (ids: readonly string[]) =>
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(ids) });

describe('the folders of the branches pane', () => {
  beforeEach(async () => {
    vi.resetModules();
    stored = {};
    answer = Promise.resolve();
    shared([]);
    folders = await import('../../src/webview/state/branchFolders');
  });
  afterEach(() => vi.unstubAllGlobals());

  const kept = (ids: readonly string[]) => vi.waitFor(() => expect(stored[KEY]).toEqual(ids));

  it('are kept for each repository on its own', async () => {
    folders.turnFolders('repo', [NPM, 'local/docs'], true);
    folders.turnFolders('other', ['local/docs'], true);
    await kept([NPM, 'local/docs']);
    folders.turnFolders('repo', ['local/docs'], false);
    await kept([NPM]);
    expect(stored['branch-folders:other']).toEqual(['local/docs']);
  });

  it('turned before what is stored is known add to it', async () => {
    stored[KEY] = ['local/docs'];
    let release = () => {};
    answer = new Promise((resolve) => (release = resolve));
    folders.turnFolders('repo', [NPM], true);
    expect(stored[KEY]).toEqual(['local/docs']);
    release();
    await kept(['local/docs', NPM]);
  });

  it('start with the local ones that were folded for all repositories at once', async () => {
    shared(['tags', 'local/release', 'remote:origin:/feature']);
    folders.turnFolders('repo', [NPM], true);
    await kept(['local/release', NPM]);
  });

  it('can be turned where nothing can be read', async () => {
    answer = Promise.reject(new Error('gone'));
    folders.turnFolders('repo', [NPM], true);
    await kept([NPM]);
  });
});
