/*
 * The files git stopped on: the ones still open, and those settled since. Git keeps the sides of a
 * conflict in its index, and once the file is staged in a record beside it (`git ls-files
 * --resolve-undo`). That record says whose version a settled file has, and it is enough to open the
 * conflict again exactly as it was: Lanefold stores nothing of its own.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConflictFile, ConflictSide, OpState } from '../../shared/operations';
import { filePaths } from '../git/args';
import { GITLINK_MODE } from '../parsers/diff';
import { markedIn, markedInFiles, markerSizes, type Marked } from '../repo/conflictMarkers';
import type { Repository } from '../repo/repository';
import { diskVersions, indexVersions, pathspecList, treeVersions } from './leftovers';

interface Version {
  readonly mode: string;
  readonly oid: string;
}

/** The versions of a conflict by stage: the common one (1), the current side's (2), the incoming one (3). */
type Stages = Map<number, Version>;
type ConflictStages = Map<string, Stages>;

const READ = { readOnly: true, background: true, label: 'Conflicted files' } as const;
const FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const STAGE = { ours: 2, theirs: 3 } as const;

/** Parses "<mode> <object> <stage>\t<path>" records, NUL-terminated. */
function parseStages(stdout: string): ConflictStages {
  const files: ConflictStages = new Map();
  for (const record of stdout.split('\0')) {
    const match = /^(\d+) ([0-9a-f]+) ([0-3])\t([\s\S]+)$/.exec(record);
    if (!match) continue;
    const [, mode, oid, stage, path] = match;
    let stages = files.get(path!);
    if (!stages) files.set(path!, (stages = new Map()));
    stages.set(Number(stage), { mode: mode!, oid: oid! });
  }
  return files;
}

/** The conflicts that are open. */
export async function openConflicts(repo: Repository): Promise<ConflictStages> {
  return parseStages((await repo.git(['ls-files', '--unmerged', '-z'], READ)).stdout);
}

/** The conflicts settled since git last wrote the index anew (which a commit does not do). */
async function settledConflicts(repo: Repository, open: ConflictStages): Promise<ConflictStages> {
  const settled = parseStages((await repo.git(['ls-files', '--resolve-undo', '-z'], READ)).stdout);
  for (const path of open.keys()) settled.delete(path);
  return settled;
}

/** Whether conflicts were settled since git last wrote the index anew. */
export async function hasSettledConflicts(repo: Repository): Promise<boolean> {
  return (await repo.git(['ls-files', '--resolve-undo', '-z'], READ)).stdout.length > 0;
}

/** The staged versions of files. */
async function stagedVersions(repo: Repository, paths: readonly string[]): Promise<Map<string, Version>> {
  const staged = new Map<string, Version>();
  // Few enough at a time for the longest command line Windows takes.
  for (let start = 0; start < paths.length;) {
    let end = start;
    for (let length = 0; end < paths.length && (end === start || length < 20_000); end++)
      length += paths[end]!.length + 12;
    const { stdout } = await repo.git(
      ['ls-files', '--stage', '-z', ...filePaths(...paths.slice(start, end))],
      READ,
    );
    for (const [path, stages] of parseStages(stdout)) {
      const version = stages.get(0);
      if (version) staged.set(path, version);
    }
    start = end;
  }
  return staged;
}

const same = (a: Version | undefined, b: Version | undefined) => a?.oid === b?.oid && a?.mode === b?.mode;
const isSubmodule = (stages: Stages) => [...stages.values()].every(({ mode }) => mode === GITLINK_MODE);

/** What a conflict was settled with, going by what is staged now. */
function settledWith(stages: Stages, now: Version | undefined): NonNullable<ConflictFile['settled']> {
  const [ours, theirs] = [stages.get(2), stages.get(3)];
  if (!now && !ours && !theirs) return 'removed';
  if (same(now, ours)) return 'ours';
  if (same(now, theirs)) return 'theirs';
  return now ? 'edited' : 'removed';
}

