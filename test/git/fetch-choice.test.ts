import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import { branchChoices } from '../../src/core/repo/branchChoices';
import { lasting, readFetched } from '../../src/core/repo/fetchChoice';
import { RepoData } from '../../src/core/repo/repoData';
import type { Repository } from '../../src/core/repo/repository';
import type { FetchChoice } from '../../src/shared/fetchChoice';
import type { Operation, OperationPlan } from '../../src/shared/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('choosing what to fetch (real git)', () => {
  let origin: TestRepo;
  let local: TestRepo;
  let repo: Repository;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];
  const BRANCHES = ['bot/one', 'bot/two', 'feature/login', 'feature/search', 'release/1', 'release/2'];

  /** origin has main and BRANCHES; here: main, and feature/login which tracks its own. */
  beforeEach(async () => {
    origin = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one', 'two');
    await local.addRemote('origin', origin);
    for (const branch of BRANCHES) await local.branch(branch);
    await local.git('push', '-q', '-u', 'origin', 'main', ...BRANCHES);
    for (const branch of BRANCHES) if (branch !== 'feature/login') await local.git('branch', '-D', branch);
    await local.git('remote', 'set-head', 'origin', 'main');
    ({ repo, ops, run, dispose } = await openOps(local));
  });

  afterEach(async () => {
    await dispose();
    await origin.dispose();
  });

  const choose = (choice: FetchChoice): Operation => ({ kind: 'chooseFetched', remote: 'origin', ...choice });
  const here = async () =>
    (await local.git('for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin'))
      .split('\n')
      .filter((name) => name && name !== 'HEAD');
  const settings = async () =>
    (await local.git('config', '--get-all', 'remote.origin.fetch')).trim().split('\n');
  const said = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');
  /** What fetching outside Lanefold does to it. */
  const fetch = () => local.git('fetch', '-q', '--prune', 'origin');

  it('fetches only some: the others leave, and stay away', async () => {
    const plan = await ops.plan(choose({ mode: 'only', patterns: ['release/*'] }));
    expect(plan.blocked).toBeFalsy();
    expect(plan.fetched).toEqual({
      stay: 4,
      leave: 3,
      kept: ['main', 'feature/login'],
      main: 'main',
      others: [],
      cutOff: [],
    });
    const result = await ops.execute(plan.id);
    expect(result).toMatchObject({
      status: 'done',
      outcome: 'Chose what to fetch from origin',
      message: '3 branches left this repository, 4 stay.',
    });
    // The main branch, what a local branch pulls from, and what was asked for.
    const stay = ['feature/login', 'main', 'release/1', 'release/2'];
    expect(await here()).toEqual(stay);
    await fetch();
    expect(await here()).toEqual(stay);
    expect(await origin.git('branch', '--list', 'bot/*')).toContain('bot/one');
    expect((await readFetched(repo, 'origin'))!.fetched.choice).toEqual({
      mode: 'only',
      patterns: ['release/*'],
      except: [],
    });
    // A new one that fits comes by itself; one deleted there does not stop the others.
    await origin.git('branch', 'release/3', 'main');
    await origin.git('branch', 'bot/three', 'main');
    await origin.git('branch', '-D', 'feature/login');
    await fetch();
    expect(await here()).toEqual(['main', 'release/1', 'release/2', 'release/3']);
  });

  it('leaves some out, and takes that back', async () => {
    const plan = await ops.plan(choose({ mode: 'except', patterns: ['bot/*', 'release/1'] }));
    expect(plan.commands.map(({ args }) => args.join(' '))).toEqual([
      'config --add remote.origin.fetch ^refs/heads/bot/*',
      'config --add remote.origin.fetch ^refs/heads/release/1',
      'update-ref --no-deref --stdin',
    ]);
    expect((await ops.execute(plan.id)).status).toBe('done');
    const rest = ['feature/login', 'feature/search', 'main', 'release/2'];
    expect(await here()).toEqual(rest);
    await fetch();
    expect(await here()).toEqual(rest);

    const back = await run(choose({ mode: 'all', patterns: [] }));
    expect(back.message).toBe('Every branch of origin is fetched now.');
    expect(await settings()).toEqual(['+refs/heads/*:refs/remotes/origin/*']);
    expect(await here()).toHaveLength(7);
  });

  it('warns of local branches left with nothing to pull from, and keeps the main branch', async () => {
    const plan = await ops.plan(choose({ mode: 'except', patterns: ['feature/*'] }));
    expect(plan.fetched!.cutOff).toEqual(['feature/login']);
    expect(said(plan)).toContain('1 local branch would have no branch to pull from: feature/login.');
    const main = await ops.plan(choose({ mode: 'except', patterns: ['ma*'] }));
    expect(main.blocked).toBe(true);
    expect(said(main)).toContain('main is the main branch of origin: it cannot be left out.');
  });

  it('keeps settings of another kind, and what they bring', async () => {
    const pulls = '+refs/pull/*/head:refs/remotes/origin/pr/*';
    await local.git('config', '--add', 'remote.origin.fetch', pulls);
    await origin.git('update-ref', 'refs/pull/7/head', 'main');
    await fetch();
    const plan = await ops.plan(choose({ mode: 'only', patterns: ['release/2'] }));
    expect(said(plan)).toContain(`Set by hand, and kept: ${pulls}.`);
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await here()).toEqual(['feature/login', 'main', 'pr/7', 'release/2']);
    expect(await settings()).toContain(pulls);
  });

  it('brings what is chosen in addition', async () => {
    await run(choose({ mode: 'only', patterns: ['release/2'] }));
    await run(choose({ mode: 'only', patterns: ['release/2', 'bot/one'] }));
    expect(await here()).toEqual(['bot/one', 'feature/login', 'main', 'release/2']);
    await run(choose({ mode: 'except', patterns: ['bot/*'] }));
    expect(await here()).toEqual(['feature/login', 'feature/search', 'main', 'release/1', 'release/2']);
  });

  it('refuses what makes no choice', async () => {
    const why = async (choice: FetchChoice) => {
      const plan = await ops.plan(choose(choice));
      expect(plan.blocked).toBe(true);
      return said(plan);
    };
    expect(await why({ mode: 'all', patterns: [] })).toContain('This is what is fetched already.');
    expect(await why({ mode: 'except', patterns: [] })).toContain('Add the name of a branch to leave out');
    expect(await why({ mode: 'only', patterns: ['a*b*'] })).toContain('Git takes one * in a pattern.');
    expect(await why({ mode: 'only', patterns: ['a..b'] })).toMatch(/a\.\.b: /);
    const many = Array.from({ length: 1001 }, (_, i) => `x/${i}`);
    expect(await why({ mode: 'except', patterns: many })).toContain('That is 1,001 names');
    const gone = await ops.plan({ kind: 'chooseFetched', remote: 'nowhere', mode: 'all', patterns: [] });
    expect(said(gone)).toContain('There is no remote named nowhere.');
  });
});

