/*
 * Plans that tidy the working tree: stop tracking files, and delete what git does not track.
 */

import { isDeepStrictEqual } from 'node:util';
import { unquotePath } from '../../../shared/blame';
import { filePattern, folderPattern } from '../../../shared/ignore';
import type { CleanScope, Operation } from '../../../shared/operations';
import { filePaths } from '../../git/args';
import { addIgnorePatterns, GITIGNORE, missingIgnorePatterns } from '../../repo/ignore';
import { isFilePath } from '../../repo/lineStaging';
import type { Repository } from '../../repo/repository';
import { cleanPreview, inspectClean } from '../cleanReview';
import type { PlanBuilder, PlanContext } from '../planner';
import { fileName, plural, reviewIgnored } from './common';

/** How many of the files and folders a clean would delete its plan lists (the review shows them). */
export const CLEAN_LISTED = 50;

/** An index entry: a tracked file, with what kind of thing it is. */
interface Tracked {
  readonly path: string;
  /** A submodule (a commit of another repository, not a file). */
  readonly submodule: boolean;
  readonly conflicted: boolean;
}

/** The tracked files that are, or are in, `paths` (as `git ls-files --stage` lists them). */
async function trackedUnder(repo: Repository, paths: readonly string[]): Promise<Tracked[]> {
  const { stdout } = await repo.git(['ls-files', '--stage', '-z', ...filePaths(...paths)], {
    readOnly: true,
    background: true,
    label: 'Tracked files',
  });
  const entries = new Map<string, Tracked>();
  for (const record of stdout.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, , stage] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    const known = entries.get(path);
    entries.set(path, {
      path,
      submodule: mode === '160000',
      conflicted: stage !== '0' || !!known?.conflicted,
    });
  }
  return [...entries.values()];
}

/** Those of `paths` an ignore rule covers, whether or not git tracks them. */
async function coveredByRule(repo: Repository, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  // --no-index: as if they were not tracked (a tracked file is otherwise never reported ignored).
  const result = await repo.git(['check-ignore', '--no-index', '-z', '--stdin'], {
    readOnly: true,
    background: true,
    label: 'Ignore rules',
    stdin: `${paths.join('\0')}\0`,
    okExitCodes: [0, 1],
  });
  return new Set(result.stdout.split('\0').filter(Boolean));
}

/**
 * Takes files or folders out of the index, leaving them on disk (`git rm --cached`). Undo puts
 * the index entries back from a snapshot, and takes back what was added to .gitignore.
 */
