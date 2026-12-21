import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, readlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { WorktreeInfo } from '../../shared/models';
import type { Repository } from '../repo/repository';
import { paths } from '../util/paths';

// A dangling symlink or an inaccessible folder is not proof that the path is gone.
async function absent(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
}

/** A missing worktree can still have the only copy of staged changes in its private index. */
export async function inspectMissingWorktree(repo: Repository, tree: WorktreeInfo) {
  if (!tree.prunable || !(await absent(tree.path))) return undefined;
  // Git's registration name need not match the folder name. Follow its backlink,
  // which may be relative to the administrative directory.
  const root = repo.gitPath('worktrees');
  const matches: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const target = await readFile(join(dir, 'gitdir'), 'utf8');
    if (paths.same(resolve(dir, target.trimEnd()), join(tree.path, '.git'))) matches.push(dir);
  }
  const dir = matches[0];
  if (!dir || matches.length !== 1 || !(await absent(join(dir, 'index.lock')))) return undefined;
  const stat = await lstat(dir, { bigint: true });
  if (!(await lstat(join(dir, 'index'))).isFile()) return undefined;
  const diff = await repo.git(
    [
      `--git-dir=${dir}`,
      `--work-tree=${tree.path}`,
      'diff-index',
      '--cached',
      '--quiet',
      '--no-ext-diff',
      '--ignore-submodules=none',
      'HEAD',
      '--',
    ],
    {
      readOnly: true,
      background: true,
      label: 'Check staged changes in missing worktree',
      okExitCodes: [0, 1],
    },
  );
  if (diff.stderr || !(await absent(join(dir, 'index.lock'))) || !(await absent(tree.path))) return undefined;
  return {
    staged: diff.exitCode !== 0,
    identity: JSON.stringify([
      tree,
      dir,
      stat.dev.toString(),
      stat.ino.toString(),
      stat.birthtimeNs.toString(),
    ]),
  };
}

/** A folder or its Git link can be replaced without changing its path, branch or commit. */
export async function worktreeIdentity(tree: WorktreeInfo): Promise<string> {
  const marker = join(tree.path, '.git');
  const folder = await lstat(tree.path, { bigint: true });
  if (!folder.isDirectory()) throw new Error('Expected a worktree folder.');
  const link = await lstat(marker, { bigint: true });
  if (!link.isFile()) throw new Error('Expected a linked worktree.');
  return JSON.stringify([
    tree,
    folder.dev.toString(),
    folder.ino.toString(),
    folder.birthtimeNs.toString(),
    link.ino.toString(),
    link.ctimeNs.toString(),
    await readFile(marker, 'utf8'),
  ]);
}

/**
 * The displayed list groups folders and is capped. Bind the decision to everything
 * underneath them, including ignored files. Read bytes locally without writing Git
 * objects, following links or opening special files such as named pipes.
 */
export async function worktreeFingerprint(
  root: string,
  state: string,
  paths: readonly string[],
): Promise<string> {
  const hash = createHash('sha256').update(state);
  // Start at the root and only descend through real directories. A tracked
  // deletion may, for example, be under a directory that is now a symlink.
  const selected = new Set(paths.map((path) => path.replace(/\/$/, '')));
  const children = new Map<string, Set<string>>();
  for (const path of selected) {
    let parent = '';
    for (const name of path.split('/')) {
      // A grouped folder includes every descendant, even if Git also lists
      // individual ignored paths inside it.
      if (selected.has(parent)) break;
      if (!children.has(parent)) children.set(parent, new Set());
      children.get(parent)!.add(name);
      parent = parent ? parent + '/' + name : name;
    }
  }

  async function inspect(path: string) {
    const file = join(root, path);
    const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stat) return { path }; // A tracked deletion.
    const entry = { path, mode: stat.mode };
    if (stat.isSymbolicLink()) return { ...entry, link: await readlink(file) };
    if (stat.isDirectory()) {
      const subset = children.get(path);
      const names = subset ? [...subset] : await readdir(file);
      return { ...entry, names: names.sort() };
    }
    if (!stat.isFile()) return entry;
    const digest = createHash('sha256');
    if (stat.size <= 65536) digest.update(await readFile(file));
    else for await (const chunk of createReadStream(file)) digest.update(chunk);
    return { ...entry, digest: digest.digest('hex') };
  }

  // Bound open files and buffers, and feed the hash in path order, never I/O order.
  const pending = [...(children.get('') ?? [])].sort();
  while (pending.length) {
    const entries = await Promise.all(pending.splice(-16).map(inspect));
    for (const entry of entries) {
      hash.update(JSON.stringify(entry));
      if ('names' in entry) {
        for (const name of entry.names) pending.push(entry.path + '/' + name);
      }
    }
  }
  return hash.digest('hex');
}
