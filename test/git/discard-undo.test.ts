import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readlink, rmdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validJournal } from '../../src/core/ops/journal';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('Undo Discard (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  const full = (path: string) => join(test.path, path);
  const read = (path: string) => readFile(full(path), 'utf8');
  const executable = async (path: string) => !!((await lstat(full(path))).mode & 0o100);
  async function discard(...paths: string[]) {
    expect((await h.run({ kind: 'discard', paths })).status).toBe('done');
  }
  async function refused(path: string) {
    const stack = h.ops.undoInfo;
    const staged = await test.git('write-tree');
    expect(await h.ops.undo()).toMatchObject({
      status: 'refused',
      errorKind: 'dirtyWorkTree',
      message: expect.stringContaining(path),
    });
    expect(h.ops.undoInfo).toEqual(stack);
    expect(await test.git('write-tree')).toBe(staged);
  }
  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commit('base', { files: { a: 'same', b: 'same', 'build.sh': 'original' } });
    h = await openOps(test);
  });
  afterEach(() => h.dispose());

  it('says what came back, not that nothing changed', async () => {
    await test.write('a', 'edited');
    await discard('a');
    expect(await h.ops.undo()).toMatchObject({ status: 'done', message: 'Uncommitted changes restored.' });
    expect(await read('a')).toBe('edited');
  });

  it.skipIf(process.platform === 'win32')(
    'protects a target change even when both links resolve to the same bytes',
    async () => {
      await symlink('a', full('current'));
      await test.git('add', 'current');
      await test.git('commit', '-qm', 'link');
      async function point(target: string) {
        await test.remove('current');
        await symlink(target, full('current'));
      }
      await point('original choice');
      await discard('current');
      await point('b');
      await refused('current');
      expect(await readlink(full('current'))).toBe('b');
      await point('a');
      await test.write('a', 'edits to the target itself');
      expect((await h.ops.undo()).status).toBe('done');
      expect(await readlink(full('current'))).toBe('original choice');
      expect(await read('a')).toBe('edits to the target itself');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'distinguishes a new link from the regular file it replaced',
    async () => {
      await test.write('a', 'edited');
      await discard('a');
      await test.remove('a');
      await symlink('b', full('a'));
      await refused('a');
      expect(await readlink(full('a'))).toBe('b');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'protects a new dangling link where the discarded file was absent',
    async () => {
      await test.write('draft', 'draft');
      await discard('draft');
      await symlink('does-not-exist', full('draft'));
      await refused('draft');
      expect(await readlink(full('draft'))).toBe('does-not-exist');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'protects a new executable bit before restoring any of the selected files',
    async () => {
      await test.git('config', 'core.filemode', 'true');
      await test.write('a', 'another edit');
      await test.write('build.sh', 'edited');
      await discard('a', 'build.sh');
      await chmod(full('build.sh'), 0o755);
      await refused('build.sh');
      expect(await executable('build.sh')).toBe(true);
      expect(await read('build.sh')).toBe('original');
      expect(await read('a')).toBe('same');
      await chmod(full('build.sh'), 0o644);
      expect((await h.ops.undo()).status).toBe('done');
      expect(await read('build.sh')).toBe('edited');
      expect(await read('a')).toBe('another edit');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'restores a discarded mode-only change when nothing changed since',
    async () => {
      await test.git('config', 'core.filemode', 'true');
      await chmod(full('build.sh'), 0o755);
      await discard('build.sh');
      expect(await executable('build.sh')).toBe(false);
      expect((await h.ops.undo()).status).toBe('done');
      expect(await executable('build.sh')).toBe(true);
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'never treats an unreadable replacement as a missing file',
    async () => {
      await test.write('draft', 'discarded');
      await discard('draft');
      await test.write('draft', 'private');
      await chmod(full('draft'), 0);
      try {
        await refused('draft');
      } finally {
        await chmod(full('draft'), 0o600);
      }
      expect(await read('draft')).toBe('private');
    },
  );

  it('distinguishes a replacement directory from an absent path', async () => {
    await test.write('draft', 'discarded');
    await discard('draft');
    await mkdir(full('draft'));
    await test.write('draft/keep', 'keep');
    await refused('draft');
    expect(await read('draft/keep')).toBe('keep');
  });

  it.skipIf(process.platform === 'win32')('does not follow a replacement parent link', async () => {
    await test.write('notes/draft', 'discarded');
    await discard('notes/draft');
    await test.write('other/keep', 'private');
    await rmdir(full('notes'));
    await symlink('other', full('notes'), 'dir');
    await refused('notes/draft');
    expect(await read('other/keep')).toBe('private');
    await expect(lstat(full('other/draft'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['missing', 'contents only', 'current'])(
    'checks %s fingerprints after a journal reload',
    async (format) => {
      await test.write('a', 'discarded');
      const { entry } = await h.run({ kind: 'discard', paths: ['a'] });
      const pathsAfter =
        format === 'current'
          ? entry!.pathsAfter
          : format === 'missing'
            ? {}
            : { a: createHash('sha256').update('same').digest('hex') };
      const stored = JSON.stringify({ undo: [{ ...entry, pathsAfter }], redo: [] });
      h.ops.dispose();
      h.data.dispose();
      h = await openOps(test, { store: { load: () => validJournal(JSON.parse(stored)), save: () => {} } });
      if (format === 'current') {
        expect((await h.ops.undo()).status).toBe('done');
        expect(await read('a')).toBe('discarded');
      } else {
        await refused('a');
        expect(await read('a')).toBe('same');
      }
    },
  );

  it('checks a file named __proto__ like any other path', async () => {
    await test.write('__proto__', 'tracked');
    await test.git('add', '__proto__');
    await test.write('__proto__', 'discarded');
    await discard('__proto__');
    await test.write('__proto__', 'new');
    await refused('__proto__');
    expect(await read('__proto__')).toBe('new');
  });
});
