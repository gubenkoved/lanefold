import { existsSync } from 'node:fs';
import { readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import type { RepoOperations } from '../../src/core/ops/operations';
import { addIgnorePatterns, ignoreFile } from '../../src/core/repo/ignore';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import { ignorePattern } from '../../src/shared/ignore';
import type { RpcMessage, RpcTransport } from '../../src/shared/rpc';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { ANY_FILE_NAME, TestRepo } from '../fixtures/repoBuilder';

/** A webview as the backend sees it: it calls methods. */
class View implements RpcTransport {
  private handler: ((message: RpcMessage) => void) | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, (message: RpcMessage) => void>();

  send(message: RpcMessage): void {
    if (message.kind === 'res') this.pending.get(message.id)?.(message);
  }

  onMessage(handler: (message: RpcMessage) => void): () => void {
    this.handler = handler;
    return () => (this.handler = undefined);
  }

  call<T>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (message) => {
        if (message.kind !== 'res') return;
        if (message.ok) resolve(message.result as T);
        else reject(new Error(message.error.message));
      });
      this.handler?.({ kind: 'req', id, method, params });
    });
  }
}

describe('ignore, stop tracking and clean (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];

  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commit('base', {
      files: {
        'a.txt': 'a\n',
        'secrets.env': 'KEY=1\n',
        'logs/one.log': 'one\n',
        'logs/deep/two.log': 'two\n',
        'my docs/read me.txt': 'hello\n',
      },
    });
    ({ repo, ops, run, dispose } = await openOps(test));
  });

  afterEach(() => dispose());

  const read = (file: string) => readFile(join(test.path, file), 'utf8');
  const present = (file: string) => existsSync(join(test.path, file));
  const status = () => test.git('status', '--porcelain=v1', '--untracked-files=all');
  const blocker = (plan: Awaited<ReturnType<RepoOperations['plan']>>) =>
    plan.notices.find((notice) => notice.level === 'danger')?.text;

  describe('ignore rules', () => {
    // Windows has no names with a star, a question mark, a backslash or a trailing space.
    it.runIf(ANY_FILE_NAME)('ignores exactly the file named, whatever characters its name has', async () => {
      const names = [
        'notes/[draft] what?.md',
        'we*ird.log',
        'back\\slash.txt',
        'trailing ',
        '#hash',
        '!bang',
      ];
      for (const name of names) await test.write(name, 'x\n');
      // Namesakes a careless pattern would match too.
      await test.write('other/we*ird.log', 'x\n');
      await test.write('notes/d what1.md', 'x\n');
      await test.write('weXird.log', 'x\n');
      const patterns = names.map((name) => ignorePattern(name, 'file')!);
      expect(await addIgnorePatterns(repo, 'shared', patterns)).toEqual(patterns);
      expect((await status()).split('\n')).toEqual([
        '?? .gitignore',
        '?? "notes/d what1.md"',
        '?? other/we*ird.log',
        '?? weXird.log',
      ]);
    });

    it('ignores a folder, or an extension wherever it is', async () => {
      await test.write('build/out/app.js', 'x\n');
      await test.write('build/notes.txt', 'x\n');
      await test.write('src/build/keep.js', 'x\n');
      await test.write('tmp/a.cache', 'x\n');
      await test.write('deep/er/b.cache', 'x\n');
      await addIgnorePatterns(repo, 'shared', [
        ignorePattern('build/out/app.js', 'folder')!,
        ignorePattern('tmp/a.cache', 'extension')!,
      ]);
      expect(await read('.gitignore')).toBe('/build/out/\n*.cache\n');
      expect((await status()).split('\n')).toEqual([
        '?? .gitignore',
        '?? build/notes.txt',
        '?? src/build/keep.js',
      ]);
    });

    it('keeps what the file has: no duplicate, its line endings, its last line as it ends', async () => {
      await writeFile(join(test.path, '.gitignore'), 'dist/\r\n*.tmp');
      expect(await addIgnorePatterns(repo, 'shared', ['*.tmp', '/debug.log'])).toEqual(['/debug.log']);
      expect(await read('.gitignore')).toBe('dist/\r\n*.tmp\r\n/debug.log');
      expect(await addIgnorePatterns(repo, 'shared', ['/debug.log'])).toEqual([]);
      expect(await read('.gitignore')).toBe('dist/\r\n*.tmp\r\n/debug.log');
    });

    it('ignores only in this clone through the shared git dir, from a linked worktree too', async () => {
      const linked = join(test.path, '..', 'linked');
      await test.git('worktree', 'add', '-q', linked, '-b', 'side');
      const worktree = (await Repository.open(test.runner, linked))!;
      expect(ignoreFile(worktree, 'local')).toEqual({
        path: join(test.path, '.git', 'info', 'exclude'),
        name: '.git/info/exclude',
      });
      // Some repositories have no info folder (a template without one).
      await rm(join(test.path, '.git', 'info'), { recursive: true, force: true });
      await writeFile(join(linked, 'scratch.txt'), 'x\n');
      await test.write('scratch.txt', 'x\n');
      expect(await addIgnorePatterns(worktree, 'local', ['/scratch.txt'])).toEqual(['/scratch.txt']);
      expect(await readFile(join(test.path, '.git', 'info', 'exclude'), 'utf8')).toBe('/scratch.txt\n');
      expect(await test.runner.run({ cwd: linked, args: ['status', '--porcelain'] })).toMatchObject({
        stdout: '',
      });
      // Nothing to commit, nothing shared: the working trees stay clean.
      expect(await status()).toBe('');
    });

    it('in a submodule, the rules of its clone are in its own git dir; it is no file to stop tracking', async () => {
      const lib = await TestRepo.create();
      await lib.commit('lib');
      // Modern git clones a submodule from a folder only when allowed: the fixture's git is.
      const outer = await TestRepo.create({
        runnerOptions: {
          env: {
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'protocol.file.allow',
            GIT_CONFIG_VALUE_0: 'always',
          },
        },
      });
      await outer.commit('base');
      await outer.git('submodule', 'add', '-q', '--', lib.path, 'libs/lib');
      await outer.git('commit', '-q', '-m', 'Add lib');
      const h = await openOps(outer);
      try {
        const inner = (await Repository.open(outer.runner, join(outer.path, 'libs', 'lib')))!;
        expect(ignoreFile(inner, 'local').path).toBe(
          join(outer.path, '.git', 'modules', 'libs', 'lib', 'info', 'exclude'),
        );
        await writeFile(join(inner.root, 'scratch.txt'), 'x\n');
        expect(await addIgnorePatterns(inner, 'local', ['/scratch.txt'])).toEqual(['/scratch.txt']);
        expect((await outer.runner.run({ cwd: inner.root, args: ['status', '--porcelain'] })).stdout).toBe(
          '',
        );

        const plan = await h.ops.plan({ kind: 'stopTracking', paths: ['libs/lib'], ignore: true });
        expect(plan.blocked).toBe(true);
        expect(blocker(plan)).toMatch(/^libs\/lib is a submodule, not a file/);
      } finally {
        await h.dispose();
        await lib.dispose();
      }
    });

    it('the backend adds a rule once, and says what it added and where', async () => {
      const registry = new RepositoryRegistry();
      const backend = new Backend({ platform: new HarnessPlatform(), registry, console: new ConsoleLog() });
      try {
        backend.setGit(test.runner);
        registry.add(repo);
        const view = new View();
        backend.connect(view);
        await test.write('logs/debug.log', 'x\n');
        const add = (what: string, scope: string) =>
          view.call('ignore.add', { repoId: repo.id, path: 'logs/debug.log', what, scope });
        expect(await add('file', 'shared')).toEqual({
          pattern: '/logs/debug.log',
          file: '.gitignore',
          added: true,
        });
        expect(await add('file', 'shared')).toEqual({
          pattern: '/logs/debug.log',
          file: '.gitignore',
          added: false,
        });
        expect(await add('extension', 'local')).toEqual({
          pattern: '*.log',
          file: '.git/info/exclude',
          added: true,
        });
        expect(await read('.gitignore')).toBe('/logs/debug.log\n');
        expect(await read('.git/info/exclude')).toMatch(/(^|\n)\*\.log\n$/);
        // What cannot be named, or is no path of the repository, never reaches a file.
        await expect(
          view.call('ignore.add', { repoId: repo.id, path: 'Makefile', what: 'extension', scope: 'shared' }),
        ).rejects.toThrow('Makefile has no extension to ignore.');
        await expect(
          view.call('ignore.add', { repoId: repo.id, path: 'odd\nname', what: 'file', scope: 'shared' }),
        ).rejects.toThrow(/No ignore rule can hold the name/);
        await expect(
          view.call('ignore.add', { repoId: repo.id, path: '/etc/passwd', what: 'file', scope: 'shared' }),
        ).rejects.toThrow(/Not a file path/);
        await expect(add('file', 'everywhere')).rejects.toThrow(/Not one of/);
      } finally {
        backend.dispose();
      }
    });
  });

  describe('stop tracking', () => {
    it('takes a file out of the index, leaves it on disk and ignores it; Undo puts all of it back', async () => {
      const plan = await ops.plan({ kind: 'stopTracking', paths: ['secrets.env'], ignore: true });
      expect(plan.title).toBe('Stop tracking secrets.env');
      expect(plan.action).toBe('Stop tracking');
      expect(plan.destructive).toBe(false);
      expect(plan.commands.map((command) => command.args)).toEqual([
        ['rm', '--cached', '-q', '--', 'secrets.env'],
      ]);
      expect(plan.commands[0]!.flags.map((flag) => flag.flag)).toEqual(['--cached']);
      expect(plan.summary).toMatch(/stays on disk/);
      expect(plan.notices.map((notice) => notice.text).join('\n')).toMatch(
        /staged as deleted[^]*“\/secrets\.env” is added to \.gitignore[^]*Undo tracks it again, and takes the line out of \.gitignore/,
      );
      const result = await ops.execute(plan.id);
      expect(result).toMatchObject({
        status: 'done',
        outcome: 'Stopped tracking secrets.env',
        message: 'The file stays on disk, staged as deleted. Added “/secrets.env” to .gitignore.',
      });
      expect(await read('secrets.env')).toBe('KEY=1\n');
      expect(await read('.gitignore')).toBe('/secrets.env\n');
      // Staged as deleted, and not listed as untracked.
      expect(await status()).toBe('D  secrets.env\n?? .gitignore');

      expect(await ops.undo()).toMatchObject({
        status: 'done',
        outcome: 'Undid “Stop tracking secrets.env”',
        message: 'Tracked again, as before.',
      });
      expect(await status()).toBe('');
      expect(present('.gitignore')).toBe(false);
      expect(await read('secrets.env')).toBe('KEY=1\n');
      // Like a discard, it is not redone.
      expect(ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
    });

    it('stops tracking a folder with all it holds, and keeps the rest of .gitignore', async () => {
      await test.commit('ignore file', { files: { '.gitignore': '# local builds\ndist/\n' } });
      const plan = await ops.plan({ kind: 'stopTracking', paths: ['logs/'], ignore: true });
      expect(plan.title).toBe('Stop tracking logs/');
      expect(plan.commands[0]!.args).toEqual(['rm', '--cached', '-r', '-q', '--', 'logs']);
      expect(plan.commands[0]!.flags.map((flag) => flag.flag)).toEqual(['--cached', '-r']);
      expect(plan.summary).toMatch(/logs\/ \(2 files\)/);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await read('.gitignore')).toBe('# local builds\ndist/\n/logs/\n');
      expect(await read('logs/deep/two.log')).toBe('two\n');
      expect(await status()).toBe(' M .gitignore\nD  logs/deep/two.log\nD  logs/one.log');
      // A new file in the folder is ignored with it.
      await test.write('logs/three.log', 'three\n');
      expect(await status()).toBe(' M .gitignore\nD  logs/deep/two.log\nD  logs/one.log');

      expect((await ops.undo()).status).toBe('done');
      expect(await read('.gitignore')).toBe('# local builds\ndist/\n');
      expect(await status()).toBe('?? logs/three.log');
    });

    it('handles a path with spaces', async () => {
      const result = await run({ kind: 'stopTracking', paths: ['my docs/read me.txt'], ignore: true });
      expect(result.status).toBe('done');
      expect(await read('.gitignore')).toBe('/my docs/read me.txt\n');
      expect(await status()).toBe('D  "my docs/read me.txt"\n?? .gitignore');
      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe('');
    });

    it('adds no rule for what an ignore rule covers already', async () => {
      // A log that was committed before the rule: tracked, so the rule does not hide it.
      await test.commit('ignore logs', { files: { '.gitignore': '*.log\n' } });
      const plan = await ops.plan({ kind: 'stopTracking', paths: ['logs/one.log'], ignore: true });
      expect(plan.notices.map((notice) => notice.text)).toContain(
        'An ignore rule covers it already, so git will not list it as untracked.',
      );
      expect((await ops.execute(plan.id)).message).toBe('The file stays on disk, staged as deleted.');
      expect(await read('.gitignore')).toBe('*.log\n');
      expect(await status()).toBe('D  logs/one.log');
      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe('');

      // The very line is there, but a later rule takes it back: it is not written twice.
      await test.commit('rules', { files: { '.gitignore': '/secrets.env\n!secrets.env\n' } });
      const again = await ops.plan({ kind: 'stopTracking', paths: ['secrets.env'], ignore: true });
      expect(again.notices.map((notice) => notice.text)).toContain('.gitignore has the rule for it already.');
      expect((await ops.execute(again.id)).status).toBe('done');
      expect(await read('.gitignore')).toBe('/secrets.env\n!secrets.env\n');
    });

    it('without a rule, the file shows up as untracked', async () => {
      const plan = await ops.plan({ kind: 'stopTracking', paths: ['secrets.env'] });
      expect(plan.notices.map((notice) => notice.text)).toContain('It shows up as untracked afterwards.');
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await status()).toBe('D  secrets.env\n?? secrets.env');
      expect(present('.gitignore')).toBe(false);
      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe('');
    });

    it('a file that was only staged is untracked again, and Undo stages it again', async () => {
      await test.write('draft.md', 'draft\n');
      await test.git('add', 'draft.md');
      const plan = await ops.plan({ kind: 'stopTracking', paths: ['draft.md'] });
      expect(plan.notices.some((notice) => /staged as deleted/.test(notice.text))).toBe(false);
      expect((await ops.execute(plan.id)).message).toBe('The file stays on disk.');
      expect(await status()).toBe('?? draft.md');
      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe('A  draft.md');
    });

    it('keeps other staged and unstaged work as it is, through Undo too', async () => {
      await test.write('a.txt', 'a staged\n');
      await test.git('add', 'a.txt');
      await test.write('logs/one.log', 'one edited\n');
      await run({ kind: 'stopTracking', paths: ['secrets.env'], ignore: true });
      expect(await status()).toBe('M  a.txt\n M logs/one.log\nD  secrets.env\n?? .gitignore');
      expect((await ops.undo()).status).toBe('done');
      expect(await status()).toBe('M  a.txt\n M logs/one.log');
      expect(await read('logs/one.log')).toBe('one edited\n');
    });

    it('says why it cannot: nothing tracked there, or staged content that exists nowhere else', async () => {
      await test.write('new.txt', 'new\n');
      const untracked = await ops.plan({ kind: 'stopTracking', paths: ['new.txt'], ignore: true });
      expect(untracked).toMatchObject({ blocked: true, impossible: true });
      expect(blocker(untracked)).toBe('new.txt is not tracked by git.');
      expect(blocker(await ops.plan({ kind: 'stopTracking', paths: [] }))).toMatch(/Choose a file or folder/);

      await test.write('a.txt', 'staged\n');
      await test.git('add', 'a.txt');
      await test.write('a.txt', 'edited again\n');
      const staged = await ops.plan({ kind: 'stopTracking', paths: ['a.txt'] });
      expect(blocker(staged)).toMatch(/a\.txt has staged changes that differ from the file on disk/);
      expect(await ops.execute(staged.id)).toMatchObject({ status: 'refused' });
      expect(await status()).toBe('MM a.txt\n?? new.txt');
    });

    it('Undo is refused once the file is tracked again with something else staged', async () => {
      await run({ kind: 'stopTracking', paths: ['secrets.env'] });
      await test.write('secrets.env', 'KEY=2\n');
      await test.git('add', 'secrets.env');
      expect(await ops.undo()).toMatchObject({
        status: 'refused',
        errorKind: 'dirtyWorkTree',
        message: expect.stringMatching(/secrets\.env is tracked again/) as string,
      });
      expect(await test.git('show', ':secrets.env')).toBe('KEY=2');
    });

    it('Undo leaves an ignore file alone that was edited since', async () => {
      await run({ kind: 'stopTracking', paths: ['secrets.env'], ignore: true });
      await writeFile(join(test.path, '.gitignore'), '/secrets.env\n*.bak\n');
      expect(await ops.undo()).toMatchObject({ status: 'refused', errorKind: 'dirtyWorkTree' });
      expect(await read('.gitignore')).toBe('/secrets.env\n*.bak\n');
      expect(await status()).toBe('D  secrets.env\n?? .gitignore');
    });
  });

  describe('clean', () => {
    beforeEach(async () => {
      await test.commit('ignore', { files: { '.gitignore': '*.cache\nnode_modules/\n' } });
      await test.write('scratch.txt', 'scratch\n');
      await test.write('build/out.js', 'out\n');
      await test.write('build/deep/map.js', 'map\n');
      await test.write('logs/new.log', 'new\n');
      await test.write('big.cache', 'cached\n');
      await test.write('node_modules/lib/index.js', 'lib\n');
      // Tracked changes are no clean's business.
      await test.write('a.txt', 'a edited\n');
    });

    it.each([
      ['untracked', 'build/deep/new.txt'],
      ['all', 'build/new.cache'],
      ['ignored', 'node_modules/lib/new.txt'],
    ] as const)('checks inside grouped folders before cleaning %s files', async (what, path) => {
      const plan = await ops.plan({ kind: 'clean', what });
      await test.write(path, 'arrived during review');
      const stopped = await ops.execute(plan.id);
      expect(stopped).toMatchObject({
        status: 'refused',
        errorKind: 'stale',
        revisedClean: { clean: { entries: expect.arrayContaining([...plan.clean!.entries]), added: [path] } },
      });
      expect(await read(path)).toBe('arrived during review');
      expect(await read('build/out.js')).toBe('out\n');
      expect(await read('big.cache')).toBe('cached\n');
      expect(ops.undoInfo.undo).toBeUndefined();
      expect((await ops.execute(plan.id)).status).toBe('refused');
      expect((await ops.execute(stopped.revisedClean!.id)).status).toBe('done');
      expect(present(path)).toBe(false);
      if (what === 'untracked') {
        expect((await ops.undo()).status).toBe('done');
        expect(await read(path)).toBe('arrived during review');
      }
    });

    it('rechecks after the snapshot, including files beyond both preview limits', async () => {
      for (let i = 0; i < 55; i++) {
        await test.write('a' + i, 'a');
        await test.write('build/f' + i, 'b');
      }
      const plan = await ops.plan({ kind: 'clean' });
      expect(plan.clean!.entries).not.toContain('build/');
      const git = repo.git.bind(repo);
      const path = 'build/z.txt';
      vi.spyOn(repo, 'git').mockImplementation(async (args, options) => {
        const result = await git(args, options);
        if (args[0] === 'update-ref' && args.includes('--create-reflog')) await test.write(path, 'late');
        return result;
      });
      const stopped = await ops.execute(plan.id);
      expect(stopped).toMatchObject({
        status: 'refused',
        errorKind: 'stale',
        revisedClean: { clean: { added: [path] } },
      });
      expect(stopped.revisedClean!.clean!.entries[0]).toBe('build/');
      expect(await read(path)).toBe('late');
      expect(await read('build/f54')).toBe('b');
    });

    it('detects a rename with the same count and a subsequent removal', async () => {
      const plan = await ops.plan({ kind: 'clean' });
      await rm(join(test.path, 'build/deep/map.js'));
      await test.write('build/deep/new.js', 'new');
      const next = (await ops.execute(plan.id)).revisedClean!;
      expect(next.clean?.added).toEqual(['build/deep/new.js']);
      await rm(join(test.path, 'build/out.js'));
      const stopped = await ops.execute(next.id);
      expect(stopped).toMatchObject({ status: 'refused', revisedClean: { clean: { added: [] } } });
      expect(await read('build/deep/new.js')).toBe('new');
    });

    it.runIf(ANY_FILE_NAME)(
      'does not follow a symlink out of a folder and preserves literal path names',
      async () => {
        await symlink('../logs', join(test.path, 'build/link'));
        await test.write('build/one\ntwo.txt', 'new');
        const plan = await ops.plan({ kind: 'clean' });
        expect(plan.clean!.folders).toEqual([
          { path: 'build/', children: ['deep/map.js', 'link', 'one\ntwo.txt', 'out.js'] },
        ]);
        expect((await ops.execute(plan.id)).status).toBe('done');
        expect(await read('logs/one.log')).toBe('one\n');
      },
    );

    it('refuses partial inspections, even when Git exits successfully', async () => {
      const plan = await ops.plan({ kind: 'clean' });
      const git = repo.git.bind(repo);
      vi.spyOn(repo, 'git').mockImplementation(async (args, options) => {
        const result = await git(args, options);
        if (args[0] === 'clean' && args.includes('-n'))
          return { ...result, stderr: 'warning: could not open directory' };
        return result;
      });
      const stopped = await ops.execute(plan.id);
      expect(stopped).toMatchObject({ status: 'refused', revisedClean: { blocked: true } });
      expect(await read('build/out.js')).toBe('out\n');
    });

    it('lists what it deletes, deletes untracked files and folders, and Undo brings them back', async () => {
      const plan = await ops.plan({ kind: 'clean' });
      expect(plan).toMatchObject({
        title: 'Clean the working tree',
        action: 'Delete files',
        destructive: true,
        risk: 'Deletes files',
        clean: { entries: ['build/', 'logs/new.log', 'scratch.txt'], total: 3 },
      });
      expect(plan.commands.map((command) => command.args)).toEqual([['clean', '-f', '-d']]);
      expect(plan.commands[0]!.flags.map((flag) => flag.flag)).toEqual(['-f', '-d']);
      expect(plan.summary).toMatch(/2 files and 1 folder/);
      expect(plan.notices.map((notice) => notice.text)).toEqual([
        'They are deleted from disk. Lanefold saves a snapshot first, so Undo brings them back.',
      ]);
      const result = await ops.execute(plan.id);
      expect(result).toMatchObject({
        status: 'done',
        outcome: 'Cleaned the working tree',
        message: 'Deleted 2 files and 1 folder.',
      });
      expect(present('scratch.txt') || present('build') || present('logs/new.log')).toBe(false);
      // Ignored files and tracked changes stay.
      expect(await read('big.cache')).toBe('cached\n');
      expect(await read('node_modules/lib/index.js')).toBe('lib\n');
      expect(await status()).toBe(' M a.txt');

      expect(await ops.undo()).toMatchObject({ status: 'done', message: 'The deleted files are back.' });
      expect(await read('scratch.txt')).toBe('scratch\n');
      expect(await read('build/deep/map.js')).toBe('map\n');
      expect(await read('logs/new.log')).toBe('new\n');
      expect(await read('a.txt')).toBe('a edited\n');
      expect(await status()).toBe(
        ' M a.txt\n?? build/deep/map.js\n?? build/out.js\n?? logs/new.log\n?? scratch.txt',
      );
      expect(ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
    });

    it('with ignored files too, says that Undo cannot bring those back, and it does not', async () => {
      const plan = await ops.plan({ kind: 'clean', what: 'all' });
      expect(plan.commands[0]!.args).toEqual(['clean', '-f', '-d', '-x']);
      expect(plan.commands[0]!.flags.at(-1)).toEqual({ flag: '-x', meaning: 'ignored files too' });
      expect(plan).toMatchObject({ destructive: true, risk: 'Deletes ignored files for good' });
      expect(plan.clean!.entries).toEqual([
        'big.cache',
        'build/',
        'logs/new.log',
        'node_modules/',
        'scratch.txt',
      ]);
      expect(plan.notices.map((notice) => notice.text)).toEqual([
        'Ignored files are not saved first (they can be huge): Undo cannot bring those back. It brings back the untracked files only, from a snapshot.',
      ]);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await status()).toBe(' M a.txt');
      expect(present('big.cache') || present('node_modules')).toBe(false);

      expect((await ops.undo()).status).toBe('done');
      expect(await read('scratch.txt')).toBe('scratch\n');
      expect(await read('build/out.js')).toBe('out\n');
      expect(present('big.cache') || present('node_modules')).toBe(false);
    });

    it('only ignored files: nothing is saved, and there is nothing to undo', async () => {
      const plan = await ops.plan({ kind: 'clean', what: 'ignored' });
      expect(plan.commands[0]!.args).toEqual(['clean', '-f', '-d', '-X']);
      expect(plan).toMatchObject({
        destructive: true,
        risk: 'Deletes ignored files for good',
        clean: { entries: ['big.cache', 'node_modules/'], total: 2 },
      });
      expect(plan.notices.map((notice) => notice.text)).toEqual([
        'Ignored files are not saved first (they can be huge): Undo cannot bring them back.',
      ]);
      const result = await ops.execute(plan.id);
      expect(result).toMatchObject({ status: 'done', message: 'Deleted 1 file and 1 folder.' });
      expect(result.entry).toBeUndefined();
      expect(ops.undoInfo.undo).toBeUndefined();
      expect(present('big.cache') || present('node_modules')).toBe(false);
      expect(await read('scratch.txt')).toBe('scratch\n');
    });

    it('has nothing to do in a tidy working tree, until another choice finds something', async () => {
      await rm(join(test.path, 'scratch.txt'));
      await rm(join(test.path, 'build'), { recursive: true });
      await rm(join(test.path, 'logs/new.log'));
      const plan = await ops.plan({ kind: 'clean' });
      expect(plan).toMatchObject({ blocked: true, clean: { entries: [], total: 0 } });
      expect(blocker(plan)).toBe('There are no untracked files to delete.');
      // The choice of what to delete can still change that.
      expect(plan.impossible).toBeUndefined();
      expect((await ops.plan({ kind: 'clean', what: 'all' })).blocked).toBeUndefined();
    });

    it('is refused when what is untracked changed since the review', async () => {
      const plan = await ops.plan({ kind: 'clean' });
      await test.write('just-made.txt', 'new\n');
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      expect(await read('just-made.txt')).toBe('new\n');
      expect(await read('scratch.txt')).toBe('scratch\n');
    });

    it('lists the first of a long list, and counts them all', async () => {
      for (let i = 0; i < 60; i++) await test.write(`many-${String(i).padStart(2, '0')}.txt`, `${i}\n`);
      const plan = await ops.plan({ kind: 'clean' });
      expect(plan.clean).toMatchObject({ total: 63 });
      expect(plan.clean!.entries).toHaveLength(50);
      expect(plan.summary).toMatch(/62 files and 1 folder/);
    });

    it('Undo brings back what is gone, and leaves a file made since alone', async () => {
      await run({ kind: 'clean' });
      await test.write('scratch.txt', 'written again\n');
      expect((await ops.undo()).status).toBe('done');
      expect(await read('scratch.txt')).toBe('written again\n');
      expect(await read('build/out.js')).toBe('out\n');
    });
  });
});
