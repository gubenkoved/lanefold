import { describe, expect, it } from 'vitest';
import {
  CLONE_CHOICES,
  cloneArgs,
  cloneFolderName,
  cloneOptions,
  failureReason,
  parseRemoteBranches,
  remoteBranchesArgs,
} from '../../src/core/repo/clone';

describe('clone folder names', () => {
  it('takes the last part of the URL without .git, like git does', () => {
    expect(cloneFolderName('https://github.com/owner/app.git')).toBe('app');
    expect(cloneFolderName('https://github.com/owner/app/')).toBe('app');
    expect(cloneFolderName('git@github.com:owner/tool.git')).toBe('tool');
    expect(cloneFolderName('ssh://host/srv/repos/thing.git/')).toBe('thing');
    expect(cloneFolderName('/home/me/projects/local')).toBe('local');
    expect(cloneFolderName('C:\\work\\repo.git')).toBe('repo');
    expect(cloneFolderName('..')).toBe('repository');
  });
});

describe('clone arguments', () => {
  const url = 'https://example.com/team/app.git';
  const target = '/work/app';

  it('with nothing chosen, clones as git does by default', () => {
    expect(cloneArgs(url, target)).toEqual(['clone', '--', url, target]);
    expect(cloneArgs(url, target, cloneOptions([]))).toEqual(['clone', '--', url, target]);
  });

  it('adds what each choice stands for', () => {
    expect(cloneArgs(url, target, cloneOptions(['submodules']))).toEqual([
      'clone',
      '--recurse-submodules',
      '--',
      url,
      target,
    ]);
    expect(cloneArgs(url, target, cloneOptions(['latestOnly']))).toEqual([
      'clone',
      '--depth',
      '1',
      '--',
      url,
      target,
    ]);
    expect(cloneArgs(url, target, cloneOptions(['branch'], 'release/2.x'))).toEqual([
      'clone',
      '--branch',
      'release/2.x',
      '--single-branch',
      '--',
      url,
      target,
    ]);
  });

  it('combines the choices, in the order the Options step lists them whatever order they were ticked in', () => {
    expect(cloneArgs(url, target, cloneOptions(['branch', 'latestOnly', 'submodules'], 'main'))).toEqual([
      'clone',
      '--recurse-submodules',
      '--depth',
      '1',
      '--branch',
      'main',
      '--single-branch',
      '--',
      url,
      target,
    ]);
  });

  it('shows with each choice the flags it adds', () => {
    expect(CLONE_CHOICES.map((choice) => choice.id)).toEqual(['submodules', 'latestOnly', 'branch']);
    for (const choice of CLONE_CHOICES) {
      const added = cloneArgs(url, target, cloneOptions([choice.id], '<name>')).slice(1, -3);
      expect(added.join(' '), choice.label).toBe(choice.flags);
    }
    // An action that asks for more ends in “…”.
    expect(CLONE_CHOICES.filter((choice) => choice.label.endsWith('…')).map((choice) => choice.id)).toEqual([
      'branch',
    ]);
    // The history left out can be fetched later, and the choice says so.
    expect(CLONE_CHOICES.find((choice) => choice.id === 'latestOnly')?.detail).toMatch(/fetched later/);
    // A line each, whole: the picker cuts a longer one short.
    for (const choice of CLONE_CHOICES) expect(choice.detail.length, choice.label).toBeLessThanOrEqual(90);
  });

  it('“Only one branch…” without a branch clones every branch after all', () => {
    expect(cloneOptions(['branch'])).toEqual({});
    expect(cloneOptions(['branch'], '')).toEqual({});
    // A branch chosen without the choice ticked is not asked for.
    expect(cloneOptions(['submodules'], 'main')).toEqual({ submodules: true });
  });

  it('never lets a URL, a folder or a branch be read as an option', () => {
    // After `--`, git takes them for what they are.
    expect(cloneArgs('--upload-pack=touch /tmp/owned', '-o', { latestOnly: true })).toEqual([
      'clone',
      '--depth',
      '1',
      '--',
      '--upload-pack=touch /tmp/owned',
      '-o',
    ]);
    expect(() => cloneArgs(url, target, { branch: '--upload-pack=evil' })).toThrow(/Not a branch name/);
    expect(() => cloneArgs(url, target, { branch: 'two words' })).toThrow(/Not a branch name/);
    expect(() => cloneArgs(url, target, { branch: '' })).toThrow(/Not a branch name/);
  });
});

describe('the branches of a repository to clone', () => {
  it('are asked of the remote itself, the URL never read as an option', () => {
    expect(remoteBranchesArgs('https://example.com/team/app.git')).toEqual([
      'ls-remote',
      '--heads',
      '--',
      'https://example.com/team/app.git',
    ]);
    expect(remoteBranchesArgs('--upload-pack=evil').at(-2)).toBe('--');
  });

  it('are read from what git lists, by name', () => {
    const stdout = [
      `${'a'.repeat(40)}\trefs/heads/feature/search`,
      `${'b'.repeat(40)}\trefs/heads/main`,
      `${'c'.repeat(64)}\trefs/heads/release-2.x\r`,
      // Not branches: git lists none of these with --heads, and none is taken for one.
      `${'d'.repeat(40)}\tHEAD`,
      `${'e'.repeat(40)}\trefs/tags/v1.0`,
      'warning: redirecting to https://example.com/team/app.git/',
      '',
    ].join('\n');
    expect(parseRemoteBranches(stdout)).toEqual(['feature/search', 'main', 'release-2.x']);
    expect(parseRemoteBranches('')).toEqual([]);
  });
});

describe('why a repository could not be reached', () => {
  it('is the first thing git called fatal, not the advice that follows', () => {
    const stderr = [
      "fatal: '/srv/nope.git' does not appear to be a git repository",
      'fatal: Could not read from remote repository.',
      '',
      'Please make sure you have the correct access rights',
      'and the repository exists.',
    ].join('\n');
    expect(failureReason(stderr)).toBe("'/srv/nope.git' does not appear to be a git repository");
    expect(failureReason("Cloning into 'app'...\nerror: RPC failed; curl 56\nfatal: early EOF\n")).toBe(
      'RPC failed; curl 56',
    );
  });

  it('never shows credentials written into the URL', () => {
    expect(
      failureReason(
        "fatal: unable to access 'https://me:s3cret@example.com/app.git/': Could not resolve host",
      ),
    ).toBe("unable to access 'https://***@example.com/app.git/': Could not resolve host");
  });

  it('is unknown when git called nothing fatal', () => {
    expect(failureReason('')).toBeUndefined();
    expect(failureReason("Cloning into 'app'...\n")).toBeUndefined();
  });
});
