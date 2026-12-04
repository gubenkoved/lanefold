import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Repository } from '../../src/core/repo/repository';
import { findInTree, listTree } from '../../src/core/repo/tree';
import type { TreeEntry } from '../../src/shared/models';
import { ANY_FILE_NAME, TestRepo } from '../fixtures/repoBuilder';

/** Names git stores as they are, however odd (on Windows, none that it cannot have in a folder). */
const ODD = [
  'with space.txt',
  '-dash',
  'ünï “quoted”.txt',
  '[draft].md',
  '#hash',
  '$HOME',
  ...(ANY_FILE_NAME ? ['*.css', ':colon'] : []),
];

describe('a commit’s tree (real git)', () => {
  let test: TestRepo;
  let library: TestRepo;
  let repo: Repository;
  let first: string;
  let head: string;
  let submoduleCommit: string;

  beforeEach(async () => {
    library = await TestRepo.create();
    submoduleCommit = await library.commit('library');
    test = await TestRepo.create();
    first = await test.commit('first', {
      files: { 'README.md': '# One\n', 'src/app.ts': 'app\n', 'src/core/git/runner.ts': 'runner\n' },
    });
    // A gitlink, as a submodule is recorded: a commit of another repository.
    await test.git('update-index', '--add', '--cacheinfo', `160000,${submoduleCommit},vendor/library`);
    await test.write('run.sh', '#!/bin/sh\n');
    await test.git('add', 'run.sh');
    await test.git('update-index', '--chmod=+x', 'run.sh');
    head = await test.commit('second', {
      files: {
        'src/app.ts': 'app, changed\n',
        'src/core/README.md': 'core\n',
        'docs/guide/Intro.MD': 'intro\n',
        ...Object.fromEntries(ODD.map((name) => [`odd names/${name}`, `${name}\n`])),
      },
    });
    repo = (await Repository.open(test.runner, test.path))!;
  });

  afterEach(async () => {
    await test.dispose();
    await library.dispose();
  });

  const named = (entries: readonly TreeEntry[], path: string) =>
    entries.find((entry) => entry.path === path)!;

  it('lists one folder at a time, from the commit down', async () => {
    const root = await listTree(repo, head);
    expect(root.map((entry) => [entry.path, entry.kind])).toEqual([
      ['README.md', 'file'],
      ['docs', 'folder'],
      ['odd names', 'folder'],
      ['run.sh', 'file'],
      ['src', 'folder'],
      ['vendor', 'folder'],
    ]);
    expect(named(root, 'run.sh').executable).toBe(true);
    expect(named(root, 'README.md').executable).toBeUndefined();
    expect(named(root, 'src').oid).toBe(await test.git('rev-parse', `${head}:src`));

    // A folder is listed by its own tree: only its own entries come.
    const src = await listTree(repo, named(root, 'src').oid);
    expect(src.map((entry) => [entry.path, entry.kind])).toEqual([
      ['app.ts', 'file'],
      ['core', 'folder'],
    ]);
    const core = await listTree(repo, named(src, 'core').oid);
    expect(core.map((entry) => entry.path)).toEqual(['README.md', 'git']);
    expect(named(src, 'app.ts').oid).toBe(await test.git('rev-parse', `${head}:src/app.ts`));
  });

  it('lists the tree as it was in an older commit', async () => {
    const root = await listTree(repo, first);
    expect(root.map((entry) => entry.path)).toEqual(['README.md', 'src']);
    const src = await listTree(repo, named(root, 'src').oid);
    expect(named(src, 'app.ts').oid).toBe(await test.git('rev-parse', `${first}:src/app.ts`));
    expect(named(src, 'app.ts').oid).not.toBe(await test.git('rev-parse', `${head}:src/app.ts`));
  });

  it('shows a submodule as the commit it records', async () => {
    const vendor = await listTree(repo, named(await listTree(repo, head), 'vendor').oid);
    expect(vendor).toEqual([{ path: 'library', kind: 'submodule', oid: submoduleCommit }]);
  });

  it('tells a symbolic link from a file', async (context) => {
    try {
      await symlink('README.md', join(test.path, 'link'));
    } catch {
      // Not allowed here (Windows without the right to make links).
      return context.skip();
    }
    await test.git('add', 'link');
    await test.git('commit', '-qm', 'link');
    const root = await listTree(repo, await test.rev('HEAD'));
    expect(named(root, 'link')).toMatchObject({ kind: 'symlink' });
  });

  it('takes odd names as they are', async () => {
    const odd = await listTree(repo, named(await listTree(repo, head), 'odd names').oid);
    expect(odd.map((entry) => entry.path).sort()).toEqual([...ODD].sort());
    expect(odd.every((entry) => entry.kind === 'file')).toBe(true);
  });

  it('refuses what is no tree, and never reads a name as an option', async () => {
    const blob = await test.git('rev-parse', `${head}:README.md`);
    await expect(listTree(repo, blob)).rejects.toThrow(/not a tree object/);
    await expect(listTree(repo, '--name-only')).rejects.toThrow(
      /looks like an option|not a tree object|Not a valid object name/,
    );
  });

  it('finds files by name anywhere in the tree, whatever the case', async () => {
    const found = await findInTree(repo, head, 'readme');
    expect(found).toEqual({
      entries: [
        { path: 'README.md', kind: 'file', oid: await test.git('rev-parse', `${head}:README.md`) },
        {
          path: 'src/core/README.md',
          kind: 'file',
          oid: await test.git('rev-parse', `${head}:src/core/README.md`),
        },
      ],
      truncated: false,
    });
    expect((await findInTree(repo, head, 'INTRO')).entries.map((entry) => entry.path)).toEqual([
      'docs/guide/Intro.MD',
    ]);
    // By name: a folder's name alone finds nothing in it.
    expect((await findInTree(repo, head, 'core')).entries).toEqual([]);
    expect((await findInTree(repo, head, 'no such file')).entries).toEqual([]);
    expect(await findInTree(repo, head, '   ')).toEqual({ entries: [], truncated: false });
  });

  it('looks in the whole path once the query has a slash', async () => {
    expect((await findInTree(repo, head, 'core/')).entries.map((entry) => entry.path)).toEqual([
      'src/core/README.md',
      'src/core/git/runner.ts',
    ]);
    expect((await findInTree(repo, head, 'GIT/run')).entries.map((entry) => entry.path)).toEqual([
      'src/core/git/runner.ts',
    ]);
  });

  it('finds odd names, submodules and executables as what they are', async () => {
    expect((await findInTree(repo, head, '[draft]')).entries.map((entry) => entry.path)).toEqual([
      'odd names/[draft].md',
    ]);
    if (ANY_FILE_NAME)
      expect((await findInTree(repo, head, '*.css')).entries.map((entry) => entry.path)).toEqual([
        'odd names/*.css',
      ]);
    expect((await findInTree(repo, head, 'ÜNÏ')).entries.map((entry) => entry.path)).toEqual([
      'odd names/ünï “quoted”.txt',
    ]);
    expect((await findInTree(repo, head, 'library')).entries).toEqual([
      { path: 'vendor/library', kind: 'submodule', oid: submoduleCommit },
    ]);
    expect((await findInTree(repo, head, 'run.sh')).entries).toEqual([
      { path: 'run.sh', kind: 'file', oid: await test.git('rev-parse', `${head}:run.sh`), executable: true },
    ]);
  });

  it('searches the tree of the commit asked for', async () => {
    expect((await findInTree(repo, first, 'readme')).entries.map((entry) => entry.path)).toEqual([
      'README.md',
    ]);
  });

  it('stops at its limit, and says that there is more', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [
        `many/file-${String(index).padStart(2, '0')}.txt`,
        `${index}\n`,
      ]),
    );
    const commit = await test.commit('many', { files });
    const some = await findInTree(repo, commit, 'file-', 10);
    expect(some.truncated).toBe(true);
    expect(some.entries.map((entry) => entry.path)).toEqual(
      Array.from({ length: 10 }, (_, index) => `many/file-0${index}.txt`),
    );
    // Exactly as many as the limit: nothing is left out.
    expect(await findInTree(repo, commit, 'file-', 40)).toMatchObject({ truncated: false });
    expect((await findInTree(repo, commit, 'file-', 40)).entries).toHaveLength(40);
  });

  it('can be cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(findInTree(repo, head, 'readme', 10, controller.signal)).rejects.toMatchObject({
      kind: 'cancelled',
    });
    await expect(listTree(repo, head, controller.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  });
});
