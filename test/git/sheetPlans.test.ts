import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OperationPlan, PlanNotice } from '../../src/shared/operations';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { removeTemp, TestRepo } from '../fixtures/repoBuilder';

/** The notice that blocks a plan. */
const blocking = (plan: OperationPlan): PlanNotice | undefined =>
  plan.notices.find((notice) => notice.level === 'danger');

describe('what review sheets say (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  let c: { one: string; two: string; three: string; feature: string };

  beforeEach(async () => {
    test = await TestRepo.create();
    const [one, two, three] = await test.commits('one', 'two', 'three');
    await test.checkoutNew('feature', 'HEAD~1');
    const feature = await test.commit('feature work', { files: { 'feature.txt': 'feature\n' } });
    await test.checkout('main');
    c = { one: one!, two: two!, three: three!, feature };
    h = await openOps(test, { rebaseScript: REBASE_SCRIPT });
  });

  afterEach(() => h.dispose());

  it('ties a name problem to its field, and an untouched name is only missing', async () => {
    const empty = await h.ops.plan({ kind: 'createBranch', name: '', at: 'HEAD', checkout: true });
    expect(empty).toMatchObject({ blocked: true, action: 'Create branch', title: 'Create a branch' });
    expect(blocking(empty)).toEqual({
      level: 'danger',
      text: 'Enter a name for the branch.',
      field: 'name',
      missing: true,
    });
    // Started from a folder of the branches pane: the rest of the name is to come.
    const inFolder = await h.ops.plan({ kind: 'createBranch', name: 'fix/', at: 'HEAD', checkout: true });
    expect(inFolder.title).toBe('Create a branch');
    expect(blocking(inFolder)).toEqual({
      level: 'danger',
      text: 'Enter the rest of the name, after fix/',
      field: 'name',
      missing: true,
    });
    const taken = await h.ops.plan({ kind: 'createBranch', name: 'feature', at: 'HEAD' });
    expect(blocking(taken)).toEqual({
      level: 'danger',
      text: 'A branch named feature already exists.',
      field: 'name',
    });
    // Fixed by typing another name: the form stays usable.
    expect(taken.impossible).toBeUndefined();
    const invalid = await h.ops.plan({ kind: 'createTag', name: 'v1..2', at: 'HEAD' });
    expect(blocking(invalid)).toMatchObject({ text: 'Name cannot contain “..”.', field: 'name' });
  });

  it('an untouched rename says where the name goes, not the same name twice', async () => {
    const plan = await h.ops.plan({ kind: 'renameBranch', from: 'feature', to: 'feature' });
    expect(plan.title).toBe('Rename feature');
    expect(plan.summary).toBe('Rename feature to … (its reflog and upstream come along).');
    expect(plan.commands[0]!.args).toEqual(['branch', '-m', '--end-of-options', 'feature', '']);
    expect(blocking(plan)).toMatchObject({ field: 'to', missing: true });
    expect(plan.action).toBe('Rename');
  });

  it('a merge the branch already has is impossible whatever the form says; names over hashes', async () => {
    const contained = await h.ops.plan({ kind: 'merge', source: c.two, strategy: 'auto' });
    expect(contained).toMatchObject({ blocked: true, impossible: true, title: 'Merge “two” into main' });
    expect(blocking(contained)?.field).toBeUndefined();
    // A commit a branch points at is named by the branch.
    const merge = await h.ops.plan({ kind: 'merge', source: c.feature, strategy: 'no-ff' });
    expect(merge).toMatchObject({ title: 'Merge feature into main', action: 'Merge' });
    expect(merge.impossible).toBeUndefined();
    // Typographic quotes in the flag meanings.
    expect(merge.commands[0]!.flags.map((flag) => flag.meaning)).toContain(
      'use the default “Merge … into main” message',
    );
    // A strategy that cannot work here is a block the form can fix (another strategy).
    const ffOnly = await h.ops.plan({ kind: 'merge', source: 'feature', strategy: 'ff-only' });
    expect(ffOnly.blocked).toBe(true);
    expect(ffOnly.impossible).toBeUndefined();
  });

  it('titles name commits by their subject or a branch, and buttons by their verb', async () => {
    expect(await h.ops.plan({ kind: 'revert', commits: [c.three] })).toMatchObject({
      title: 'Revert “three”',
      action: 'Revert',
    });
    expect(await h.ops.plan({ kind: 'cherryPick', commits: [c.feature] })).toMatchObject({
      title: 'Cherry-pick “feature work” onto main',
      action: 'Cherry-pick',
    });
    expect(await h.ops.plan({ kind: 'checkout', target: c.two, detach: true })).toMatchObject({
      title: 'Check out “two”',
      action: 'Check out',
    });
    expect(await h.ops.plan({ kind: 'reset', to: c.one, mode: 'mixed' })).toMatchObject({
      title: 'Reset main to “one”',
      summary: `Move main back by 2 commits, to ${c.one.slice(0, 8)}.`,
      action: 'Reset main',
    });
    expect(await h.ops.plan({ kind: 'reset', to: 'feature', mode: 'keep' })).toMatchObject({
      title: 'Reset main to feature',
      summary: expect.stringMatching(/^Move main to [0-9a-f]{8} “feature work”\.$/),
    });
    await test.write('file-1.txt', 'staged\n');
    await test.git('add', 'file-1.txt');
    expect(await h.ops.plan({ kind: 'amendInto', commit: c.two })).toMatchObject({
      title: 'Amend “two” with the staged changes',
      action: 'Amend',
      risk: 'Rewrites commits',
    });
    expect(await h.ops.plan({ kind: 'deleteBranch', name: 'feature' })).toMatchObject({
      action: 'Delete branch',
    });
  });

  it('keeps Reset recovery separate from risks and omits it for a blocked reset', async () => {
    await test.write('file-1.txt', 'edited\n');
    const reset = { kind: 'reset', to: c.two } as const;
    const hard = await h.ops.plan({ ...reset, mode: 'hard' });
    expect(hard.notices.filter((n) => n.level === 'info')).toEqual([
      { level: 'info', text: 'Undo restores the files and branch tip.' },
    ]);
    expect(hard.notices.filter((n) => n.level !== 'info').map((n) => n.text)).not.toContainEqual(
      expect.stringContaining('Undo'),
    );
    const keep = await h.ops.plan({ ...reset, mode: 'keep' });
    expect(keep.notices).toContainEqual({
      level: 'info',
      text: 'Undo restores the previous branch tip. Git stops before overwriting local changes.',
    });
    const blocked = await h.ops.plan({ ...reset, mode: 'keep', to: 'HEAD' });
    expect(blocked.blocked).toBe(true);
    expect(blocked.notices.every((n) => n.level === 'danger')).toBe(true);
  });

  it('a destructive plan says how in its badge', async () => {
    await test.write('file-1.txt', 'edited\n');
    const hard = await h.ops.plan({ kind: 'reset', to: c.one, mode: 'hard' });
    expect(hard).toMatchObject({ destructive: true, risk: 'Leaves commits behind · Discards changes' });
    const deleted = await h.ops.plan({ kind: 'deleteBranch', name: 'feature' });
    expect(deleted).toMatchObject({ destructive: true, risk: 'Leaves commits behind' });
    const rebase = await h.ops.plan({ kind: 'rebase', onto: 'feature' });
    expect(rebase).toMatchObject({ destructive: true, risk: 'Rewrites commits', action: 'Rebase' });
    const discard = await h.ops.plan({ kind: 'discard', paths: ['file-1.txt'] });
    expect(discard).toMatchObject({ risk: 'Discards changes', action: 'Discard' });
  });

  it('confirmations say what was done; Undo can be redone, and Redo undone', async () => {
    const tip = await test.rev('feature');
    const deleted = await h.run({ kind: 'deleteBranch', name: 'feature', force: true });
    expect(deleted).toMatchObject({
      status: 'done',
      title: 'Delete branch feature',
      outcome: 'Deleted branch feature',
      message: `feature was at ${tip.slice(0, 8)}`,
    });
    const undone = await h.ops.undo();
    expect(undone).toMatchObject({
      status: 'done',
      outcome: 'Undid “Delete branch feature”',
      redoable: true,
    });
    const redone = await h.ops.redo();
    expect(redone).toMatchObject({ status: 'done', outcome: 'Redid “Delete branch feature”' });
    expect(redone.entry?.title).toBe('Delete branch feature');
  });

  it('explains detached commits first and only reassures about edits that can follow safely', async () => {
    const target = { kind: 'checkout', target: c.feature, detach: true } as const;
    const detached = {
      level: 'info',
      text: 'You won’t be on a branch. Create a branch to keep any new commits you make here.',
    };
    const kept = { level: 'info', text: 'Your changes to 1 file come with you.' };
    expect((await h.ops.plan(target)).notices).toEqual([detached]);
    await test.write('file-1.txt', 'mine\n');
    expect((await h.ops.plan(target)).notices).toEqual([detached, kept]);
    expect((await h.ops.plan({ kind: 'checkout', target: 'feature' })).notices).toEqual([kept]);
    await test.write('feature.txt', 'mine\n');
    // One of them is in the way now: the review asks about them instead.
    const asking = await h.ops.plan(target);
    expect(asking.blocked).toBe(true);
    expect(asking.notices).toEqual([detached]);
    expect((await h.ops.plan({ ...target, carry: true })).notices).not.toContainEqual(kept);
  });

  it('says where a new branch starts: by the name it was opened from, else the commit', async () => {
    await test.git('tag', 'v1', c.one);
    const starts = async (at: string, checkout = true) =>
      (await h.ops.plan({ kind: 'createBranch', name: 'topic', at, checkout })).commands[0]!.explanation;
    expect(await starts('HEAD')).toBe('Create topic from main and switch to it.');
    expect(await starts('feature')).toBe('Create topic from feature and switch to it.');
    expect(await starts('v1', false)).toBe('Create the branch topic from v1.');
    // A commit chosen in the graph is that commit, whichever branches are there too.
    expect(await starts(c.feature)).toBe(
      `Create topic from ${c.feature.slice(0, 8)} “feature work” and switch to it.`,
    );
    const { summary } = await h.ops.plan({ kind: 'createBranch', name: '', at: c.two, checkout: true });
    expect(summary).toBe(`Create the branch from ${c.two.slice(0, 8)} “two” and switch to it.`);
    // On no branch, HEAD is a commit.
    await test.git('switch', '-q', '--detach', c.two);
    expect(await starts('HEAD')).toBe(`Create topic from ${c.two.slice(0, 8)} “two” and switch to it.`);
  });

  it('says how many changed files come along to a new branch, each counted once', async () => {
    const along = async (at: string, checkout = true) =>
      (await h.ops.plan({ kind: 'createBranch', name: 'topic', at, checkout })).notices;
    expect(await along('HEAD')).toEqual([]);
    // Staged and changed again since, changed, and new.
    await test.write('file-1.txt', 'staged\n');
    await test.git('add', 'file-1.txt');
    await test.write('file-1.txt', 'and changed again\n');
    await test.write('file-2.txt', 'changed\n');
    await test.write('drafts/new.txt', 'new\n');
    await test.write('drafts/newer.txt', 'new\n');
    const four = [{ level: 'info', text: 'Your changes to 4 files come with you.' }];
    expect(await along('HEAD')).toEqual(four);
    expect(await along('feature')).toEqual(four);
    // They stay where they are when the branch is only created.
    expect(await along('HEAD', false)).toEqual([]);
    // Asked, not said, where one of them is in the way: the first commit has no file-2.txt.
    expect(await along(c.one)).toEqual([]);
    const asking = await h.ops.plan({ kind: 'createBranch', name: 'topic', at: c.one, checkout: true });
    expect(asking.yourChanges).toMatchObject({ from: 'main', total: 4, conflicts: ['file-2.txt'] });

    await h.run({ kind: 'createBranch', name: 'topic', at: 'feature', checkout: true });
    expect(await test.git('status', '--porcelain', '-uall')).toBe(
      ['MM file-1.txt', ' M file-2.txt', '?? drafts/new.txt', '?? drafts/newer.txt'].join('\n'),
    );
  });

  it('distinguishes overlapping untracked files from the tracked edits Git can merge', async () => {
    await test.write('file-3.txt', 'mine\n');
    await test.write('feature.txt', 'my draft\n');
    await test.write('notes.txt', 'unrelated\n');
    const checkout = { kind: 'checkout', target: 'feature' } as const;
    const plan = await h.ops.plan(checkout);
    expect(plan.blocked).toBe(true);
    expect(plan.carryOver).toEqual({ files: ['file-3.txt', 'feature.txt'], untracked: ['feature.txt'] });
  });

  it('asks about tracked edits in the way of a checkout and explains recovery once they are taken', async () => {
    await test.checkoutNew('layout');
    const files = ['chart.ts', 'config/theme.json', 'design/sidebar.css', 'layout.ts', 'widgets.ts'];
    await test.commit('start', { files: Object.fromEntries(files.map((path) => [path, 'start\n'])) });
    await test.checkoutNew('redesign');
    await test.commit('update', { files: Object.fromEntries(files.map((path) => [path, 'new\n'])) });
    await test.checkout('layout');
    await test.write('config/theme.json', 'local\n');
    const checkout = { kind: 'checkout', target: 'redesign' } as const;
    expect((await h.ops.plan(checkout)).yourChanges).toMatchObject({
      total: 1,
      conflicts: files.slice(1, 2),
    });
    for (const path of files) await test.write(path, 'local\n');
    const asking = await h.ops.plan(checkout);
    expect(asking.carryOver?.files).toEqual(files);
    expect(asking.yourChanges).toMatchObject({ total: 5, conflicts: files, way: undefined });
    // Not refused: it waits for an answer, and still says what it is about.
    expect(asking).toMatchObject({ blocked: true, notices: [], summary: 'Switch to the branch redesign.' });
    const carrying = await h.ops.plan({ ...checkout, carry: true });
    expect(carrying.blocked).toBeFalsy();
    expect(carrying.notices).toEqual([
      {
        level: 'info',
        text: 'Git will stash your changes, switch and reapply them. If edits conflict, the stash stays available. Resolve the conflicts or use Undo.',
      },
    ]);
  });

  it('a checkout that leaves HEAD on no branch says so, and a plain switch needs no words', async () => {
    const detached = await h.run({ kind: 'checkout', target: c.two, detach: true });
    expect(detached).toMatchObject({ outcome: 'Checked out “two”', detached: c.two });
    const back = await h.run({ kind: 'checkout', target: 'main' });
    expect(back).toMatchObject({ outcome: 'Checked out main', message: '' });
    expect(back.detached).toBeUndefined();
  });

  it('a history edit counts its commits in words', async () => {
    const range = await h.ops.rewriteRange(c.two);
    const result = await h.run({
      kind: 'rewrite',
      base: c.two,
      entries: range!.commits.map((commit) => ({ sha: commit.sha, action: 'reword', message: 'Three' })),
    });
    expect(result).toMatchObject({ status: 'done', outcome: 'Edited history of main' });
    expect(result.message).toMatch(/^1 commit rewritten\. main moved to [0-9a-f]{8}$/);
  });

  describe('a branch checked out in another worktree', () => {
    let folder: string;

    beforeEach(async () => {
      folder = await mkdtemp(join(tmpdir(), 'lanefold-worktree-'));
      await test.git('worktree', 'add', '-q', join(folder, 'feature'), 'feature');
    });

    afterEach(() => removeTemp(folder));

    it('shows the existing folder immediately for local and tracking checkouts', async () => {
      const where = join(folder, 'feature');
      await test.git('remote', 'add', 'origin', test.path);
      await test.git('update-ref', 'refs/remotes/origin/feature', 'feature');
      for (const target of ['feature', 'origin/feature']) {
        const plan = await h.ops.plan({ kind: 'checkout', target });
        expect(plan).toMatchObject({ blocked: true, impossible: true, worktree: where });
        expect(blocking(plan)).toMatchObject({
          headline: 'feature is already checked out in another worktree.',
          text: `feature is already checked out in another worktree. ${where}`,
        });
      }
    });

    it('shows the missing folder and recovery steps without offering to open it', async () => {
      const where = join(folder, 'feature');
      await removeTemp(where);
      for (const operation of [
        { kind: 'checkout', target: 'feature' },
        { kind: 'deleteBranch', name: 'feature' },
        { kind: 'moveBranch', name: 'feature', to: 'main' },
      ] as const) {
        const plan = await h.ops.plan(operation);
        expect(plan).toMatchObject({ blocked: true, impossible: true });
        expect(plan.worktree).toBeUndefined();
        expect(blocking(plan)).toMatchObject({
          headline: 'The worktree for feature is missing.',
          lines: [where, 'Reconnect the folder or choose “Forget this worktree” first.'],
          text: `The worktree for feature is missing. ${where} Reconnect the folder or choose “Forget this worktree” first.`,
        });
      }
    });

    it('preserves the limit of Undo for a blocked deletion with an upstream', async () => {
      await test.git('remote', 'add', 'origin', test.path);
      await test.git('update-ref', 'refs/remotes/origin/feature', 'feature');
      await test.git('branch', '--set-upstream-to=origin/feature', 'feature');
      const plan = await h.ops.plan({ kind: 'deleteBranch', name: 'feature', remote: true });
      expect(plan.blocked).toBe(true);
      expect(plan.notices).toContainEqual(
        expect.objectContaining({
          level: 'danger',
          text: 'Deleting feature and origin/feature would leave 1 commit off all branches. Undo restores only the local branch feature.',
        }),
      );
    });

    it('separates the cause, folder and next step from the conditional commit risk', async () => {
      const where = join(folder, 'feature');
      for (const operation of [
        { kind: 'deleteBranch', name: 'feature' },
        { kind: 'moveBranch', name: 'feature', to: 'main' },
      ] as const) {
        const plan = await h.ops.plan(operation);
        const move = operation.kind === 'moveBranch';
        const remedy = move
          ? 'Use Reset in that worktree to move feature.'
          : 'Switch that worktree to another branch or remove it first.';
        const impact = `${move ? 'Moving' : 'Deleting'} feature would leave 1 commit off all branches.`;
        expect(plan).toMatchObject({ blocked: true, impossible: true, worktree: where, orphaned: 1 });
        expect(plan.notices).toMatchObject([
          {
            level: 'danger',
            headline: 'feature is already checked out in another worktree.',
            lines: [where, remedy],
            text: `feature is already checked out in another worktree. ${where} ${remedy}`,
          },
          {
            level: move ? 'warning' : 'danger',
            headline: impact,
            text: `${impact} ${move ? 'Undo moves feature back.' : 'Undo restores the branch.'}`,
          },
        ]);
      }
      // A rename follows it there (git moves that worktree's HEAD along).
      expect((await h.ops.plan({ kind: 'renameBranch', from: 'feature', to: 'topic' })).blocked).toBeFalsy();
    });
  });
});

