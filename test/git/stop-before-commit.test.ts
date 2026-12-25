import { writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Operation, OperationPlan } from '../../src/shared/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { ANY_FILE_NAME, TestRepo } from '../fixtures/repoBuilder';

/**
 * A cherry-pick, revert or merge that stops before committing; a merge that settles conflicts
 * for one side; and merging histories with no commit in common.
 */
describe('merge, cherry-pick and revert options (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  let opened = false;

  const open = async () => {
    h = await openOps(test);
    opened = true;
  };

  afterEach(async () => {
    if (opened) await h.dispose();
    opened = false;
  });

  const texts = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');
  const blocking = (plan: OperationPlan) => plan.notices.filter((notice) => notice.level === 'danger');
  const commands = (plan: OperationPlan) => plan.commands.map((command) => command.args);
  const read = (file: string) => readFile(join(test.path, file), 'utf8');
  const status = () => test.git('status', '--porcelain', '--untracked-files=all');
  /** What git takes to be in progress: its state files. */
  const inProgress = () =>
    ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer'].filter((name) =>
      existsSync(join(test.path, '.git', name)),
    );
  const blocked = async (operation: Operation) => {
    const plan = await h.ops.plan(operation);
    expect(plan.blocked).toBe(true);
    return blocking(plan)
      .map((notice) => notice.text)
      .join('\n');
  };

  describe.runIf(ANY_FILE_NAME)('paths with line breaks', () => {
    const path = 'notes\n\n\n\n\narchive';
    for (const kind of ['cherryPick', 'revert'] as const) {
      it.each([false, true])(
        `${kind} preserves unrelated edits and refuses an exact collision (noCommit=%s)`,
        async (noCommit) => {
          test = await TestRepo.create();
          await test.commit('base', { files: { notes: 'original\n' } });
          if (kind === 'cherryPick') await test.checkoutNew('side');
          const first = await test.commit('add notes archive', { files: { [path]: 'incoming\n' } });
          const second = await test.commit('add leading and trailing breaks', {
            files: { '\nleading': 'a', 'trailing\n': 'b' },
          });
          if (kind === 'cherryPick') await test.checkout('main');
          await open();
          const operation = { kind, commits: [first, second], noCommit };
          await test.write('notes', 'local edit\n');
          await test.write('archive', 'untracked\n');
          const plan = await h.ops.plan(operation);
          expect(plan.blocked, texts(plan)).toBeFalsy();
          expect((await h.ops.execute(plan.id)).status).toBe('done');
          expect(existsSync(join(test.path, path))).toBe(kind === 'cherryPick');
          expect(await read('notes')).toBe('local edit\n');
          expect(await read('archive')).toBe('untracked\n');
          expect((await h.ops.undo()).status).toBe('done');

          // Untracked for cherry-pick, modified for revert. Neither fragment can stand in for the path.
          await test.write(path, 'mine\n');
          const blocked = await h.ops.plan(operation);
          expect(blocked.blocked).toBe(true);
          if (!noCommit) expect(blocked.carryOver?.files).toEqual([path]);
          expect((await h.ops.execute(blocked.id)).status).toBe('refused');
          expect(await read(path)).toBe('mine\n');
        },
      );
    }

    it('checks both ends of a rename even when Git detects renames', async () => {
      test = await TestRepo.create();
      await test.git('config', 'diff.renames', 'true');
      await test.commit('base', { files: { [path]: 'base\n' } });
      await test.checkoutNew('side');
      const renamed = await test.commit('move archive', { files: { [path]: null, '\nnew': 'base\n' } });
      await test.checkout('main');
      await test.write(path, 'local edit\n');
      await test.write('\nnew', 'untracked\n');
      await open();
      const plan = await h.ops.plan({ kind: 'cherryPick', commits: [renamed] });
      expect(plan.blocked).toBe(true);
      expect(plan.carryOver?.files).toEqual([path, '\nnew']);
    });

    it('keeps staged paths intact when offering to carry changes', async () => {
      const c = await picks();
      await test.write(path, 'mine\n');
      await test.git('add', '--', path);
      const plan = await h.ops.plan({ kind: 'cherryPick', commits: [c.file] });
      expect(plan.blocked).toBe(true);
      expect(plan.carryOver?.files).toEqual([path]);
    });
  });

  /**
   * main: base, “main clash” (shared.txt). side, off base: “side file” (side.txt), “side clash”
   * (shared.txt, the line main changed too), “side more” (more.txt).
   */
  async function picks() {
    test = await TestRepo.create();
    await test.commit('base', { files: { 'shared.txt': 'one\n', 'mine.txt': 'first\nmiddle\nlast\n' } });
    await test.checkoutNew('side');
    const file = await test.commit('side file', { files: { 'side.txt': 'side\n' } });
    const clash = await test.commit('side clash', { files: { 'shared.txt': 'side\n' } });
    const more = await test.commit('side more', { files: { 'more.txt': 'more\n' } });
    await test.checkout('main');
    await test.commit('main clash', { files: { 'shared.txt': 'main\n' } });
    await open();
    return { file, clash, more, head: await test.rev('HEAD') };
  }

  describe('a cherry-pick that stops before committing', () => {
    it('leaves the changes of all the commits staged, with nothing in progress; Undo takes them out', async () => {
      const c = await picks();
      // Changes of one's own, staged, unstaged and new: Undo must bring back exactly these.
      await test.write('mine.txt', 'first\nmiddle\nlast, edited\n');
      await test.git('add', 'mine.txt');
      await test.write('mine.txt', 'first\nmiddle!\nlast, edited\n');
      await test.write('notes.txt', 'untracked\n');
      const before = await status();
      const staged = await test.git('diff', '--cached');

      const plan = await h.ops.plan({ kind: 'cherryPick', commits: [c.more, c.file], noCommit: true });
      expect(plan.blocked, texts(plan)).toBeFalsy();
      // Oldest first, in one command: nothing else is needed when git commits nothing.
      expect(commands(plan)).toEqual([['cherry-pick', '-n', c.file, c.more]]);
      expect(plan.commands[0]!.flags).toEqual([
        { flag: '-n', meaning: 'do not commit: the changes are left staged' },
      ]);
      expect(plan.title).toBe('Cherry-pick 2 commits onto main without committing');
      expect(plan.changes).toEqual([]);
      expect(texts(plan)).toContain('Nothing is committed, and nothing is left in progress.');
      expect(texts(plan)).toContain('1 file is staged already');

      const result = await h.ops.execute(plan.id);
      expect(result, result.message).toMatchObject({
        status: 'done',
        outcome: 'Cherry-picked 2 commits onto main without committing',
        message: 'The result is staged: commit it yourself when it looks right.',
      });
      expect(await test.rev('HEAD')).toBe(c.head);
      expect(inProgress()).toEqual([]);
      expect((await h.ops.opState()).kind).toBeUndefined();
      expect(await status()).toBe(['MM mine.txt', 'A  more.txt', 'A  side.txt', '?? notes.txt'].join('\n'));

      const undone = await h.ops.undo();
      expect(undone, undone.message).toMatchObject({ status: 'done', message: 'Files restored.' });
      expect(await status()).toBe(before);
      expect(await test.git('diff', '--cached')).toBe(staged);
      expect(await read('mine.txt')).toBe('first\nmiddle!\nlast, edited\n');
      expect(existsSync(join(test.path, 'side.txt'))).toBe(false);
      expect(await read('notes.txt')).toBe('untracked\n');
    });

    it('stops at a conflict with nothing in progress, and says which commits were not applied', async () => {
      const c = await picks();
      const plan = await h.ops.plan({
        kind: 'cherryPick',
        commits: [c.file, c.clash, c.more],
        noCommit: true,
      });
      expect(texts(plan)).toContain('the commits after it are not applied');
      const result = await h.ops.execute(plan.id);
      expect(result).toMatchObject({ status: 'conflicts', conflicts: ['shared.txt'] });
      expect(result.message).toBe(
        'Stopped at “side clash” on conflicts in 1 file. The 1 commit before it is applied, staged with it. The 1 commit after it was not applied: cherry-pick it once the conflicts are resolved. Or Undo.',
      );
      // Git could not go on with a sequence it took to be in progress: it is forgotten.
      expect(inProgress()).toEqual([]);
      expect((await h.ops.opState()).kind).toBeUndefined();
      expect(await status()).toBe(['UU shared.txt', 'A  side.txt'].join('\n'));

      // Resolved, the rest is picked onto what is staged.
      await test.write('shared.txt', 'resolved\n');
      await test.git('add', 'shared.txt');
      const rest = await h.run({ kind: 'cherryPick', commits: [c.more], noCommit: true });
      expect(rest, rest.message).toMatchObject({ status: 'done' });
      expect(await status()).toBe(['A  more.txt', 'M  shared.txt', 'A  side.txt'].join('\n'));
      expect(await test.rev('HEAD')).toBe(c.head);
    });

    it('undoes a stop on a conflict too', async () => {
      const c = await picks();
      const result = await h.run({ kind: 'cherryPick', commits: [c.clash], noCommit: true });
      expect(result).toMatchObject({ status: 'conflicts', conflicts: ['shared.txt'] });
      expect(result.message).toBe('Its changes are staged, with conflicts in 1 file. Resolve them, or Undo.');
      expect(result.entry).toBeDefined();
      expect((await h.ops.undo()).status).toBe('done');
      expect(await status()).toBe('');
      expect(await read('shared.txt')).toBe('main\n');
    });

    it('cannot record where the commits came from, nor carry changes over', async () => {
      const c = await picks();
      expect(
        await blocked({ kind: 'cherryPick', commits: [c.file], noCommit: true, recordOrigin: true }),
      ).toBe(
        '“(cherry picked from commit …)” goes into the message of each new commit: without committing, there is none to add it to.',
      );
      expect(await blocked({ kind: 'cherryPick', commits: [c.file], noCommit: true, carry: true })).toBe(
        'Uncommitted changes cannot be carried over a cherry-pick that stops before committing: they would be mixed with its result. Commit or stash them first, or let it commit.',
      );
    });

    it('is stopped by changes that are not staged to a file it changes, which cannot be carried', async () => {
      const c = await picks();
      await test.write('side.txt', 'mine\n');
      const plan = await h.ops.plan({ kind: 'cherryPick', commits: [c.file], noCommit: true });
      expect(plan.blocked).toBe(true);
      // Nothing to carry them over: the form does not offer it.
      expect(plan.carryOver).toBeUndefined();
      expect(blocking(plan)[0]!.text).toBe(
        'Your uncommitted changes to side.txt would be overwritten. Stage, commit or stash them first: they cannot be carried over a result that is not committed.',
      );
      // A change to a file the commit leaves alone is not in its way.
      await test.remove('side.txt');
      await test.write('mine.txt', 'first\nmiddle\nlast, edited\n');
      const free = await h.ops.plan({ kind: 'cherryPick', commits: [c.file], noCommit: true });
      expect(free.blocked, texts(free)).toBeFalsy();
    });
  });

  describe('a revert that stops before committing', () => {
    it('leaves what undoes the commits staged, with nothing in progress; Undo takes it out', async () => {
      test = await TestRepo.create();
      await test.commit('base', { files: { 'a.txt': 'a\n' } });
      const b = await test.commit('add b', { files: { 'b.txt': 'b\n' } });
      const c = await test.commit('add c', { files: { 'c.txt': 'c\n' } });
      await open();
      const head = await test.rev('HEAD');
      await test.write('notes.txt', 'untracked\n');

      const plan = await h.ops.plan({ kind: 'revert', commits: [b, c], noCommit: true });
      expect(plan.blocked, texts(plan)).toBeFalsy();
      // Newest first; git would take a revert it did not commit to be in progress still.
      expect(commands(plan)).toEqual([
        ['revert', '-n', c, b],
        ['revert', '--quit'],
      ]);
      expect(plan.title).toBe('Revert 2 commits without committing');
      expect(plan.changes).toEqual([]);
      const result = await h.ops.execute(plan.id);
      expect(result, result.message).toMatchObject({
        status: 'done',
        outcome: 'Reverted 2 commits without committing',
      });
      expect(await test.rev('HEAD')).toBe(head);
      expect(inProgress()).toEqual([]);
      expect((await h.ops.opState()).kind).toBeUndefined();
      expect(await status()).toBe(['D  b.txt', 'D  c.txt', '?? notes.txt'].join('\n'));

      expect((await h.ops.undo()).status).toBe('done');
      expect(await status()).toBe('?? notes.txt');
      expect(await read('b.txt')).toBe('b\n');
      expect(await read('c.txt')).toBe('c\n');
    });

    it('stops at a conflict with nothing in progress, and Undo puts the files back', async () => {
      test = await TestRepo.create();
      await test.commit('base', { files: { 'shared.txt': 'one\n' } });
      const two = await test.commit('shared two', { files: { 'shared.txt': 'two\n' } });
      await test.commit('shared three', { files: { 'shared.txt': 'three\n' } });
      await open();
      const plan = await h.ops.plan({ kind: 'revert', commits: [two], noCommit: true });
      expect(plan.conflicts).toEqual({ predicted: true, files: ['shared.txt'] });
      const result = await h.ops.execute(plan.id);
      expect(result).toMatchObject({ status: 'conflicts', conflicts: ['shared.txt'] });
      expect(result.message).toBe(
        'What undoes it is staged, with conflicts in 1 file. Resolve them, or Undo.',
      );
      expect(inProgress()).toEqual([]);
      expect((await h.ops.opState()).kind).toBeUndefined();
      expect((await h.ops.undo()).status).toBe('done');
      expect(await status()).toBe('');
      expect(await read('shared.txt')).toBe('three\n');
    });

    it('cannot carry changes over', async () => {
      test = await TestRepo.create();
      await test.commit('base', { files: { 'a.txt': 'a\n' } });
      const b = await test.commit('add b', { files: { 'b.txt': 'b\n' } });
      await open();
      expect(await blocked({ kind: 'revert', commits: [b], noCommit: true, carry: true })).toMatch(
        /cannot be carried over a revert that stops before committing/,
      );
    });
  });

  /** main and feature have diverged; with `clash`, both changed the line of shared.txt. */
  async function diverged(options: { clash?: boolean } = {}) {
    test = await TestRepo.create();
    await test.commit('base', { files: { 'shared.txt': 'one\n' } });
    await test.checkoutNew('feature');
    await test.commit('feature file', { files: { 'feature.txt': 'feature\n' } });
    if (options.clash) await test.commit('feature clash', { files: { 'shared.txt': 'feature\n' } });
    await test.checkout('main');
    await test.commit(
      'main work',
      options.clash ? { files: { 'shared.txt': 'main\n' } } : { files: { 'main.txt': 'main\n' } },
    );
    await open();
    return { head: await test.rev('HEAD'), feature: await test.rev('feature') };
  }

  describe('squash merge scope', () => {
    const squash = { kind: 'merge', source: 'feature', strategy: 'squash' } as const;
    async function prepare() {
      test = await TestRepo.create();
      const head = await test.commit('base', { files: { 'notes.txt': 'base\n' } });
      await test.checkoutNew('feature');
      await test.commit('search', { files: { 'search.ts': 'search\n' } });
      await test.checkout('main');
      await open();
      return head;
    }
    async function stageDraft() {
      await test.write('local-draft.md', 'private\n');
      await test.write('notes.txt', 'staged version\n');
      await test.git('add', 'local-draft.md', 'notes.txt');
      await test.write('notes.txt', 'working version\n');
    }
    async function checkDraft(head: string, index: string) {
      expect(await test.rev('HEAD')).toBe(head);
      expect(await test.git('write-tree')).toBe(index);
      expect(await test.git('show', ':notes.txt')).toBe('staged version');
      expect(await read('notes.txt')).toBe('working version\n');
      expect(await read('local-draft.md')).toBe('private\n');
      expect(existsSync(join(test.path, 'search.ts'))).toBe(false);
    }
    it('never folds staged drafts or a partially staged file into an automatic squash', async () => {
      const head = await prepare();
      await stageDraft();
      const index = await test.git('write-tree');
      const plan = await h.ops.plan(squash);
      expect(plan.blocked).toBe(true);
      expect(texts(plan)).toContain('local-draft.md');
      expect(texts(plan)).toContain('notes.txt');
      expect((await h.ops.execute(plan.id)).status).toBe('refused');
      await checkDraft(head, index);
    });
    it('refuses newly staged work before running either step', async () => {
      const head = await prepare();
      const plan = await h.ops.plan(squash);
      expect(plan.blocked).toBeFalsy();
      await stageDraft();
      const index = await test.git('write-tree');
      expect(await h.ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      await checkDraft(head, index);
    });
    it('warns about mixed staging and restores a partially staged draft exactly on Undo', async () => {
      const head = await prepare();
      await stageDraft();
      await test.git('config', 'merge.autoStash', 'true');
      const index = await test.git('write-tree');
      const plan = await h.ops.plan({ ...squash, noCommit: true });
      expect(texts(plan)).toContain('local-draft.md');
      expect(commands(plan)).toEqual([['merge', '--squash', '--no-autostash', 'feature']]);
      expect((await h.ops.execute(plan.id)).status).toBe('done');
      expect(await test.rev('HEAD')).toBe(head);
      expect(await test.git('show', ':search.ts')).toBe('search');
      expect(await test.git('show', ':notes.txt')).toBe('staged version');
      expect(await read('notes.txt')).toBe('working version\n');
      expect(await test.git('config', 'merge.autoStash')).toBe('true');
      expect((await h.ops.undo()).status).toBe('done');
      await checkDraft(head, index);
    });
    it('expires a manual review when only the staged bytes change', async () => {
      const head = await prepare();
      await stageDraft();
      const plan = await h.ops.plan({ ...squash, noCommit: true });
      await test.write('notes.txt', 'new draft\n');
      await test.git('add', 'notes.txt');
      expect(await h.ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      expect(await test.rev('HEAD')).toBe(head);
      expect(await test.git('show', ':notes.txt')).toBe('new draft');
    });
    it('checks the full merge result before committing, including changes to incoming files', async () => {
      const head = await prepare();
      const hook = join(test.path, '.git', 'hooks', 'post-merge');
      await writeFile(hook, '#!/bin/sh\necho changed > search.ts\ngit add search.ts\n', { mode: 0o755 });
      const result = await h.run(squash);
      expect(result.status).toBe('failed');
      expect(result.message).toContain('Review');
      expect(await test.rev('HEAD')).toBe(head);
      expect(await test.git('show', ':search.ts')).toBe('changed');
    });
    it('keeps a diverged merge with staged work from promising a manual result Git cannot apply', async () => {
      await diverged();
      await test.write('draft.txt', 'local');
      await test.git('add', 'draft.txt');
      expect(await blocked({ ...squash, noCommit: true })).toContain('draft.txt');
      expect(await blocked(squash)).toContain('draft.txt');
    });
    it('offers manual review if Git cannot calculate a diverged merge tree', async () => {
      await diverged();
      Object.assign(test.runner.features, { mergeTreeWriteTree: false });
      expect(await blocked(squash)).toContain('Stop before committing');
      expect((await h.run({ ...squash, noCommit: true })).status).toBe('done');
    });
    it('commits only the incoming tree and leaves unrelated edits intact through Undo', async () => {
      const head = await prepare();
      await test.write('notes.txt', 'my notes\n');
      await test.write('untracked', 'draft\n');
      const before = await status();
      expect((await h.run({ ...squash, message: 'Squashed search' })).status).toBe('done');
      expect(await test.git('rev-parse', 'HEAD^{tree}')).toBe(await test.git('rev-parse', 'feature^{tree}'));
      expect(await test.git('log', '-1', '--format=%s')).toBe('Squashed search');
      expect((await h.ops.undo()).status).toBe('done');
      expect(await test.rev('HEAD')).toBe(head);
      expect(await status()).toBe(before);
      expect(await read('notes.txt')).toBe('my notes\n');
      expect(await read('untracked')).toBe('draft\n');
    });
  });

  describe('a merge that stops before committing', () => {
    it('stays in progress with its result staged, and is concluded; Undo takes the merge back', async () => {
      const c = await diverged();
      const plan = await h.ops.plan({ kind: 'merge', source: 'feature', strategy: 'no-ff', noCommit: true });
      expect(plan.blocked, texts(plan)).toBeFalsy();
      expect(commands(plan)).toEqual([['merge', '--no-ff', '--no-commit', 'feature']]);
      expect(plan.title).toBe('Merge feature into main');
      // Nothing moves before the merge is concluded.
      expect(plan.changes).toEqual([]);
      expect(plan.commands[0]!.flags.at(-1)).toEqual({
        flag: '--no-commit',
        meaning: 'stop before committing: the merge stays in progress, its result staged',
      });

      const stopped = await h.ops.execute(plan.id);
      expect(stopped).toMatchObject({
        status: 'stopped',
        message:
          'Stopped before committing: the merged result is staged. Conclude the merge when it looks right, or abort it.',
        conflicts: [],
      });
      expect(await test.rev('HEAD')).toBe(c.head);
      expect(inProgress()).toEqual(['MERGE_HEAD']);
      expect(await status()).toBe('A  feature.txt');
      const state = await h.ops.opState();
      expect(state).toMatchObject({
        kind: 'merge',
        branch: 'main',
        incomingRef: 'feature',
        conflicts: [],
        message: "Merge branch 'feature'",
        started: { kind: 'merge', title: 'Merge feature into main' },
      });
      // Nothing to undo yet, and nothing else can start.
      expect(h.ops.undoInfo.undo).toBeUndefined();
      expect((await h.ops.plan({ kind: 'createBranch', name: 'x', at: 'HEAD' })).blocked).toBe(true);

      // Adjusted before it is committed: that goes into the merge commit.
      await test.write('feature.txt', 'feature, adjusted\n');
      await test.git('add', 'feature.txt');
      const concluded = await h.run({ kind: 'continue' });
      expect(concluded, concluded.message).toMatchObject({
        status: 'done',
        title: 'Merge feature into main',
        outcome: 'Merged feature into main',
      });
      expect((await test.git('log', '-1', '--format=%P')).split(' ')).toEqual([c.head, c.feature]);
      expect(await test.git('log', '-1', '--format=%s')).toBe("Merge branch 'feature'");
      expect(await test.git('show', 'HEAD:feature.txt')).toBe('feature, adjusted');
      expect(inProgress()).toEqual([]);

      expect(h.ops.undoInfo.undo).toBe('Merge feature into main');
      expect((await h.ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(c.head);
    });

    it('is aborted: everything is back as it was', async () => {
      const c = await diverged();
      const stopped = await h.run({
        kind: 'merge',
        source: 'feature',
        strategy: 'auto',
        noCommit: true,
        message: 'Bring the feature in',
      });
      expect(stopped.status).toBe('stopped');
      // The message asked for waits with the merge.
      expect((await h.ops.opState()).message).toBe('Bring the feature in');
      const abort = await h.ops.plan({ kind: 'abort' });
      expect(abort.title).toBe('Abort the merge');
      const aborted = await h.ops.execute(abort.id);
      expect(aborted, aborted.message).toMatchObject({ status: 'done', outcome: 'Aborted the merge' });
      expect(inProgress()).toEqual([]);
      expect(await test.rev('HEAD')).toBe(c.head);
      expect(await status()).toBe('');
      expect(h.ops.undoInfo.undo).toBeUndefined();
    });

    it('prepares a merge commit where git would fast-forward past the stop, and says so', async () => {
      test = await TestRepo.create();
      await test.commit('base');
      await test.checkoutNew('feature');
      const feature = await test.commit('feature file', { files: { 'feature.txt': 'feature\n' } });
      await test.checkout('main');
      await open();
      const head = await test.rev('HEAD');
      const plan = await h.ops.plan({ kind: 'merge', source: 'feature', strategy: 'auto', noCommit: true });
      expect(commands(plan)).toEqual([['merge', '--no-ff', '--no-commit', 'feature']]);
      expect(plan.commands[0]!.flags[0]).toEqual({
        flag: '--no-ff',
        meaning:
          'prepare a merge commit even when a fast-forward is possible: a fast-forward leaves nothing to stop before',
      });
      expect(plan.merge).toEqual({
        branch: 'main',
        source: 'feature',
        fastForward: true,
        unrelated: false,
        own: 'ff-only',
      });
      expect((await h.ops.execute(plan.id)).status).toBe('stopped');
      expect(await test.rev('HEAD')).toBe(head);
      expect((await h.run({ kind: 'continue' })).status).toBe('done');
      expect((await test.git('log', '-1', '--format=%P')).split(' ')).toEqual([head, feature]);
    });

    it('has nothing to stop before in a fast-forward', async () => {
      await diverged();
      expect(
        await blocked({ kind: 'merge', source: 'feature', strategy: 'ff-only', noCommit: true }),
      ).toContain('A fast-forward only moves main forward: it makes no commit to stop before.');
    });

    it('as a squash, leaves the combined changes staged with nothing in progress; Undo takes them out', async () => {
      const c = await diverged();
      await test.write('notes.txt', 'untracked\n');
      const plan = await h.ops.plan({ kind: 'merge', source: 'feature', strategy: 'squash', noCommit: true });
      expect(plan.blocked, texts(plan)).toBeFalsy();
      // The squash alone: the commit that would follow is left to do.
      expect(commands(plan)).toEqual([['merge', '--squash', '--no-autostash', 'feature']]);
      expect(plan.title).toBe('Merge feature into main without committing');
      expect(plan.changes).toEqual([]);
      const result = await h.ops.execute(plan.id);
      expect(result, result.message).toMatchObject({
        status: 'done',
        outcome: 'Merged feature into main without committing',
        message: 'The result is staged: commit it yourself when it looks right.',
      });
      expect(await test.rev('HEAD')).toBe(c.head);
      expect(inProgress()).toEqual([]);
      expect(await status()).toBe(['A  feature.txt', '?? notes.txt'].join('\n'));
      expect((await h.ops.undo()).status).toBe('done');
      expect(await status()).toBe('?? notes.txt');
    });

    it('as a squash that conflicts, leaves the conflicts with the staged changes, and Undo', async () => {
      await diverged({ clash: true });
      const result = await h.run({ kind: 'merge', source: 'feature', strategy: 'squash', noCommit: true });
      expect(result).toMatchObject({
        status: 'conflicts',
        conflicts: ['shared.txt'],
        message: 'Staged with conflicts in 1 file. Resolve them, or Undo.',
      });
      expect(inProgress()).toEqual([]);
      expect(await status()).toBe(['A  feature.txt', 'UU shared.txt'].join('\n'));
      expect((await h.ops.undo()).status).toBe('done');
      expect(await status()).toBe('');
      expect(await read('shared.txt')).toBe('main\n');
    });
  });

  describe('a merge that keeps one side’s lines', () => {
    it('stops on the conflict when no side is preferred', async () => {
      await diverged({ clash: true });
      const plan = await h.ops.plan({ kind: 'merge', source: 'feature', strategy: 'auto' });
      expect(plan.conflicts).toEqual({ predicted: true, files: ['shared.txt'] });
      expect(plan.commands[0]!.args).not.toContain('-X');
      expect((await h.ops.execute(plan.id)).status).toBe('conflicts');
    });

    it('keeps the lines of the branch merged into (“ours”, the other way round than in a rebase)', async () => {
      const c = await diverged({ clash: true });
      const plan = await h.ops.plan({
        kind: 'merge',
        source: 'feature',
        strategy: 'auto',
        prefer: 'current',
      });
      expect(plan.blocked, texts(plan)).toBeFalsy();
      expect(commands(plan)).toEqual([['merge', '-X', 'ours', '--no-edit', 'feature']]);
      expect(plan.commands[0]!.flags[0]).toEqual({
        flag: '-X ours',
        meaning:
          'where main and feature changed the same lines, keep main’s (in a merge, “ours” is the branch merged into)',
      });
      expect(texts(plan)).toContain(
        'Where main and feature changed the same lines, main’s are kept and feature’s are dropped, without stopping to show it.',
      );
      // The prediction honours it (where git can predict a merge with a preference).
      if (test.runner.features.mergeTreeStrategyOption)
        expect(plan.conflicts).toEqual({ predicted: false, files: [] });
      else expect(plan.conflicts).toBeUndefined();
      const result = await h.ops.execute(plan.id);
      expect(result, result.message).toMatchObject({ status: 'done' });
      expect(await read('shared.txt')).toBe('main\n');
      // The rest of the other side is merged as usual.
      expect(await read('feature.txt')).toBe('feature\n');
      expect((await test.git('log', '-1', '--format=%P')).split(' ')).toEqual([c.head, c.feature]);
      expect((await h.ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(c.head);
    });

    it('keeps the lines of what is merged in (“theirs”), in a squash too', async () => {
      await diverged({ clash: true });
      const plan = await h.ops.plan({
        kind: 'merge',
        source: 'feature',
        strategy: 'squash',
        prefer: 'incoming',
      });
      if (!test.runner.features.mergeTreeStrategyOption) {
        expect(plan.blocked).toBe(true);
        expect(texts(plan)).toContain('Stop before committing');
        return;
      }
      expect(commands(plan)).toEqual([
        ['merge', '--squash', '-X', 'theirs', 'feature'],
        ['commit', '--no-edit'],
      ]);
      expect(texts(plan)).toContain('feature’s are kept and main’s are dropped');
      const result = await h.ops.execute(plan.id);
      expect(result, result.message).toMatchObject({ status: 'done' });
      expect(await read('shared.txt')).toBe('feature\n');
    });

    it('has no lines to choose between where the branch only moves forward', async () => {
      test = await TestRepo.create();
      await test.commit('base');
      await test.checkoutNew('feature');
      await test.commit('feature file', { files: { 'feature.txt': 'feature\n' } });
      await test.checkout('main');
      await open();
      const plan = await h.ops.plan({
        kind: 'merge',
        source: 'feature',
        strategy: 'auto',
        prefer: 'current',
      });
      expect(commands(plan)).toEqual([['merge', '--no-edit', 'feature']]);
      expect(texts(plan)).not.toContain('are dropped');
    });
  });

  describe('merging histories with no commit in common', () => {
    async function unrelated() {
      test = await TestRepo.create();
      await test.commit('base', { files: { 'a.txt': 'a\n' } });
      await test.git('checkout', '-q', '--orphan', 'other');
      await test.git('rm', '-rfq', '.');
      await test.commit('other root', { files: { 'o.txt': 'o\n' } });
      await test.checkout('main');
      await open();
      return { head: await test.rev('HEAD'), other: await test.rev('other') };
    }

    it('is refused with the reason, and the review offers to merge anyway', async () => {
      const c = await unrelated();
      const plan = await h.ops.plan({ kind: 'merge', source: 'other', strategy: 'auto' });
      expect(plan.blocked).toBe(true);
      // The form can change it: the option is offered.
      expect(plan.impossible).toBeUndefined();
      expect(plan.merge).toEqual({
        branch: 'main',
        source: 'other',
        fastForward: false,
        unrelated: true,
        own: 'no-ff',
      });
      // Said at the option that changes it.
      expect(blocking(plan)).toEqual([
        {
          level: 'danger',
          text: 'main and other have no commit in common: they are unrelated histories, which git merges only when told to.',
          field: 'allowUnrelated',
        },
      ]);
      expect(plan.commands[0]!.args).not.toContain('--allow-unrelated-histories');
      const refused = await h.ops.execute(plan.id);
      expect(refused.status).toBe('refused');
      expect(await test.rev('HEAD')).toBe(c.head);
    });

    it('is merged when told to, and undone', async () => {
      const c = await unrelated();
      const plan = await h.ops.plan({
        kind: 'merge',
        source: 'other',
        strategy: 'auto',
        allowUnrelated: true,
      });
      expect(plan.blocked, texts(plan)).toBeFalsy();
      expect(commands(plan)).toEqual([['merge', '--allow-unrelated-histories', '--no-edit', 'other']]);
      expect(texts(plan)).toContain('main and other have no commit in common. Merged all the same');
      if (test.runner.features.mergeTreeMergeBase)
        expect(plan.conflicts).toEqual({ predicted: false, files: [] });
      const result = await h.ops.execute(plan.id);
      expect(result, result.message).toMatchObject({ status: 'done' });
      expect((await test.git('log', '-1', '--format=%P')).split(' ')).toEqual([c.head, c.other]);
      expect(await read('o.txt')).toBe('o\n');
      expect((await h.ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(c.head);
    });

    it('is not offered for histories that share commits', async () => {
      await diverged();
      const plan = await h.ops.plan({
        kind: 'merge',
        source: 'feature',
        strategy: 'auto',
        allowUnrelated: true,
      });
      expect(plan.merge).toMatchObject({ unrelated: false });
      expect(plan.commands[0]!.args).not.toContain('--allow-unrelated-histories');
    });
  });
});
