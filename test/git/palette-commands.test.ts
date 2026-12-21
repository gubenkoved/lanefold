import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import type { RepoOperations } from '../../src/core/ops/operations';
import {
  commitsToPick,
  readMergeSources,
  recentCommits,
  tagChoices,
} from '../../src/core/repo/commandChoices';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import type { RepoData } from '../../src/core/repo/repoData';
import type { Repository } from '../../src/core/repo/repository';
import { readStashList } from '../../src/core/repo/stash';
import {
  checkoutRun,
  cherryPickRun,
  createTagRun,
  discardRun,
  mergeRun,
  pathsToDiscard,
  pathsToStage,
  stashRun,
} from '../../src/shared/paletteCommands';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { BOB, TestRepo } from '../fixtures/repoBuilder';

/** The pickers of the Command Palette's commands, and the operations they start, against git. */
describe('palette commands (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let data: RepoData;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];
  /** The commits of `feature` that main lacks, oldest first. */
  let feature: string[];

  beforeEach(async () => {
    test = await TestRepo.create();
    await test.at('2024-01-01').commits('one', 'two');
    await test.checkoutNew('feature');
    feature = [
      await test.at('2024-02-01').commit('feature: first', { files: { 'f1.txt': '1\n' } }),
      await test.commit('feature: second | with\ttabs', { files: { 'f2.txt': '2\n' }, author: BOB }),
      await test.commit('feature: third', { files: { 'f3.txt': '3\n' } }),
    ];
    await test.checkout('main');
    await test.at('2024-03-01').commit('three');
    ({ repo, data, ops, run, dispose } = await openOps(test));
  });

  afterEach(() => dispose());

  const read = (file: string) => readFile(join(test.path, file), 'utf8');
  const status = () => test.git('status', '--porcelain=v1', '--untracked-files=all');

  describe('what the pickers list', () => {
    it('the commits of a branch that the checked-out one lacks, the newest first', async () => {
      const { commits, more } = await commitsToPick(repo, 'feature');
      expect(more).toBe(false);
      expect(commits.map((commit) => commit.sha)).toEqual([...feature].reverse());
      expect(commits[1]).toMatchObject({
        subject: 'feature: second | with\ttabs',
        author: 'Bob Builder',
        time: Date.parse('2024-02-01T10:01:00Z') / 1000,
      });
      // Nothing of main is lacking from main, nor anything of a branch it contains.
      await test.branch('behind', 'main~1');
      expect(await commitsToPick(repo, 'main')).toEqual({ commits: [], more: false });
      expect((await commitsToPick(repo, 'behind')).commits).toEqual([]);
    });

    it('only the latest of them, saying when there are older ones', async () => {
      const latest = await commitsToPick(repo, 'feature', { limit: 2 });
      expect(latest.commits.map((commit) => commit.subject)).toEqual([
        'feature: third',
        'feature: second | with\ttabs',
      ]);
      expect(latest.more).toBe(true);
      expect((await commitsToPick(repo, 'feature', { limit: 3 })).more).toBe(false);
    });

    it('a name that looks like an option is never one, and a read that is cancelled stops', async () => {
      await expect(commitsToPick(repo, '--all')).rejects.toThrow(/looks like an option/);
      const cancelled = new AbortController();
      cancelled.abort();
      await expect(commitsToPick(repo, 'feature', { signal: cancelled.signal })).rejects.toThrow();
    });

    it('every commit of a branch before the first commit is made here', async () => {
      await test.git('checkout', '-q', '--orphan', 'fresh');
      expect((await commitsToPick(repo, 'feature')).commits).toHaveLength(5);
      expect(await recentCommits(repo)).toEqual([]);
    });

    it('the latest commits of the checked-out branch, the newest first', async () => {
      expect((await recentCommits(repo)).map((commit) => commit.subject)).toEqual(['three', 'two', 'one']);
      expect((await recentCommits(repo, { limit: 2 })).map((commit) => commit.subject)).toEqual([
        'three',
        'two',
      ]);
    });

    it('what to merge: branches used recently first, never the one checked out, tags when given', async () => {
      await test.branch('idle');
      await test.checkout('feature');
      await test.checkout('main');
      await test.at('2024-01-15').tag('v1.0', { ref: 'main~2' });
      await test.at('2024-04-01').tag('v2.0', { message: 'Second release', ref: 'feature' });
      const tags = tagChoices((await data.refs()).refs);
      // An annotated tag is as old as the tag, a plain one as its commit.
      expect(tags.map((tag) => [tag.name, tag.sha])).toEqual([
        ['v2.0', feature[2]],
        ['v1.0', await test.rev('main~2')],
      ]);

      const sources = await readMergeSources(repo, tags);
      expect(sources.current).toBe('main');
      expect(sources.recent.map((choice) => choice.name)).toEqual(['feature']);
      expect(sources.branches.map((choice) => choice.name)).toEqual(['idle']);
      expect(sources.tags).toEqual(tags);
      expect((await readMergeSources(repo)).tags).toEqual([]);
    });

    it('the tags as the backend hands them to the commands, a new one included', async () => {
      const registry = new RepositoryRegistry();
      const backend = new Backend({ platform: new HarnessPlatform(), registry, console: new ConsoleLog() });
      try {
        backend.setGit(test.runner);
        registry.add(repo);
        await test.at('2024-01-15').tag('v1.0', { ref: 'main~2' });
        expect((await backend.tags(repo.id)).map((tag) => tag.name)).toEqual(['v1.0']);
        // The refs are remembered: one made since is read, and comes first.
        await test.at('2024-04-01').tag('v2.0', { message: 'Second release' });
        registry.notifyChange(repo.id, ['refs']);
        expect((await backend.tags(repo.id)).map((tag) => tag.name)).toEqual(['v2.0', 'v1.0']);
        await expect(backend.tags('/no/such/repository')).rejects.toThrow(/Unknown repository/);
      } finally {
        backend.dispose();
      }
    });
  });

  describe('what the commands start', () => {
    it('Merge Branch… merges what was picked, a tag too; Undo and Redo work', async () => {
      await test.tag('v-feature', { ref: 'feature' });
      const head = await test.rev('main');
      const plan = await ops.plan(mergeRun('v-feature').operation);
      expect(plan.title).toBe('Merge v-feature into main');
      expect(plan.commands[0]!.args).toEqual(['merge', '--no-edit', 'v-feature']);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await test.git('rev-list', '--parents', '-n1', 'main')).toContain(feature[2]);

      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(head);
      expect((await ops.redo()).status).toBe('done');
      expect(await test.git('rev-list', '--parents', '-n1', 'main')).toContain(feature[2]);
    });

    it('Cherry-Pick… applies the commits picked oldest first, whatever order they were ticked in', async () => {
      const head = await test.rev('main');
      const { commits } = await commitsToPick(repo, 'feature');
      // The newest and the oldest, ticked in the order the picker lists them.
      const picked = [commits[0]!.sha, commits[2]!.sha];
      const plan = await ops.plan(cherryPickRun(picked).operation);
      expect(plan.title).toBe('Cherry-pick 2 commits onto main');
      expect(plan.commands[0]!.args).toEqual(['cherry-pick', feature[0], feature[2]]);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await test.log('main', '%s')).toEqual([
        'feature: third',
        'feature: first',
        'three',
        'two',
        'one',
      ]);
      // They are no longer lacking.
      expect((await commitsToPick(repo, 'feature')).commits.map((commit) => commit.subject)).toEqual([
        'feature: third',
        'feature: second | with\ttabs',
        'feature: first',
      ]);

      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(head);
      expect((await ops.redo()).status).toBe('done');
      expect(await test.log('main', '%s')).toHaveLength(5);
    });

    it('Cherry-Pick… of something typed that is no commit is refused in the review', async () => {
      const plan = await ops.plan(cherryPickRun(['nonsense']).operation);
      expect(plan.blocked).toBe(true);
      expect(plan.notices.map((notice) => notice.text)).toContain('nonsense is not a commit.');
    });

    it('Create Tag… tags the commit checked out once it has a name; Undo removes the tag', async () => {
      const blank = await ops.plan(createTagRun().operation);
      expect(blank.blocked).toBe(true);
      expect(blank.notices).toContainEqual(expect.objectContaining({ field: 'name', missing: true }));

      const operation = { ...createTagRun().operation, name: 'v3.0', message: 'Third release' };
      expect((await run(operation)).status).toBe('done');
      expect(await test.rev('v3.0')).toBe(await test.rev('main'));
      expect(await test.git('tag', '-l', '--format=%(contents:subject)', 'v3.0')).toBe('Third release');
      expect((await ops.undo()).status).toBe('done');
      expect(await test.git('tag', '-l')).toBe('');
      expect((await ops.redo()).status).toBe('done');
      expect(await test.git('tag', '-l')).toBe('v3.0');
    });

    it('Check Out… checks a tag or a commit out on no branch, and switches to a branch that was typed', async () => {
      await test.tag('v1.0', { ref: 'main~1' });
      const tagged = await run(checkoutRun({ tag: 'v1.0' }).operation);
      expect(tagged).toMatchObject({ status: 'done', detached: await test.rev('v1.0') });
      expect(await test.git('branch', '--show-current')).toBe('');
      expect((await ops.undo()).status).toBe('done');
      expect(await test.git('branch', '--show-current')).toBe('main');
      expect((await ops.redo()).status).toBe('done');
      expect(await test.rev('HEAD')).toBe(await test.rev('v1.0'));

      expect((await run(checkoutRun({ commit: feature[0]! }).operation)).status).toBe('done');
      expect(await test.rev('HEAD')).toBe(feature[0]);
      // A branch typed is switched to; a revision that names a commit is checked out itself.
      const typed = await ops.plan(checkoutRun({ typed: 'feature' }).operation);
      expect(typed.commands[0]!.args).toEqual([
        'switch',
        '--no-overwrite-ignore',
        '--end-of-options',
        'feature',
      ]);
      expect((await ops.execute(typed.id)).status).toBe('done');
      expect(await test.git('branch', '--show-current')).toBe('feature');
      const relative = await ops.plan(checkoutRun({ typed: 'main~2' }).operation);
      expect(relative.commands[0]!.args).toEqual([
        'switch',
        '--no-overwrite-ignore',
        '--detach',
        await test.rev('main~2'),
      ]);
      const nonsense = await ops.plan(checkoutRun({ typed: 'no such thing' }).operation);
      expect(nonsense.blocked).toBe(true);
    });

    it('Apply Stash… and Pop Stash… bring the stash back as it was staged; Undo takes it back', async () => {
      await test.write('file-1.txt', 'staged edit\n');
      await test.git('add', 'file-1.txt');
      await test.write('file-2.txt', 'unstaged edit\n');
      const dirty = await status();
      await test.git('stash', 'push', '-q', '-m', 'half a feature');
      const [entry] = await readStashList(repo);
      const head = await test.rev('HEAD');

      // On the commit it was made on, what was staged is staged again.
      const apply = stashRun(entry!, head, false).operation;
      expect((await ops.plan(apply)).commands[0]!.args).toEqual(['stash', 'apply', '--index', 'stash@{0}']);
      expect((await run(apply)).status).toBe('done');
      expect(await status()).toBe(dirty);
      expect(await readStashList(repo)).toHaveLength(1);
      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe('');

      const pop = stashRun(entry!, head, true).operation;
      expect((await run(pop)).status).toBe('done');
      expect(await status()).toBe(dirty);
      expect(await readStashList(repo)).toEqual([]);
      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe('');
      expect(await readStashList(repo)).toMatchObject([{ message: 'half a feature', sha: entry!.sha }]);
      // Stash operations are undone exactly, and not redone: the stash is there to pop again.
      expect(ops.undoInfo.redo).toBeUndefined();
    });

    it('Discard All Changes… throws away the unstaged changes only; Undo brings them back', async () => {
      await test.write('file-1.txt', 'staged edit\n');
      await test.git('add', 'file-1.txt');
      await test.write('file-1.txt', 'staged edit, edited again\n');
      await test.write('file-2.txt', 'unstaged edit\n');
      await test.write('new.txt', 'new\n');
      const dirty = await status();
      const changes = await data.worktreeChanges();
      expect(pathsToStage(changes)).toEqual(['file-1.txt', 'file-2.txt', 'new.txt']);
      const { operation, review } = discardRun(pathsToDiscard(changes));
      expect(review).toBe(true);
      const plan = await ops.plan(operation);
      expect(plan.title).toBe('Discard changes to 2 files');
      expect(plan.destructive).toBe(true);
      expect((await ops.execute(plan.id)).status).toBe('done');
      // What was staged stays staged, the new file stays.
      expect(await status()).toBe('M  file-1.txt\n?? new.txt');
      expect(await read('file-2.txt')).toBe('two\n');

      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe(dirty);
      expect(await read('file-1.txt')).toBe('staged edit, edited again\n');
      // A discard is not redone: the changes are there to discard again.
      expect(ops.undoInfo.redo).toBeUndefined();
    });
  });
});