/** What a stop is known to have left: the tree of the working files then, and the sides' names. */
export interface ConflictOrigin {
  /** A tree of the working files as git left them (undefined: Lanefold did not see the stop). */
  readonly files?: string;
  /** What git calls the sides in the markers it writes. */
  readonly names: { readonly ours: string; readonly theirs?: string };
}

/** What git calls the sides of the conflicts in the markers it writes, for each operation. */
export function markerNames(state: OpState): ConflictOrigin['names'] {
  const commit = state.commit
    ? `${state.commit.slice(0, 7)}${state.commitSubject ? ` (${state.commitSubject})` : ''}`
    : undefined;
  switch (state.kind) {
    case 'merge': {
      // The name as it was given, which the prepared message quotes. A pull merges the commit it
      // fetched, not a name ("Merge branch 'main' of <url>").
      const given = /^Merge (?:remote-tracking )?(?:branch|tag|commit) '([^']+)'( of )?/.exec(
        state.message ?? '',
      );
      return {
        ours: 'HEAD',
        theirs: given?.[2] ? state.commit : (given?.[1] ?? state.incomingRef ?? state.commit),
      };
    }
    case 'revert':
      return { ours: 'HEAD', theirs: commit && `parent of ${commit}` };
    case undefined:
      return state.applied === 'stash' || state.applied === 'carried'
        ? { ours: 'Updated upstream', theirs: 'Stashed changes' }
        : { ours: 'ours' };
    default:
      return { ours: 'HEAD', theirs: commit ?? state.commitSubject };
  }
}

/** Reads, settles and reopens the conflicts of a repository. */
export class ConflictFiles {
  /** The conflicts marked in a version of a file: counting them reads the whole file. */
  private marks = new Map<string, Marked>();

  constructor(private readonly repo: Repository) {}

  /**
   * The open conflicts, and with `settled` those settled at this stop. A file settled before a
   * commit is part of that commit, though git still remembers its conflict: it is not listed.
   */
  async read(withSettled: boolean): Promise<readonly ConflictFile[]> {
    const { repo } = this;
    const open = await openConflicts(repo);
    const settled: ConflictStages = withSettled ? await settledConflicts(repo, open) : new Map();
    const paths = [...settled.keys()];
    const staged = await stagedVersions(repo, paths);
    const outcome = new Map(
      paths.map((path) => [path, settledWith(settled.get(path)!, staged.get(path))] as const),
    );
    if (
      open.size === 0 &&
      [...outcome.values()].some((what) => what !== 'ours') &&
      (await indexVersions(repo, paths)).size === 0
    )
      return [];
    const changed = settled.size > 0 ? await this.changedOnDisk() : new Set<string>();
    const all = [...open, ...settled].sort(([a], [b]) => (a < b ? -1 : 1));
    const marks = await this.count(
      all
        .filter(
          ([path, stages]) => !isSubmodule(stages) && (open.has(path) || outcome.get(path) === 'edited'),
        )
        .map(([path]) => ({ path, blob: changed.has(path) ? staged.get(path)?.oid : undefined })),
    );
    return all.map(([path, stages]): ConflictFile => {
      const [ours, theirs] = [stages.has(2), stages.has(3)];
      const what = outcome.get(path);
      const submodule = isSubmodule(stages);
      return {
        path,
        marked: marks.get(path)?.conflicts ?? 0,
        ...(what ? { settled: what } : {}),
        ...(what && !submodule && changed.has(path) ? { changedSince: true } : {}),
        ...(ours && theirs ? {} : { missing: ours ? 'theirs' : theirs ? 'ours' : 'both' }),
        ...(stages.has(1) ? {} : { added: true }),
        ...(marks.get(path)?.binary ? { binary: true } : {}),
        ...(submodule ? { submodule: what ? { recorded: staged.get(path)?.oid } : {} } : {}),
      };
    });
  }

