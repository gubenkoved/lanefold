import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import type { RpcMessage, RpcTransport } from '../../src/shared/rpc';
import { TestRepo } from '../fixtures/repoBuilder';

/** A webview as the backend sees it: calls methods. */
class View implements RpcTransport {
  private handler: ((message: RpcMessage) => void) | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, (message: RpcMessage) => void>();

  send(message: RpcMessage): void {
    if (message.kind === 'res') this.pending.get(message.id)?.(message);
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
}

describe('file.open: the working-tree file, or a version of it (real git)', () => {
  let test: TestRepo;
  let backend: Backend;
  let platform: HarnessPlatform;
  let view: View;
  let first: string;

  beforeEach(async () => {
    test = await TestRepo.create();
    first = await test.commit('first', { files: { 'a.txt': 'a\n', 'old.txt': 'old\n', 'b.txt': 'b\n' } });
    await test.git('mv', 'old.txt', 'new.txt');
    await test.commit('second', { files: { 'b.txt': null } });
    platform = new HarnessPlatform();
    const registry = new RepositoryRegistry();
    backend = new Backend({ platform, registry, console: new ConsoleLog() });
    backend.setGit(test.runner);
    registry.add((await Repository.open(test.runner, test.path))!);
    view = new View();
    backend.connect(view);
  });

  afterEach(async () => {
    backend.dispose();
    await test.dispose();
  });

  const open = (path: string, rev?: string) => view.call<void>('file.open', { repoId: test.path, path, rev });

  it('opens the file as it is now', async () => {
    await open('a.txt');
    expect(platform.openedDiffs).toEqual([{ repo: test.path, title: 'open a.txt', right: 'WORKTREE:a.txt' }]);
  });

  it('says so when the working tree has no such file: renamed or deleted since', async () => {
    for (const path of ['old.txt', 'b.txt'])
      await expect(open(path)).rejects.toThrow(`${path} is not in the working tree`);
    expect(platform.openedDiffs).toEqual([]);
  });

  it('does not open a folder that took the file’s place', async () => {
    await mkdir(join(test.path, 'gone.txt'));
    await expect(open('gone.txt')).rejects.toThrow('gone.txt is not in the working tree');
  });

  it('opens a version from a commit whatever the working tree has', async () => {
    await open('b.txt', first);
    expect(platform.openedDiffs).toEqual([{ repo: test.path, title: 'open b.txt', right: `${first}:b.txt` }]);
  });
});
