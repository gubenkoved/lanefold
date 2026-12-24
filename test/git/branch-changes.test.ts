import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RepoData } from '../../src/core/repo/repoData';
import { Repository } from '../../src/core/repo/repository';
import { TestRepo } from '../fixtures/repoBuilder';

describe('what branches change since they left another', () => {
  let test: TestRepo;
  let data: RepoData;
  let repo: Repository;

  /** main: A, B. topic: leaves at A, with two commits. */
  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commit('A', { files: { 'kept.txt': 'one\ntwo\n', 'gone.txt': 'x\n' } });
    await test.checkoutNew('topic');
    await test.commit('T1', { files: { 'kept.txt': 'one\n2\n', 'new.txt': 'a\nb\nc\n' } });
    await test.git('rm', '-q', 'gone.txt');
    await test.commit('T2', { files: { 'new.txt': 'a\nb\nc\nd\n' } });
    await test.checkout('main');
    await test.commit('B', { files: { 'only-main.txt': 'main\n' } });
    repo = (await Repository.open(test.runner, test.path))!;
    data = new RepoData(repo);
  });

  afterEach(async () => {
    data.dispose();
    await test.dispose();
  });

  it('counts the files and the lines of all its commits together, and nothing of the other’s', async () => {
    const [main, topic] = [await test.rev('main'), await test.rev('topic')];
    const files = { sha: topic, added: 1, modified: 1, removed: 1 };
    expect(await data.branchChanges.read(main, [topic], false)).toEqual([files]);
    expect(await data.branchChanges.read(main, [topic], true)).toEqual([
      { ...files, lines: { added: 5, removed: 2, binary: 0 } },
    ]);
  });

  it('counts none for a branch that is merged, and leaves out one with a history of its own', async () => {
    await test.git('checkout', '-q', '--orphan', 'pages');
    await test.commit('P', { files: { 'index.html': 'page\n' } });
    const [main, first, pages] = [await test.rev('main'), await test.rev('main~1'), await test.rev('pages')];
    expect(await data.branchChanges.read(main, [first, pages], true)).toEqual([
      { sha: first, added: 0, modified: 0, removed: 0, lines: { added: 0, removed: 0, binary: 0 } },
    ]);
  });

  it('does not read a branch again when only the one compared with moved on', async () => {
    const topic = await test.rev('topic');
    const before = await data.branchChanges.read(await test.rev('main'), [topic], true);
    await test.commit('C');
    const git = vi.spyOn(repo, 'git');
    expect(await data.branchChanges.read(await test.rev('main'), [topic], true)).toEqual(before);
    expect(git.mock.calls.map(([args]) => args[0])).toEqual(['merge-base']);
  });
});