export async function planStopTracking(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'stopTracking' }>,
  b: PlanBuilder,
) {
  // A folder may come with a slash at its end; what is no path of the repository is refused.
  const asked: unknown[] = Array.isArray(op.paths) ? op.paths : [];
  const named = asked.map((path) => (isFilePath(path) ? path.replace(/\/+$/, '') : ''));
  const paths = [...new Set(named)];
  if (paths.length === 0 || paths.includes('')) {
    b.block('Choose a file or folder of the repository to stop tracking.', { final: true });
    return 'Stop tracking';
  }
  const tracked = await trackedUnder(ctx.repo, paths);
  const under = (path: string) =>
    tracked.filter((entry) => entry.path === path || entry.path.startsWith(`${path}/`));
  /** A folder: something tracked is in it (a file is tracked under its own name only). */
  const isFolder = (path: string) => under(path).some((entry) => entry.path !== path);
  const one = paths.length === 1 ? paths[0]! : undefined;
  const folders = paths.filter(isFolder);
  const title = one
    ? `Stop tracking ${isFolder(one) ? `${one}/` : fileName(one)}`
    : `Stop tracking ${plural(tracked.length, 'file')}`;

  const untracked = paths.find((path) => under(path).length === 0);
  if (untracked !== undefined) {
    b.block(`${untracked} is not tracked by git.`, { final: true });
    return title;
  }
  const submodule = tracked.find((entry) => entry.submodule);
  if (submodule)
    b.block(
      `${submodule.path} is a submodule, not a file: it is recorded in .gitmodules too, which this would leave behind.`,
      { final: true },
    );
  const conflicted = tracked.find((entry) => entry.conflicted);
  if (conflicted) b.block(`Resolve the conflict in ${conflicted.path} first.`, { final: true });
  // Staged content that is neither committed nor what the file holds now exists nowhere else:
  // git refuses to drop it.
  const changes = await ctx.worktreeChanges();
  const staged = new Set(changes.staged.map((file) => file.path));
  const edited = changes.unstaged.find(
    (file) =>
      file.status !== 'D' && staged.has(file.path) && tracked.some((entry) => entry.path === file.path),
  );
  if (edited)
    b.block(
      `${edited.path} has staged changes that differ from the file on disk: commit or unstage them first (git does not drop what is only staged).`,
      { final: true },
    );

  const count = tracked.length;
  const it = count === 1 ? 'it' : 'them';
  const what = one ? (isFolder(one) ? `${one}/` : one) : plural(count, 'file');
  const flags: [string, string][] = [
    [
      '--cached',
      `only the index: the ${count === 1 ? 'file' : 'files'} on disk ${count === 1 ? 'is' : 'are'} not touched`,
    ],
  ];
  if (folders.length > 0) flags.push(['-r', 'everything in the folder']);
  b.command(
    ['rm', '--cached', ...(folders.length > 0 ? ['-r'] : []), '-q', ...filePaths(...paths)],
    `Take ${what}${one && isFolder(one) ? ` (${plural(count, 'file')})` : ''} out of the index: git stops tracking ${it}, and ${count === 1 ? 'the file stays' : 'the files stay'} on disk.`,
    flags,
  );

  // Files never committed are simply untracked again; the others are staged as deleted.
  const added = new Set(changes.staged.filter((file) => file.status === 'A').map((file) => file.path));
  const committed = tracked.filter((entry) => !added.has(entry.path)).length;
  if (committed > 0)
    b.notice(
      'info',
      `${count === 1 ? 'It is' : committed === count ? 'They are' : `${committed} of them are`} staged as deleted: the next commit takes ${it} out of the repository (earlier commits keep ${it}), and deletes ${it} from the working tree of whoever pulls that commit.`,
    );

  let adds: string[] = [];
  if (op.ignore && !b.blocked) {
    // A rule that covers one already (`*.log`, for a log that was tracked anyway) is enough.
    const covered = await coveredByRule(ctx.repo, paths);
    const wanted = paths.filter((path) => !covered.has(path));
    const patterns = wanted.map((path) => (isFolder(path) ? folderPattern(path) : filePattern(path)));
    const writable = patterns.filter((pattern) => pattern !== undefined);
    adds = await missingIgnorePatterns(ctx.repo, 'shared', writable);
    if (writable.length < patterns.length)
      b.notice(
        'warning',
        `A name with a line break cannot be written to ${GITIGNORE}: that one will show up as untracked.`,
      );
    if (adds.length > 0) {
      b.notice(
        'info',
        `${adds.map((pattern) => `“${pattern}”`).join(', ')} ${adds.length === 1 ? 'is' : 'are'} added to ${GITIGNORE}, so git does not list ${it} as untracked.`,
      );
      const lines = adds;
      b.afterCommands = async () => {
        await addIgnorePatterns(ctx.repo, 'shared', lines);
      };
      // An ignore file that is itself ignored is in no snapshot unless asked for.
      await reviewIgnored(ctx, b, () => [GITIGNORE]);
    } else if (writable.length === patterns.length) {
      b.notice(
        'info',
        wanted.length === 0
          ? `An ignore rule covers ${it} already, so git will not list ${it} as untracked.`
          : `${GITIGNORE} has the ${writable.length === 1 ? 'rule' : 'rules'} for ${it} already.`,
      );
    }
  } else if (!op.ignore) {
    b.notice('info', `${count === 1 ? 'It shows' : 'They show'} up as untracked afterwards.`);
  }
  b.notice(
    'info',
    `Undo tracks ${it} again${adds.length > 0 ? `, and takes ${adds.length === 1 ? 'the line' : 'the lines'} out of ${GITIGNORE}` : ''}.`,
  );
  b.snapshot = true;
  // The files stay as they are: of the working tree, Undo puts back the ignore file only.
  b.restorePaths = adds.length > 0 ? [GITIGNORE] : [];
  b.stopsTracking = paths;
  b.doneMessage =
    `${count === 1 ? 'The file stays' : 'The files stay'} on disk${committed > 0 ? `, staged as deleted` : ''}.` +
    (adds.length > 0 ? ` Added ${adds.map((pattern) => `“${pattern}”`).join(', ')} to ${GITIGNORE}.` : '');
  return title;
}

