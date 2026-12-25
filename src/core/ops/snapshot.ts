import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, type BigIntStats } from 'node:fs';
import { copyFile, readFile, readlink, rm, stat, unlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isObjectId } from '../../shared/oid';
import type { WorkState } from '../../shared/operations';
import { filePaths } from '../git/args';
import { INTERNAL_IDENTITY } from '../git/identity';
import { emptyTree } from '../repo/repoData';
import type { Repository } from '../repo/repository';
import { diskVersions, pathspecList } from './leftovers';

/** Private ref whose reflog lists every safety snapshot (for recovery by hand). */
export const BACKUP_REF = 'refs/lanefold/backup';
/**
 * Snapshots an Undo may still need are kept by a ref each, under a folder per journal: reflog
 * entries alone expire (after 30 days for snapshots, which do not descend from one another).
 */
export const KEEP_REFS = 'refs/lanefold/keep';

/** Fixed identity for internal commits (snapshots), so they work without user.name/email. */

/**
 * Staging a working tree writes one object per new or changed file. With `core.fsync` covering
 * objects (as many setups have it), each is flushed to disk on its own: 20 seconds for 11,000
 * changed files. In batch mode git flushes them once, together — just as durable, five times
 * faster. (Older git ignores the setting.)
 */
const BATCH_FSYNC = ['-c', 'core.fsyncMethod=batch'];

async function git(repo: Repository, args: string[], env?: Record<string, string>, stdin?: string | Buffer) {
  const result = await repo.git(args, { env, stdin, label: 'Safety snapshot', background: true });
  return result.stdout.trim();
}

/**
 * Records the working tree and index — including untracked (not ignored) files — as commits
 * on {@link BACKUP_REF}, before an operation that could lose them (reset --hard, discard).
 *
 * The snapshot commit's tree is the working tree; its parent's tree is the index; that
 * parent's parent is HEAD. Nothing in the working tree or the real index is touched: the
 * working tree is staged into a temporary copy of the index.
 */
export async function takeSnapshot(
  repo: Repository,
  reason: string,
  keep?: string,
  /** Ignored files to keep too (ones the operation overwrites). */
  include: readonly string[] = [],
): Promise<string> {
  const head = await repo.head();
  let indexTree: string;
  try {
    indexTree = await git(repo, ['write-tree']);
  } catch (error) {
    // Unmerged entries (a conflict) cannot be written as a tree: then HEAD's stands in for the
    // index (the working tree, conflict markers and resolutions included, is kept either way).
    // Any other failure (a lock held by another git) must not silently record the wrong index.
    if (!(await hasUnmergedEntries(repo))) throw error;
    indexTree = head.sha
      ? await git(repo, ['rev-parse', `${head.sha}^{tree}`])
      : emptyTree(repo.objectFormat);
  }
  const worktree = await worktreeTree(repo, include);
  const parents = head.sha ? ['-p', head.sha] : [];
  const indexCommit = await git(
    repo,
    ['commit-tree', '--no-gpg-sign', ...parents, '-F', '-', indexTree],
    INTERNAL_IDENTITY,
    `index before ${reason}\n`,
  );
  const snapshot = await git(
    repo,
    ['commit-tree', '--no-gpg-sign', '-p', indexCommit, '-F', '-', worktree],
    INTERNAL_IDENTITY,
    `lanefold: snapshot before ${reason}\n`,
  );
  await git(repo, [
    'update-ref',
    '--create-reflog',
    '-m',
    `lanefold: snapshot before ${reason}`,
    BACKUP_REF,
    snapshot,
  ]);
  if (keep) await git(repo, ['update-ref', `${KEEP_REFS}/${keep}/${snapshot}`, snapshot]);
  return snapshot;
}

async function hasUnmergedEntries(repo: Repository): Promise<boolean> {
  const { stdout } = await repo.git(['ls-files', '--unmerged', '-z'], {
    readOnly: true,
    background: true,
    label: 'Safety snapshot',
  });
  return stdout.length > 0;
}

