import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { GitError } from '../../src/core/git/errors';
import { pathKind, readEarlierNames } from '../../src/core/log/follow';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import { GraphTopology, type TopologyChunk } from '../../src/shared/graph/topology';
import type { SearchResult, ViewConfig } from '../../src/shared/models';
import type { LogOpenResult } from '../../src/shared/protocol';
import type { RpcMessage, RpcTransport } from '../../src/shared/rpc';
import { ANY_FILE_NAME, TestRepo } from '../fixtures/repoBuilder';

/** A webview as the backend sees it: calls methods and collects events. */
class View implements RpcTransport {
  readonly events: { event: string; payload: unknown }[] = [];
  private handler: ((message: RpcMessage) => void) | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, (message: RpcMessage) => void>();

  send(message: RpcMessage): void {
    if (message.kind === 'evt') this.events.push({ event: message.event, payload: message.payload });
    else if (message.kind === 'res') this.pending.get(message.id)?.(message);
  }

  onMessage(handler: (message: RpcMessage) => void): () => void {
    this.handler = handler;
    return () => (this.handler = undefined);
  }

  call<T>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (message) => {
        if (message.kind !== 'res') return;
        if (message.ok) resolve(message.result as T);
        else reject(new Error(message.error.message));
      });
      this.handler?.({ kind: 'req', id, method, params });
    });
  }

  /** An event of a log, once the backend sent it. */
  async event<T>(name: string, logId: number): Promise<T> {
    const find = () =>
      this.events.find((e) => e.event === name && (e.payload as { logId: number }).logId === logId)?.payload;
    for (let i = 0; i < 500 && !find(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    return find() as T;
  }

  /** The earlier names git found for a log's file. */
  async names(logId: number): Promise<readonly string[] | undefined> {
    return (await this.event<{ names: readonly string[] } | undefined>('log.names', logId))?.names;
  }

  /** The rows of a log, once git finished streaming it. */
  async rows(logId: number, oidBytes: number): Promise<{ sha: string; parents: string[] }[]> {
    await this.event('log.end', logId);
    const topology = new GraphTopology(oidBytes);
    for (const { event, payload } of this.events)
      if (event === 'log.chunk' && (payload as TopologyChunk).logId === logId)
        topology.appendChunk(payload as TopologyChunk);
    return Array.from({ length: topology.rowCount }, (_, row) => ({
      sha: topology.oidHex(row),
      parents: Array.from({ length: topology.parentCount(row) }, (_, index) =>
        topology.oidHexOfId(topology.parentId(row, index)),
      ),
    }));
  }
}

/** Enough lines for git to know the file again after it was renamed and edited. */
function text(...extra: string[]): string {
  return [...Array.from({ length: 12 }, (_, index) => `line ${index + 1}`), ...extra].join('\n') + '\n';
}

describe('file history across renames (real git)', () => {
  let test: TestRepo;
  let backend: Backend | undefined;
  let registry: RepositoryRegistry | undefined;

  afterEach(async () => {
    backend?.dispose();
    backend = undefined;
    await test.dispose();
  });

  /** The repository as the core opens it. */
  async function repository(): Promise<Repository> {
    return (await Repository.open(test.runner, test.path))!;
  }

  /** A backend with the repository open, and a view connected to it. */
  async function open(): Promise<{ view: View; repoId: string }> {
    registry = new RepositoryRegistry();
    backend = new Backend({ platform: new HarnessPlatform(), registry, console: new ConsoleLog() });
    backend.setGit(test.runner);
    const repo = await repository();
    registry.add(repo);
    const view = new View();
    backend.connect(view);
    return { view, repoId: repo.id };
  }

  const history = (path: string, more: Partial<ViewConfig> = {}): ViewConfig => ({
    scope: { type: 'head' },
    paths: [path],
    ...more,
  });

  const HEAD = { args: ['--end-of-options', 'HEAD'] };

  /** a.txt, edited, renamed to b.txt, edited: the commits oldest first. */
  async function renamedOnce(): Promise<string[]> {
    test = await TestRepo.create();
    const added = await test.commit('add a', { files: { 'a.txt': text() } });
    const edited = await test.commit('edit a', { files: { 'a.txt': text('one') } });
    await test.commit('something else', { files: { 'other.txt': 'other\n' } });
    await test.git('mv', 'a.txt', 'b.txt');
    const renamed = await test.commit('rename a to b', { files: {} });
    const last = await test.commit('edit b', { files: { 'b.txt': text('one', 'two') } });
    return [added, edited, renamed, last];
  }

  it('finds the name a file had before it was renamed', async () => {
    await renamedOnce();
    const repo = await repository();
    expect(await readEarlierNames(repo, HEAD, 'b.txt')).toEqual(['a.txt']);
    // The old name has none before it, and a file that was never renamed has none.
    expect(await readEarlierNames(repo, HEAD, 'a.txt')).toEqual([]);
    expect(await readEarlierNames(repo, HEAD, 'other.txt')).toEqual([]);
    expect(await readEarlierNames(repo, HEAD, 'missing.txt')).toEqual([]);
  });

  it('opens the history at once, then tells the names: the log opened again goes on before the rename', async () => {
    const [added, edited, renamed, last] = await renamedOnce();
    const { view, repoId } = await open();

    // Nothing is known yet: the log is the path's own, and git looks for earlier names meanwhile.
    const first = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(first.file).toEqual({ names: [], pending: true });
    expect(await view.rows(first.logId, first.oidBytes)).toEqual([
      { sha: last, parents: [renamed] },
      { sha: renamed, parents: [] },
    ]);
    expect(await view.names(first.logId)).toEqual(['a.txt']);

    // Opened again, the log includes them, connected across the rename; nothing is looked for.
    const second = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(second.file).toEqual({ names: ['a.txt'], pending: false });
    expect(await view.rows(second.logId, second.oidBytes)).toEqual([
      { sha: last, parents: [renamed] },
      { sha: renamed, parents: [edited] },
      { sha: edited, parents: [added] },
      { sha: added, parents: [] },
    ]);
    const told = view.events.filter((e) => e.event === 'log.names').map((e) => e.payload);
    expect(told).toEqual([{ logId: first.logId, names: ['a.txt'] }]);

    // A search of the history finds commits from before the rename too, unless it does not follow.
    const search = (searched: ViewConfig) =>
      view.call<SearchResult>('log.search', { repoId, view: searched, query: { message: 'edit a' } });
    expect((await search(history('b.txt'))).shas).toEqual([edited]);
    expect((await search(history('b.txt', { follow: false }))).shas).toEqual([]);
  });

  it('looks again once the repository changed, opening with the names it knew', async () => {
    await renamedOnce();
    const { view, repoId } = await open();
    const first = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(await view.names(first.logId)).toEqual(['a.txt']);

    // Renamed once more: the history of the new name starts from what the old one's knew.
    await test.git('mv', 'b.txt', 'c.txt');
    const again = await test.commit('rename b to c', { files: {} });
    registry!.notifyChange(repoId, ['head', 'refs']);
    const old = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(old.file).toEqual({ names: ['a.txt'], pending: true });
    expect(await view.names(old.logId)).toEqual(['a.txt']);

    const next = await view.call<LogOpenResult>('log.open', { repoId, view: history('c.txt') });
    expect(next.file).toEqual({ names: [], pending: true });
    expect(await view.names(next.logId)).toEqual(['b.txt', 'a.txt']);
    const full = await view.call<LogOpenResult>('log.open', { repoId, view: history('c.txt') });
    expect(full.file).toEqual({ names: ['b.txt', 'a.txt'], pending: false });
    const rows = await view.rows(full.logId, full.oidBytes);
    expect(rows[0]!.sha).toBe(again);
    expect(rows).toHaveLength(5);
  });

  it('keeps to the path when the view does not follow, and never follows a folder', async () => {
    const [, , renamed, last] = await renamedOnce();
    await test.commit('a folder', { files: { 'src/one.txt': text(), 'src/two.txt': 'two\n' } });
    await test.git('mv', 'src/one.txt', 'src/three.txt');
    await test.commit('rename inside the folder', { files: {} });
    const { view, repoId } = await open();

    const plain = await view.call<LogOpenResult>('log.open', {
      repoId,
      view: history('b.txt', { follow: false }),
    });
    // Still one file's history (it can follow), with nothing looked for.
    expect(plain.file).toEqual({ names: [], pending: false });
    expect((await view.rows(plain.logId, plain.oidBytes)).map((row) => row.sha)).toEqual([last, renamed]);

    for (const path of ['src', 'src/']) {
      const folder = await view.call<LogOpenResult>('log.open', { repoId, view: history(path) });
      expect(folder.file).toBeUndefined();
      expect(await view.rows(folder.logId, folder.oidBytes)).toHaveLength(2);
    }
    expect(view.events.filter((e) => e.event === 'log.names')).toEqual([]);

    const repo = await repository();
    expect(await pathKind(repo, 'HEAD', 'src')).toBe('folder');
    expect(await pathKind(repo, 'HEAD', 'src/three.txt')).toBe('file');
    expect(await pathKind(repo, 'HEAD', 'src/one.txt')).toBe('unknown');
    expect(await pathKind(repo, 'no-such-branch', 'src')).toBe('unknown');
    // A folder that is gone is told by what git lists for it: its files, never itself.
    await test.commit('remove the folder', { files: { 'src/two.txt': null, 'src/three.txt': null } });
    expect(await readEarlierNames(repo, HEAD, 'src')).toEqual([]);
  });

  it('follows a rename of a rename, and a file deleted since', async () => {
    await renamedOnce();
    await mkdir(join(test.path, 'lib'));
    await test.git('mv', 'b.txt', 'lib/c d.txt');
    await test.commit('rename b to lib/c d', { files: {} });
    await test.commit('edit c', { files: { 'lib/c d.txt': text('one', 'two', 'three') } });
    const repo = await repository();
    expect(await readEarlierNames(repo, HEAD, 'lib/c d.txt')).toEqual(['b.txt', 'a.txt']);

    await test.commit('delete c', { files: { 'lib/c d.txt': null } });
    expect(await pathKind(repo, 'HEAD', 'lib/c d.txt')).toBe('unknown');
    expect(await readEarlierNames(repo, HEAD, 'lib/c d.txt')).toEqual(['b.txt', 'a.txt']);
  });

  // Windows has no names with a star or a colon.
  it.runIf(ANY_FILE_NAME)('follows names git would read as patterns, exactly', async () => {
    test = await TestRepo.create();
    await test.commit('add', { files: { 'pages/[id].txt': text(), 'pages/i.txt': 'i\n' } });
    await test.git('mv', 'pages/[id].txt', 'pages/*.txt');
    await test.commit('rename to a star', { files: {} });
    await test.git('mv', 'pages/*.txt', ':top.txt');
    const renamed = await test.commit('rename to a colon', { files: {} });
    const other = await test.commit('edit the other file', { files: { 'pages/i.txt': 'i\ni\n' } });
    const { view, repoId } = await open();
    const first = await view.call<LogOpenResult>('log.open', { repoId, view: history(':top.txt') });
    // The path is a file: it is taken as it is spelled (as a pathspec, “:top.txt” means top.txt).
    expect((await view.rows(first.logId, first.oidBytes)).map((row) => row.sha)).toEqual([renamed]);
    expect(await view.names(first.logId)).toEqual(['pages/*.txt', 'pages/[id].txt']);
    const second = await view.call<LogOpenResult>('log.open', { repoId, view: history(':top.txt') });
    const rows = await view.rows(second.logId, second.oidBytes);
    // pages/i.txt matches both old names as patterns; its commit is not in the file's history.
    expect(rows.map((row) => row.sha)).not.toContain(other);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.sha).toBe(renamed);
  });

  it('does not follow a file that took an old name later', async () => {
    await renamedOnce();
    // An unrelated file, itself renamed, takes the name a.txt.
    const unrelated = Array.from({ length: 12 }, (_, index) => `other ${index}`).join('\n') + '\n';
    await test.commit('add z', { files: { 'z.txt': unrelated } });
    await test.git('mv', 'z.txt', 'a.txt');
    const taken = await test.commit('rename z to a', { files: {} });
    const repo = await repository();
    expect(await readEarlierNames(repo, HEAD, 'b.txt')).toEqual(['a.txt']);

    // Its commits under that name are in the history (they touch a name the file had)…
    const { view, repoId } = await open();
    const first = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(await view.names(first.logId)).toEqual(['a.txt']);
    const second = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    const rows = await view.rows(second.logId, second.oidBytes);
    expect(rows[0]!.sha).toBe(taken);
    // …but not those under the name it had before: z.txt is not followed.
    expect(rows).toHaveLength(5);
  });

  it('follows a rename on a branch that was merged, the graph connected through the merge', async () => {
    test = await TestRepo.create();
    const added = await test.commit('add a', { files: { 'a.txt': text() } });
    await test.checkoutNew('feature');
    await test.git('mv', 'a.txt', 'b.txt');
    const renamed = await test.commit('rename a to b', { files: {} });
    const onFeature = await test.commit('edit b', { files: { 'b.txt': text('feature') } });
    await test.checkout('main');
    const onMain = await test.commit('edit a on main', { files: { 'a.txt': `first\n${text()}` } });
    const merge = await test.merge('feature', { noFF: true });
    expect(await test.git('ls-files')).toBe('b.txt');

    const { view, repoId } = await open();
    const first = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(await view.names(first.logId)).toEqual(['a.txt']);
    const second = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(await view.rows(second.logId, second.oidBytes)).toEqual([
      { sha: merge, parents: [onMain, onFeature] },
      { sha: onFeature, parents: [renamed] },
      { sha: renamed, parents: [added] },
      { sha: onMain, parents: [added] },
      { sha: added, parents: [] },
    ]);
  });

  it('follows a rename a merge commit made itself', async () => {
    test = await TestRepo.create();
    const added = await test.commit('add a', { files: { 'a.txt': text() } });
    await test.checkoutNew('feature');
    const onFeature = await test.commit('edit a on feature', { files: { 'a.txt': text('feature') } });
    await test.checkout('main');
    const onMain = await test.commit('edit a on main', { files: { 'a.txt': `first\n${text()}` } });
    // The merge renames the file: no ordinary commit does.
    await test.git('merge', '--no-ff', '--no-commit', 'feature');
    await test.git('mv', 'a.txt', 'b.txt');
    const merge = await test.commit('Merge feature, renaming a to b', { files: {} });
    const last = await test.commit('edit b', { files: { 'b.txt': `first\n${text('feature', 'last')}` } });

    const repo = await repository();
    expect(await readEarlierNames(repo, HEAD, 'b.txt', { mayExist: true })).toEqual(['a.txt']);

    const { view, repoId } = await open();
    const first = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(await view.names(first.logId)).toEqual(['a.txt']);
    const second = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    expect(await view.rows(second.logId, second.oidBytes)).toEqual([
      { sha: last, parents: [merge] },
      { sha: merge, parents: [onMain, onFeature] },
      { sha: onFeature, parents: [added] },
      { sha: onMain, parents: [added] },
      { sha: added, parents: [] },
    ]);
  });

  it('stops at a file that started as a copy of another', async () => {
    test = await TestRepo.create();
    await test.commit('add a', { files: { 'a.txt': text() } });
    await test.commit('copy a to b', { files: { 'b.txt': text() } });
    await test.commit('edit both', { files: { 'a.txt': text('a'), 'b.txt': text('b') } });
    const repo = await repository();
    // a.txt goes on being a.txt: its history is not b.txt's.
    expect(await readEarlierNames(repo, HEAD, 'b.txt')).toEqual([]);
  });

  it('stops looking when the log is closed', async () => {
    await renamedOnce();
    const repo = await repository();
    const controller = new AbortController();
    controller.abort();
    const cancelled = await readEarlierNames(repo, HEAD, 'b.txt', { signal: controller.signal }).catch(
      (error: unknown) => error,
    );
    expect(cancelled).toBeInstanceOf(GitError);
    expect((cancelled as GitError).kind).toBe('cancelled');

    // Closed before git answered: no names are sent for it afterwards.
    const { view, repoId } = await open();
    const log = await view.call<LogOpenResult>('log.open', { repoId, view: history('b.txt') });
    await view.call('log.close', { logId: log.logId });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(view.events.filter((e) => e.event === 'log.names')).toEqual([]);
  });
});