  /**
   * Tells these conflicts from any others: the sides of the open and the settled ones together,
   * which settling and reopening them does not change. Undefined when git knows of none.
   */
  async identity(): Promise<string | undefined> {
    const open = await openConflicts(this.repo);
    const all = [...open, ...(await settledConflicts(this.repo, open))].sort(([a], [b]) => (a < b ? -1 : 1));
    if (all.length === 0) return undefined;
    const hash = createHash('sha1');
    for (const [path, stages] of all)
      hash.update(`${path}\0${[1, 2, 3].map((stage) => stages.get(stage)?.oid ?? '').join(' ')}\0`);
    return hash.digest('hex');
  }

  private async changedOnDisk(): Promise<Set<string>> {
    const { stdout } = await this.repo.git(['diff', '--name-only', '--no-renames', '-z'], READ);
    return new Set(stdout.split('\0').filter(Boolean));
  }

  /** The conflicts marked in files on disk, or in what is staged for them (`blob`). */
  private async count(
    files: readonly { readonly path: string; readonly blob?: string }[],
  ): Promise<ReadonlyMap<string, Marked>> {
    const known = new Map<string, Marked>();
    const found = new Map<string, Marked>();
    const unread: { path: string; blob?: string; key: string }[] = [];
    await Promise.all(
      files.map(async ({ path, blob }) => {
        const stat = blob ? undefined : await lstat(join(this.repo.root, path)).catch(() => undefined);
        const key = `${path}\0${blob ?? `${stat?.mtimeMs}:${stat?.ctimeMs}:${stat?.size}`}`;
        const marked = this.marks.get(key);
        if (!marked) return void unread.push({ path, blob, key });
        known.set(key, marked);
        found.set(path, marked);
      }),
    );
    const onDisk = unread.filter(({ blob }) => !blob);
    const stagedOnly = unread.filter(({ blob }) => blob);
    const counted = await markedInFiles(
      this.repo,
      onDisk.map(({ path }) => path),
    );
    const sizes =
      stagedOnly.length > 0
        ? await markerSizes(
            this.repo,
            stagedOnly.map(({ path }) => path),
          )
        : [];
    for (const [index, { blob }] of stagedOnly.entries()) {
      const { stdout } = await this.repo.gitBuffer(['cat-file', 'blob', blob!], READ);
      counted.push(await markedIn([stdout.toString('latin1')], sizes[index]!));
    }
    for (const [index, { path, key }] of [...onDisk, ...stagedOnly].entries()) {
      known.set(key, counted[index]!);
      found.set(path, counted[index]!);
    }
    // Only what is listed now is worth keeping.
    this.marks = known;
    return found;
  }

  /** See `conflict.take` in the protocol. */
  async take(
    paths: readonly string[],
    side: ConflictSide,
    origin: ConflictOrigin,
    edited?: 'ask' | 'leave',
  ): Promise<{ edited?: string[]; taken: string[]; copies: string[]; open: string[] }> {
    const { repo } = this;
    const conflicts = await openConflicts(repo);
    let files = paths.filter((path) => conflicts.has(path));
    if (paths.length === 1 && files.length === 0) throw new Error(`${paths[0]} is not conflicted.`);
    const stageOf = (path: string) => conflicts.get(path)!.get(STAGE[side]);
    const submodule = (path: string) => isSubmodule(conflicts.get(path)!);
    // Deleting a submodule is more than a click: its folder may hold work.
    const open = files.filter((path) => submodule(path) && !stageOf(path));
    files = files.filter((path) => !open.includes(path));
    const work = await this.workIn(
      files.filter((path) => !submodule(path)),
      conflicts,
      origin,
    );
    if (edited === 'ask' && work.length > 0) return { edited: work, taken: [], copies: [], open };
    if (edited === 'leave') files = files.filter((path) => !work.includes(path));
    const copies = edited === 'leave' ? [] : await this.keepCopies(work);

    const label = `Take the ${side === 'ours' ? 'current' : 'incoming'} side`;
    const kept = files.filter(stageOf);
    const written = kept.filter((path) => !submodule(path));
    const gone = files.filter((path) => !stageOf(path));
    if (written.length > 0)
      await repo.git(['checkout', `--${side}`, ...FROM_STDIN], { label, stdin: pathspecList(written) });
    if (gone.length > 0)
      await repo.git(['rm', '--quiet', ...FROM_STDIN], { label, stdin: pathspecList(gone) });
    // The side's own entry, not `git add`: exactly what it has, whatever filters and modes say here.
    await this.writeIndex(
      kept.map((path) => [path, [{ ...stageOf(path)!, stage: 0 }]]),
      label,
    );
    return { taken: files, copies, open };
  }

