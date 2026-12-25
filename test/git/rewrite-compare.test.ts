import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validJournal, type Journal } from '../../src/core/ops/journal';
import { patchBytes, readCommitChanges, readFileChange } from '../../src/core/repo/commitChanges';
import type { RepoData } from '../../src/core/repo/repoData';
import type { Repository } from '../../src/core/repo/repository';
import { compareRewrite, rewritePairDetails, type RewriteTarget } from '../../src/core/repo/rewriteCompare';
import type { RewriteComparison } from '../../src/shared/models';
import type { OperationResult } from '../../src/shared/operations';
import type { RewriteEntry } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { ANY_FILE_NAME, BOB, TestRepo } from '../fixtures/repoBuilder';

/** Eight lines; `changed` replaces some of them (by index). */
const lines = (changed: Record<number, string> = {}) =>
  ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((line, index) => `${changed[index] ?? line}\n`).join('');

/** A file of twenty lines; `changed` replaces some of them (by index). */
const page = (changed: Record<number, string> = {}) =>
  Array.from({ length: 20 }, (_, index) => `${changed[index] ?? `line ${index + 1}`}\n`).join('');

/** The pairs as "status: before -> after", newest first. */
const summary = (comparison: RewriteComparison) =>
  comparison.pairs.map(
    (pair) => `${pair.status}: ${pair.old?.subject ?? '∅'} -> ${pair.new?.subject ?? '∅'}`,
  );

/** What the toast of an operation hands the comparison: the target, said of the commit it made. */
const targetOf = (result: OperationResult): RewriteTarget | undefined =>
  result.rewrote?.onto ? { sha: result.rewrote.onto, tip: result.rewrote.after } : undefined;

