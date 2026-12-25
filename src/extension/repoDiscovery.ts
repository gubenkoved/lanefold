import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vscode from 'vscode';
import type { GitRunner } from '../core/git/runner';
import type { RepositoryRegistry } from '../core/repo/registry';
import { Repository } from '../core/repo/repository';
import { paths } from '../core/util/paths';
import type { BuiltinGitApi } from './builtinGit';
import { watchRepository } from './repoWatcher';

type Source = 'workspace' | 'git' | 'explicit';

interface Folder {
  readonly sources: Set<Source>;
  repoId?: string;
  opening?: Promise<Repository | undefined>;
}

/**
 * Each folder resolves to one Git root. Several folders can share a root, and a
 * nested repository can be open independently of the folder surrounding it.
 */
export class RepoDiscovery implements vscode.Disposable {
  private readonly folders = new Map<string, Folder>();
  private readonly watchers = new Map<string, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[] = [];
  /** Settles once the built-in Git extension has looked through the workspace. */
  private builtinScan: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly runner: GitRunner,
    private readonly registry: RepositoryRegistry,
    private readonly log: Pick<vscode.LogOutputChannel, 'info' | 'warn'>,
  ) {}

  async start(builtin: BuiltinGitApi | undefined): Promise<void> {
    const add = (folder: vscode.WorkspaceFolder) => this.track(folder.uri.fsPath, 'workspace');
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(async ({ added, removed }) => {
        // A replacement may resolve to the same root. Don't drop its active
        // selection, undo stack or watcher while the new folders are opening.
        const released = removed.map((folder) => this.release(folder.uri.fsPath, 'workspace'));
        if (added.length) await Promise.all(added.map(add));
        for (const id of released) this.closeIfUnused(id);
      }),
    );
    const opened = (vscode.workspace.workspaceFolders ?? []).map(add);

    if (builtin) {
      this.disposables.push(
        builtin.onDidOpenRepository((repo) => void this.track(repo.rootUri.fsPath, 'git')),
        builtin.onDidCloseRepository((repo) => this.closeIfUnused(this.release(repo.rootUri.fsPath, 'git'))),
      );
      opened.push(...builtin.repositories.map((repo) => this.track(repo.rootUri.fsPath, 'git')));
      if (builtin.state !== 'initialized')
        this.builtinScan = new Promise((resolve) => {
          this.disposables.push(
            builtin.onDidChangeState((state) => {
              if (state === 'initialized') resolve();
            }),
          );
        });
    }
    await Promise.all(opened);
  }

  /**
   * Settles once the workspace has been searched. That can be well after {@link start}, which
   * opens the workspace's own folders: the built-in Git extension finds those inside them.
   */
  async searched(): Promise<void> {
    await this.builtinScan;
    await Promise.all([...this.folders.values()].map((folder) => folder.opening));
  }

  /** Repositories opened by Lanefold itself stay open for this session. */
  open(folder: string): Promise<Repository | undefined> {
    return this.track(folder, 'explicit');
  }

  private async track(path: string, source: Source): Promise<Repository | undefined> {
    if (this.disposed) return undefined;
    const key = resolve(path);
    let folder = this.folders.get(key);
    if (!folder) {
      folder = { sources: new Set() };
      this.folders.set(key, folder);
    }
    folder.sources.add(source);
    if (folder.opening) return folder.opening;
    // Initializing a subfolder can turn it into a new repository.
    if (folder.repoId && paths.same(folder.repoId, key)) return this.registry.get(folder.repoId);
    folder.opening = this.discover(key, folder);
    return folder.opening;
  }

  private async discover(key: string, folder: Folder): Promise<Repository | undefined> {
    try {
      const repo = await Repository.open(this.runner, key);
      // The folder may have closed (and even reopened) while Git was running.
      if (this.folders.get(key) !== folder || !repo) return undefined;
      const previous = folder.repoId;
      folder.repoId = repo.id;
      if (this.registry.add(repo)) {
        this.log.info(`Opened repository ${repo.root}`);
        this.watchers.set(
          repo.id,
          watchRepository(repo, (kinds) => this.registry.notifyChange(repo.id, kinds)),
        );
      }
      if (previous !== repo.id) this.closeIfUnused(previous);
      return this.registry.get(repo.id);
    } catch (error) {
      this.log.warn(
        `Could not open repository at ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    } finally {
      folder.opening = undefined;
    }
  }

  private release(path: string, source: Source): string | undefined {
    const key = resolve(path);
    const folder = this.folders.get(key);
    if (!folder?.sources.delete(source)) return undefined;
    // A worktree opened in Lanefold can subsequently be removed from disk.
    if (source === 'git' && folder.sources.has('explicit') && !existsSync(key))
      folder.sources.delete('explicit');
    if (folder.sources.size) return undefined;
    this.folders.delete(key);
    return folder.repoId;
  }

  private closeIfUnused(id: string | undefined): void {
    if (!id || this.disposed) return;
    for (const folder of this.folders.values()) if (folder.repoId === id) return;
    this.watchers.get(id)?.dispose();
    this.watchers.delete(id);
    this.registry.remove(id);
  }

  dispose(): void {
    this.disposed = true;
    this.folders.clear();
    for (const watcher of this.watchers.values()) watcher.dispose();
    this.watchers.clear();
    for (const disposable of this.disposables.splice(0)) disposable.dispose();
  }
}
