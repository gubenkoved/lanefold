import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import type { ConflictsLeft } from '../../src/shared/operations';
import type { RpcMessage, RpcTransport } from '../../src/shared/rpc';
import { TestRepo } from '../fixtures/repoBuilder';

describe('marking conflicted files as resolved (real git)', () => {
  let test: TestRepo;
  let backend: Backend;
  let mark: (paths: readonly string[], anyway?: boolean) => Promise<readonly ConflictsLeft[]>;

  beforeEach(async () => {
    test = await TestRepo.create();
    const registry = new RepositoryRegistry();
    backend = new Backend({ platform: new HarnessPlatform(), registry, console: new ConsoleLog() });
    backend.setGit(test.runner);
    registry.add((await Repository.open(test.runner, test.path))!);
    let receive: ((message: RpcMessage) => void) | undefined;
    const answers = new Map<number, (message: RpcMessage) => void>();
    const transport: RpcTransport = {
      send: (message) => {
        if (message.kind === 'res') answers.get(message.id)?.(message);
      },
      onMessage: (handler) => {
        receive = handler;
        return () => undefined;
      },
    };
    backend.connect(transport);
    let next = 1;
    mark = (paths, anyway) =>
      new Promise((resolve, reject) => {
        const id = next++;
        answers.set(id, (message) => {
          if (message.kind !== 'res') return;
          if (message.ok) resolve((message.result as { left: readonly ConflictsLeft[] }).left);
          else reject(new Error(message.error.message));
        });
        receive?.({
          kind: 'req',
          id,
          method: 'conflict.markResolved',
          params: { repoId: test.path, paths, anyway },
        });
      });
  });

  afterEach(async () => {
    backend.dispose();
    await test.dispose();
  });

  const unmerged = async () =>
    (await test.git('diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean);

  /** A merge that stops: `files` as they are in the base, on main and on the branch (null: deleted). */
  async function stopMerge(
    files: Record<string, readonly [string, string | null, string | null]>,
  ): Promise<void> {
    const side = (index: 0 | 1 | 2) =>
      Object.fromEntries(Object.entries(files).map(([path, versions]) => [path, versions[index]]));
    const change = async (index: 1 | 2, message: string) => {
      for (const [path, content] of Object.entries(side(index))) {
        if (content === null) await test.git('rm', '-q', path);
        else await test.write(path, content);
      }
      await test.git('add', '-A');
      await test.git('commit', '-q', '-m', message);
    };
    for (const [path, content] of Object.entries(side(0))) await test.write(path, content!);
    await test.git('add', '-A');
    await test.git('commit', '-q', '-m', 'base');
    await test.checkoutNew('feature');
    await change(2, 'theirs');
    await test.checkout('main');
    await change(1, 'ours');
    await expect(test.git('merge', 'feature')).rejects.toThrow();
  }

  const far = (first: string, last: string) => [first, ...'abcdefgh'.split(''), last, ''].join('\n');

  it('names the files with conflicts left and stages none of them, until told to', async () => {
    await stopMerge({
      'a.txt': [far('1', '9'), far('ours', 'ours'), far('theirs', 'theirs')],
      'b.txt': ['1\n', 'ours\n', 'theirs\n'],
      'c.txt': ['1\n', 'ours\n', 'theirs\n'],
      '[d].txt': ['1\n', 'ours\n', 'theirs\n'],
    });
    await test.write('b.txt', 'by hand\n');
    expect(await mark(['a.txt', 'b.txt', '[d].txt'])).toEqual([
      { path: 'a.txt', conflicts: 2 },
      { path: '[d].txt', conflicts: 1 },
    ]);
    expect(await unmerged()).toEqual(['[d].txt', 'a.txt', 'b.txt', 'c.txt']);
    // One that is solved is staged at once, and the others when told to.
    expect(await mark(['b.txt'])).toEqual([]);
    expect(await unmerged()).toEqual(['[d].txt', 'a.txt', 'c.txt']);
    expect(await mark(['a.txt', '[d].txt'], true)).toEqual([]);
    expect(await unmerged()).toEqual(['c.txt']);
  });

  it('goes by the marker size set for the file', async () => {
    const guide = (text: string) => `<<<<<<< an example\n=======\n>>>>>>> of a conflict\n${text}\n`;
    await test.write('.gitattributes', '*.md conflict-marker-size=20\n');
    await stopMerge({ 'guide.md': [guide('1'), guide('ours'), guide('theirs')] });
    expect(await mark(['guide.md'])).toEqual([{ path: 'guide.md', conflicts: 1 }]);
    await test.write('guide.md', guide('by hand'));
    expect(await mark(['guide.md'])).toEqual([]);
    expect(await unmerged()).toEqual([]);
  });

  it('has nothing to ask about a file that is deleted, binary or a link', async () => {
    const marked = '<<<<<<< a\n=======\n>>>>>>> b\n';
    await stopMerge({
      'gone.txt': ['1\n', 'ours\n', null],
      'image.bin': [`\0 1 ${marked}`, `\0 2 ${marked}`, `\0 3 ${marked}`],
      'link.txt': ['1\n', 'ours\n', 'theirs\n'],
    });
    await test.remove('gone.txt');
    await test.remove('link.txt');
    await test.write('marked.txt', marked);
    await symlink('marked.txt', join(test.path, 'link.txt'));
    expect(await mark(['gone.txt', 'image.bin', 'link.txt'])).toEqual([]);
    expect(await unmerged()).toEqual([]);
  });

  it('finds what is left at the end of a large file, across long lines', async () => {
    const padding = `${`${'x'.repeat(5000)}\n`.repeat(200)}${'y'.repeat(300_000)}\n`;
    await stopMerge({
      'large.txt': [`${padding}1\n`, `${padding}ours\n`, `${padding}theirs\n`],
    });
    expect(await mark(['large.txt'])).toEqual([{ path: 'large.txt', conflicts: 1 }]);
  });
});
