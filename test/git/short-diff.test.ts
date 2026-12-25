import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RepoData } from '../../src/core/repo/repoData';
import { Repository } from '../../src/core/repo/repository';
import type { ShortDiff } from '../../src/shared/hunks';
import { TestRepo } from '../fixtures/repoBuilder';

const lines = (...texts: string[]) => texts.map((text) => `${text}\n`).join('');
const numbered = (count: number, word = 'line') =>
  Array.from({ length: count }, (_, i) => `${word} ${i + 1}`);

/** The lines of each place, as a patch has them. */
const shown = (diff: ShortDiff) =>
  diff.places.map((place) => place.map((line) => `${line.kind === 'added' ? '+' : '-'}${line.text}`));

describe('the short diff of a file (real git)', () => {
  let test: TestRepo;
  let data: RepoData;

  beforeEach(async () => {
    test = await TestRepo.create();
    data = new RepoData((await Repository.open(test.runner, test.path))!);
  });

  afterEach(async () => {
    data.dispose();
    await test.dispose();
  });

  /** What changed in `f.txt` from one content to the other. */
  async function between(before: string, after: string, ignoreTrimWhitespace = true): Promise<ShortDiff> {
    await test.commit('before', { files: { 'f.txt': before } });
    await test.commit('after', { files: { 'f.txt': after } });
    return data.shortDiff('HEAD~1', { target: 'HEAD', paths: ['f.txt'], ignoreTrimWhitespace });
  }

  it('goes on to the next changed places, up to six lines, and counts the others', async () => {
    const before = numbered(30);
    const after = before.with(1, 'two').with(9, 'ten').toSpliced(20, 0, 'new 1', 'new 2', 'new 3', 'new 4');
    const diff = await between(lines(...before), lines(...after));
    expect(shown(diff)).toEqual([
      ['-line 2', '+two'],
      ['-line 10', '+ten'],
      ['+new 1', '+new 2'],
    ]);
    expect(diff).toMatchObject({ more: 2, respaced: 0 });
    expect(diff.places[1]!.map((line) => [line.oldLine, line.newLine])).toEqual([
      [10, undefined],
      [undefined, 10],
    ]);
  });

  it('keeps places apart whatever context the person’s own settings ask of git', async () => {
    await test.git('config', 'diff.context', '8');
    await test.git('config', 'diff.interHunkContext', '8');
    const before = numbered(6);
    const diff = await between(lines(...before), lines(...before.with(1, 'two').with(3, 'four')));
    expect(shown(diff)).toEqual([
      ['-line 2', '+two'],
      ['-line 4', '+four'],
    ]);
  });

  it('leaves out lines that only moved sideways when the diff editor does', async () => {
    const before = lines('start', 'one', 'two', 'three', 'end');
    const after = lines('start', 'if (ready) {', '  one', '  2', '  three ', '}', 'end');
    const diff = await between(before, after);
    expect(shown(diff)).toEqual([['+if (ready) {'], ['-two', '+  2'], ['+}']]);
    expect(diff).toMatchObject({ more: 0, respaced: 4 });

    const all = await data.shortDiff('HEAD~1', { target: 'HEAD', paths: ['f.txt'] });
    expect(shown(all)).toEqual([['-one', '-two', '-three', '+if (ready) {', '+  one', '+  2']]);
    expect(all).toMatchObject({ more: 2, respaced: 0 });
  });

  it('has no lines when only whitespace at their start or end changed, and shows it within them', async () => {
    const respaced = await between(lines('one', 'two'), 'one \r\n\ttwo\r\n');
    expect(respaced).toMatchObject({ places: [], more: 0, respaced: 4 });
    const within = await between(lines('a  b'), lines('a b'));
    expect(shown(within)).toEqual([['-a  b', '+a b']]);
  });

  it('compares the lines of a long replacement in no time', async () => {
    const before = numbered(9000);
    const after = before.map((line, i) => (i % 3000 === 0 ? `other ${i}` : `  ${line}`));
    const diff = await between(lines(...before), lines(...after));
    expect(diff.places.flat()).toHaveLength(6);
    expect(diff.more + diff.respaced).toBe(18_000 - 6);
  });

  it('reads a new, a deleted, a renamed and an empty file', async () => {
    await test.commit('base', { files: { 'old.txt': lines(...numbered(10)), 'gone.txt': lines('bye') } });
    await test.git('mv', 'old.txt', 'new.txt');
    await writeFile(join(test.path, 'new.txt'), lines(...numbered(10).with(4, 'five')));
    await rm(join(test.path, 'gone.txt'));
    await writeFile(join(test.path, 'empty.txt'), '');
    await test.git('add', '-A');
    await test.git('commit', '-q', '-m', 'change');
    const read = (...paths: string[]) => data.shortDiff('HEAD~1', { target: 'HEAD', paths });
    expect(shown(await read('old.txt', 'new.txt'))).toEqual([['-line 5', '+five']]);
    expect(shown(await read('gone.txt'))).toEqual([['-bye']]);
    expect(await read('empty.txt')).toMatchObject({ places: [], more: 0, respaced: 0 });
    // From the empty tree, as a first commit's files are.
    const first = await data.shortDiff(undefined, { target: 'HEAD', paths: ['new.txt'] });
    expect(shown(first)[0]).toHaveLength(6);
    expect(first.more).toBe(4);
  });

  it('says why there are no lines: another mode, binary, too large, another kind of file', async () => {
    const files = { 'run.sh': lines('echo'), 'logo.bin': 'a\0b', 'big.txt': 'x', 'link.txt': lines('text') };
    await test.commit('base', { files });
    await writeFile(join(test.path, 'logo.bin'), 'a\0c');
    await writeFile(join(test.path, 'big.txt'), numbered(150_000).join('\n'));
    await test.git('add', '-A');
    // Not on disk, where Windows has neither.
    await test.git('update-index', '--chmod=+x', 'run.sh');
    const target = await test.git('rev-parse', 'HEAD:run.sh');
    await test.git('update-index', '--cacheinfo', `120000,${target},link.txt`);
    await test.git('commit', '-q', '-m', 'change');
    const read = (path: string) => data.shortDiff('HEAD~1', { target: 'HEAD', paths: [path] });
    expect(await read('run.sh')).toMatchObject({ places: [], modes: { from: '100644', to: '100755' } });
    expect(await read('logo.bin')).toMatchObject({ places: [], without: 'binary' });
    expect(await read('big.txt')).toMatchObject({ places: [], without: 'tooLarge' });
    expect(await read('link.txt')).toMatchObject({ places: [], more: 0 });
  });

  it('reads the file on disk too', async () => {
    await test.commit('base', { files: { 'f.txt': lines('one') } });
    await writeFile(join(test.path, 'f.txt'), lines('one', 'two'));
    expect(shown(await data.shortDiff('HEAD', { target: 'WORKTREE', paths: ['f.txt'] }))).toEqual([['+two']]);
  });

  it('cuts a very long line, says where a file ends without a line break, and can be cancelled', async () => {
    const diff = await between(lines('short'), 'y'.repeat(5000));
    const [removed, added] = diff.places[0]!;
    expect(removed).toMatchObject({ text: 'short', noEol: undefined });
    expect(added!.text).toHaveLength(401);
    expect(added!.noEol).toBe(true);
    const gone = AbortSignal.abort();
    await expect(data.shortDiff('HEAD~1', { target: 'HEAD', paths: ['f.txt'] }, gone)).rejects.toMatchObject({
      kind: 'cancelled',
    });
  });
});
