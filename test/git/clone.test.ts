import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitError } from '../../src/core/git/errors';
import { GitRunner, type GitCommandEnd, type GitCommandStart } from '../../src/core/git/runner';
import {
  cloneArgs,
  cloneOptions,
  failureReason,
  parseRemoteBranches,
  remoteBranchesArgs,
  type CloneOptions,
} from '../../src/core/repo/clone';
import { TestRepo } from '../fixtures/repoBuilder';

/**
 * Modern git refuses to clone submodules over the file transport unless allowed: the fixtures
 * (and only they) allow it, through the environment of the test's git runner.
 */
const ALLOW_FILE_PROTOCOL = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'protocol.file.allow',
  GIT_CONFIG_VALUE_0: 'always',
};

/** Cloning with each option, from a bare repository in a local folder that has a submodule. */
describe('clone (real git)', () => {
  let lib: TestRepo;
  let app: TestRepo;
  /** Where clones go, and where the bare repository is. */
  let work: string;
  /** The bare repository, by its folder and as a `file://` URL (a local folder is never cloned shallow). */
  let bare: string;
  let url: string;
  /** main's commits, oldest first. */
  let main: string[];
  let libTip: string;

  beforeEach(async () => {
    lib = await TestRepo.create();
    [, libTip] = (await lib.commits('lib one', 'lib two')) as [string, string];
    app = await TestRepo.create({ runnerOptions: { env: ALLOW_FILE_PROTOCOL } });
    const [one, two] = (await app.commits('one', 'two')) as [string, string];
    await app.checkoutNew('feature');
    await app.commit('feature work', { files: { 'feature.txt': 'feature\n' } });
    await app.checkout('main');
    await app.git('submodule', 'add', '-q', '--', lib.path, 'libs/lib');
    await app.git('commit', '-q', '-m', 'Add lib');
    main = [one, two, await app.rev('main')];
    work = await mkdtemp(join(process.env.LANEFOLD_TEST_TMP ?? tmpdir(), 'lanefold-clone-'));
    bare = join(work, 'app.git');
    await app.git('clone', '-q', '--bare', app.path, bare);
    url = pathToFileURL(bare).href;
  });

  afterEach(async () => {
    await rm(work, { recursive: true, force: true });
    await app.dispose();
    await lib.dispose();
  });

  /** Clones as Lanefold does: in the parent folder, with the arguments it builds. */
  async function clone(options: CloneOptions, from = url, runner = app.runner): Promise<string> {
    const target = join(work, `clone-${Math.random().toString(36).slice(2)}`);
    await runner.run({ cwd: work, args: cloneArgs(from, target, options), label: 'Clone' });
    return target;
  }

  const git = (repo: string, ...args: string[]) =>
    app.runner.run({ cwd: repo, args }).then((result) => result.stdout.trim());
  const count = (repo: string, rev = 'HEAD') => git(repo, 'rev-list', '--count', rev).then(Number);
  const remoteBranches = (repo: string) =>
    git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/').then((out) =>
      out.split('\n').filter((name) => name !== 'origin' && name !== 'origin/HEAD'),
    );

  it('with nothing chosen, brings every branch and the whole history, but no submodule', async () => {
    const target = await clone(cloneOptions([]));
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(main[2]);
    expect(await count(target)).toBe(3);
    expect(await remoteBranches(target)).toEqual(['origin/feature', 'origin/main']);
    expect(await git(target, 'rev-parse', '--is-shallow-repository')).toBe('false');
    // The submodule is recorded, but not cloned (“-”): its folder is empty.
    expect(await git(target, 'submodule', 'status')).toBe(`-${libTip} libs/lib`);
    expect(existsSync(join(target, 'libs/lib/file-2.txt'))).toBe(false);
  });

  it('Include submodules: clones them too, at the commits the repository records', async () => {
    const target = await clone(cloneOptions(['submodules']));
    expect(await git(join(target, 'libs/lib'), 'rev-parse', 'HEAD')).toBe(libTip);
    expect(await git(target, 'submodule', 'status')).toMatch(new RegExp(`^${libTip} libs/lib`));
    expect(await readFile(join(target, 'libs/lib/file-2.txt'), 'utf8')).toBe('lib two\n');
    expect(await count(target)).toBe(3);
  });

  it('Only the latest commit: no history, which can be fetched later', async () => {
    const target = await clone(cloneOptions(['latestOnly']));
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(main[2]);
    expect(await count(target)).toBe(1);
    expect(await git(target, 'rev-parse', '--is-shallow-repository')).toBe('true');
    // As git does for a shallow clone: the one branch.
    expect(await remoteBranches(target)).toEqual(['origin/main']);

    await git(target, 'fetch', '-q', '--unshallow');
    expect(await count(target)).toBe(3);
    expect(await git(target, 'rev-parse', '--is-shallow-repository')).toBe('false');
  });

  it('Only one branch…: that branch is checked out, and the only one fetched from then on', async () => {
    const target = await clone(cloneOptions(['branch'], 'feature'));
    expect(await git(target, 'branch', '--show-current')).toBe('feature');
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(await app.rev('feature'));
    expect(await remoteBranches(target)).toEqual(['origin/feature']);
    expect(await git(target, 'config', '--get-all', 'remote.origin.fetch')).toBe(
      '+refs/heads/feature:refs/remotes/origin/feature',
    );
    expect(await count(target)).toBe(3);
  });

  it('all three together: one commit of one branch, with its submodules', async () => {
    const target = await clone(cloneOptions(['submodules', 'latestOnly', 'branch'], 'main'));
    expect(await git(target, 'branch', '--show-current')).toBe('main');
    expect(await count(target)).toBe(1);
    expect(await remoteBranches(target)).toEqual(['origin/main']);
    expect(await readFile(join(target, 'libs/lib/file-2.txt'), 'utf8')).toBe('lib two\n');
    // The submodule comes whole, as git clones one unless told otherwise.
    expect(await count(join(target, 'libs/lib'))).toBe(2);
  });

  it('lists the branches of the repository to clone, from a folder that is no repository', async () => {
    const elsewhere = join(work, 'elsewhere');
    await mkdir(elsewhere);
    for (const from of [url, bare]) {
      const { stdout } = await app.runner.run({
        cwd: elsewhere,
        args: remoteBranchesArgs(from),
        readOnly: true,
      });
      expect(parseRemoteBranches(stdout)).toEqual(['feature', 'main']);
    }
  });

  it('says why the branches cannot be listed, and stops listing when cancelled', async () => {
    const missing = join(work, 'missing.git');
    const error = await app.runner.run({ cwd: work, args: remoteBranchesArgs(missing), readOnly: true }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(GitError);
    expect(failureReason((error as GitError).stderr)).toBe(
      `'${missing}' does not appear to be a git repository`,
    );

    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      app.runner.run({ cwd: work, args: remoteBranchesArgs(url), signal: cancelled.signal }),
    ).rejects.toThrow();
  });

  it('a branch the repository does not have fails the clone, and git leaves no folder behind', async () => {
    const target = join(work, 'no-such-branch');
    const failure = await app.runner
      .run({ cwd: work, args: cloneArgs(url, target, cloneOptions(['branch'], 'nope')) })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failureReason((failure as GitError).stderr)).toBe(
      'Remote branch nope not found in upstream origin',
    );
    expect(existsSync(target)).toBe(false);
  });

  it('a submodule that cannot be cloned fails the command, but the repository itself is cloned', async () => {
    // Without the fixtures' allowance, git refuses the submodule's local folder.
    const strict = new GitRunner(app.runner.binary, { env: { ...app.env, GIT_CONFIG_COUNT: '0' } });
    const target = join(work, 'without-submodules');
    const failure = await strict
      .run({ cwd: work, args: cloneArgs(url, target, cloneOptions(['submodules'])) })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(GitError);
    expect(failureReason((failure as GitError).stderr)).toBe("transport 'file' not allowed");
    expect(existsSync(join(target, '.git'))).toBe(true);
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(main[2]);
    expect(await git(target, 'status', '--porcelain')).toBe('');
  });

  it('keeps credentials written into the URL out of what the Git Console is told', async () => {
    const started: GitCommandStart[] = [];
    const ended: GitCommandEnd[] = [];
    // Only local folders may be reached: the commands fail before any connection is made.
    const offline = new GitRunner(app.runner.binary, {
      env: { ...app.env, GIT_ALLOW_PROTOCOL: 'file' },
      listener: { onCommandStart: (e) => started.push(e), onCommandEnd: (e) => ended.push(e) },
    });
    const secret = 'https://me:s3cret-t0ken@example.invalid/team/app.git';
    const target = join(work, 'private');
    const options = cloneOptions(['submodules', 'latestOnly', 'branch'], 'main');
    await expect(offline.run({ cwd: work, args: cloneArgs(secret, target, options) })).rejects.toThrow();
    await expect(offline.run({ cwd: work, args: remoteBranchesArgs(secret) })).rejects.toThrow();

    expect(started.map((entry) => entry.args.slice(0, 2))).toEqual([
      ['clone', '--recurse-submodules'],
      ['ls-remote', '--heads'],
    ]);
    const told = JSON.stringify([started, ended]);
    expect(told).toContain('https://***@example.invalid/team/app.git');
    expect(told).not.toContain('s3cret');
    expect(existsSync(target)).toBe(false);
  });
});
