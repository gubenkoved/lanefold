import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitError } from '../../src/core/git/errors';
import type { RepoOperations } from '../../src/core/ops/operations';
import { readLostCommits } from '../../src/core/repo/lostCommits';
import { readReflog } from '../../src/core/repo/reflog';
import type { RepoData } from '../../src/core/repo/repoData';
import type { Repository } from '../../src/core/repo/repository';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('lost commits (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let data: RepoData;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];

  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commit('base', { files: { 'a.txt': 'a\n', 'b.txt': 'b\n' } });
    ({ repo, data, ops, run, dispose } = await openOps(test));
  });

  afterEach(() => dispose());

  const stashes = () => test.git('stash', 'list', '--format=%gd %gs');
  const lost = async () => (await readLostCommits(repo)).commits;

  /** A stash of a.txt (and, with `untracked`, of a new file), dropped right away: its commit. */
  async function droppedStash(message: string | undefined, untracked = false): Promise<string> {
    await test.write('a.txt', `${message ?? 'wip'}\n`);
    if (untracked) await test.write('new.txt', 'new\n');
    await test.git(
      'stash',
      'push',
      '-q',
      ...(untracked ? ['--include-untracked'] : []),
      ...(message ? ['-m', message] : []),
    );
    const sha = await test.rev('refs/stash');
    await test.git('stash', 'drop', '-q');
    return sha;
  }

  it('finds nothing in a repository that lost nothing', async () => {
    await test.write('a.txt', 'kept\n');
    await test.git('stash', 'push', '-q', '-m', 'still listed');
    await test.write('a.txt', 'kept too\n');
    await test.git('stash', 'push', '-q', '-m', 'listed on top');
    // Stashes on the list (the older ones are held by the stash's reflog alone) are not lost.
    expect(await readLostCommits(repo)).toEqual({ commits: [], total: 0 });
  });

  it('finds dropped stashes and the tips of deleted branches, newest first, and tells them apart', async () => {
    test.at('2024-03-01');
    const first = await droppedStash('half an idea');
    test.at('2024-03-02');
    // A branch made and deleted without ever being checked out: no reflog has its commits.
    const tree = await test.git('rev-parse', 'HEAD^{tree}');
    const below = await test.git('commit-tree', '-p', 'HEAD', '-m', 'elsewhere, one', tree);
    test.at('2024-03-03');
    const tip = await test.git('commit-tree', '-p', below, '-m', 'elsewhere, two', tree);
    await test.git('branch', 'elsewhere', tip);
    await test.git('branch', '-D', 'elsewhere');
    test.at('2024-03-04');
    const second = await droppedStash(undefined, true);
    // What a reflog still holds is not lost here: the reflog view shows it.
    test.at('2024-03-05');
    const reset = await test.commit('left by a reset');
    await test.git('reset', '-q', '--hard', 'HEAD~1');

    const found = await readLostCommits(repo);
    expect(found.total).toBe(3);
    expect(found.commits).toEqual([
      {
        sha: second,
        subject: expect.stringMatching(/^WIP on main: [0-9a-f]+ base$/),
        author: 'Alice Archer',
        time: Date.parse('2024-03-04T10:00:00Z') / 1000,
        stash: { message: expect.stringMatching(/^[0-9a-f]+ base$/), generated: true, branch: 'main' },
      },
      // Only the tip: the commits under it come back with it.
      {
        sha: tip,
        subject: 'elsewhere, two',
        author: 'Alice Archer',
        time: Date.parse('2024-03-03T10:00:00Z') / 1000,
      },
      {
        sha: first,
        subject: 'On main: half an idea',
        author: 'Alice Archer',
        time: Date.parse('2024-03-01T10:00:00Z') / 1000,
        stash: { message: 'half an idea', generated: false, branch: 'main' },
      },
    ]);
    expect(found.commits.map((commit) => commit.sha)).not.toContain(reset);
    expect((await readReflog(repo, 10)).find((entry) => entry.sha === reset)).toMatchObject({ lost: true });
  });

  it('finds the commits of a branch deleted so long ago that HEAD’s reflog forgot them', async () => {
    await test.checkoutNew('topic');
    await test.commits('topic one', 'topic two');
    const tip = await test.rev('HEAD');
    await test.checkout('main');
    await test.git('branch', '-D', 'topic');
    // HEAD's reflog still has them: not for this search.
    expect(await lost()).toEqual([]);
    await test.git('reflog', 'expire', '--expire=now', 'HEAD');
    expect(await lost()).toMatchObject([{ sha: tip, subject: 'topic two' }]);
    expect((await lost())[0]!.stash).toBeUndefined();

    // A branch there brings them back: no longer lost.
    await run({ kind: 'createBranch', name: 'rescued', at: tip });
    expect(await test.log('rescued')).toEqual(['topic two', 'topic one', 'base']);
    expect(await lost()).toEqual([]);
  });

  it('does not take a merge of a one-commit branch for a stash', async () => {
    await test.checkoutNew('side');
    await test.commit('side work');
    await test.checkout('main');
    const merge = await test.merge('side', { noFF: true, message: 'On main: looks like a stash' });
    await test.git('reset', '-q', '--hard', 'HEAD~1');
    await test.git('branch', '-D', 'side');
    // No reflog has it any more (HEAD's and main's did), nor does what the reset left behind.
    await test.git('reflog', 'expire', '--expire=now', '--all');
    await test.git('update-ref', '-d', 'ORIG_HEAD');
    const found = await lost();
    expect(found).toMatchObject([{ sha: merge, subject: 'On main: looks like a stash' }]);
    expect(found[0]!.stash).toBeUndefined();
    const plan = await ops.plan({ kind: 'stashStore', commit: merge });
    expect(plan.blocked).toBe(true);
    expect(plan.notices[0]!.text).toMatch(/not a stash/);
  });

  it('puts a dropped stash back on the stash list, and Undo takes it off again', async () => {
    const dropped = await droppedStash('half an idea', true);
    await test.write('b.txt', 'another\n');
    await test.git('stash', 'push', '-q', '-m', 'still listed');
    expect(await lost()).toMatchObject([{ sha: dropped, stash: { message: 'half an idea' } }]);

    const plan = await ops.plan({ kind: 'stashStore', commit: dropped });
    expect(plan.title).toBe('Put the stash “half an idea” back on the stash list');
    expect(plan.action).toBe('Put back');
    expect(plan.commands.map((command) => command.args)).toEqual([
      ['stash', 'store', '-m', 'On main: half an idea', dropped],
    ]);
    expect(plan.destructive).toBe(false);
    const result = await ops.execute(plan.id);
    expect(result).toMatchObject({
      status: 'done',
      outcome: 'Put the stash “half an idea” back on the stash list',
      message: 'It is stash@{0} now.',
    });
    expect(await stashes()).toBe('stash@{0} On main: half an idea\nstash@{1} On main: still listed');
    expect(await lost()).toEqual([]);
    // It is the stash it was: its files, the untracked one too.
    const [stash] = await data.stashList();
    expect(stash).toMatchObject({ sha: dropped, message: 'half an idea', untracked: true });
    const details = await data.stashDetails(dropped);
    expect(details.files.map((file) => file.path)).toEqual(['a.txt']);
    expect(details.untracked.map((file) => file.path)).toEqual(['new.txt']);
    // Nothing in the working tree changed.
    expect(await readFile(join(test.path, 'a.txt'), 'utf8')).toBe('a\n');

    expect(await ops.undo()).toMatchObject({ status: 'done' });
    expect(await stashes()).toBe('stash@{0} On main: still listed');
    expect(await lost()).toMatchObject([{ sha: dropped }]);

    // On the list already: nothing to put back.
    await run({ kind: 'stashStore', commit: dropped });
    const again = await ops.plan({ kind: 'stashStore', commit: dropped });
    expect(again.blocked).toBe(true);
    expect(again.notices[0]!.text).toBe('It is on the stash list already, as stash@{0}.');
  });

  it('refuses to put on the stash list what is no stash', async () => {
    const head = await test.rev('HEAD');
    for (const commit of [head, 'f'.repeat(40), 'HEAD', '--all']) {
      const plan = await ops.plan({ kind: 'stashStore', commit });
      expect(plan.blocked).toBe(true);
      expect(plan.impossible).toBe(true);
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused' });
    }
    expect(await stashes()).toBe('');
  });

  it('stops reading when it is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await readLostCommits(repo, controller.signal).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).kind).toBe('cancelled');
  });
});
