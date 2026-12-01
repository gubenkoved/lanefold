import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitRunner } from '../../src/core/git/runner';
import { readReflog, readReflogRefs } from '../../src/core/repo/reflog';
import { Repository } from '../../src/core/repo/repository';
import { testGitBinary, TestRepo } from '../fixtures/repoBuilder';

describe('reflog (real git)', () => {
  let test: TestRepo;
  let repo: Repository;

  beforeEach(async () => {
    test = await TestRepo.create();
    repo = (await Repository.open(test.runner, test.path))!;
  });

  afterEach(async () => {
    await test.dispose();
  });

  it('is empty before the first commit', async () => {
    expect(await readReflog(repo, 100)).toEqual([]);
  });

  it('lists where HEAD has been and marks commits only the reflog still has', async () => {
    await test.commits('one', 'two');
    const doomed = await test.commit('doomed work');
    await test.git('reset', '-q', '--hard', 'HEAD~1');
    await test.checkoutNew('topic');

    const entries = await readReflog(repo, 100);
    expect(entries.map((e) => [e.action, e.subject])).toEqual([
      ['checkout', 'two'],
      ['reset', 'two'],
      ['commit', 'doomed work'],
      ['commit', 'two'],
      ['commit (initial)', 'one'],
    ]);
    expect(entries.filter((e) => e.lost).map((e) => e.sha)).toEqual([doomed]);
    expect(entries[0]!.detail).toBe('moving from main to topic');
    expect((await readReflog(repo, 2)).length).toBe(2);
  });

  it('reads a branch’s own reflog: its moves only, with what it left behind marked lost', async () => {
    await test.commits('one', 'two');
    await test.checkoutNew('topic');
    const doomed = await test.commit('topic work');
    await test.git('commit', '-q', '--amend', '-m', 'topic work, amended');
    await test.checkout('main');
    await test.commit('three');

    const topic = await readReflog(repo, 100, 'refs/heads/topic');
    expect(topic.map((entry) => [entry.action, entry.detail, entry.subject])).toEqual([
      ['commit (amend)', 'topic work, amended', 'topic work, amended'],
      ['commit', 'topic work', 'topic work'],
      ['branch', 'Created from HEAD', 'two'],
    ]);
    // Numbered as git numbers them (topic@{0}…), and none of HEAD's checkouts among them.
    expect(topic.map((entry) => entry.index)).toEqual([0, 1, 2]);
    for (const entry of topic) expect(await test.rev(`topic@{${entry.index}}`)).toBe(entry.sha);
    expect(topic.filter((entry) => entry.lost).map((entry) => entry.sha)).toEqual([doomed]);
    // main's has what happened on main, whichever branch was checked out meanwhile.
    expect((await readReflog(repo, 100, 'refs/heads/main')).map((entry) => entry.subject)).toEqual([
      'three',
      'two',
      'one',
    ]);
    // Without a name it is HEAD's, as ever; a branch that is not there has none.
    expect((await readReflog(repo, 100))[0]).toMatchObject({ action: 'commit', subject: 'three' });
    expect(await readReflog(repo, 100, 'refs/heads/nope')).toEqual([]);
  });

  it('reads a remote branch’s reflog: what each fetch and push made of it', async () => {
    const remote = await TestRepo.create({ bare: true });
    try {
      await test.commit('one');
      await test.addRemote('origin', remote);
      await test.git('push', '-q', '-u', 'origin', 'main');
      const pushed = await test.rev('HEAD');
      // Rewritten on the remote behind this clone's back, then fetched. The remote takes the
      // commit itself: a push from here, even to its path, moves origin/main too (git 2.56).
      await test.git('commit', '-q', '--amend', '-m', 'one, rewritten elsewhere');
      const rewritten = await test.rev('HEAD');
      await remote.git('fetch', '-q', test.path, '+main:main');
      await test.git('reset', '-q', '--hard', pushed);
      await test.git('fetch', '-q', 'origin');

      const entries = await readReflog(repo, 100, 'refs/remotes/origin/main');
      expect(entries.map((entry) => [entry.action, entry.detail, entry.sha])).toEqual([
        ['fetch -q origin', 'forced-update', rewritten],
        ['update by push', '', pushed],
      ]);
      expect(await readReflogRefs(repo)).toEqual(['refs/heads/main', 'refs/remotes/origin/main']);
    } finally {
      await remote.dispose();
    }
  });

  it('lists the branches that have a reflog, with git’s own command or without it', async () => {
    expect(await readReflogRefs(repo)).toEqual([]);
    await test.commit('one');
    await test.branch('feature/login');
    await test.branch('gone');
    await test.git('branch', '-D', 'gone');
    await test.tag('v1');
    await test.write('file-1.txt', 'stashed\n');
    await test.git('stash', 'push', '-q');
    // Branches only: not HEAD (always there), tags or the stash.
    const expected = ['refs/heads/feature/login', 'refs/heads/main'];
    expect(await readReflogRefs(repo)).toEqual(expected);
    // git before 2.45 has no `reflog list`: its reflogs are files.
    const binary = await testGitBinary();
    const old = new GitRunner(
      { ...binary, version: { major: 2, minor: 30, patch: 0, raw: 'git version 2.30.0' } },
      { env: test.env },
    );
    expect(old.features.reflogList).toBe(false);
    expect(await readReflogRefs((await Repository.open(old, test.path))!)).toEqual(expected);
  });

  it('numbers the entries as git does, and dates them when HEAD moved', async () => {
    await test.commits('one', 'two');
    // Renaming the branch HEAD is on notes something git does not show, but counts.
    await test.git('branch', '-m', 'main', 'trunk');
    await test.commit('three');
    test.at('2030-01-01');
    await test.git('checkout', '-q', 'HEAD~1');

    const entries = await readReflog(repo, 100);
    const numbers = (await test.git('log', '-g', '--format=%gd')).split('\n');
    expect(entries.map((entry) => `HEAD@{${entry.index}}`)).toEqual(numbers);
    expect(entries.map((entry) => entry.index)).not.toEqual(entries.map((_, position) => position));
    for (const entry of entries) expect(await test.rev(`HEAD@{${entry.index}}`)).toBe(entry.sha);
    // When HEAD moved there, not when the commit was made.
    expect(entries[0]!.time).toBe(Date.parse('2030-01-01T10:00:00Z') / 1000);
    expect(entries[1]!.time).toBe(Number(await test.git('log', '-1', '--format=%ct', 'trunk')));
  });
});
