import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { RepoData } from '../../src/core/repo/repoData';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import type { SearchQuery, ViewConfig } from '../../src/shared/models';
import type { HostApi, HostEvents, WebviewApi, WebviewEvents } from '../../src/shared/protocol';
import { createTransportPair, RpcEndpoint } from '../../src/shared/rpc';
import { pieces, searchMatcher, type CommitMatch, type MarkedText } from '../../src/shared/searchMatch';
import { ALICE, BOB, TestRepo } from '../fixtures/repoBuilder';

const HEAD_VIEW: ViewConfig = { scope: { type: 'head' } };

/** A quote with its marks written into it. */
const shown = ({ text, marks }: MarkedText) =>
  pieces(text, marks)
    .map((piece) => (piece.mark ? `[${piece.text}]` : piece.text))
    .join('');

describe('where a search matched (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let data: RepoData;
  /** The commits by name. */
  const sha: Record<string, string> = {};

  beforeEach(async () => {
    test = await TestRepo.create();
    sha.added = await test.commit(
      'Add the client\n\nIt sends what it is given.\n\n- keeps one connection\n- gives up after a\n  timeout of its own\n\nReviewed-by: Bob <bob@example.com>',
      {
        files: {
          'src/client.ts': '-- rules: none\nexport const timeout = 5;\n',
          'src/client.css': '.client {}\n',
          'docs/été.md': 'The timeout is five seconds.\r\n',
        },
      },
    );
    sha.raised = await test.commit('Wait longer', {
      files: { 'src/client.ts': '-- rules: none\nexport const timeout = 9;\n' },
      author: BOB,
    });
    await test.git('mv', 'src/client.ts', 'src/http.ts');
    sha.renamed = await test.commit('Rename the client', { files: {} });
    sha.dropped = await test.commit('Drop the docs', {
      files: { 'docs/été.md': null, 'src/http.ts': '    export const Timeout = 9;' },
    });
    repo = (await Repository.open(test.runner, test.path))!;
    data = new RepoData(repo);
  });

  afterEach(async () => {
    data.dispose();
    await test.dispose();
  });

  /** Searches, then asks where the commits found match: by name, those with something to tell. */
  async function where(query: SearchQuery): Promise<Record<string, Omit<CommitMatch, 'sha'>>> {
    const { shas } = await data.search(HEAD_VIEW, await repo.head(), query);
    const matches = await data.searchMatches(shas, query);
    expect(matches.map((match) => match.sha)).toEqual(shas);
    return Object.fromEntries(
      matches.map(({ sha: hash, ...match }) => [Object.keys(sha).find((name) => sha[name] === hash), match]),
    );
  }

  it('quotes the words of a description, not what the subject says itself', async () => {
    const found = await where({ message: 'timeout' });
    expect(Object.keys(found)).toEqual(['added']);
    expect(shown(found.added!.description!)).toBe('- gives up after a [timeout] of its own');
    expect((await where({ message: 'client' })).added!.description).toBeUndefined();
    // A commit found by its author has nothing in its message to quote; one whose trailer names
    // the same person does.
    const bob = await where({ text: 'bob' });
    expect(Object.keys(bob).sort()).toEqual(['added', 'raised']);
    expect(bob.raised!.description).toBeUndefined();
    expect(shown(bob.added!.description!)).toBe('Reviewed-by: [Bob] <[bob]@example.com>');
  });

  it('names the files a search was for, a renamed one once and by its new name', async () => {
    expect((await where({ paths: ['src'] })).added!.files).toEqual({ first: 'src/client.css', count: 2 });
    expect(await where({ paths: ['*.md'] })).toMatchObject({
      dropped: { files: { first: 'docs/été.md', count: 1 } },
      added: { files: { first: 'docs/été.md', count: 1 } },
    });
    expect((await where({ paths: ['src/'] })).renamed!.files).toEqual({ first: 'src/http.ts', count: 1 });
  });

  it('quotes the first line that matches of each file, added or removed', async () => {
    const found = await where({ changed: 'timeout =' });
    // The number was raised in place: git's search for a text does not count that.
    expect(Object.keys(found)).toEqual(['added']);
    expect(found.added!.changed!.map(({ path, added, line }) => [path, added, shown(line)])).toEqual([
      ['src/client.ts', true, 'export const [timeout =] 5;'],
    ]);
    // Case aside, in files with other names, without a last line end, with the line ends of Windows.
    const all = await where({ changed: 'timeout' });
    expect(all.added!.changed!.map(({ path, line }) => [path, shown(line)])).toEqual([
      ['docs/été.md', 'The [timeout] is five seconds.'],
      ['src/client.ts', 'export const [timeout] = 5;'],
    ]);
    expect(all.dropped!.changed!.map(({ path, added, line }) => [path, added, shown(line)])).toEqual([
      ['docs/été.md', false, 'The [timeout] is five seconds.'],
    ]);
    // An expression matches lines: the raised number too, the removed side first.
    const lines = await where({ changed: '^export .*= [0-9];$', regex: true });
    expect(lines.raised!.changed!.map(({ added, line }) => [added, shown(line)])).toEqual([
      [false, '[export const timeout = 5;]'],
    ]);
    // Within the files the search names; and a line that looks like a heading of a diff is a line.
    expect((await where({ changed: 'timeout', paths: ['src'] })).added).toMatchObject({
      files: { first: 'src/client.css', count: 2 },
      changed: [{ path: 'src/client.ts' }],
    });
    expect(shown((await where({ changed: '-- rules' })).added!.changed![0]!.line)).toBe('[-- rules]: none');
  });

  it('compares a merge with its first parent, as its details do', async () => {
    await test.git('switch', '-q', '-c', 'side', sha.added!);
    await test.commit('Side work', { files: { 'side.txt': 'timeout on the side\n' } });
    await test.git('switch', '-q', 'main');
    await test.git('merge', '-q', '--no-ff', '-m', 'Merge the side', 'side');
    const merge = (await test.git('rev-parse', 'HEAD')).trim();
    const [match] = await data.searchMatches([merge], { changed: 'timeout', paths: ['*.txt'] });
    expect(match).toMatchObject({
      sha: merge,
      files: { first: 'side.txt', count: 1 },
      changed: [{ path: 'side.txt', added: true }],
    });
  });

  it('finds the words again in every commit git found, for expressions too', async () => {
    const head = await repo.head();
    const queries: SearchQuery[] = [
      { message: '^wait|DOCS$', regex: true },
      { message: '[[:alpha:]]+-by: ', regex: true },
      { text: 'e{0,1}r <b', regex: true },
      { author: '^bob [a-z]+ <', regex: true },
      { author: ALICE.email },
    ];
    // The edges of words are GNU's own: git on macOS uses the system's expressions, without them.
    if (process.platform !== 'darwin')
      queries.push({ message: 'time(out)?\\>', regex: true }, { message: '\\bone c', regex: true });
    for (const query of queries) {
      const { shas } = await data.search(HEAD_VIEW, head, query);
      const matcher = searchMatcher(query);
      expect(shas.length, JSON.stringify(query)).toBeGreaterThan(0);
      for (const hash of shas) {
        const { subject, body, author, authorEmail } = await data.commitDetails(hash);
        const person = matcher.author(author, authorEmail);
        const marks = [...matcher.message(`${subject}\n\n${body}`), ...person.name, ...person.email];
        expect(marks.length, `${JSON.stringify(query)} in ${subject}`).toBeGreaterThan(0);
      }
    }
  });

  it('is asked for by the log, a commit that is not there left out', async () => {
    const registry = new RepositoryRegistry();
    registry.add(repo);
    const backend = new Backend({ platform: new HarnessPlatform(), registry, console: new ConsoleLog() });
    backend.setGit(test.runner);
    const [hostSide, viewSide] = createTransportPair();
    backend.connect(hostSide);
    const view = new RpcEndpoint<WebviewApi, HostApi, WebviewEvents, HostEvents>(viewSide);
    try {
      const ask = (shas: readonly string[], signal?: AbortSignal) =>
        view.call('log.matches', { repoId: repo.id, shas, query: { changed: 'timeout' } }, { signal });
      const none = '1'.repeat(sha.added!.length);
      expect((await ask([sha.added!, none])).map((match) => match.sha)).toEqual([sha.added]);
      await expect(ask(['HEAD'])).rejects.toThrow('object ID');
      const stopped = new AbortController();
      const asked = ask([sha.added!], stopped.signal);
      stopped.abort();
      await expect(asked).rejects.toThrow();
    } finally {
      backend.dispose();
    }
  });
});