  /** See `conflict.reopen` in the protocol. */
  async reopen(paths: readonly string[], origin: ConflictOrigin): Promise<{ copies: string[] }> {
    const { repo } = this;
    const open = await openConflicts(repo);
    const settled = await settledConflicts(repo, open);
    const conflicts: ConflictStages = new Map();
    for (const path of paths) {
      const stages = open.get(path) ?? settled.get(path);
      if (!stages) throw new Error(`Git no longer knows the conflict in ${path}.`);
      conflicts.set(path, stages);
    }
    const files = paths.filter((path) => !isSubmodule(conflicts.get(path)!));
    const copies = await this.keepCopies(await this.workIn(files, conflicts, origin));

    const label = 'Bring the conflict back';
    // As git left them, to the letter, when that is known.
    const left = origin.files ? await treeVersions(repo, origin.files, files) : new Map<string, string>();
    const known = files.filter((path) => left.has(path));
    if (known.length > 0)
      await repo.git(['restore', `--source=${origin.files}`, '--worktree', ...FROM_STDIN], {
        label,
        stdin: pathspecList(known),
      });
    await this.writeIndex(
      paths
        .filter((path) => settled.has(path))
        .map((path) => [
          path,
          [...conflicts.get(path)!]
            .sort(([a], [b]) => a - b)
            .map(([stage, version]) => ({ ...version, stage })),
        ]),
      label,
    );
    // Otherwise made again from the sides.
    const others = files.filter((path) => !left.has(path));
    const having = (ours: boolean, theirs: boolean) =>
      others.filter((path) => {
        const stages = conflicts.get(path)!;
        return stages.has(2) === ours && stages.has(3) === theirs;
      });
    const both = having(true, true);
    for (const [how, list] of [
      ['--merge', both],
      ['--ours', having(true, false)],
      ['--theirs', having(false, true)],
    ] as const)
      if (list.length > 0)
        await repo.git(['checkout', how, ...FROM_STDIN], { label, stdin: pathspecList(list) });
    for (const path of both) await nameSides(join(repo.root, path), origin.names);
    for (const path of having(false, false)) await rm(join(repo.root, path), { force: true });
    return { copies };
  }

  /** Forgets the conflicts settled so far. */
  async forget(): Promise<void> {
    await this.repo.git(['update-index', '--clear-resolve-undo'], { label: 'Forget the settled conflicts' });
  }

  /**
   * The files that hold work: something that is neither a side's version nor what git left. Where
   * the stop was not seen, the files are merged once more elsewhere to know what git left.
   */
  private async workIn(
    paths: readonly string[],
    conflicts: ConflictStages,
    origin: ConflictOrigin,
  ): Promise<string[]> {
    const disk = await diskVersions(this.repo, paths);
    const unsure = paths.filter((path) => {
      const now = disk.get(path);
      return now && now !== 'dir' && ![...conflicts.get(path)!.values()].some(({ oid }) => oid === now);
    });
    if (unsure.length === 0) return [];
    if (origin.files) {
      const left = await treeVersions(this.repo, origin.files, unsure);
      return unsure.filter((path) => left.get(path) !== disk.get(path));
    }
    const mergeable = unsure.filter((path) => conflicts.get(path)!.has(2) && conflicts.get(path)!.has(3));
    const untouched = await this.asMerged(mergeable, conflicts).catch(() => new Set<string>());
    return unsure.filter((path) => !untouched.has(path));
  }