describe('pulling with a rebase (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let otherDir: string;
  let h: OpsHarness;

  beforeEach(async () => {
    remote = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    await local.commit('local work');
    otherDir = await mkdtemp(join(tmpdir(), 'lanefold-other-'));
    execFileSync('git', ['clone', '-q', remote.path, join(otherDir, 'clone')], {
      env: { ...process.env, ...local.env },
    });
    h = await openOps(local);
  });

  afterEach(async () => {
    await h.dispose();
    await remote.dispose();
    await removeTemp(otherDir);
  });

  it('with nothing incoming yet, says what may happen and is no rewrite', async () => {
    const plan = await h.ops.plan({ kind: 'pull', mode: 'rebase' });
    expect(plan.destructive).toBe(false);
    expect(plan.notices.map((notice) => notice.text)).toContain(
      'If new commits come in, your 1 local commit is replayed on top of them and gets a new hash. Undo puts main back.',
    );
    expect(plan.changes).toEqual([
      { ref: 'refs/heads/main', from: await local.rev('main'), toNew: 'any new commits' },
    ]);
  });

  /** A commit pushed to origin/main from another clone, writing `file`. */
  function pushFromElsewhere(file: string): void {
    const clone = join(otherDir, 'clone');
    const other = (...args: string[]) =>
      execFileSync('git', ['-C', clone, '-c', 'user.name=Bob', '-c', 'user.email=bob@x', ...args], {
        env: { ...process.env, ...local.env },
      });
    execFileSync('sh', ['-c', `echo elsewhere > "${join(clone, file)}"`]);
    other('add', file);
    other('commit', '-qm', 'From elsewhere');
    other('push', '-q', 'origin', 'main');
  }

  it('with commits incoming, says the local ones get new hashes', async () => {
    pushFromElsewhere('elsewhere.txt');
    await local.git('fetch', '-q');
    const plan = await h.ops.plan({ kind: 'pull', mode: 'rebase' });
    expect(plan).toMatchObject({ destructive: true, risk: 'Rewrites commits', action: 'Pull' });
    expect(plan.notices.map((notice) => notice.text)).toContain(
      'Your 1 local commit is replayed on top of the incoming ones and gets a new hash. Undo puts main back.',
    );
  });

  it('a pull stopped on a conflict is named as the pull, and so is its abort', async () => {
    // The local commit wrote file-3.txt; so does the one from elsewhere.
    pushFromElsewhere('file-3.txt');
    const stopped = await h.run({ kind: 'pull', mode: 'rebase' });
    expect(stopped.status).toBe('conflicts');
    expect((await h.ops.opState()).started).toEqual({ kind: 'pull', title: 'Pull main' });
    const abort = await h.ops.plan({ kind: 'abort' });
    expect(abort.title).toBe('Abort the pull');
    expect(abort.commands[0]!.explanation).toBe(
      'Stop the pull and put everything back as it was before it started.',
    );
  });
});
