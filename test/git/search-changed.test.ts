import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { GitError } from '../../src/core/git/errors';
import { viewStarts } from '../../src/core/log/revList';
import { RepoData } from '../../src/core/repo/repoData';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import type { HeadInfo, SearchQuery, SearchResult, ViewConfig } from '../../src/shared/models';
import type { HostApi, HostEvents, WebviewApi, WebviewEvents } from '../../src/shared/protocol';
import { createTransportPair, RpcEndpoint, RpcError } from '../../src/shared/rpc';
import { ALICE, BOB, TestRepo } from '../fixtures/repoBuilder';

const HEAD_VIEW: ViewConfig = { scope: { type: 'head' } };

/** A client whose retries are set, raised, renamed and removed, commit by commit. */
function client(...lines: string[]): string {
  return [
    'export class Client {',
    '  constructor(private readonly url: string) {}',
    ...lines.map((line) => `  ${line}`),
    '  send(body: string): Promise<void> {',
    '    return post(this.url, body);',
    '  }',
    '}',
    '',
  ].join('\n');
}

describe('searching for what commits changed (real git)', () => {
  let test: TestRepo;
  let data: RepoData;
  let head: HeadInfo;
  /** The commits by name. */
  const sha: Record<string, string> = {};

  beforeEach(async () => {
    test = await TestRepo.create();
    sha.added = await test.commit('Add the client', { files: { 'src/client.ts': client() } });
    sha.retries = await test.commit('Retry failed requests (#12)', {
      files: { 'src/client.ts': client('retryCount = 3;') },
      author: BOB,
    });
    sha.docs = await test.commit('Document the client', {
      files: { 'README.md': '# Client\n\nIt retries: see retryCount.\n' },
    });
    sha.raised = await test.commit('Retry more often', {
      files: { 'src/client.ts': client('retryCount = 5;') },
      author: BOB,
    });
    await test.git('mv', 'src/client.ts', 'src/http.ts');
    sha.renamed = await test.commit('Rename the client to http', { files: {} });
    sha.removed = await test.commit('fix: stop retrying (#31)', {
      files: { 'src/http.ts': client('timeout = 30;') },
    });
    const repo = (await Repository.open(test.runner, test.path))!;
    data = new RepoData(repo);
    head = await repo.head();
  });

  afterEach(async () => {
    data.dispose();
    await test.dispose();
  });

  /** The commits a search finds, by name (newest first). */
  async function found(query: SearchQuery, view = HEAD_VIEW): Promise<string[]> {
    const { shas } = await data.search(view, head, query);
    return shas.map((hash) => Object.keys(sha).find((name) => sha[name] === hash) ?? hash);
  }

  it('finds the commits that added or removed a text, not those that only changed its line', async () => {
    // Added in the client and in the README, removed at the end; raising the count kept it.
    expect(await found({ changed: 'retryCount' })).toEqual(['removed', 'docs', 'retries']);
    // Letter case does not matter, as in the rest of the search.
    expect(await found({ changed: 'RETRYCOUNT' })).toEqual(['removed', 'docs', 'retries']);
    expect(await found({ changed: 'retryCount = 5' })).toEqual(['removed', 'raised']);
    // The text as it is: no pattern, and never an option of git's.
    expect(await found({ changed: 'retry(Count|Delay)' })).toEqual([]);
    expect(await found({ changed: '--all' })).toEqual([]);
    expect(await found({ changed: 'post(this.url, body)' })).toEqual(['added']);
  });

  it('matches changed lines against a regular expression with the switch on', async () => {
    // Every commit with an added or removed line that matches: the raised count too.
    expect(await found({ regex: true, changed: 'retryCount' })).toEqual([
      'removed',
      'raised',
      'docs',
      'retries',
    ]);
    expect(await found({ regex: true, changed: 'retry(Count|Delay) = [0-9]+;$' })).toEqual([
      'removed',
      'raised',
      'retries',
    ]);
    expect(await found({ regex: true, changed: '^ +TIMEOUT' })).toEqual(['removed']);
    expect(await found({ regex: true, changed: 'post\\(this\\.url' })).toEqual(['added']);
  });

  it('combines with the other operators', async () => {
    expect(await found({ changed: 'retryCount', author: 'bob' })).toEqual(['retries']);
    expect(await found({ changed: 'retryCount', paths: ['README.md'] })).toEqual(['docs']);
    expect(await found({ changed: 'retryCount', message: 'stop' })).toEqual(['removed']);
    // Plain text is in the message or names the author.
    expect(await found({ changed: 'retryCount', text: 'bob' })).toEqual(['retries']);
    expect(await found({ changed: 'retryCount', text: 'document' })).toEqual(['docs']);
    expect(await found({ regex: true, changed: 'retryCount = [35]', author: '^builder' })).toEqual([]);
    expect(await found({ regex: true, changed: 'retryCount = [35]', author: '^bob b' })).toEqual([
      'raised',
      'retries',
    ]);
    // Dates narrow it like any search (the fixture's commits are a minute apart, in 2024).
    expect(await found({ changed: 'retryCount', before: '2023-12-31' })).toEqual([]);
    expect(await found({ changed: 'retryCount', after: '2023-12-31' })).toHaveLength(3);
  });

  it('reads the text, message: and author: as regular expressions with the switch on', async () => {
    expect(await found({ regex: true, message: '^fix: ' })).toEqual(['removed']);
    expect(await found({ regex: true, message: '\\(#[0-9]+\\)$' })).toEqual(['removed', 'retries']);
    expect(await found({ regex: true, text: '^(retry|rename) ' })).toEqual(['renamed', 'raised', 'retries']);
    expect(await found({ regex: true, author: 'b(o|0)b', text: 'more|less' })).toEqual(['raised']);
    // Without it the same words are looked for as they are.
    expect(await found({ message: '^fix: ' })).toEqual([]);
    expect(await found({ message: '(#12)' })).toEqual(['retries']);
    expect(await found({ text: '^(retry|rename) ' })).toEqual([]);
  });

  it('searches a file’s history under the names the file had before', async () => {
    const history: ViewConfig = { scope: { type: 'head' }, paths: ['src/http.ts'] };
    // Nothing is known of earlier names yet: the commits under this name only.
    expect(await found({ changed: 'retryCount' }, history)).toEqual(['removed', 'renamed']);
    expect(await data.earlierNames.read(viewStarts(history, head), 'src/http.ts')).toEqual(['src/client.ts']);
    // With the old name in, the rename no longer adds or removes anything, and older commits do.
    expect(await found({ changed: 'retryCount' }, history)).toEqual(['removed', 'retries']);
    expect(await found({ regex: true, changed: 'retryCount = 5' }, history)).toEqual(['removed', 'raised']);
  });

  it('keeps to the result cap and says that there is more', async () => {
    const capped = await data.search(HEAD_VIEW, head, { changed: 'retryCount' }, 2);
    expect(capped).toEqual({ shas: [sha.removed, sha.docs], truncated: true });
    const all = await data.search(HEAD_VIEW, head, { changed: 'retryCount' }, 10);
    expect(all.truncated).toBe(false);
    expect(all.shas).toHaveLength(3);
  });

  it('stops when it is cancelled', async () => {
    const before = new AbortController();
    before.abort();
    const refused = await data.search(HEAD_VIEW, head, { changed: 'x' }, 10, before.signal).catch((e) => e);
    expect(refused).toBeInstanceOf(GitError);
    expect((refused as GitError).kind).toBe('cancelled');

    // Cancelled while git runs: the search ends at once, as cancelled (git is killed).
    const during = new AbortController();
    const running = data.search(HEAD_VIEW, head, { changed: 'retryCount' }, 10, during.signal);
    during.abort();
    const stopped = await running.catch((e: unknown) => e);
    expect(stopped).toBeInstanceOf(GitError);
    expect((stopped as GitError).kind).toBe('cancelled');
  });

  it('says why git cannot read an expression, instead of failing as a command', async () => {
    const failure = (query: SearchQuery) =>
      data.search(HEAD_VIEW, head, query).then(
        () => undefined,
        (error: Error & { code?: string }) => ({ message: error.message, code: error.code }),
      );
    // git's reason, in the words of the system's regular expressions (macOS has other words).
    expect(await failure({ regex: true, changed: 'retry(' })).toEqual({
      message: expect.stringMatching(
        /^‘retry\(’ is not a regular expression git can read: (Unmatched \( or \\\(|parentheses not balanced)$/,
      ),
      code: 'badPattern',
    });
    expect(await failure({ regex: true, message: 'fix [' })).toMatchObject({
      message: expect.stringMatching(/^‘fix \[’ is not a regular expression git can read: \S/),
      code: 'badPattern',
    });
    expect(await failure({ regex: true, author: '*bob' })).toMatchObject({ code: 'badPattern' });
    expect(await failure({ regex: true, text: 'a{2,1}' })).toMatchObject({
      message: expect.stringContaining('‘a{2,1}’ is not a regular expression git can read: '),
    });
    // The same words are fine as words.
    expect(await failure({ changed: 'retry(' })).toBeUndefined();
    expect(await failure({ message: 'fix [' })).toBeUndefined();
    // Any other failure stays what it is.
    const bad: ViewConfig = { scope: { type: 'refs', refs: ['no-such-branch'] } };
    const other = await data.search(bad, head, { regex: true, changed: 'x' }).catch((e: unknown) => e);
    expect(other).toBeInstanceOf(GitError);
  });
});

describe('a search over RPC (real git)', () => {
  let test: TestRepo;
  let backend: Backend;

  afterEach(async () => {
    backend.dispose();
    await test.dispose();
  });

  it('carries the reason for a bad expression to the view, and stops git when the view cancels', async () => {
    test = await TestRepo.create();
    const first = await test.commit('Add the limit', {
      files: { 'limits.txt': 'limit = 10\n' },
      author: ALICE,
    });
    await test.commit('Unrelated', { files: { 'other.txt': 'other\n' } });
    const console = new ConsoleLog();
    const registry = new RepositoryRegistry();
    backend = new Backend({ platform: new HarnessPlatform(), registry, console });
    backend.setGit(test.runner);
    const repo = (await Repository.open(test.runner, test.path))!;
    registry.add(repo);
    const [hostSide, viewSide] = createTransportPair();
    backend.connect(hostSide);
    const view = new RpcEndpoint<WebviewApi, HostApi, WebviewEvents, HostEvents>(viewSide);
    const search = (query: SearchQuery, signal?: AbortSignal): Promise<SearchResult> =>
      view.call('log.search', { repoId: repo.id, view: HEAD_VIEW, query, limit: 100 }, { signal });

    expect(await search({ changed: 'limit = 10' })).toEqual({ shas: [first], truncated: false });
    expect(await search({ regex: true, changed: 'limit = [0-9]+$' })).toEqual({
      shas: [first],
      truncated: false,
    });

    const failure = await search({ regex: true, changed: 'limit = (' }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RpcError);
    expect(failure).toMatchObject({
      message: expect.stringMatching(/^‘limit = \(’ is not a regular expression git can read: \S/),
      code: 'badPattern',
    });

    // The view changes its query: the call is cancelled, and so is git’s search.
    const controller = new AbortController();
    const running = search({ changed: 'limit' }, controller.signal).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    expect(await running).toMatchObject({ code: 'cancelled' });
    const searches = () => console.history().filter((entry) => entry.label === 'Search');
    await expect.poll(() => searches().every((entry) => entry.state !== 'running')).toBe(true);
    view.dispose();
  });
});