describe('a branch that is not fetched (real git)', () => {
  let origin: TestRepo;
  let local: TestRepo;
  let repo: Repository;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];

  /** origin has main, topic, bot/one; here: main and topic, which track theirs. */
  beforeEach(async () => {
    origin = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one');
    await local.addRemote('origin', origin);
    await local.branch('topic');
    await local.branch('bot/one');
    await local.git('push', '-q', '-u', 'origin', 'main', 'topic', 'bot/one');
    await local.git('branch', '-D', 'bot/one');
    ({ repo, ops, run, dispose } = await openOps(local));
  });

  afterEach(async () => {
    await dispose();
    await origin.dispose();
  });

  const except = (...patterns: string[]) =>
    run({ kind: 'chooseFetched', remote: 'origin', mode: 'except', patterns });
  const only = (...patterns: string[]) =>
    run({ kind: 'chooseFetched', remote: 'origin', mode: 'only', patterns });
  const settings = async () =>
    (await local.git('config', '--get-all', 'remote.origin.fetch')).trim().split('\n');
  const has = async (ref: string) => (await local.git('for-each-ref', ref)).trim() !== '';
  const topic = async () => {
    const data = new RepoData(repo);
    try {
      return (await data.refs()).refs.find((ref) => ref.name === 'refs/heads/topic')!;
    } finally {
      data.dispose();
    }
  };

  it('is told from an upstream that was deleted', async () => {
    await except('topic');
    expect(await topic()).toMatchObject({ gone: true, unfetched: true, upstream: 'origin/topic' });
    expect((await branchChoices(repo)).find((choice) => choice.name === 'topic')!.gone).toBeUndefined();
    await run({ kind: 'chooseFetched', remote: 'origin', mode: 'all', patterns: [] });
    expect((await topic()).gone).toBeUndefined();
    await local.git('push', '-q', 'origin', ':topic');
    const gone = await topic();
    expect(gone.gone).toBe(true);
    expect(gone.unfetched).toBeUndefined();
    expect((await branchChoices(repo)).find((choice) => choice.name === 'topic')!.gone).toBe(true);
  });

  it('can still be pushed to, not by force, and not pulled from', async () => {
    await except('topic');
    await local.git('switch', '-q', 'topic');
    await local.commit('more');
    const force = await ops.plan({ kind: 'push', force: true });
    expect(force.blocked).toBe(true);
    const pull = await ops.plan({ kind: 'pull' });
    expect(pull.notices[0]!.text).toContain('origin/topic is left out of what is fetched from origin');
    const plan = await ops.plan({ kind: 'push' });
    expect(plan.blocked).toBeFalsy();
    expect(plan.changes).toEqual([]);
    expect(await ops.execute(plan.id)).toMatchObject({ status: 'done', message: 'Pushed topic to origin.' });
    expect((await origin.git('log', '-1', '--format=%s', 'topic')).trim()).toBe('more');
  });

  it('is fetched once, without changing what fetches bring', async () => {
    await except('bot/*');
    const before = await settings();
    const result = await run({ kind: 'fetch', remote: 'origin', branch: 'bot/one' });
    expect(result).toMatchObject({ status: 'done', message: 'Fetched origin/bot/one.' });
    expect(await has('refs/remotes/origin/bot/one')).toBe(true);
    expect(await settings()).toEqual(before);
    // git would refuse to track it: the branch is made all the same.
    const plan = await ops.plan({ kind: 'checkout', target: 'origin/bot/one' });
    expect(plan.notices.map(({ text }) => text).join()).toContain('gets no upstream to pull from');
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect((await local.git('branch', '--show-current')).trim()).toBe('bot/one');
  });

  it('is fetched from now on, where the choice allows it', async () => {
    const keep = (branch: string) => run({ kind: 'fetch', remote: 'origin', branch, keep: true });
    await only('topic');
    await keep('bot/one');
    const kept = lasting('bot/one');
    expect(await settings()).toContain(`+refs/heads/${kept}:refs/remotes/origin/${kept}`);
    await run({ kind: 'checkout', target: 'origin/bot/one' });
    expect((await local.git('rev-parse', '--abbrev-ref', '@{upstream}')).trim()).toBe('origin/bot/one');
    await local.git('switch', '-q', 'main');
    await except('bot/one');
    expect(await settings()).toHaveLength(2);
    await keep('bot/one');
    expect(await settings()).toEqual(['+refs/heads/*:refs/remotes/origin/*']);
    // A pattern leaves it out: this once, and the pattern stays.
    await except('bot/*');
    await keep('bot/one');
    expect(await has('refs/remotes/origin/bot/one')).toBe(true);
    expect(await settings()).toContain('^refs/heads/bot/*');
  });

  it('says when the remote has none of that name', async () => {
    const result = await run({ kind: 'fetch', remote: 'origin', branch: 'nowhere' });
    expect(result.status).not.toBe('done');
    const plan = await ops.plan({ kind: 'fetch', remote: 'origin', branch: '--upload-pack=x' });
    expect(plan.blocked).toBe(true);
  });
});
