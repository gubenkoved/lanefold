import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import { Emitter } from '../../src/core/util/emitter';
import type { BuiltinGitApi, BuiltinGitRepository } from '../../src/extension/builtinGit';
import { RepoDiscovery } from '../../src/extension/repoDiscovery';
import { TestRepo } from '../fixtures/repoBuilder';

// Use real Git roots. Only the extension host events and filesystem watchers are simulated.
const host = vi.hoisted(() => ({
  workspaceFolders: [] as vscode.WorkspaceFolder[],
  onDidChangeWorkspaceFolders: vi.fn(),
  watch: vi.fn(() => ({ dispose: vi.fn() })),
}));
vi.mock('vscode', () => ({ workspace: host }));
vi.mock('../../src/extension/repoWatcher', () => ({ watchRepository: host.watch }));

const uri = (fsPath: string) => ({ fsPath }) as vscode.Uri;
const folder = (path: string) => ({ uri: uri(path), index: 0, name: path });
const gitRepo = (path: string) => ({ rootUri: uri(path) });

describe('repository discovery in a multi-root workspace', () => {
  let test: TestRepo;
  let registry: RepositoryRegistry;
  let discovery: RepoDiscovery;
  let builtin: BuiltinGitApi;
  let opened: Emitter<BuiltinGitRepository>;
  let closed: Emitter<BuiltinGitRepository>;
  let change: (event: vscode.WorkspaceFoldersChangeEvent) => Promise<void>;
  let src: string;
  let docs: string;

  beforeEach(async () => {
    test = await TestRepo.create();
    src = join(test.path, 'src');
    docs = join(test.path, 'docs');
    await Promise.all([mkdir(src), mkdir(docs)]);
    registry = new RepositoryRegistry();
    host.workspaceFolders = [];
    host.watch.mockClear();
    host.onDidChangeWorkspaceFolders.mockImplementation((listener) => {
      change = listener;
      return { dispose() {} };
    });
    discovery = new RepoDiscovery(test.runner, registry, {
      info: vi.fn(),
      warn: vi.fn(),
    });
    opened = new Emitter();
    closed = new Emitter();
    builtin = {
      git: { path: 'git' },
      state: 'initialized',
      onDidChangeState: vi.fn(),
      repositories: [gitRepo(test.path)],
      onDidOpenRepository: opened.event,
      onDidCloseRepository: closed.event,
      getRepository: () => null,
      toGitUri: (uri) => uri,
    };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    discovery.dispose();
    registry.dispose();
    await test.dispose();
  });

  it('keeps the active nested repository, its data and its watcher when the outer folder closes', async () => {
    await test.git('-C', src, 'init', '-q');
    host.workspaceFolders = [folder(test.path), folder(src)];
    await discovery.start(undefined);
    registry.setActive(src);
    const active = registry.active;
    await change({ removed: [folder(test.path)], added: [] });
    expect(registry.all.map((r) => r.id)).toEqual([src]);
    expect(registry.active).toBe(active);
    expect(host.watch).toHaveBeenCalledTimes(2);
    await change({ removed: [folder(src)], added: [] });
    expect(registry.all).toEqual([]);
    for (const watcher of host.watch.mock.results) expect(watcher.value.dispose).toHaveBeenCalledTimes(1);
  });

  it('releases the parent repository only after its last subfolder closes', async () => {
    host.workspaceFolders = [folder(src), folder(docs)];
    await discovery.start(undefined);
    expect(host.watch).toHaveBeenCalledTimes(1);
    const watcher = host.watch.mock.results[0]!.value;
    await change({ removed: [folder(src)], added: [] });
    expect(registry.active?.id).toBe(test.path);
    expect(watcher.dispose).not.toHaveBeenCalled();
    await change({ removed: [folder(docs)], added: [] });
    expect(registry.all).toEqual([]);
    expect(watcher.dispose).toHaveBeenCalledTimes(1);
  });

  it('replaces a folder with a subfolder without briefly closing their repository', async () => {
    host.workspaceFolders = [folder(test.path)];
    await discovery.start(undefined);
    const changed = vi.fn();
    registry.onDidChangeRepos(changed);
    await change({ removed: [folder(test.path)], added: [folder(docs)] });
    expect(changed).not.toHaveBeenCalled();
    expect(host.watch).toHaveBeenCalledTimes(1);
  });

  it.each(['git', 'workspace'])('shares one watcher when %s closes first', async (first) => {
    host.workspaceFolders = [folder(test.path)];
    await discovery.start(builtin);
    const closeGit = () => closed.fire(gitRepo(test.path));
    const closeWorkspace = () => change({ removed: [folder(test.path)], added: [] });
    if (first === 'git') closeGit();
    else await closeWorkspace();
    expect(registry.active?.id).toBe(test.path);
    expect(host.watch).toHaveBeenCalledTimes(1);
    if (first === 'git') await closeWorkspace();
    else closeGit();
    expect(registry.all).toEqual([]);
    expect(host.watch.mock.results[0]!.value.dispose).toHaveBeenCalledTimes(1);
  });

  it('drops a Git-only repository on close, and watches it again on reopen', async () => {
    await discovery.start(builtin);
    closed.fire(gitRepo(test.path));
    expect(registry.all).toEqual([]);
    opened.fire(gitRepo(test.path));
    await expect.poll(() => registry.active?.id).toBe(test.path);
    expect(host.watch).toHaveBeenCalledTimes(2);
  });

  it('moves a workspace folder to its new Git root after initialization', async () => {
    host.workspaceFolders = [folder(src)];
    await discovery.start(undefined);
    expect(registry.active?.id).toBe(test.path);
    await test.git('-C', src, 'init', '-q');
    await discovery.open(src);
    expect(registry.all.map((r) => r.id)).toEqual([src]);
    expect(host.watch.mock.results[0]!.value.dispose).toHaveBeenCalledTimes(1);
  });

  it('shares an in-flight lookup with an explicit open that outlives the workspace folder', async () => {
    host.workspaceFolders = [folder(test.path)];
    const lookup = vi.spyOn(Repository, 'open');
    const started = discovery.start(undefined);
    const explicit = discovery.open(test.path);
    await change({ removed: [folder(test.path)], added: [] });
    await started;
    expect((await explicit)?.id).toBe(test.path);
    expect(registry.active?.id).toBe(test.path);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('releases an explicitly opened worktree if Git closes it after deletion', async () => {
    await test.commit('start');
    const linked = test.path + '-linked';
    await test.git('worktree', 'add', '-q', '--detach', linked);
    await discovery.start({ ...builtin, repositories: [gitRepo(linked)] });
    await discovery.open(linked);
    expect(registry.active?.id).toBe(linked);
    await test.git('worktree', 'remove', linked);
    closed.fire(gitRepo(linked));
    expect(registry.all).toEqual([]);
  });

  it('keeps an explicitly opened repository after built-in Git closes it', async () => {
    await discovery.start(builtin);
    const repo = registry.active;
    await discovery.open(test.path);
    closed.fire(gitRepo(test.path));
    expect(registry.active).toBe(repo);
    expect(host.watch).toHaveBeenCalledTimes(1);
  });

  it('has searched the workspace once the built-in scan is over and what it found is open', async () => {
    // The folder itself is no repository: only the scan finds the one inside it.
    const outer = await mkdtemp(join(tmpdir(), 'lanefold-outer-'));
    try {
      const inner = join(outer, 'inner');
      await test.git('init', '-q', inner);
      host.workspaceFolders = [folder(outer)];
      const state = new Emitter<'uninitialized' | 'initialized'>();
      await discovery.start({
        ...builtin,
        state: 'uninitialized',
        onDidChangeState: state.event,
        repositories: [],
      });
      const over = vi.fn();
      const searched = discovery.searched().then(over);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(over).not.toHaveBeenCalled();
      opened.fire(gitRepo(inner));
      state.fire('initialized');
      await searched;
      expect(registry.all.map((repo) => repo.id)).toEqual([inner]);
    } finally {
      await rm(outer, { recursive: true, force: true });
    }
  });

  it('has searched once its own lookups are over when there is no scan to wait for', async () => {
    host.workspaceFolders = [folder(test.path)];
    void discovery.start(builtin);
    await discovery.searched();
    expect(registry.active?.id).toBe(test.path);
  });

  it.each(['workspace', 'git', 'dispose'])('ignores a pending lookup after %s closes', async (source) => {
    const repo = await Repository.open(test.runner, test.path);
    let finish!: (repo: Repository | undefined) => void;
    vi.spyOn(Repository, 'open').mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    if (source !== 'git') host.workspaceFolders = [folder(src)];
    const started = discovery.start(source === 'git' ? builtin : undefined);
    if (source === 'git') closed.fire(gitRepo(test.path));
    else if (source === 'workspace') await change({ removed: [folder(src)], added: [] });
    else discovery.dispose();
    finish(repo);
    await started;
    expect(registry.all).toEqual([]);
    expect(host.watch).not.toHaveBeenCalled();
  });
});