/** What `git clean -n` says it would delete: files, and folders (ending in “/”) with all they hold. */
export function parseCleanDryRun(stdout: string): string[] {
  const prefix = 'Would remove ';
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith(prefix))
    .map((line) => unquotePath(line.slice(prefix.length)));
}

/** “3 files and 2 folders”, for what a clean deletes. */
export function cleanCount(entries: readonly string[]): string {
  const folders = entries.filter((entry) => entry.endsWith('/')).length;
  const files = entries.length - folders;
  return [files > 0 ? plural(files, 'file') : '', folders > 0 ? plural(folders, 'folder') : '']
    .filter(Boolean)
    .join(' and ');
}

/** The flag that widens or narrows a clean to ignored files. */
const cleanScopeFlag = (what: CleanScope) => (what === 'all' ? ['-x'] : what === 'ignored' ? ['-X'] : []);

function dryRun(repo: Repository, what: CleanScope) {
  return repo.git(['clean', '-n', '-d', ...cleanScopeFlag(what)], {
    readOnly: true,
    background: true,
    label: 'What a clean would delete',
  });
}

/**
 * Deletes what git does not track (`git clean -f -d`), after listing it. A snapshot keeps the
 * untracked files for Undo; ignored files are in no snapshot, and the plan says so.
 */
export async function planClean(ctx: PlanContext, op: Extract<Operation, { kind: 'clean' }>, b: PlanBuilder) {
  const what: CleanScope = op.what === 'all' || op.what === 'ignored' ? op.what : 'untracked';
  const title = 'Clean the working tree';
  const read = async () => {
    const { stdout, stderr } = await dryRun(ctx.repo, what);
    // Git can skip an unreadable folder with a warning and still return success.
    if (stderr.trim()) throw new Error('Incomplete clean preview');
    return inspectClean(ctx.repo.root, parseCleanDryRun(stdout));
  };
  const reviewed = await read().catch(() => undefined);
  if (!reviewed) {
    b.block('Could not verify the full list of files to delete. Nothing was deleted. Review again.');
    return title;
  }
  const entries = reviewed.map((item) => item.path);
  const total = entries.length;
  b.cleanItems = reviewed;
  b.cleanPreview = cleanPreview(reviewed, CLEAN_LISTED);
  const count = cleanCount(entries);
  const flags: [string, string][] = [
    ['-f', 'really delete (git refuses without it)'],
    ['-d', 'untracked folders too, with all they hold'],
  ];
  if (what === 'all') flags.push(['-x', 'ignored files too']);
  if (what === 'ignored') flags.push(['-X', 'only ignored files']);
  b.command(
    ['clean', '-f', '-d', ...cleanScopeFlag(what)],
    total === 0
      ? 'Delete what git does not track from the working tree.'
      : what === 'ignored'
        ? `Delete what git ignores from the working tree: ${count}.`
        : `Delete what git does not track from the working tree${what === 'all' ? ', ignored files included' : ''}: ${count}.`,
    flags,
  );
  if (total === 0) {
    b.block(
      what === 'ignored'
        ? 'There are no ignored files to delete.'
        : what === 'all'
          ? 'There are no untracked or ignored files to delete.'
          : 'There are no untracked files to delete.',
    );
    return title;
  }
  if (what === 'untracked') {
    b.risk('Deletes files');
    b.notice(
      'warning',
      `${total === 1 ? 'It is' : 'They are'} deleted from disk. Lanefold saves a snapshot first, so Undo brings ${total === 1 ? 'it' : 'them'} back.`,
    );
  } else {
    b.risk('Deletes ignored files for good');
    b.notice(
      'warning',
      what === 'all'
        ? 'Ignored files are not saved first (they can be huge): Undo cannot bring those back. It brings back the untracked files only, from a snapshot.'
        : 'Ignored files are not saved first (they can be huge): Undo cannot bring them back.',
    );
  }
  if (what !== 'ignored') {
    b.snapshot = true;
    b.restorePaths = [];
    b.cleans = true;
  }
  // The review can take a while: what is deleted must still be what it listed.
  b.recheck = async () =>
    isDeepStrictEqual(await read().catch(() => undefined), reviewed)
      ? undefined
      : 'The files to delete changed or could not be verified.';
  b.doneMessage = `Deleted ${count}.`;
  return title;
}
