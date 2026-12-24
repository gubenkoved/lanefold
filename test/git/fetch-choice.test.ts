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
  let data: RepoData;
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
    ({ repo, data, ops, run, dispose } = await openOps(local));
  });

  afterEach(async () => {
    await dispose();
    await origin.dispose();
  });

  const choose = (choice: FetchChoice & { wanted?: readonly string[] }): Operation => ({
    kind: 'chooseFetched',
    remote: 'origin',
    ...choice,
  });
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

  it('brings many in addition with one command, and says how many come', async () => {
    await run(choose({ mode: 'only', patterns: ['release/2'] }));
    const more = ['bot/one', 'bot/two', 'feature/search'];
    const only = choose({ mode: 'only', patterns: ['release/2', ...more], wanted: more });
    // Not known until the remote was asked for all it has.
    expect((await ops.plan(only)).fetched!.away).toBeUndefined();
    await data.askForBranches('origin');
    const plan = await ops.plan(only);
    expect(plan.commands.map(({ args }) => args)).toEqual([
      ['remote', 'set-branches', '--add', 'origin', ...more.map(lasting)],
      ['fetch', 'origin'],
    ]);
    expect(plan.commands[0]!.explanation).toBe('Fetch these as well from now on.');
    expect(plan.fetched!.away).toEqual({
      come: 3,
      taken: { 'bot/one': 1, 'bot/two': 1, 'feature/search': 1 },
    });
    expect(plan.action).toBe('Fetch 3');
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await here()).toEqual([...more, 'feature/login', 'main', 'release/2'].toSorted());
    expect((await readFetched(repo, 'origin'))!.fetched.choice.patterns).toEqual(['release/2', ...more]);
  });

  it('leaves what is set by hand, and what was fetched once, when it only adds', async () => {
    await local.git('remote', 'set-branches', 'origin', 'main', 'feature/login');
    await local.git('update-ref', '-d', 'refs/remotes/origin/bot/two');
    const add = { mode: 'only', patterns: ['bot/two'] } as const;
    const plan = await ops.plan(choose({ ...add, wanted: ['bot/two'] }));
    expect(plan.fetched).toMatchObject({ stay: 6, leave: 0 });
    expect(plan.commands.map(({ args }) => args.join(' '))).toEqual([
      `remote set-branches --add origin ${lasting('bot/two')}`,
      'fetch origin',
    ]);
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await here()).toHaveLength(7);
    // Choosing anew drops what the choice leaves out.
    expect((await ops.plan(choose(add))).fetched).toMatchObject({ stay: 3, leave: 4 });
  });

  it('offers the pattern that takes just the branches chosen', async () => {
    await run(choose({ mode: 'only', patterns: ['release/2'] }));
    await data.askForBranches('origin');
    const pattern = async (...patterns: string[]) =>
      (await ops.plan(choose({ mode: 'only', patterns }))).fetched!.away!.pattern;
    expect(await pattern('bot/one', 'bot/two')).toEqual({ pattern: 'bot/*', all: true });
    // The other one that fits is here already.
    await origin.git('branch', 'release/3', 'main');
    await data.askForBranches('origin');
    expect(await pattern('release/1', 'release/3')).toEqual({ pattern: 'release/*', all: false });
    // Others fit it that were not chosen, or nothing is common to them.
    expect(await pattern('release/2', 'bot/one')).toBeUndefined();
    expect(await pattern('bot/one', 'feature/search')).toBeUndefined();
    const taken = await ops.plan(choose({ mode: 'only', patterns: ['bot/*'] }));
    expect(taken.fetched!.away).toEqual({ come: 2, taken: { 'bot/*': 2 } });
  });

  it('says what a pattern still leaves out of the branches asked for', async () => {
    await run(choose({ mode: 'except', patterns: ['bot/*', 'release/1'] }));
    const asked = (patterns: string[], ...wanted: string[]) =>
      ops.plan(choose({ mode: 'except', patterns, wanted }));
    const none = await asked(['bot/*', 'release/1'], 'bot/one');
    expect(none.blocked).toBe(true);
    expect(said(none)).toBe('bot/* leaves out bot/one: take it off the list to fetch it.');
    const some = await asked(['bot/*'], 'bot/one', 'bot/two', 'release/1');
    expect(some.blocked).toBeFalsy();
    expect(said(some)).toContain('bot/* leaves out bot/one and bot/two: take it off the list to fetch them.');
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

describe('several branches that are not fetched (real git)', () => {
  let origin: TestRepo;
  let fork: TestRepo;
  let local: TestRepo;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];
  const BRANCHES = ['bot/one', 'bot/two', 'dev', '2026/10/11'];

  /** origin and fork have main and BRANCHES; here: main, and only that is fetched. */
  beforeEach(async () => {
    origin = await TestRepo.create({ bare: true });
    fork = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one');
    for (const branch of BRANCHES) await local.branch(branch);
    await local.addRemote('origin', origin);
    await local.addRemote('fork', fork);
    for (const remote of ['origin', 'fork']) {
      await local.git('remote', 'set-branches', remote, 'main');
      await local.git('push', '-q', remote, 'main', ...BRANCHES);
    }
    for (const branch of BRANCHES) await local.git('branch', '-D', branch);
    for (const ref of (await local.git('for-each-ref', '--format=%(refname)', 'refs/remotes')).split('\n'))
      if (ref && !ref.endsWith('/main')) await local.git('update-ref', '-d', ref);
    ({ ops, run, dispose } = await openOps(local));
  });

  afterEach(async () => {
    await dispose();
    await origin.dispose();
    await fork.dispose();
  });

  const here = async (remote: string) =>
    (await local.git('for-each-ref', '--format=%(refname:lstrip=3)', `refs/remotes/${remote}`))
      .split('\n')
      .filter((name) => name && name !== 'main' && name !== 'HEAD');
  const fetch = (...branches: { remote: string; names: string[] }[]): Operation => ({
    kind: 'fetch',
    branches,
  });

  it('are fetched once, with one command, and stay while later fetches leave them out', async () => {
    // Short names, and those without a word, as well.
    const plan = await ops.plan(fetch({ remote: 'origin', names: BRANCHES }));
    expect(plan.title).toBe('Fetch 4 branches from origin');
    expect(plan.commands.map(({ args }) => args)).toEqual([['fetch', '--stdin', 'origin']]);
    expect(plan.commands[0]!.explanation).toBe(
      'Download these 4 branches of origin (bot/one, bot/two and 2 more) this once: later fetches leave them out, and they stay here as they are now.',
    );
    const before = await local.git('config', '--get-all', 'remote.origin.fetch');
    expect(await ops.execute(plan.id)).toMatchObject({
      status: 'done',
      message: 'Fetched 4 branches from origin.',
    });
    expect(await here('origin')).toEqual(BRANCHES.toSorted());
    expect(await local.git('config', '--get-all', 'remote.origin.fetch')).toBe(before);
    await local.git('fetch', '-q', '--prune', 'origin');
    expect(await here('origin')).toEqual(BRANCHES.toSorted());
  });

  it('come without the ones deleted meanwhile, which it names', async () => {
    await origin.git('branch', '-D', 'dev', 'bot/two');
    const some = await run(fetch({ remote: 'origin', names: ['bot/one', 'dev', 'bot/two', '2026/10/11'] }));
    expect(some).toMatchObject({
      status: 'done',
      message: 'Fetched 2 branches from origin. origin no longer has dev and bot/two.',
    });
    expect(await here('origin')).toEqual(['2026/10/11', 'bot/one']);
    const none = await run(fetch({ remote: 'origin', names: ['dev'] }));
    expect(none).toMatchObject({ status: 'done', message: 'origin no longer has dev.' });
    // Another whose name only starts so does not come in its place.
    await origin.git('branch', 'develop', 'main');
    await run(fetch({ remote: 'origin', names: ['dev'] }));
    expect(await here('origin')).toEqual(['2026/10/11', 'bot/one']);
  });

  it('come from several remotes, each in one go', async () => {
    const both = fetch(
      { remote: 'origin', names: ['bot/one', 'bot/two'] },
      { remote: 'fork', names: ['dev'] },
    );
    const plan = await ops.plan(both);
    expect(plan.commands.map(({ args }) => args.join(' '))).toEqual([
      'fetch --stdin origin',
      'fetch --stdin fork',
    ]);
    expect((await ops.execute(plan.id)).message).toBe('Fetched 3 branches: 2 from origin and 1 from fork.');
    expect(await here('origin')).toEqual(['bot/one', 'bot/two']);
    expect(await here('fork')).toEqual(['dev']);
    // The second one cannot be reached: the first is said to be done.
    await local.git('remote', 'set-url', 'fork', `${fork.path}-gone`);
    const failed = await run(both);
    expect(failed.status).toBe('failed');
    expect(failed.message).toMatch(/^Fetched from origin\. /);
  });

  it('come where a pattern leaves them out, and in any number', async () => {
    await run({ kind: 'chooseFetched', remote: 'origin', mode: 'except', patterns: ['bot/*'] });
    const main = (await origin.git('rev-parse', 'main')).trim();
    const names = Array.from({ length: 3000 }, (_, n) => `bot/a-rather-long-name-for-a-branch-${n}`);
    // (On stdin: Windows takes no command line this long.)
    await origin.runner.run({
      cwd: origin.path,
      args: ['update-ref', '--stdin'],
      stdin: names.map((name) => `create refs/heads/${name} ${main}\n`).join(''),
    });
    const result = await run(fetch({ remote: 'origin', names }));
    expect(result.message).toBe('Fetched 3,000 branches from origin.');
    expect(await here('origin')).toHaveLength(3000 + 2);
  });

  it('are refused when a name or a remote cannot be', async () => {
    const why = async (operation: Operation) => {
      const plan = await ops.plan(operation);
      expect(plan.blocked).toBe(true);
      return plan.notices.map(({ text }) => text).join('\n');
    };
    expect(await why(fetch({ remote: 'origin', names: ['a b'] }))).toMatch(/^a b: /);
    expect(await why(fetch({ remote: 'origin', names: ['x\n+refs/heads/main:refs/heads/main'] }))).toMatch(
      /^x\n/,
    );
    expect(await why(fetch({ remote: '--upload-pack=x', names: ['dev'] }))).toContain(
      'There is no remote named',
    );
    expect(await why(fetch())).toBe('Select the branches to fetch.');
  });
});