/** Whether a snapshot commit is still in the repository (Undo needs it). */
export async function snapshotExists(repo: Repository, snapshot: string): Promise<boolean> {
  if (!isObjectId(snapshot)) return false;
  const result = await repo.git(['cat-file', '-e', `${snapshot}^{commit}`], {
    readOnly: true,
    background: true,
    label: 'Safety snapshot',
    okExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0;
}

/**
 * Removes the keep-refs of a journal's snapshots that no journal entry needs any more (they
 * stay listed in the backup reflog until git expires them).
 */
export async function releaseSnapshots(
  repo: Repository,
  journal: string,
  needed: ReadonlySet<string>,
): Promise<void> {
  const folder = `${KEEP_REFS}/${journal}/`;
  const { stdout } = await repo.git(['for-each-ref', '--format=%(refname)', folder], {
    readOnly: true,
    background: true,
    label: 'Safety snapshot',
  });
  const stale = stdout
    .split('\n')
    .filter((ref) => ref.startsWith(folder) && !needed.has(ref.slice(folder.length)));
  if (stale.length === 0) return;
  await repo.git(['update-ref', '--stdin'], {
    stdin: `${stale.map((ref) => `delete ${ref}`).join('\n')}\n`,
    label: 'Safety snapshot',
    background: true,
  });
}

/**
 * Puts a snapshot on the stash list (as `stash@{0}`), so changes git is about to discard (an
 * aborted rebase's resolutions, say) stay one "apply" away. Returns the stash commit.
 */
export async function saveSnapshotAsStash(
  repo: Repository,
  snapshot: string,
  message: string,
): Promise<string> {
  // A stash is a commit of the working tree whose parents are HEAD and the index commit: the
  // snapshot already has that index commit (whose parent is HEAD).
  const [index, head] = (await git(repo, ['rev-parse', `${snapshot}^1`, `${snapshot}^1^1`])).split('\n');
  if (!index || !head) throw new Error('The snapshot has no HEAD to make a stash from.');
  const stash = await git(
    repo,
    ['commit-tree', '--no-gpg-sign', '-p', head, '-p', index, '-F', '-', `${snapshot}^{tree}`],
    INTERNAL_IDENTITY,
    `${message}\n`,
  );
  await git(repo, ['stash', 'store', '-m', message, stash]);
  return stash;
}

/**
 * The uncommitted changes to some files as a commit on `head`, the way a stash holds them, to
 * find out what would become of them somewhere else. Nothing is touched, and nothing refers to it.
 */
export async function commitOfChanges(
  repo: Repository,
  head: string,
  paths: readonly string[],
): Promise<string> {
  const tree = await worktreeTree(repo, [], paths);
  // Always at the same time: asked again, it is the same commit, not one more.
  const time = '2000-01-01T00:00:00Z';
  return git(
    repo,
    ['commit-tree', '--no-gpg-sign', '-p', head, '-F', '-', tree],
    { ...INTERNAL_IDENTITY, GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time },
    'uncommitted changes\n',
  );
}

/**
 * The working tree as a tree object, untracked (not ignored) files included. The files are
 * staged into a temporary copy of the index; the real index is not touched. With `only`, the
 * other files are as they are in the index.
 */
async function worktreeTree(
  repo: Repository,
  include: readonly string[] = [],
  only?: readonly string[],
): Promise<string> {
  const tempIndex = join(tmpdir(), `lanefold-${randomUUID()}.index`);
  try {
    try {
      const index = repo.gitPath('index');
      await copyFile(index, tempIndex);
      // Keep the index's timestamp: git trusts an entry's stat data only when the entry is older
      // than the index file. A copy made now would make entries written in the same timestamp
      // tick look trustworthy, and a same-size edit made in that tick would go unseen.
      const { mtimeNs, atimeNs } = await stat(index, { bigint: true });
      await utimes(tempIndex, Number(atimeNs / 1000n) / 1e6, Number(mtimeNs / 1000n) / 1e6);
    } catch {
      // No index yet (fresh repository): start from an empty one.
    }
    const env = { ...INTERNAL_IDENTITY, GIT_INDEX_FILE: tempIndex };
    if (only)
      await git(
        repo,
        [...BATCH_FSYNC, 'update-index', '--add', '--remove', '--replace', '-z', '--stdin'],
        env,
        only.map((path) => `${path}\0`).join(''),
      );
    else await git(repo, [...BATCH_FSYNC, 'add', '-A', '--', ':/'], env);
    const extra = include.filter((path) => onDisk(join(repo.root, path)));
    if (extra.length > 0)
      await git(
        repo,
        [...BATCH_FSYNC, 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'],
        env,
        pathspecList(extra),
      );
    return await git(repo, ['write-tree'], env);
  } finally {
    await rm(tempIndex, { force: true });
  }
}

/** A mixed reset never writes the working tree. Compare the index alone,
 * including intent-to-add entries that write-tree would omit. */
export async function indexMatches(repo: Repository, tree: string): Promise<boolean> {
  const { exitCode } = await repo.git(
    [
      'diff-index',
      '--cached',
      '--quiet',
      '--no-ext-diff',
      '--ignore-submodules=none',
      '--ita-visible-in-index',
      tree,
      '--',
    ],
    { readOnly: true, background: true, label: 'Check the staging area', okExitCodes: [0, 1] },
  );
  return exitCode === 0;
}

/** Fingerprints of the index and working tree right now (see {@link WorkState}). */
export async function readWorkState(repo: Repository): Promise<WorkState> {
  const [{ stdout }, worktree] = await Promise.all([
    repo.git(['ls-files', '--stage', '-z'], { readOnly: true, background: true, label: 'Read the index' }),
    worktreeTree(repo),
  ]);
  return { index: createHash('sha256').update(stdout).digest('hex'), worktree };
}

/**
 * The fingerprints of the index and working tree a snapshot was just taken of (see
 * {@link takeSnapshot}): its tree is the working tree's, so the files are not read again.
 */
export async function workStateOf(repo: Repository, snapshot: string): Promise<WorkState> {
  const read = { readOnly: true, background: true } as const;
  const [{ stdout }, tree] = await Promise.all([
    repo.git(['ls-files', '--stage', '-z'], { ...read, label: 'Read the index' }),
    repo.git(['rev-parse', `${snapshot}^{tree}`], { ...read, label: 'Safety snapshot' }),
  ]);
  return { index: createHash('sha256').update(stdout).digest('hex'), worktree: tree.stdout.trim() };
}

export function sameWorkState(a: WorkState | undefined, b: WorkState | undefined): boolean {
  return !!a && !!b && a.index === b.index && a.worktree === b.worktree;
}

/** Files in the first tree but absent from the second. Raw -z gives a mode
 * and full blob ID followed by a literal path, even for renames and odd names. */
async function deletedFiles(repo: Repository, from: string, to: string) {
  const { stdout } = await repo.git(
    [
      'diff-tree',
      '-r',
      '-z',
      '--raw',
      '--no-renames',
      '--no-abbrev',
      '--diff-filter=D',
      from,
      `${to}^{tree}`,
    ],
    { readOnly: true, background: true, label: 'Safety snapshot' },
  );
  const files = new Map<string, { oid: string; link: boolean }>();
  const fields = stdout.split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [mode, , oid] = fields[i]!.split(' ');
    if (mode === ':160000' || !oid) continue; // Never unlink a submodule.
    files.set(fields[i + 1]!, { oid, link: mode === ':120000' });
  }
  return files;
}

/** Never follow a replacement symlink in a parent folder. */
function worktreeEntry(repo: Repository, path: string) {
  let full = repo.root;
  for (const part of path.split('/').slice(0, -1)) {
    full = join(full, part);
    const parent = lstatSync(full, { throwIfNoEntry: false });
    if (!parent) return;
    if (!parent.isDirectory()) throw new Error(`Cannot check ${path}. A parent folder changed.`);
  }
  return lstatSync(join(repo.root, path), { bigint: true, throwIfNoEntry: false });
}

/** The saved index identifies unstaged deletions, even a staged addition since
 * removed from disk. A reset can also bring back staged deletions. Only unlink
 * tracked files that still match what the operation put there. */
async function restoreDeletions(repo: Repository, snapshot: string, tracked: Set<string>, expected: string) {
  const [index, disk] = await Promise.all([
    deletedFiles(repo, `${snapshot}^1^{tree}`, snapshot),
    deletedFiles(repo, expected, snapshot),
  ]);
  const missing = new Set(index.keys());
  for (const path of disk.keys()) if (tracked.has(path)) missing.add(path);
  const remove = new Map<string, BigIntStats>();
  for (const path of missing) {
    const entry = worktreeEntry(repo, path);
    if (!entry) continue;
    const version = disk.get(path);
    if (!tracked.has(path) || !version || !(version.link ? entry.isSymbolicLink() : entry.isFile()))
      throw new Error(`Cannot restore the deletion of ${path}. Move the replacement first.`);
    remove.set(path, entry);
  }

  // Check the whole batch before the first unlink, then catch replacements
  // made while Git was hashing the files. Never recursively remove anything.
  const current = await diskVersions(repo, [...remove.keys()]);
  for (const path of remove.keys())
    if (current.get(path) !== disk.get(path)!.oid)
      throw new Error(`Cannot restore the deletion of ${path}. The file changed.`);
  for (const [path, original] of remove) {
    const now = worktreeEntry(repo, path);
    if (!now || now.ino !== original.ino || now.size !== original.size || now.ctimeNs !== original.ctimeNs)
      throw new Error(`Cannot restore the deletion of ${path}. The file changed.`);
    await unlink(join(repo.root, path));
  }
}

/** Do not discard the stash until both trees, including all deletions, are back. */
export async function verifySnapshot(repo: Repository, snapshot: string): Promise<boolean> {
  // A file that was untracked when stashed may now be ignored. Verify its
  // restored contents too, without including unrelated ignored files.
  const untracked = await untrackedInSnapshot(repo, snapshot);
  for (const path of untracked) {
    const entry = lstatSync(join(repo.root, path), { throwIfNoEntry: false });
    if (!entry || !(entry.isFile() || entry.isSymbolicLink())) return false;
  }
  const [index, worktree, trees] = await Promise.all([
    git(repo, ['write-tree']),
    worktreeTree(repo, untracked),
    git(repo, ['rev-parse', `${snapshot}^1^{tree}`, `${snapshot}^{tree}`]),
  ]);
  const [savedIndex, savedWorktree] = trees.split('\n');
  return index === savedIndex && worktree === savedWorktree;
}

/**
 * Puts the index and working tree back as a snapshot recorded them. The caller makes sure
 * HEAD is where it was when the snapshot was taken and that nothing would be overwritten.
 *
 * Only files that differ from the snapshot are written: rewriting every file would wake every
 * file watcher and rebuild everything in a large project, for an Undo that changed a few.
 */
export async function restoreSnapshot(
  repo: Repository,
  snapshot: string,
  expected: string | undefined,
): Promise<void> {
  const options = { readOnly: true, background: true, label: 'Safety snapshot' } as const;
  const [diff, tree] = await Promise.all([
    // Decided before the index is replaced: its stat data tells unchanged files apart cheaply.
    // Without renames, a moved file counts as its two paths.
    repo.git(
      [
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--no-ext-diff',
        '--ignore-submodules=none',
        `${snapshot}^{tree}`,
        '--',
      ],
      options,
    ),
    repo.git(['ls-tree', '-r', '-z', '--name-only', `${snapshot}^{tree}`], options),
  ]);
  const inSnapshot = new Set(tree.stdout.split('\0'));
  const paths = diff.stdout.split('\0').filter(Boolean);
  const differing = paths.filter((path) => inSnapshot.has(path));
  const added = new Set(paths.filter((path) => !inSnapshot.has(path)));
  await restoreDeletions(repo, snapshot, added, expected ?? emptyTree(repo.objectFormat));
  await git(repo, ['read-tree', `${snapshot}^1^{tree}`]);
  if (differing.length > 0) await writeFromTree(repo, `${snapshot}^{tree}`, differing);
}

/**
 * Writes these files of a tree into the working tree (the real index is not touched). Through
 * a temporary index and exact paths on stdin: thousands of pathspecs would each be matched
 * against every file.
 */
async function writeFromTree(repo: Repository, tree: string, paths: readonly string[]): Promise<void> {
  const tempIndex = join(tmpdir(), `lanefold-${randomUUID()}.index`);
  try {
    const env = { GIT_INDEX_FILE: tempIndex };
    await git(repo, ['read-tree', tree], env);
    await git(repo, ['checkout-index', '-f', '-z', '--stdin'], env, `${paths.join('\0')}\0`);
  } finally {
    await rm(tempIndex, { force: true });
  }
}

/**
 * Puts some files back as a snapshot recorded them (working tree only; the index is kept).
 * Files the snapshot does not have (they did not exist before) are removed.
 */
export async function restorePaths(
  repo: Repository,
  snapshot: string,
  paths: readonly string[],
): Promise<void> {
  if (paths.length === 0) return;
  const { stdout } = await repo.git(
    ['ls-tree', '-r', '-z', '--name-only', snapshot, ...filePaths(...paths)],
    {
      readOnly: true,
      background: true,
      label: 'Safety snapshot',
    },
  );
  const present = new Set(stdout.split('\0').filter(Boolean));
  const restore = paths.filter((path) => present.has(path));
  if (restore.length > 0)
    await git(repo, ['restore', `--source=${snapshot}`, '--worktree', ...filePaths(...restore)]);
  for (const path of paths) if (!present.has(path)) await rm(join(repo.root, path), { force: true });
}

/**
 * Among some files and folders, a path the index has now that the index a snapshot recorded did
 * not have so: staged with other content since, or new. (Entries that are gone do not count:
 * taken out of the index is how they are meant to be.)
 */
export async function stagedSince(
  repo: Repository,
  snapshot: string,
  paths: readonly string[],
): Promise<string | undefined> {
  const { stdout } = await repo.git(
    [
      'diff-index',
      '--cached',
      '--no-renames',
      '--name-status',
      '-z',
      `${snapshot}^1`,
      ...filePaths(...paths),
    ],
    { readOnly: true, background: true, label: 'Safety snapshot' },
  );
  // Status and path by turns: “D” for an entry of the snapshot that the index has no more.
  const fields = stdout.split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) if (fields[i] !== 'D') return fields[i + 1];
  return undefined;
}

/**
 * Puts some files and folders back in the index as a snapshot recorded them (the files on disk
 * are not touched): what was tracked under them is tracked again.
 */
export async function restoreIndexPaths(
  repo: Repository,
  snapshot: string,
  paths: readonly string[],
): Promise<void> {
  if (paths.length === 0) return;
  await git(repo, ['restore', '--staged', `--source=${snapshot}^1`, ...filePaths(...paths)]);
}

/** Whether something is at `path` (a link that leads nowhere counts: it is in the way too). */
function onDisk(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

async function untrackedInSnapshot(repo: Repository, snapshot: string): Promise<string[]> {
  // Reverse the comparison to find files present on disk but absent from the index.
  const files = await deletedFiles(repo, `${snapshot}^{tree}`, `${snapshot}^1`);
  return [...files.keys()];
}

/**
 * Brings back the untracked files a snapshot recorded that are gone from the working tree (a
 * clean deleted them). A file that is there is left as it is.
 */
export async function restoreDeleted(repo: Repository, snapshot: string): Promise<void> {
  const paths = await untrackedInSnapshot(repo, snapshot);
  const gone = paths.filter((path) => !onDisk(join(repo.root, path)));
  if (gone.length > 0) await writeFromTree(repo, `${snapshot}^{tree}`, gone);
}

/**
 * Record Git's file type and owner execute bit as well as the bytes. A symlink
 * stores its target text, even when dangling. Never read through it.
 * Only a confirmed absence is null. Omit an unverifiable path so that even
 * two failed reads cannot authorize overwriting it.
 */
export async function fingerprintPaths(
  repo: Repository,
  paths: readonly string[],
): Promise<Partial<Record<string, string | null>>> {
  // Every Git path, including __proto__, is a plain key.
  const prints: Partial<Record<string, string | null>> = Object.create(null);
  for (const path of paths) {
    try {
      const entry = worktreeEntry(repo, path);
      if (!entry) {
        prints[path] = null;
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const full = join(repo.root, path);
      const link = entry.isSymbolicLink();
      const mode = link ? '120000' : entry.mode & 0o100n ? '100755' : '100644';
      const bytes = link
        ? await readlink(full, { encoding: 'buffer' })
        : await readFile(full, { flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK });
      const now = worktreeEntry(repo, path);
      if (!now || entry.ino !== now.ino || entry.ctimeNs !== now.ctimeNs || entry.size !== now.size) continue;
      prints[path] = `${mode}:${createHash('sha256').update(bytes).digest('hex')}`;
    } catch {
      // An inaccessible parent, an unreadable file or a change during the read.
      continue;
    }
  }
  return prints;
}

/** Older journals only hashed the contents, so cannot prove the path is unchanged. */
export function pathRestoreConflict(
  path: string,
  previous: string | null | undefined,
  current: string | null | undefined,
): string | undefined {
  if (previous !== null && (typeof previous !== 'string' || !previous.includes(':')))
    return `Undo cannot verify how ${path} was left after the operation. Nothing was changed.`;
  if (current === undefined)
    return `Undo cannot safely read ${path}. Check the file type and permissions, then try again.`;
  if (previous === current) return;
  const before = previous?.split(':', 1)[0];
  const after = current?.split(':', 1)[0];
  if (before === '120000' && after === '120000') return `Undo would replace the new link target of ${path}.`;
  if (before?.startsWith('100') && after?.startsWith('100') && before !== after)
    return `The executable bit on ${path} changed. Undo would overwrite it.`;
  return `Undo would overwrite newer changes to ${path}.`;
}

/**
 * Puts the index and working tree back exactly as `snapshot` recorded them, when they are now
 * exactly `after` (the caller checks): files that did not exist before are removed again.
 */
export async function restoreExact(
  repo: Repository,
  snapshot: string,
  after: WorkState,
  // The checked post-operation tree, or the clean HEAD after switching back.
  expected: string | undefined,
): Promise<void> {
  await restoreSnapshot(repo, snapshot, expected);
  const { stdout } = await repo.git(
    [
      'diff-tree',
      '-r',
      '-z',
      '--name-only',
      '--no-renames',
      '--diff-filter=A',
      `${snapshot}^{tree}`,
      after.worktree,
    ],
    { readOnly: true, background: true, label: 'Safety snapshot' },
  );
  // Only untracked files are cleaned: the restored index decides what is tracked. (A folder now
  // where one of them was holds files that were just put back.)
  const added = stdout
    .split('\0')
    .filter((path) => path && !lstatSync(join(repo.root, path), { throwIfNoEntry: false })?.isDirectory());
  if (added.length > 0) await git(repo, ['clean', '-f', '-q', ...filePaths(...added)]);
}
