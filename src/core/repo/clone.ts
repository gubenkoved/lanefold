import { redactCredentials } from '../../shared/shell';
import { validateRefName } from '../git/args';

/** The folder name git would pick ("https://host/team/app.git" → "app"). */
export function cloneFolderName(url: string): string {
  const name = url
    .trim()
    .replace(/[\\/]+$/, '')
    .replace(/\.git$/, '')
    .split(/[\\/:]/)
    .filter(Boolean)
    .at(-1);
  return name && name !== '.' && name !== '..' ? name : 'repository';
}

/** What a clone brings along or leaves out. Without any of it, git clones everything but submodules. */
export interface CloneOptions {
  /** Its submodules too, and theirs (`--recurse-submodules`). */
  readonly submodules?: boolean;
  /** Only the latest commit, without the history before it (`--depth 1`). */
  readonly latestOnly?: boolean;
  /** Only this branch (`--branch <name> --single-branch`). */
  readonly branch?: string;
}

/** A choice of the clone's Options step: the flags it adds are shown next to what it does. */
export interface CloneChoice {
  readonly id: 'submodules' | 'latestOnly' | 'branch';
  readonly label: string;
  /** The flags, as they read in the command. */
  readonly flags: string;
  /** A line under the label: VS Code cuts it short past some ninety characters. */
  readonly detail: string;
}

/** The Options step of a clone, in the order it lists them. None is chosen to begin with. */
export const CLONE_CHOICES: readonly CloneChoice[] = [
  {
    id: 'submodules',
    label: 'Include submodules',
    flags: '--recurse-submodules',
    detail: 'Also clones the repositories this one uses as submodules, and theirs.',
  },
  {
    id: 'latestOnly',
    label: 'Only the latest commit',
    flags: '--depth 1',
    detail: 'Without the history before it, which can be fetched later (git fetch --unshallow).',
  },
  {
    id: 'branch',
    label: 'Only one branch…',
    flags: '--branch <name> --single-branch',
    detail: 'Clones the branch chosen next, not the others.',
  },
];

/**
 * The options that the choices ticked in the Options step stand for; `branch` is the one chosen
 * for “Only one branch…” (without a name, every branch is cloned after all).
 */
export function cloneOptions(ticked: readonly CloneChoice['id'][], branch?: string): CloneOptions {
  return {
    submodules: ticked.includes('submodules') || undefined,
    latestOnly: ticked.includes('latestOnly') || undefined,
    branch: ticked.includes('branch') && branch ? branch : undefined,
  };
}

/**
 * The arguments of the `git clone` of `url` into the folder `target`. Neither can be read as an
 * option (they follow `--`), nor can the branch: a name git would not take for one is refused.
 */
export function cloneArgs(url: string, target: string, options: CloneOptions = {}): string[] {
  const args = ['clone'];
  if (options.submodules) args.push('--recurse-submodules');
  if (options.latestOnly) args.push('--depth', '1');
  if (options.branch !== undefined) {
    const problem = validateRefName(options.branch);
    if (problem) throw new Error(`Not a branch name: ${options.branch} (${problem}).`);
    args.push('--branch', options.branch, '--single-branch');
  }
  return [...args, '--', url, target];
}

/**
 * Why git could not reach or clone a repository, from what it wrote: the first thing it called
 * fatal (what follows is often advice), without the credentials a URL in it may carry. Undefined
 * when it called nothing fatal.
 */
export function failureReason(stderr: string): string | undefined {
  const fatal = /^(?:fatal|error): *(\S.*)$/m.exec(stderr)?.[1];
  return fatal ? redactCredentials(fatal.trim()) : undefined;
}

/** The arguments that list the branches of the repository at `url` (`git ls-remote`). */
export function remoteBranchesArgs(url: string): string[] {
  return ['ls-remote', '--heads', '--', url];
}

/** Parses `git ls-remote --heads`: the branches' names, in git's order (by name). */
export function parseRemoteBranches(stdout: string): string[] {
  const branches: string[] = [];
  for (const line of stdout.split('\n')) {
    const ref = line.slice(line.indexOf('\t') + 1).trim();
    if (line.includes('\t') && ref.startsWith('refs/heads/')) branches.push(ref.slice('refs/heads/'.length));
  }
  return branches;
}