  /** The files that are as git merges them, whatever the markers call the sides. */
  private async asMerged(paths: readonly string[], conflicts: ConflictStages): Promise<Set<string>> {
    const untouched = new Set<string>();
    if (paths.length === 0) return untouched;
    const { repo } = this;
    const dir = await mkdtemp(join(tmpdir(), 'lanefold-conflicts-'));
    try {
      const files = join(dir, 'files');
      const index = join(dir, 'index');
      await mkdir(files);
      await copyFile(repo.gitPath('index'), index);
      const env = { GIT_INDEX_FILE: index };
      await this.writeIndex(
        paths.map((path) => [
          path,
          [...conflicts.get(path)!].map(([stage, version]) => ({ ...version, stage })),
        ]),
        READ.label,
        env,
      );
      await repo.git([`--work-tree=${files}`, 'checkout', '--merge', ...FROM_STDIN], {
        env,
        background: true,
        label: READ.label,
        stdin: pathspecList(paths),
      });
      const plain = async (file: string) =>
        (await readFile(file, 'latin1')).replace(/^(<{7,}|>{7,}|\|{7,}) .*$/gm, '$1');
      for (const path of paths)
        if ((await plain(join(files, path))) === (await plain(join(repo.root, path)))) untouched.add(path);
      return untouched;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Copies files to `<file>.orig` beside them, as `git mergetool` does. Says the copies' paths. */
  private async keepCopies(paths: readonly string[]): Promise<string[]> {
    const copies: string[] = [];
    for (const path of paths) {
      const from = join(this.repo.root, path);
      let copy = `${path}.orig`;
      for (let n = 2; existsSync(join(this.repo.root, copy)); n++) copy = `${path}.orig${n}`;
      const to = join(this.repo.root, copy);
      if ((await lstat(from)).isSymbolicLink()) await symlink(await readlink(from), to);
      else await copyFile(from, to);
      copies.push(copy);
    }
    return copies;
  }

  /** Replaces all the index has for the paths with these versions. */
  private async writeIndex(
    entries: readonly (readonly [
      path: string,
      versions: readonly (Version & { readonly stage: number })[],
    ])[],
    label: string,
    env?: Record<string, string>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const none = '0'.repeat(this.repo.objectFormat === 'sha256' ? 64 : 40);
    await this.repo.git(['update-index', '-z', '--index-info'], {
      label,
      env,
      stdin: entries
        .flatMap(([path, versions]) => [
          `0 ${none}\t${path}\0`,
          ...versions.map(({ mode, oid, stage }) => `${mode} ${oid} ${stage}\t${path}\0`),
        ])
        .join(''),
    });
  }
}

/** `git checkout --merge` calls the sides "ours" and "theirs": names them as the stop did. */
async function nameSides(file: string, { ours, theirs }: ConflictOrigin['names']): Promise<void> {
  if (!(await lstat(file).catch(() => undefined))?.isFile()) return;
  const text = await readFile(file, 'latin1');
  const name = (value: string) => Buffer.from(value).toString('latin1');
  const named = text
    .replace(/^(<{7,}) ours(?=\r?$)/gm, (_, marker: string) => `${marker} ${name(ours)}`)
    .replace(/^(>{7,}) theirs(?=\r?$)/gm, (all, marker: string) =>
      theirs ? `${marker} ${name(theirs)}` : (all as string),
    );
  if (named !== text) await writeFile(file, named, 'latin1');
}
