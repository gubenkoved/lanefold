import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listedCommits, readRewriteRange, type Range } from '../../src/core/rebase/rewrite';
import { pickAll, type RewriteEntry } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/*
 * Made-up histories full of merges, laid out in a straight line: merges of merges, conflicts
 * resolved in them, files that a merge changed, moved or removed itself. The same seed makes the
 * same history. Whatever it holds, the dry run and the plan must say how it ends: with every
 * file as it was, with the files they name, or at the conflict they expect.
 */

/** Chosen for what their histories hold. */
const SEEDS = [
  104, // nine merges, three with changes of their own
  123, // seven merges, four with changes of their own
  207, // more changes in merges than commits after them
  117, // a merge that undoes the commit below it
  102, // stops at a conflict that a merge resolved
  310, // ten merges, two of them resolved
];

type Next = () => number;

/** Numbers between 0 and 1 that follow from the seed (mulberry32). */
function random(seed: number): Next {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lines = (text: string) => text.split('\n').filter(Boolean);

/** Builds a history on main from its first commit, which it returns. */
async function build(test: TestRepo, next: Next): Promise<string> {
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const tracked = async () => lines(await test.git('ls-files'));
  let n = 0;
  /** Edits, adds, removes or moves a file, and stages that. */
  const alter = async (tag: string) => {
    const all = await tracked();
    const kind = next();
    if (kind < 0.6 && all.length > 0) {
      const file = pick(all);
      const text = (await readFile(join(test.path, file), 'utf8')).split('\n');
      text[Math.floor(next() * Math.max(1, text.length - 1))] = `${tag} edit ${++n}`;
      await test.write(file, text.join('\n'));
    } else if (kind < 0.8)
      await test.write(`${pick(['', 'dir/', 'new/'])}n${++n}.txt`, `${tag}\nnew\n${n}\n`);
    else if (kind < 0.9 && all.length > 3) await test.git('rm', '-qf', pick(all));
    else if (all.length > 3) await test.git('mv', pick(all), `moved${++n}.txt`);
    else await test.write(`n${++n}.txt`, 'x\n');
    await test.git('add', '-A');
  };
  /** Merges into the branch checked out, resolving conflicts by keeping both sides' lines. */
  const merge = async (other: string) => {
    const mode = next();
    const args = mode < 0.08 ? ['-s', 'ours'] : mode < 0.14 ? ['-X', 'theirs'] : [];
    await test.git('merge', '-q', '--no-ff', '--no-commit', ...args, other).catch(() => undefined);
    if (await test.git('ls-files', '-u')) {
      for (const file of new Set(await tracked())) {
        const text = await readFile(join(test.path, file), 'utf8').catch(() => '');
        if (text.includes('<<<<<<<'))
          await test.write(file, text.replace(/^(<<<<<<<|=======|>>>>>>>).*\n/gm, ''));
      }
      await test.git('add', '-A');
    }
    if (next() < 0.35) await alter('merge');
    // Nothing to merge, and nothing changed: no commit.
    await test.git('commit', '-q', '--allow-empty', '-m', `Merge branch '${other}'`).catch(() => undefined);
  };

  const text = (name: string) => Array.from({ length: 12 }, (_, i) => `${name} line ${i}\n`).join('');
  const base = await test.commit('base', {
    files: Object.fromEntries(['a.txt', 'b.txt', 'dir/c.txt', 'dir/d.txt'].map((f) => [f, text(f)])),
  });
  const branches = ['main'];
  const steps = 8 + Math.floor(next() * 14);
  for (let i = 0; i < steps; i++) {
    const what = next();
    if (what < 0.2 && branches.length < 5) {
      const name = `b${branches.length}`;
      await test.checkoutNew(name, pick(branches));
      branches.push(name);
      continue;
    }
    await test.checkout(pick(branches));
    if (what < 0.7) {
      await alter('commit');
      await test.git('commit', '-q', '--allow-empty', '-m', `c${i}`);
    } else await merge(pick(branches));
  }
  // One branch that holds them all.
  await test.checkout('main');
  for (const branch of branches.slice(1)) await merge(branch);
  return base;
}

describe('made-up histories with merges (real git)', () => {
  let dispose: (() => Promise<void> | void) | undefined;
  afterEach(() => dispose?.());

  it.each(SEEDS)('seed %i: ends as the dry run and the plan say', { timeout: 60_000 }, async (seed) => {
    const next = random(seed);
    const test = await TestRepo.create();
    const base = await build(test, next);
    const opened = await openOps(test, { rebaseScript: REBASE_SCRIPT });
    const { ops, repo } = opened;
    dispose = opened.dispose;
    const head = await test.rev('HEAD');
    const tree = () => test.git('rev-parse', 'HEAD^{tree}');
    const before = await tree();

    /** Runs the edit as planned; it must end as the dry run says, and Undo or Abort undo it. */
    const run = async (from: string, range: Range, entries: RewriteEntry[]) => {
      const simulation = await ops.simulate(from, entries);
      const conflict = simulation.steps.find((step) => step.status === 'conflict');
      const plan = await ops.plan({ kind: 'rewrite', base: from, entries });
      expect(plan.blocked, plan.notices.map((notice) => notice.text).join('\n')).toBeFalsy();
      let result = await ops.execute(plan.id);
      // Git does not fold a commit into one that it undoes entirely: it stops, and goes on when told.
      for (const { sha } of simulation.steps.filter((step) => step.status === 'cancels')) {
        expect(result.status, result.message).toBe('stopped');
        expect(result.message).toContain(`Stopped at ${sha.slice(0, 8)}: folded in, it undoes`);
        expect(await test.git('write-tree')).toBe(await test.git('rev-parse', 'HEAD~1^{tree}'));
        result = await ops.execute((await ops.plan({ kind: 'continue' })).id);
      }
      expect(result.status, result.message).toBe(conflict ? 'conflicts' : 'done');
      if (conflict) {
        expect([...(result.conflicts ?? [])].sort()).toEqual([...conflict.files!].sort());
        await ops.execute((await ops.plan({ kind: 'abort' })).id);
      } else {
        const differ = lines(await test.git('diff', '--name-only', '--no-renames', head, 'HEAD'));
        expect([...simulation.differing!.files].sort()).toEqual(differ.sort());
        expect(/Every file is the same as before/.test(result.message)).toBe(differ.length === 0);
        expect(await test.git('rev-list', '--count', '--merges', `${from}..HEAD`)).toBe('0');
        // Only conflicts that were resolved in a merge can come out otherwise by themselves.
        if (entries.every((entry) => entry.action !== 'drop') && !range.mergesResolved)
          expect(await tree()).toBe(before);
        await ops.undo();
      }
      expect(await test.rev('HEAD')).toBe(head);
      return { plan, conflict, same: simulation.differing?.fileCount === 0 };
    };

    const range = (await readRewriteRange(repo, base))!;
    expect(range.merges).toBeGreaterThan(0);
    expect(range.mergesUnchecked).toBeUndefined();
    // In the order in which git replays them.
    expect(listedCommits(range).map((commit) => commit.sha)).toEqual(
      lines(await test.git('rev-list', '--reverse', '--topo-order', '--no-merges', 'HEAD', `^${base}`)),
    );
    const all = pickAll(range.commits);
    const kept = await run(base, range, all);
    if (kept.conflict) return;

    // The quick rebase does the same.
    const quick = await ops.plan({ kind: 'rebase', onto: base });
    expect(quick.rebase!.differing!.fileCount === 0).toBe(kept.same);
    const rebased = await ops.execute(quick.id);
    expect(rebased.status, rebased.message).toBe('done');
    expect((await tree()) === before).toBe(kept.same);
    await ops.undo();
    expect(await test.rev('HEAD')).toBe(head);

    // What the merges changed themselves: folded into the commits below, or one left out.
    const own = range.commits.filter((commit) => commit.fromMerge).map((commit) => commit.sha);
    const mark = (shas: readonly string[], action: 'fixup' | 'drop') =>
      all.map((entry): RewriteEntry => (shas.includes(entry.sha) ? { sha: entry.sha, action } : entry));
    if (own.length > 0) {
      if (!own.includes(all[0]!.sha)) await run(base, range, mark(own, 'fixup'));
      const left = own[Math.floor(next() * own.length)]!;
      const { plan } = await run(base, range, mark([left], 'drop'));
      expect(plan.notices.find((notice) => notice.mergeChanges)?.mergeChanges).toEqual([left]);
    }

    // An edit that starts later on main's own line.
    const line = lines(await test.git('rev-list', '--first-parent', `${base}..HEAD`)).slice(1);
    const start = line[Math.floor(next() * line.length)];
    const later = start ? await readRewriteRange(repo, start) : undefined;
    if (start && later && later.merges > 0) await run(start, later, pickAll(later.commits));
  });
});