describe('comparing a branch with what it was before a rewrite (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let data: RepoData;
  let run: OpsHarness['run'];
  let ops: OpsHarness['ops'];
  let dispose: OpsHarness['dispose'];
  /** main: base; feature: one (changes line e of f.txt), two, three (a file of its own) — oldest first. */
  let c: Record<'base' | 'one' | 'two' | 'three', string>;

  beforeEach(async () => {
    test = await TestRepo.create();
    const base = await test.commit('base', { files: { 'f.txt': lines() } });
    await test.checkoutNew('feature');
    const one = await test.commit('one', { files: { 'f.txt': lines({ 4: 'E' }) } });
    const two = await test.commit('two', { author: BOB, files: { 'two.txt': 'two\n' } });
    const three = await test.commit('three', { files: { 'three.txt': page() } });
    c = { base, one, two, three };
    ({ repo, data, ops, run, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
  });

  afterEach(() => dispose());

  /** Two commits on main after the branch left it; the second changes a line near `one`'s. */
  async function moveMain(): Promise<string> {
    await test.checkout('main');
    await test.commit('main: a file of its own');
    const tip = await test.commit('main: line b', { files: { 'f.txt': lines({ 1: 'B' }) } });
    await test.checkout('feature');
    return tip;
  }

  describe('whose commits are each side’s own', () => {
    it('an edit in place: both sides start where the edit did', async () => {
      const result = await run({
        kind: 'rewrite',
        base: c.base,
        entries: [
          { sha: c.one, action: 'pick' },
          { sha: c.two, action: 'reword', message: 'two, reworded' },
          { sha: c.three, action: 'drop' },
        ],
      });
      expect(result.status, result.message).toBe('done');
      const after = await test.rev('feature');
      expect(result.rewrote).toEqual({ branch: 'feature', before: c.three, after, onto: c.base });

      const comparison = await compareRewrite(data, c.three, 'feature', {
        target: targetOf(result),
        edits: ops.edits,
      });
      expect(comparison).toMatchObject({
        a: c.three,
        b: 'feature',
        basis: 'target',
        old: { tip: c.three, base: c.base, commits: 3, merges: 0, capped: false },
        new: { tip: after, base: c.base, commits: 2 },
      });
      expect(summary(comparison)).toEqual([
        'dropped: three -> ∅',
        'message: two -> two, reworded',
        'unchanged: one -> one',
      ]);
      // The first commit was not rewritten at all: the same commit on both sides.
      expect(comparison.pairs[2]).toEqual({
        status: 'unchanged',
        old: { sha: c.one, subject: 'one' },
        new: { sha: c.one, subject: 'one' },
      });
      // Without the operation's word (from the reflog, say), the main branch tells them apart.
      const later = await compareRewrite(data, c.three, 'feature', { edits: ops.edits });
      expect(later).toMatchObject({ basis: 'trunk', basisName: 'main', old: { base: c.base } });
      expect(summary(later)).toEqual(summary(comparison));
    });

    it('a rebase onto a newer target: the target’s commits are not the branch’s', async () => {
      const target = await moveMain();
      const result = await run({ kind: 'rebase', onto: 'main' });
      expect(result.status, result.message).toBe('done');
      expect(result.rewrote).toMatchObject({ branch: 'feature', before: c.three, onto: target });

      const comparison = await compareRewrite(data, c.three, 'feature', { target: targetOf(result) });
      expect(comparison).toMatchObject({
        basis: 'target',
        old: { base: c.base, commits: 3 },
        new: { base: target, commits: 3 },
      });
      // `one` now changes its line under main's: the lines around its change differ.
      expect(summary(comparison)).toEqual([
        'unchanged: three -> three',
        'unchanged: two -> two',
        'changed: one -> one',
      ]);
      expect(comparison.pairs.map((pair) => pair.new?.subject)).not.toContain('main: line b');
      // Read later (the reflog knows no target): the main branch gives the same answer.
      const later = await compareRewrite(data, c.three, 'feature');
      expect(later).toMatchObject({ basis: 'trunk', basisName: 'main', new: { base: target } });
      expect(summary(later)).toEqual(summary(comparison));
    });

    it('a rebase onto a branch that is not the main one needs the operation’s word', async () => {
      await test.checkoutNew('develop', 'main');
      await test.commit('develop: one of its own');
      const target = await test.commit('develop: another');
      await test.checkout('feature');
      const result = await run({ kind: 'rebase', onto: 'develop' });
      expect(result.rewrote).toMatchObject({ onto: target });
      const comparison = await compareRewrite(data, c.three, 'feature', { target: targetOf(result) });
      expect(comparison.new).toMatchObject({ base: target, commits: 3 });
      expect(summary(comparison)).toEqual([
        'unchanged: three -> three',
        'unchanged: two -> two',
        'unchanged: one -> one',
      ]);
      // The target is said of the commit that rebase made: once the branch moved on, it is no
      // longer what the branch sits on, and is not used.
      await test.commit('four');
      const moved = await compareRewrite(data, c.three, 'feature', { target: targetOf(result) });
      expect(moved.basis).toBe('trunk');
    });

    it('a rebase with edits: reordered, dropped and reworded on the way', async () => {
      const target = await moveMain();
      const result = await run({
        kind: 'rewrite',
        base: null,
        onto: 'main',
        entries: [
          { sha: c.three, action: 'pick' },
          { sha: c.one, action: 'reword', message: 'one, on main' },
          { sha: c.two, action: 'drop' },
        ],
      });
      expect(result.status, result.message).toBe('done');
      expect(result.rewrote).toMatchObject({ before: c.three, onto: target });
      const comparison = await compareRewrite(data, c.three, 'feature', {
        target: targetOf(result),
        edits: ops.edits,
      });
      expect(comparison).toMatchObject({
        old: { base: c.base, commits: 3 },
        new: { base: target, commits: 2 },
      });
      // In the order of the branch as it is now, newest first. git shows a dropped commit once
      // those before it were shown: `two` came after `one`, so it is above it.
      expect(summary(comparison)).toEqual([
        'dropped: two -> ∅',
        'changed: one -> one, on main',
        'unchanged: three -> three',
      ]);
    });

    it('a force-pushed upstream: the branch and its upstream are the sides, the main branch tells them apart', async () => {
      const remote = await TestRepo.create({ bare: true });
      try {
        await test.addRemote('origin', remote);
        await test.git('push', '-q', '-u', 'origin', 'main', 'feature');
        // Rewritten here since it was pushed: rebased onto a main that moved, and amended.
        const target = await moveMain();
        await test.git('rebase', '-q', 'main');
        await test.write('three.txt', page({ 9: 'line 10, amended' }));
        await test.git('commit', '-qa', '--amend', '--no-edit');
        await test.commit('four');

        const comparison = await compareRewrite(data, 'origin/feature', 'feature');
        expect(comparison).toMatchObject({
          basis: 'trunk',
          basisName: 'main',
          old: { tip: c.three, base: c.base, commits: 3 },
          new: { base: target, commits: 4 },
        });
        expect(summary(comparison)).toEqual([
          'added: ∅ -> four',
          'changed: three -> three',
          'unchanged: two -> two',
          'changed: one -> one',
        ]);
        // The other way round (someone else pushed over it): what is added here is only before there.
        const reversed = await compareRewrite(data, 'feature', 'origin/feature');
        expect(reversed).toMatchObject({ basis: 'trunk', old: { base: target }, new: { base: c.base } });
        expect(summary(reversed)).toEqual([
          'before: four -> ∅',
          'changed: three -> three',
          'unchanged: two -> two',
          'changed: one -> one',
        ]);
      } finally {
        await remote.dispose();
      }
    });

    it('a pull that rebased: the branch sits on its upstream, whose new commits are not its own', async () => {
      const remote = await TestRepo.create({ bare: true });
      try {
        await test.addRemote('origin', remote);
        await test.git('push', '-q', '-u', 'origin', 'main');
        // Someone else's commit on the remote's branch, after the one both have.
        await test.git('checkout', '-q', '--detach', c.one);
        const theirs = await test.commit('theirs', { files: { 'theirs.txt': 'theirs\n' } });
        await test.git('push', '-q', 'origin', `${theirs}:refs/heads/feature`);
        await test.checkout('feature');
        await test.git('branch', '-q', '--set-upstream-to=origin/feature');

        const result = await run({ kind: 'pull', mode: 'rebase' });
        expect(result.status, result.message).toBe('done');
        expect(result.rewrote).toMatchObject({ branch: 'feature', before: c.three, onto: theirs });
        for (const target of [targetOf(result), undefined]) {
          const comparison = await compareRewrite(data, c.three, 'feature', { target });
          expect(comparison).toMatchObject({
            basis: target ? 'target' : 'upstream',
            old: { base: c.one, commits: 2 },
            new: { base: theirs, commits: 2 },
          });
          expect(summary(comparison)).toEqual(['unchanged: three -> three', 'unchanged: two -> two']);
        }
        expect((await compareRewrite(data, c.three, 'feature')).basisName).toBe('origin/feature');
      } finally {
        await remote.dispose();
      }
    });

    it('an amend, on a branch and on the main branch itself', async () => {
      await test.write('three.txt', page({ 9: 'line 10, amended' }));
      await test.git('add', 'three.txt');
      const result = await run({ kind: 'commit', message: 'three', amend: true });
      expect(result.status, result.message).toBe('done');
      // An amend has no target: the commit before it is where the two sides part.
      expect(result.rewrote).toEqual({
        branch: 'feature',
        before: c.three,
        after: await test.rev('feature'),
      });
      const comparison = await compareRewrite(data, c.three, 'feature');
      expect(comparison).toMatchObject({ basis: 'trunk', old: { base: c.base }, new: { base: c.base } });
      expect(summary(comparison)).toEqual([
        'changed: three -> three',
        'unchanged: two -> two',
        'unchanged: one -> one',
      ]);

      // On the main branch nothing else says where its own commits start: where the two part.
      await test.checkout('main');
      const tip = await test.commit('on main');
      const amended = await run({ kind: 'commit', message: 'on main, reworded', amend: true });
      expect(amended.rewrote).toMatchObject({ branch: 'main', before: tip });
      const onMain = await compareRewrite(data, tip, 'main');
      expect(onMain).toMatchObject({ basis: 'ancestor', old: { base: c.base }, new: { base: c.base } });
      expect(summary(onMain)).toEqual(['message: on main -> on main, reworded']);
    });

    it('a history that shares nothing with what it was (an edit from the first commit)', async () => {
      await test.checkout('main');
      const first = await test.git('commit-tree', '-m', 'base, reworded', `${c.base}^{tree}`);
      const second = await test.git('commit-tree', '-p', first, '-m', 'next', `${c.one}^{tree}`);
      const comparison = await compareRewrite(data, c.one, second);
      expect(comparison).toMatchObject({
        basis: 'none',
        old: { tip: c.one, base: undefined, commits: 2 },
        new: { tip: second, base: undefined, commits: 2 },
      });
      expect(summary(comparison)).toEqual(['message: one -> next', 'message: base -> base, reworded']);
    });
  });

  describe('what it says', () => {
    it('very different commits have none like them: git cannot tell what became of them', async () => {
      await test.git('reset', '-q', '--hard', c.one);
      await test.commit('something else entirely', {
        files: { 'other.txt': 'nothing\nlike\nwhat\nwas\nthere\nbefore\n' },
      });
      const comparison = await compareRewrite(data, c.three, 'feature');
      expect(summary(comparison)).toEqual([
        'added: ∅ -> something else entirely',
        'before: three -> ∅',
        'before: two -> ∅',
        'unchanged: one -> one',
      ]);
    });

    it('an empty side: everything dropped, everything added, or nothing at all', async () => {
      await test.git('reset', '-q', '--hard', 'main');
      const dropped = await compareRewrite(data, c.three, 'feature');
      expect(dropped).toMatchObject({ basis: 'ancestor', old: { commits: 3 }, new: { commits: 0 } });
      expect(summary(dropped)).toEqual(['dropped: three -> ∅', 'dropped: two -> ∅', 'dropped: one -> ∅']);
      // Only moved forward: nothing was rewritten.
      const added = await compareRewrite(data, 'feature', c.two);
      expect(added).toMatchObject({ basis: 'ancestor', old: { commits: 0 }, new: { commits: 2 } });
      expect(summary(added)).toEqual(['added: ∅ -> two', 'added: ∅ -> one']);
      const same = await compareRewrite(data, c.three, c.three);
      expect(same).toMatchObject({ old: { commits: 0 }, new: { commits: 0 }, pairs: [] });
    });

    it('a change of author alone', async () => {
      // The same commit by someone else (the author comes from the environment of the test repository).
      const { stdout } = await test.runner.run({
        cwd: test.path,
        args: ['commit-tree', '-p', c.two, '-m', 'three', `${c.three}^{tree}`],
        env: { GIT_AUTHOR_NAME: 'Someone Else', GIT_AUTHOR_EMAIL: 'else@example.com' },
      });
      const other = stdout.trim();
      const comparison = await compareRewrite(data, c.three, other);
      expect(summary(comparison)).toEqual([
        'author: three -> three',
        'unchanged: two -> two',
        'unchanged: one -> one',
      ]);
      expect(await rewritePairDetails(repo, c.three, other)).toEqual({
        message: undefined,
        author: { old: 'Alice Archer <alice@example.com>', new: 'Someone Else <else@example.com>' },
        files: [],
      });
    });

    it('caps long sides at their newest commits, and says so', async () => {
      await test.git('commit', '-q', '--amend', '-m', 'three, reworded');
      const comparison = await compareRewrite(data, c.three, 'feature', { cap: 2 });
      expect(comparison.old).toMatchObject({ base: c.base, commits: 3, capped: true });
      expect(comparison.new).toMatchObject({ base: c.base, commits: 3, capped: true });
      expect(summary(comparison)).toEqual(['message: three -> three, reworded', 'unchanged: two -> two']);
      const whole = await compareRewrite(data, c.three, 'feature', { cap: 3 });
      expect(whole.old.capped).toBe(false);
      expect(whole.pairs).toHaveLength(3);
    });

    it('leaves merge commits out, and counts them', async () => {
      await moveMain();
      await test.merge('main', { noFF: true });
      const merged = await test.rev('feature');
      await test.git('reset', '-q', '--hard', c.three);
      await test.git('rebase', '-q', 'main');
      const comparison = await compareRewrite(data, merged, 'feature');
      expect(comparison.old).toMatchObject({ commits: 3, merges: 1 });
      expect(comparison.new).toMatchObject({ commits: 3, merges: 0 });
      expect(comparison.pairs).toHaveLength(3);
    });

    it('refuses what is no commit, and stops when cancelled', async () => {
      await expect(compareRewrite(data, 'no-such-branch', 'feature')).rejects.toThrow(
        'no-such-branch is not a commit of this repository.',
      );
      const controller = new AbortController();
      controller.abort();
      await expect(
        compareRewrite(data, c.two, 'feature', { signal: controller.signal }),
      ).rejects.toMatchObject({ kind: 'cancelled' });
    });
  });

  describe('what became of a commit that none after is like', () => {
    /** With what Lanefold knows of the edits it made; what a commit was folded into in brackets. */
    const fates = async (before: string, after = 'feature') => {
      const { pairs } = await compareRewrite(data, before, after, { edits: ops.edits });
      return pairs.map(
        ({ status, old, new: now, into }) =>
          `${status}: ${old?.subject ?? '∅'} -> ${now?.subject ?? (into ? `[${into.subject}]` : '∅')}`,
      );
    };
    const edit = async (...entries: RewriteEntry[]) => {
      const result = await run({ kind: 'rewrite', base: c.base, entries });
      expect(result.status, result.message).toBe('done');
      return result;
    };
    /** `three` folded into `one`, `two` left out. */
    const foldAndDrop = () =>
      edit({ sha: c.one, action: 'pick' }, { sha: c.three, action: 'fixup' }, { sha: c.two, action: 'drop' });
    const FOLDED = ['folded: three -> [one]', 'dropped: two -> ∅', 'changed: one -> one'];

    it('names the commit it was folded into, and tells it from one that is gone', async () => {
      await foldAndDrop();
      expect((await fates(c.three)).sort()).toEqual([...FOLDED].sort());
      const { pairs } = await compareRewrite(data, c.three, 'feature', { edits: ops.edits });
      expect(pairs.find((pair) => pair.status === 'folded')?.into?.sha).toBe(await test.rev('feature'));
      // Without the edit, nobody can tell: git takes the larger of the two for the commit it is now.
      const unknown = await compareRewrite(data, c.three, 'feature');
      expect(summary(unknown)).toEqual(['changed: three -> one', 'before: two -> ∅', 'before: one -> ∅']);
    });

    it('still knows it after a reload', async () => {
      let saved: Journal | undefined;
      const store = {
        load: () => saved,
        save: (journal: Journal) => {
          saved = validJournal(JSON.parse(JSON.stringify(journal)));
        },
      };
      ops.dispose();
      data.dispose();
      ({ repo, data, ops, run, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT, store }));
      await foldAndDrop();
      const { edits } = ops;
      ops.dispose();
      data.dispose();
      ({ repo, data, ops, run, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT, store }));
      expect(ops.edits).toEqual(edits);
      expect((await fates(c.three)).sort()).toEqual([...FOLDED].sort());
    });

    it('follows it through the edits and amends since', async () => {
      await foldAndDrop();
      const folded = await test.rev('feature');
      await edit({ sha: folded, action: 'reword', message: 'one, reworded' });
      expect(await fates(c.three)).toContain('folded: three -> [one, reworded]');
      await test.write('four.txt', 'four\n');
      await test.git('add', 'four.txt');
      const amended = await run({ kind: 'commit', message: 'one, amended', amend: true });
      expect(amended.status, amended.message).toBe('done');
      expect(await fates(c.three)).toContain('folded: three -> [one, amended]');
      expect(await fates(c.three)).toContain('dropped: two -> ∅');

      // A later commit, and staged changes put into the one below it.
      await test.commit('five', { files: { 'five.txt': 'five\n' } });
      await test.write('four.txt', 'four, again\n');
      await test.git('add', 'four.txt');
      const into = await run({ kind: 'amendInto', commit: await test.rev('feature~1') });
      expect(into.status, into.message).toBe('done');
      expect(await fates(c.three)).toContain('folded: three -> [one, amended]');
      expect(await fates(c.three)).toContain('dropped: two -> ∅');

      // Rewritten in a terminal: from here on nobody knows.
      await test.git('commit', '-q', '--amend', '-m', 'five, reworded');
      await test.git('rebase', '-q', '--force-rebase', '--reset-author-date', c.base);
      expect(await fates(c.three)).toEqual([
        'added: ∅ -> five, reworded',
        'changed: three -> one, amended',
        'before: two -> ∅',
        'before: one -> ∅',
      ]);
    });

    it('claims nothing of an edit that was undone, and knows it again once redone', async () => {
      await foldAndDrop();
      const folded = await test.rev('feature');
      expect((await ops.undo()).status).toBe('done');
      expect(await fates(c.three)).toEqual([]);
      expect(await fates(c.three, folded)).toEqual([
        'changed: three -> one',
        'before: two -> ∅',
        'before: one -> ∅',
      ]);
      expect((await ops.redo()).status).toBe('done');
      expect(await fates(c.three)).toContain('folded: three -> [one]');

      // Undone, and the commits dropped instead.
      expect((await ops.undo()).status).toBe('done');
      await edit(
        { sha: c.one, action: 'reword', message: 'one, reworded' },
        { sha: c.two, action: 'pick' },
        { sha: c.three, action: 'drop' },
      );
      expect(await fates(c.three)).toEqual([
        'dropped: three -> ∅',
        'unchanged: two -> two',
        'message: one -> one, reworded',
      ]);
    });

    it('a commit that was split went into several', async () => {
      const both = await test.commit('both', { files: { 'a.txt': page(), 'b.txt': page() } });
      const stopped = await run({
        kind: 'rewrite',
        base: c.three,
        entries: [{ sha: both, action: 'split' }],
      });
      expect(stopped.status, stopped.message).toBe('stopped');
      await test.git('add', 'a.txt');
      expect((await run({ kind: 'commit', message: 'a alone' })).status).toBe('done');
      await test.git('add', 'b.txt');
      const done = await run({ kind: 'continue' });
      expect(done.status, done.message).toBe('done');
      expect(done.entry?.fates).toEqual({
        became: { [both]: await test.rev('feature') },
        folded: [],
        split: [both],
        dropped: [],
      });
    });

    it('commits left behind by a branch that only went back are gone, whoever moved it', async () => {
      await test.git('reset', '-q', '--hard', c.one);
      expect(await fates(c.three)).toEqual([
        'dropped: three -> ∅',
        'dropped: two -> ∅',
        'unchanged: one -> one',
      ]);
    });

    describe('an edit that stopped on the way', () => {
      /** `two` rewrites the line `one` changed: folding `one` into it, moved below, conflicts. */
      let four: string;
      const stop = async () => {
        four = await test.commit('four', { files: { 'f.txt': lines({ 4: 'EE' }) } });
        const result = await run({
          kind: 'rewrite',
          base: c.base,
          entries: [
            { sha: c.two, action: 'pick' },
            { sha: four, action: 'fixup' },
            { sha: c.three, action: 'pick' },
            { sha: c.one, action: 'drop' },
          ],
        });
        expect(result.status, result.message).toBe('conflicts');
      };
      const resolve = async () => {
        await test.write('f.txt', lines({ 4: 'EE' }));
        await test.git('add', 'f.txt');
      };

      it('knows once it is through, when every step was taken here', async () => {
        await stop();
        await resolve();
        const done = await run({ kind: 'continue' });
        expect(done.status, done.message).toBe('done');
        expect(await fates(four)).toEqual(
          expect.arrayContaining(['folded: four -> [two]', 'dropped: one -> ∅']),
        );
      });

      it('says nothing for certain once a step was skipped', async () => {
        await stop();
        const skipped = await run({ kind: 'skip' });
        expect(skipped.status, skipped.message).toBe('done');
        expect(await fates(four)).toContain('before: four -> ∅');
        expect(skipped.entry?.fates).toBeUndefined();
      });

      it('nor when a terminal took it on in between', async () => {
        const first = await test.commit('first', { files: { 'f.txt': lines({ 4: 'EE' }) } });
        const second = await test.commit('second', { files: { 'f.txt': lines({ 4: 'EEE' }) } });
        const stopped = await run({
          kind: 'rewrite',
          base: c.base,
          entries: [
            { sha: c.two, action: 'pick' },
            { sha: first, action: 'fixup' },
            { sha: second, action: 'fixup' },
            { sha: c.three, action: 'pick' },
            { sha: c.one, action: 'drop' },
          ],
        });
        expect(stopped.status, stopped.message).toBe('conflicts');
        // It stops again at the next one, which git reports as a failure.
        await expect(test.git('rebase', '--skip')).rejects.toThrow();
        await resolve();
        const done = await run({ kind: 'continue' });
        expect(done.status, done.message).toBe('done');
        expect(done.entry?.fates).toBeUndefined();
        expect(await fates(second)).toContain('before: first -> ∅');
      });

      it('nor when a typed command took it on', async () => {
        await stop();
        const typed = await run({ kind: 'runGit', args: ['rebase', '--skip'] });
        expect(typed.entry?.fates).toBeUndefined();
        expect(await fates(four)).toContain('before: four -> ∅');
      });
    });
  });

  describe('which operations rewrote a branch', () => {
    it('not a commit, a fast-forward or a merge: nothing was replaced', async () => {
      await test.write('four.txt', 'four\n');
      await test.git('add', 'four.txt');
      const added = await run({ kind: 'commit', message: 'four' });
      expect(added.status, added.message).toBe('done');
      expect(added.rewrote).toBeUndefined();

      await test.checkout('main');
      const forward = await run({ kind: 'rebase', onto: 'feature' });
      expect(forward.status, forward.message).toBe('done');
      expect(await test.rev('main')).toBe(await test.rev('feature'));
      expect(forward.rewrote).toBeUndefined();

      const reset = await run({ kind: 'reset', to: c.base, mode: 'hard' });
      expect(reset.status).toBe('done');
      expect(reset.rewrote).toBeUndefined();
    });

    it('a rebase that stopped on a conflict still knows its target once it is through', async () => {
      await test.checkout('main');
      const target = await test.commit('main: line e too', { files: { 'f.txt': lines({ 4: 'eh' }) } });
      await test.checkout('feature');
      const stopped = await run({ kind: 'rebase', onto: 'main' });
      expect(stopped.status).toBe('conflicts');
      expect(stopped.rewrote).toBeUndefined();
      await writeFile(join(test.path, 'f.txt'), lines({ 4: 'E, eh' }));
      await test.git('add', 'f.txt');
      const done = await run({ kind: 'continue' });
      expect(done.status, done.message).toBe('done');
      expect(done.entry).toMatchObject({ kind: 'rebase', onto: target });
      expect(done.rewrote).toEqual({
        branch: 'feature',
        before: c.three,
        after: await test.rev('feature'),
        onto: target,
      });
      const comparison = await compareRewrite(data, c.three, 'feature', { target: targetOf(done) });
      expect(summary(comparison)).toEqual([
        'unchanged: three -> three',
        'unchanged: two -> two',
        'changed: one -> one',
      ]);
      // Undo and Redo take the branch there and back, as for any rebase.
      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('feature')).toBe(c.three);
      const redone = await ops.redo();
      expect(redone.status).toBe('done');
      expect(await test.rev('feature')).toBe(done.rewrote!.after);
      expect(redone.rewrote).toBeUndefined();
    });

    it('amending into an older commit rewrites those after it', async () => {
      await test.write('f.txt', lines({ 4: 'E', 7: 'H' }));
      await test.git('add', 'f.txt');
      const result = await run({ kind: 'amendInto', commit: c.one });
      expect(result.status, result.message).toBe('done');
      expect(result.rewrote).toMatchObject({ branch: 'feature', before: c.three });
      const comparison = await compareRewrite(data, c.three, 'feature', { target: targetOf(result) });
      expect(summary(comparison)).toEqual([
        'unchanged: three -> three',
        'unchanged: two -> two',
        'changed: one -> one',
      ]);
    });
  });

  describe('what differs in a pair', () => {
    it('the message, and the files whose changes differ, each with its two patches', async () => {
      // `one` again, differently: another line of f.txt, a file more, and another message.
      await test.git('checkout', '-q', '--detach', c.base);
      const again = await test.commit('one, again\n\nWith a body.', {
        files: { 'f.txt': lines({ 4: 'E', 6: 'G' }), 'extra.txt': 'extra\n' },
      });
      const details = await rewritePairDetails(repo, c.one, again);
      expect(details.message).toEqual({ old: 'one', new: 'one, again\n\nWith a body.' });
      expect(details.author).toBeUndefined();
      expect(details.files).toEqual([
        { new: expect.objectContaining({ path: 'extra.txt', status: 'A', additions: 1 }) },
        {
          old: expect.objectContaining({ path: 'f.txt', status: 'M', additions: 1, deletions: 1 }),
          new: expect.objectContaining({ path: 'f.txt', status: 'M', additions: 2, deletions: 2 }),
        },
      ]);

      // What opens side by side: the old commit's change to the file, and the new one's.
      const before = (await readFileChange(repo, c.one, 'f.txt'))!;
      const after = (await readFileChange(repo, again, 'f.txt'))!;
      const header = ['diff --git a/f.txt b/f.txt', '--- a/f.txt', '+++ b/f.txt'];
      // No hashes of the contents, and no line numbers: only the line the hunk comes after.
      expect(patchBytes(before.patch).toString('utf8').split('\n')).toEqual([
        ...header,
        '@@ a',
        ' b',
        ' c',
        ' d',
        '-e',
        '+E',
        ' f',
        ' g',
        ' h',
        '',
      ]);
      expect(patchBytes(after.patch).toString('utf8').split('\n')).toEqual([
        ...header,
        '@@ a',
        ' b',
        ' c',
        ' d',
        '-e',
        '+E',
        ' f',
        '-g',
        '+G',
        ' h',
        '',
      ]);
      // A file the commit does not change has no patch.
      expect(await readFileChange(repo, c.one, 'extra.txt')).toBeUndefined();
    });

    it('the same change lower in the file, over other contents, is the same change', async () => {
      // main grows the file at its top: `two`'s file is untouched, `one`'s hunk moves down.
      await test.checkout('main');
      await test.commit('main: a heading', { files: { 'f.txt': `1\n2\n3\n4\n5\n6\n7\n8\n${lines()}` } });
      await test.checkout('feature');
      await test.git('rebase', '-q', 'main');
      const [one] = (await test.git('rev-list', '--reverse', 'main..feature')).split('\n');
      expect(await rewritePairDetails(repo, c.one, one!)).toEqual({
        message: undefined,
        author: undefined,
        files: [],
      });
      const comparison = await compareRewrite(data, c.three, 'feature');
      expect(summary(comparison)).toEqual([
        'unchanged: three -> three',
        'unchanged: two -> two',
        'unchanged: one -> one',
      ]);
    });

    it('reads odd files: spaces and quotes in names, renames, binary contents', async () => {
      // Windows has no names with double quotes.
      const quoted = ANY_FILE_NAME ? 'sp ace "q".txt' : "sp ace 'q'.txt";
      const odd = await test.commit('odd files', {
        files: {
          [quoted]: 'x\n',
          'bin.dat': 'a\0b',
          'ünï.txt': 'ü\n',
        },
      });
      await test.git('mv', 'two.txt', 'renamed two.txt');
      await test.write('bin.dat', 'a\0c');
      await test.git('add', '-A');
      await test.git('commit', '-qm', 'rename and binary');
      const renamed = await test.rev('HEAD');
      const [first, second] = await readCommitChanges(repo, [odd, renamed]);
      expect(first!.files.map((change) => change.file.path).sort()).toEqual(['bin.dat', quoted, 'ünï.txt']);
      expect(
        second!.files.map((change) => [change.file.status, change.file.oldPath, change.file.path]),
      ).toEqual([
        ['M', undefined, 'bin.dat'],
        ['R', 'two.txt', 'renamed two.txt'],
      ]);
      // A binary file's patch is its contents' hashes: another content, another patch.
      expect(second!.files[0]!.file.binary).toBe(true);
      expect(second!.files[0]!.patch).toMatch(/^index [0-9a-f]{40}\.\.[0-9a-f]{40} 100644$/m);
      expect(second!.files[1]!.patch).toBe(
        'diff --git a/two.txt b/renamed two.txt\nrename from two.txt\nrename to renamed two.txt\n',
      );
      expect((await readFileChange(repo, odd, quoted))?.file.status).toBe('A');
    });

    it('reads commits without changes of their own: an empty one, a merge, and the first commit whole', async () => {
      const empty = await test.commit('nothing\n\nJust a message.', { allowEmpty: true, files: {} });
      await test.checkout('main');
      await test.commit('main moves');
      await test.checkout('feature');
      const merge = await test.merge('main', { noFF: true });
      const [nothing, merged, first] = await readCommitChanges(repo, [empty, merge, c.base]);
      expect(nothing).toEqual({
        sha: empty,
        author: 'Alice Archer <alice@example.com>',
        message: 'nothing\n\nJust a message.',
        files: [],
      });
      // A merge is compared with nothing: git leaves merges out of a rewrite's pairs.
      expect(merged).toMatchObject({ sha: merge, message: 'Merge main', files: [] });
      // The first commit adds every file it has.
      expect(first!.files.map((change) => [change.file.status, change.file.path])).toEqual([['A', 'f.txt']]);
      expect(patchBytes(first!.files[0]!.patch).toString('utf8')).toContain('@@\n+a\n+b\n');
    });
  });
});
