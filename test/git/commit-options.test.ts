import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import { readRecentAuthors } from '../../src/core/repo/authors';
import type { Repository } from '../../src/core/repo/repository';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { ALICE, BOB, TestRepo } from '../fixtures/repoBuilder';

describe('commit options and hooks (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let attempt: OpsHarness['attempt'];
  let dispose: OpsHarness['dispose'];

  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commit('base', { files: { 'a.txt': 'a\n' } });
    ({ repo, ops, run, attempt, dispose } = await openOps(test));
  });

  afterEach(() => dispose());

  /** Stages a change to a.txt. */
  async function stage(content = 'a changed\n'): Promise<void> {
    await test.write('a.txt', content);
    await test.git('add', 'a.txt');
  }

  /** Installs a hook that prints `lines` (to stderr, as tools do) and ends with `code`. */
  async function hook(name: string, code: number, lines: readonly string[] = [], folder = '.git/hooks') {
    const file = join(test.path, folder, name);
    await mkdir(join(test.path, folder), { recursive: true });
    const body = lines.map((line) => `echo '${line}' >&2`).join('\n');
    await writeFile(file, `#!/bin/sh\n${body}\nexit ${code}\n`);
    await chmod(file, 0o755);
  }

  const last = (format: string) => test.git('log', '-1', `--format=${format}`);
  const flagsOf = (plan: Awaited<ReturnType<RepoOperations['plan']>>) =>
    Object.fromEntries(plan.commands[0]!.flags.map(({ flag, meaning }) => [flag, meaning]));
  const blocker = (plan: Awaited<ReturnType<RepoOperations['plan']>>) =>
    plan.notices.find((notice) => notice.level === 'danger')?.text;

  describe('options', () => {
    it('records another author; the one who commits stays the committer', async () => {
      await stage();
      const plan = await ops.plan({
        kind: 'commit',
        message: 'Change a',
        author: '  Ada Lovelace   <ada@example.com> ',
      });
      expect(plan.commands[0]!.args).toEqual([
        'commit',
        '-m',
        'Change a',
        '--author=Ada Lovelace <ada@example.com>',
      ]);
      expect(flagsOf(plan)['--author']).toBe(
        'Ada Lovelace wrote the changes; you are recorded as the one who committed them',
      );
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await last('%an <%ae> / %cn <%ce>')).toBe(
        `Ada Lovelace <ada@example.com> / ${ALICE.name} <${ALICE.email}>`,
      );
    });

    it('takes an author only as “Name <email>”, never as something for git to look up', async () => {
      await stage();
      for (const author of ['Ada', 'ada@example.com', '<ada@example.com>', 'Ada <ada@example.com> x']) {
        const plan = await ops.plan({ kind: 'commit', message: 'Change a', author });
        expect(blocker(plan), author).toBe('Write the author as “Name <email>”.');
      }
      // A name that starts like an option is a name all the same.
      const result = await run({ kind: 'commit', message: 'Change a', author: '--amend <x@example.com>' });
      expect(result.status).toBe('done');
      expect(await last('%an <%ae>')).toBe('--amend <x@example.com>');
      expect(await test.log('HEAD')).toEqual(['Change a', 'base']);
    });

    it('credits co-authors with trailers at the end of the message, each once', async () => {
      await stage();
      const plan = await ops.plan({
        kind: 'commit',
        message: 'Change a\n\nTogether.\n',
        coAuthors: [
          'Bob Builder <bob@example.com>',
          'Carol Chen <carol@example.com>',
          'Bobby <BOB@example.com>',
        ],
      });
      const message =
        'Change a\n\nTogether.\n\n' +
        'Co-authored-by: Bob Builder <bob@example.com>\nCo-authored-by: Carol Chen <carol@example.com>';
      expect(plan.commands[0]!.args).toEqual(['commit', '-m', message]);
      expect(flagsOf(plan)['-m']).toBe('the message, ending in a “Co-authored-by” line for each co-author');
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await last('%B')).toBe(message);
      // git reads them as trailers (one block, with the sign-off it adds itself).
      await stage('again\n');
      await run({
        kind: 'commit',
        message: 'Change a again',
        signoff: true,
        coAuthors: ['Bob Builder <bob@example.com>'],
      });
      expect(await test.git('log', '-1', '--format=%(trailers:only,unfold)')).toBe(
        `Co-authored-by: Bob Builder <bob@example.com>\nSigned-off-by: ${ALICE.name} <${ALICE.email}>`,
      );
      await stage('once more\n');
      expect(blocker(await ops.plan({ kind: 'commit', message: 'x', coAuthors: ['Bob'] }))).toBe(
        'Write each co-author as “Name <email>”: “Bob” is not.',
      );
    });

    it('an amend that keeps the message credits co-authors in the last commit’s message', async () => {
      await test.commit('Second\n\nSigned-off-by: Dan Dubois <dan@example.com>', {
        files: { 'b.txt': 'b\n' },
      });
      const plan = await ops.plan({
        kind: 'commit',
        message: '',
        amend: true,
        coAuthors: ['Bob Builder <bob@example.com>'],
      });
      const message =
        'Second\n\nSigned-off-by: Dan Dubois <dan@example.com>\nCo-authored-by: Bob Builder <bob@example.com>';
      expect(plan.commands[0]!.args).toEqual(['commit', '--amend', '-m', message]);
      expect(plan.summary).toMatch(/with a commit that credits the co-author\.$/);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await last('%B')).toBe(message);
      expect((await ops.undo()).status).toBe('done');
      expect(await last('%B')).toBe('Second\n\nSigned-off-by: Dan Dubois <dan@example.com>');
    });

    it('commits with nothing staged only when an empty commit is allowed; Undo takes it back', async () => {
      expect(blocker(await ops.plan({ kind: 'commit', message: 'Empty' }))).toMatch(/Nothing is staged/);
      const plan = await ops.plan({ kind: 'commit', message: 'Empty', allowEmpty: true });
      expect(plan.blocked).toBeUndefined();
      expect(plan.commands[0]!.args).toEqual(['commit', '-m', 'Empty', '--allow-empty']);
      expect(flagsOf(plan)['--allow-empty']).toBe('make the commit even if it changes no file');
      expect(plan.summary).toBe('Record a commit that changes no file on main.');
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await test.log('HEAD')).toEqual(['Empty', 'base']);
      expect(await test.git('diff', '--name-only', 'HEAD~1', 'HEAD')).toBe('');
      // A message is still needed.
      expect(blocker(await ops.plan({ kind: 'commit', message: ' ', allowEmpty: true }))).toBe(
        'Write a commit message.',
      );
      expect((await ops.undo()).status).toBe('done');
      expect(await test.log('HEAD')).toEqual(['base']);
    });

    it('an amend can make its commit yours; a new commit is yours anyway', async () => {
      await test.commit('By Bob', { files: { 'b.txt': 'b\n' }, author: BOB });
      expect(await last('%an')).toBe(BOB.name);
      const plan = await ops.plan({ kind: 'commit', message: '', amend: true, resetAuthor: true });
      expect(plan.commands[0]!.args).toEqual(['commit', '--amend', '--no-edit', '--reset-author']);
      expect(flagsOf(plan)['--reset-author']).toBe('make you the author, as of now');
      expect(plan.summary).toMatch(/with a commit that has you as its author\.$/);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await last('%an <%ae> %s')).toBe(`${ALICE.name} <${ALICE.email}> By Bob`);
      expect((await ops.undo()).status).toBe('done');
      expect(await last('%an')).toBe(BOB.name);

      // Not both: git takes one or the other.
      const both = await ops.plan({
        kind: 'commit',
        message: '',
        amend: true,
        resetAuthor: true,
        author: 'Ada Lovelace <ada@example.com>',
      });
      expect(blocker(both)).toBe('Name another author, or make yourself the author: not both.');
      // Without amending there is no author to replace: the flag is left out.
      await stage();
      const fresh = await ops.plan({ kind: 'commit', message: 'Mine', resetAuthor: true });
      expect(fresh.commands[0]!.args).toEqual(['commit', '-m', 'Mine']);
    });

    it('skips the hooks when asked, and says which in the plan', async () => {
      await hook('pre-commit', 1, ['lint failed']);
      await hook('commit-msg', 1, ['bad message']);
      await stage();
      const plan = await ops.plan({ kind: 'commit', message: 'Change a', noVerify: true });
      expect(plan.commands[0]!.args).toEqual(['commit', '-m', 'Change a', '--no-verify']);
      expect(flagsOf(plan)['--no-verify']).toBe('do not run the pre-commit and commit-msg hooks');
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await test.log('HEAD')).toEqual(['Change a', 'base']);
    });

    it('puts every option on one commit', async () => {
      await test.commit('By Bob', { files: { 'b.txt': 'b\n' }, author: BOB });
      const plan = await ops.plan({
        kind: 'commit',
        message: 'Reworded',
        amend: true,
        signoff: true,
        author: 'Ada Lovelace <ada@example.com>',
        coAuthors: ['Bob Builder <bob@example.com>'],
        allowEmpty: true,
        noVerify: true,
      });
      expect(plan.commands[0]!.args).toEqual([
        'commit',
        '--amend',
        '-m',
        'Reworded\n\nCo-authored-by: Bob Builder <bob@example.com>',
        '--signoff',
        '--author=Ada Lovelace <ada@example.com>',
        '--allow-empty',
        '--no-verify',
      ]);
      // Every flag is explained.
      expect(plan.commands[0]!.flags.map((flag) => flag.flag)).toEqual([
        '--amend',
        '-m',
        '--signoff',
        '--author',
        '--allow-empty',
        '--no-verify',
      ]);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await last('%an|%s')).toBe('Ada Lovelace|Reworded');
    });
  });

  describe('a hook that refuses the commit', () => {
    it('says which hook, shows what it printed, and names the way past it', async () => {
      await hook('pre-commit', 1, [
        'src/app.ts',
        '  3:1  error  Unexpected console statement',
        '',
        '1 problem',
      ]);
      await stage();
      const result = await attempt({ kind: 'commit', message: 'Change a' });
      expect(result).toMatchObject({
        status: 'failed',
        errorKind: 'hookRejected',
        message:
          'The pre-commit hook refused the commit. To commit anyway, tick “Skip hooks” under More options.',
        hookOutput: 'src/app.ts\n  3:1  error  Unexpected console statement\n\n1 problem',
      });
      // Nothing was committed, and what was staged still is.
      expect(await test.log('HEAD')).toEqual(['base']);
      expect(await test.git('status', '--porcelain')).toBe('M  a.txt');
      expect((await run({ kind: 'commit', message: 'Change a', noVerify: true })).status).toBe('done');
    });

    it('says so too when the hook printed nothing', async () => {
      await hook('commit-msg', 3);
      await stage();
      expect(await attempt({ kind: 'commit', message: 'Change a' })).toMatchObject({
        status: 'failed',
        errorKind: 'hookRejected',
        message:
          'The commit-msg hook refused the commit. It printed nothing. To commit anyway, tick “Skip hooks” under More options.',
        hookOutput: undefined,
      });
    });

    it('names the hooks it may have been when several run, wherever git is told to find them', async () => {
      await test.git('config', 'core.hooksPath', '.githooks');
      await hook('pre-commit', 0, [], '.githooks');
      await hook('commit-msg', 1, ['Start the subject with a ticket'], '.githooks');
      await stage();
      expect(await attempt({ kind: 'commit', message: 'Change a' })).toMatchObject({
        errorKind: 'hookRejected',
        message:
          'A hook (pre-commit or commit-msg) refused the commit. To commit anyway, tick “Skip hooks” under More options.',
        hookOutput: 'Start the subject with a ticket',
      });
    });

    it('does not offer to skip the one hook that skipping leaves running', async () => {
      await hook('prepare-commit-msg', 1, ['no template']);
      await stage();
      const result = await attempt({ kind: 'commit', message: 'Change a', noVerify: true });
      expect(result).toMatchObject({
        errorKind: 'hookRejected',
        message:
          'The prepare-commit-msg hook refused the commit. “Skip hooks” does not skip that one: it prepares the message.',
      });
    });

    it('is not blamed for what git refuses itself, nor a hook that is not run', async () => {
      // A hook that lets everything through: git stops for its own reason.
      await hook('pre-commit', 0);
      await test.commit('Second', { files: { 'a.txt': 'second\n' } });
      await stage('a\n');
      const empty = await attempt({ kind: 'commit', message: '', amend: true });
      expect(empty.status).toBe('failed');
      expect(empty.errorKind).not.toBe('hookRejected');
      expect(empty.hookOutput).toBeUndefined();
      // A file in the hooks folder that git would not run (a sample) refuses nothing.
      await writeFile(join(test.path, '.git/hooks/commit-msg.sample'), '#!/bin/sh\nexit 1\n');
      expect((await run({ kind: 'commit', message: 'Back to a' })).status).toBe('done');
    });
  });

  it('lists the authors of recent commits, the busiest first, without oneself', async () => {
    const carol = { name: 'Carol Chen', email: 'carol@example.com' };
    await test.commit('one', { author: carol });
    await test.commit('two', { author: BOB });
    await test.commit('three', { author: BOB });
    await test.commit('four', { author: { name: 'Robert Builder', email: 'BOB@example.com' } });
    // Commits of other branches count too: that is where the people one works with are.
    await test.checkoutNew('side', 'HEAD~4');
    await test.commit('side', { author: { name: 'Dan Dubois', email: 'dan@example.com' } });
    await test.checkout('main');
    // The fixture's own commits are Alice's, who is asking.
    expect(await readRecentAuthors(repo)).toEqual([
      'Robert Builder <BOB@example.com>',
      'Dan Dubois <dan@example.com>',
      'Carol Chen <carol@example.com>',
    ]);
  });
});
