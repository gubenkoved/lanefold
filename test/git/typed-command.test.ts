import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { MAX_TYPED_OUTPUT, type GitCommandEnd, type GitCommandStart } from '../../src/core/git/runner';
import { NO_EDITOR, NO_SEQUENCE_EDITOR } from '../../src/core/ops/plans/typed';
import { readRefState } from '../../src/core/ops/refState';
import { readStashList } from '../../src/core/repo/stash';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import { parseCommandLine } from '../../src/shared/commandLine';
import type { ConsoleEntry } from '../../src/shared/models';
import type { OperationResult } from '../../src/shared/operations';
import type { RpcMessage, RpcTransport } from '../../src/shared/rpc';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** The git commands that started and ended, as the console is told of them. */
const started: GitCommandStart[] = [];
const ended: GitCommandEnd[] = [];

describe('a git command typed in the console (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  /** Runs what was typed after `git`, split as the console splits it. */
  const type = (line: string, signal?: AbortSignal): Promise<OperationResult> => {
    const parsed = parseCommandLine(line);
    if (!parsed.ok) throw new Error(parsed.error);
    return h.ops.runTyped(parsed.args, signal);
  };
  /** What the console shows of the typed command that ran last. */
  const shown = () => ended.filter((event) => event.typed).at(-1)!;
  const status = () => test.git('status', '--porcelain=v1', '--untracked-files=all');
  const file = (name: string) => readFile(join(test.path, name), 'utf8');

  beforeEach(async () => {
    started.length = 0;
    ended.length = 0;
    test = await TestRepo.create({
      runnerOptions: {
        listener: { onCommandStart: (e) => started.push(e), onCommandEnd: (e) => ended.push(e) },
      },
    });
    await test.commit('one', { files: { 'a.txt': 'one\n' } });
    await test.commit('two', { files: { 'a.txt': 'one\ntwo\n' } });
    await test.checkoutNew('feature');
    await test.checkout('main');
    await test.commit('three', { files: { 'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'three\n' } });
    await test.checkout('feature');
    await test.commit('feature work', { files: { 'a.txt': 'feature\n' } });
    await test.checkout('main');
    h = await openOps(test);
  });

  afterEach(() => h.dispose());

  it('moves a branch, and Undo and Redo move it back and forth', async () => {
    // An untracked file is nobody's business: it stays through all of it.
    await test.write('scratch.txt', 'mine\n');
    const before = await readRefState(h.repo);
    const result = await type('reset --hard HEAD~1');
    expect(result).toMatchObject({ status: 'done', title: 'git reset --hard HEAD~1' });
    expect(result.entry?.kind).toBe('runGit');
    expect(await test.rev('main')).toBe(await test.rev(`${before.head}~1`));
    expect(existsSync(join(test.path, 'b.txt'))).toBe(false);
    expect(h.ops.undoInfo).toEqual({ undo: 'git reset --hard HEAD~1', redo: undefined });

    expect(await h.ops.undo()).toMatchObject({ status: 'done', redoable: true });
    expect(await readRefState(h.repo)).toEqual(before);
    expect(await file('b.txt')).toBe('three\n');

    expect((await h.ops.redo()).status).toBe('done');
    expect(await test.rev('main')).toBe(await test.rev(`${before.head}~1`));
    expect(existsSync(join(test.path, 'b.txt'))).toBe(false);
    expect(await file('scratch.txt')).toBe('mine\n');
    expect(h.ops.undoInfo).toEqual({ undo: 'git reset --hard HEAD~1', redo: undefined });
  });

  it('undoes and redoes branches and tags it made, moved or deleted', async () => {
    const before = await readRefState(h.repo);
    expect((await type('branch -f feature HEAD')).status).toBe('done');
    expect((await type('tag -a v1 -m "First release"')).status).toBe('done');
    expect((await type('branch -D feature')).status).toBe('done');
    expect(await test.git('tag', '-l', '--format=%(contents:subject)', 'v1')).toBe('First release');

    for (let i = 0; i < 3; i++) expect((await h.ops.undo()).status).toBe('done');
    expect(await readRefState(h.repo)).toEqual(before);
    for (let i = 0; i < 3; i++) expect((await h.ops.redo()).status).toBe('done');
    expect(await test.git('branch', '--list', 'feature')).toBe('');
    expect(await test.git('tag', '-l')).toBe('v1');
  });

  it('renames a branch back with its settings', async () => {
    await test.git('config', 'branch.feature.description', 'Kept with the branch');
    expect((await type('branch -m feature topic')).status).toBe('done');
    expect(await test.git('config', 'branch.topic.description')).toBe('Kept with the branch');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await test.git('branch', '--list', 'topic')).toBe('');
    expect(await test.git('config', 'branch.feature.description')).toBe('Kept with the branch');
    expect((await h.ops.redo()).status).toBe('done');
    expect(await test.git('config', 'branch.topic.description')).toBe('Kept with the branch');
  });

  it('undoes a commit of what was staged by bringing it back as staged, and redoes it', async () => {
    await test.write('a.txt', 'one\ntwo\nstaged\n');
    await test.git('add', 'a.txt');
    await test.write('b.txt', 'three\nnot staged\n');
    const dirty = await status();
    const head = await test.rev('HEAD');

    const result = await type('commit -m "Typed commit"');
    expect(result.status).toBe('done');
    expect(await test.log('HEAD', '%s')).toEqual(['Typed commit', 'three', 'two', 'one']);

    expect((await h.ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(head);
    expect(await status()).toBe(dirty);

    expect((await h.ops.redo()).status).toBe('done');
    expect(await test.log('HEAD', '%s')).toEqual(['Typed commit', 'three', 'two', 'one']);
    expect(await status()).toBe(' M b.txt');
  });

  it('restores uncommitted work a command threw away, exactly', async () => {
    await test.write('a.txt', 'one\ntwo\nstaged\n');
    await test.git('add', 'a.txt');
    await test.write('b.txt', 'three\nnot staged\n');
    await test.write('notes/new.txt', 'untracked\n');
    const dirty = await status();
    const head = await test.rev('HEAD');

    const result = await type('reset --hard HEAD~1');
    expect(result.status).toBe('done');
    expect(await status()).toBe('?? notes/new.txt');

    // What was thrown away is not redone: it would be thrown away again.
    const undone = await h.ops.undo();
    expect(undone.status).toBe('done');
    expect(undone.redoable).toBeUndefined();
    expect(await test.rev('HEAD')).toBe(head);
    expect(await status()).toBe(dirty);
    expect(await file('a.txt')).toBe('one\ntwo\nstaged\n');
    expect(await file('b.txt')).toBe('three\nnot staged\n');
    expect(h.ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
  });

  it('restores files a command changed without moving anything', async () => {
    await test.write('a.txt', 'edited\n');
    await test.write('junk.txt', 'untracked\n');
    expect((await type('checkout -- a.txt')).status).toBe('done');
    expect((await type('clean -f')).status).toBe('done');
    expect(await status()).toBe('');

    expect((await h.ops.undo()).status).toBe('done');
    expect(await status()).toBe('?? junk.txt');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await status()).toBe(' M a.txt\n?? junk.txt');
    expect(await file('a.txt')).toBe('edited\n');
  });

  it('refuses to undo over files changed since, and says so', async () => {
    await test.write('a.txt', 'edited\n');
    expect((await type('stash')).status).toBe('done');
    await test.write('b.txt', 'changed since\n');
    expect(await h.ops.undo()).toMatchObject({ status: 'refused', errorKind: 'dirtyWorkTree' });
    expect(await file('b.txt')).toBe('changed since\n');
    expect(await readStashList(h.repo)).toHaveLength(1);
  });

  it('takes a stash it made off the list again, and puts one it dropped back', async () => {
    await test.write('a.txt', 'edited\n');
    expect((await type('stash push -m "Set aside"')).status).toBe('done');
    expect(await status()).toBe('');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await status()).toBe(' M a.txt');
    expect(await readStashList(h.repo)).toEqual([]);

    await test.git('stash', 'push', '-m', 'Kept');
    const [kept] = await readStashList(h.repo);
    const dropped = await type('stash drop');
    expect(dropped.entry).toMatchObject({ stash: { removed: { sha: kept!.sha } } });
    expect(await readStashList(h.repo)).toEqual([]);
    expect((await h.ops.undo()).status).toBe('done');
    expect((await readStashList(h.repo)).map((stash) => stash.sha)).toEqual([kept!.sha]);
  });

  it('leaves no journal entry when the command changed nothing', async () => {
    const before = await readRefState(h.repo);
    for (const line of ['status', 'log --oneline -2', 'diff --stat', 'branch --list', 'reset --hard']) {
      const result = await type(line);
      expect(result, line).toMatchObject({ status: 'done' });
      expect(result.entry, line).toBeUndefined();
    }
    expect(h.ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
    expect(await readRefState(h.repo)).toEqual(before);
    // The output is the console's: all of it, from the start.
    expect((await type('log --format=%s')).status).toBe('done');
    expect(shown()).toMatchObject({ label: 'Typed', stdout: 'three\ntwo\none\n', stdoutCut: false });
  });

  it('stops with a message where git would open an editor, and changes nothing', async () => {
    await test.write('a.txt', 'one\ntwo\nstaged\n');
    await test.git('add', 'a.txt');
    const head = await test.rev('HEAD');

    const result = await type('commit');
    expect(result.status).toBe('failed');
    expect(result.message).toBe(NO_EDITOR.replace(/^lanefold: /, ''));
    expect(result.entry).toBeUndefined();
    expect(shown().stderr).toContain(NO_EDITOR);
    expect(await test.rev('HEAD')).toBe(head);
    expect(await status()).toBe('M  a.txt');

    // Nor a list of commits to arrange: the rebase does not start.
    await test.git('stash');
    const rebase = await type('rebase -i HEAD~2');
    expect(rebase.status).toBe('failed');
    expect(rebase.message).toBe(NO_SEQUENCE_EDITOR.replace(/^lanefold: /, ''));
    expect((await h.ops.opState()).kind).toBeUndefined();
    expect(await test.rev('HEAD')).toBe(head);
    expect(h.ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
  });

  it('hands a conflict over to the banner: continued there, it is undone as one', async () => {
    await test.write('scratch.txt', 'mine\n');
    const before = await readRefState(h.repo);
    const result = await type('merge feature');
    expect(result).toMatchObject({ status: 'conflicts', conflicts: ['a.txt'] });
    expect(result.entry).toBeUndefined();
    const stopped = await h.ops.opState();
    expect(stopped).toMatchObject({
      kind: 'merge',
      conflicts: ['a.txt'],
      started: { kind: 'runGit', title: 'git merge feature' },
    });
    expect(h.ops.undoInfo.undo).toBeUndefined();

    await test.write('a.txt', 'resolved\n');
    await test.git('add', 'a.txt');
    const done = await h.run({ kind: 'continue' });
    expect(done).toMatchObject({ status: 'done', title: 'git merge feature' });
    expect(await test.git('rev-list', '--parents', '-1', 'HEAD')).toContain(await test.rev('feature'));
    expect(h.ops.undoInfo.undo).toBe('git merge feature');

    expect((await h.ops.undo()).status).toBe('done');
    expect(await readRefState(h.repo)).toEqual(before);
    expect(await status()).toBe('?? scratch.txt');
    expect(await file('a.txt')).toBe('one\ntwo\nthree\n');
    expect((await h.ops.opState()).kind).toBeUndefined();
  });

  it('leaves nothing to undo when the conflict is aborted from the banner', async () => {
    const before = await readRefState(h.repo);
    expect((await type('merge feature')).status).toBe('conflicts');
    expect((await h.run({ kind: 'abort' })).status).toBe('done');
    expect(await readRefState(h.repo)).toEqual(before);
    expect(h.ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
  });

  it('runs in the middle of a stopped operation, and settles it when it ends there', async () => {
    const before = await readRefState(h.repo);
    expect((await h.attempt({ kind: 'merge', source: 'feature', strategy: 'auto' })).status).toBe(
      'conflicts',
    );

    // A look around changes nothing, and is no step of the merge.
    expect(await type('status --short')).toMatchObject({ status: 'done', message: '' });
    expect(shown().stdout).toBe('UU a.txt\n');
    // Resolving by hand, then concluding the merge by its own command.
    expect((await type('checkout --theirs a.txt')).status).toBe('done');
    expect((await type('add a.txt')).status).toBe('done');
    expect((await h.ops.opState()).kind).toBe('merge');
    const done = await type('commit --no-edit');
    expect(done.status).toBe('done');
    expect(done.entry?.title).toBe('Merge feature into main');
    expect(await file('a.txt')).toBe('feature\n');

    // The merge is undone whole, by the name it was started with.
    expect(h.ops.undoInfo.undo).toBe('Merge feature into main');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await readRefState(h.repo)).toEqual(before);
  });

  it('keeps what was resolved when a typed command gives the operation up', async () => {
    const before = await readRefState(h.repo);
    expect((await h.attempt({ kind: 'merge', source: 'feature', strategy: 'auto' })).status).toBe(
      'conflicts',
    );
    await test.write('a.txt', 'an hour of resolving\n');

    const aborted = await type('merge --abort');
    expect(aborted.status).toBe('done');
    expect(aborted.message).toContain('saved as stash@{0}');
    expect(await readRefState(h.repo)).toEqual(before);
    expect(await status()).toBe('');
    expect(await test.git('show', 'stash@{0}:a.txt')).toBe('an hour of resolving');
    expect(h.ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
  });

  it('still saves what a typed command changed at a stop when the banner aborts', async () => {
    expect((await h.attempt({ kind: 'merge', source: 'feature', strategy: 'auto' })).status).toBe(
      'conflicts',
    );
    expect((await type('checkout --theirs a.txt')).status).toBe('done');
    const aborted = await h.run({ kind: 'abort' });
    expect(aborted.message).toContain('saved as stash@{0}');
    expect(await test.git('show', 'stash@{0}:a.txt')).toBe('feature');
  });

  it('does not take a stop it did not see for its own, and undoes a command that ended one', async () => {
    // A merge started in a terminal, and resolved there by hand.
    await test.git('merge', 'feature').catch(() => undefined);
    await test.write('a.txt', 'resolved by hand\n');
    expect((await type('status --short')).status).toBe('done');
    // Anything uncommitted still counts as work when the banner aborts.
    const aborted = await h.run({ kind: 'abort' });
    expect(aborted.message).toContain('saved as stash@{0}');
    expect(await test.git('show', 'stash@{0}:a.txt')).toBe('resolved by hand');
    await test.git('stash', 'drop');

    // Given up by a typed command instead, the files as they were come back with Undo.
    await test.git('merge', 'feature').catch(() => undefined);
    await test.write('a.txt', 'resolved by hand\n');
    const typed = await type('merge --abort');
    expect(typed.status).toBe('done');
    expect(await status()).toBe('');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await file('a.txt')).toBe('resolved by hand\n');
  });

  it('switches back from a branch it made, with the uncommitted changes as they are', async () => {
    await test.write('a.txt', 'edited\n');
    await test.git('add', 'a.txt');
    await test.write('b.txt', 'edited too\n');
    const dirty = await status();
    expect((await type('switch -c topic')).status).toBe('done');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await test.git('branch', '--show-current')).toBe('main');
    expect(await test.git('branch', '--list', 'topic')).toBe('');
    expect(await status()).toBe(dirty);
    expect((await h.ops.redo()).status).toBe('done');
    expect(await test.git('branch', '--show-current')).toBe('topic');
    expect(await status()).toBe(dirty);
  });

  it('gives a command no input and no terminal, and writes git’s own words in the reflog', async () => {
    // Waiting for input, it gets the end of it.
    expect((await type('hash-object --stdin')).status).toBe('done');
    expect(shown().stdout).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\n');
    // No pager, whatever git is set to.
    await test.git('config', 'core.pager', 'exit 3');
    expect((await type('-p log -1 --format=%s')).status).toBe('done');
    expect(shown().stdout).toBe('three\n');

    expect((await type('checkout feature')).status).toBe('done');
    expect(await test.git('reflog', '-1', '--format=%gs')).toBe('checkout: moving from main to feature');
    // Which is what "the branch before" is read from.
    expect((await type('checkout -')).status).toBe('done');
    expect(await test.git('branch', '--show-current')).toBe('main');
  });

  it('is refused while another operation runs, and a long one can be cancelled', async () => {
    await test.git('config', 'alias.wait', '!sleep 30');
    const controller = new AbortController();
    const long = type('wait', controller.signal);
    await expect.poll(() => started.some((event) => event.typed)).toBe(true);
    expect((await h.ops.opState()).running).toBe('git wait');

    const second = await type('tag v2');
    expect(second).toMatchObject({ status: 'refused', errorKind: 'busy' });
    expect(second.message).toContain('git wait');
    // A command that only reads is no operation: it does not wait its turn.
    expect((await type('status --short')).status).toBe('done');
    expect((await h.ops.opState()).running).toBe('git wait');

    controller.abort();
    expect(await long).toMatchObject({ status: 'failed', errorKind: 'cancelled' });
    expect(ended.filter((event) => event.typed).map((event) => [event.args[0], event.cancelled])).toEqual([
      ['status', false],
      ['wait', true],
    ]);
    expect((await type('tag v2')).status).toBe('done');
  });

  it('runs a command that only reads without a snapshot, and leaves nothing to undo', async () => {
    await test.write('a.txt', 'edited\n');
    const before = await readRefState(h.repo);
    for (const line of ['status --short', 'log --format=%s -1', '--no-pager diff --stat', 'ls-files']) {
      const from = started.length;
      const result = await type(line);
      expect(result, line).toMatchObject({ status: 'done', message: '' });
      expect(result.entry, line).toBeUndefined();
      // The one command, and nothing around it: no snapshot, no refs read before or after.
      expect(
        started.slice(from).map((event) => event.label),
        line,
      ).toEqual(['Typed']);
    }
    expect(shown()).toMatchObject({ args: ['ls-files'], stdout: 'a.txt\nb.txt\n', typed: true });
    expect(await test.git('for-each-ref', 'refs/lanefold')).toBe('');
    expect(h.ops.undoInfo).toEqual({ undo: undefined, redo: undefined });
    expect(await readRefState(h.repo)).toEqual(before);
    expect(await status()).toBe(' M a.txt');

    // One that fails says so, in git's words, and is no more of an operation for it.
    const from = started.length;
    expect(await type('show no-such-commit')).toMatchObject({ status: 'failed', errorKind: 'badRevision' });
    expect(started.slice(from)).toHaveLength(1);
    // It reads in the middle of a stopped operation too.
    await test.git('checkout', '--', 'a.txt');
    await test.git('merge', 'feature').catch(() => undefined);
    expect((await h.ops.opState()).kind).toBe('merge');
    expect((await type('diff --name-only --diff-filter=U')).status).toBe('done');
    expect(shown().stdout).toBe('a.txt\n');
  });

  it('gives a look-alike of a read-only command the whole safety net', async () => {
    const snapshots = (from: number) =>
      started.slice(from).filter((event) => event.label === 'Safety snapshot').length;
    // A setting given with -c can make any command run a program: this one deletes a file.
    let from = started.length;
    const viaSetting = await type(`-c diff.external='rm -f b.txt;:' diff HEAD~1`);
    expect(snapshots(from)).toBeGreaterThan(0);
    expect(existsSync(join(test.path, 'b.txt'))).toBe(false);
    expect(viaSetting.entry).toBeDefined();
    expect((await h.ops.undo()).status).toBe('done');
    expect(await file('b.txt')).toBe('three\n');

    // An alias cannot take the place of git's own status, but it is not for Lanefold to rely on.
    from = started.length;
    expect((await type(`-c alias.status='!rm -f b.txt' status --short`)).status).toBe('done');
    expect(snapshots(from)).toBeGreaterThan(0);
    expect(await file('b.txt')).toBe('three\n');
    expect(shown().stdout).toBe('');

    // Options of read-only commands that write a file, or run a program on the files found.
    from = started.length;
    await test.write('a.txt', 'one\ntwo\nthree\nedited\n');
    expect((await type('diff --output=b.txt')).entry).toBeDefined();
    expect(snapshots(from)).toBeGreaterThan(0);
    expect(await file('b.txt')).toContain('+edited');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await file('b.txt')).toBe('three\n');
    expect((await type('grep -Orm three')).entry).toBeDefined();
    expect(existsSync(join(test.path, 'b.txt'))).toBe(false);
    expect((await h.ops.undo()).status).toBe('done');
    expect(await status()).toBe(' M a.txt');

    // Commands that read or change depending on their arguments.
    for (const line of ['branch --list', 'stash list', 'tag -l', 'branch -D feature', 'stash']) {
      from = started.length;
      expect((await type(line)).status, line).toBe('done');
      expect(snapshots(from), line).toBeGreaterThan(0);
    }
    expect(await test.git('branch', '--list', 'feature')).toBe('');
    expect(await status()).toBe('');
  });

  it('keeps the output from the start, up to a cap', async () => {
    await test.git('config', 'alias.flood', `!head -c ${MAX_TYPED_OUTPUT + 50_000} /dev/zero | tr '\\0' x`);
    expect((await type('flood')).status).toBe('done');
    expect(shown().stdoutCut).toBe(true);
    expect(shown().stdout).toHaveLength(MAX_TYPED_OUTPUT);
    // Only the console keeps it: the entry says so, and that it was typed.
    const log = new ConsoleLog();
    log.onCommandEnd(shown());
    const [entry] = log.history() as ConsoleEntry[];
    expect(entry).toMatchObject({ typed: true, stdoutCut: true, label: 'Typed', state: 'ok' });
    expect(entry!.stdout).toHaveLength(MAX_TYPED_OUTPUT);
    expect(entry!.stdoutTail).toBeUndefined();
  });

  it('plans nothing to run without a command', async () => {
    const plan = await h.ops.plan({ kind: 'runGit', args: [] });
    expect(plan.blocked).toBe(true);
    expect(await h.attempt({ kind: 'runGit', args: [] })).toMatchObject({ status: 'refused' });
  });
});

/** A webview as the backend sees it: calls methods and collects events. */
class View implements RpcTransport {
  readonly events: { event: string; payload: unknown }[] = [];
  private handler: ((message: RpcMessage) => void) | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, (message: RpcMessage) => void>();

  send(message: RpcMessage): void {
    if (message.kind === 'evt') this.events.push({ event: message.event, payload: message.payload });
    else if (message.kind === 'res') this.pending.get(message.id)?.(message);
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

describe('console.run (real git)', () => {
  let test: TestRepo;
  let backend: Backend;
  let view: View;
  let log: ConsoleLog;

  beforeEach(async () => {
    log = new ConsoleLog();
    test = await TestRepo.create({ runnerOptions: { listener: log } });
    await test.commits('one', 'two');
    const registry = new RepositoryRegistry();
    backend = new Backend({ platform: new HarnessPlatform(), registry, console: log });
    backend.setGit(test.runner);
    registry.add((await Repository.open(test.runner, test.path))!);
    view = new View();
    backend.connect(view);
  });

  afterEach(async () => {
    backend.dispose();
    await test.dispose();
  });

  const run = (command: string, repoId = test.path) =>
    view.call<OperationResult>('console.run', { repoId, command });

  it('runs what was typed, shows it as typed, and journals it', async () => {
    const result = await run('git tag -a v1   -m "First release" HEAD~1');
    expect(result).toMatchObject({ status: 'done', title: "git tag -a v1 -m 'First release' HEAD~1" });
    expect(await test.git('tag', '-l')).toBe('v1');
    const typed = log.history().filter((entry) => entry.typed);
    expect(typed).toHaveLength(1);
    expect(typed[0]).toMatchObject({
      args: ['tag', '-a', 'v1', '-m', 'First release', 'HEAD~1'],
      state: 'ok',
      readOnly: false,
    });
    // The views learn of the journal entry, and that the repository changed.
    const events = view.events.map((event) => event.event);
    expect(events).toContain('op.changed');
    expect(events).toContain('repo.changed');
    expect((await view.call<OperationResult>('op.undo', { repoId: test.path })).status).toBe('done');
    expect(await test.git('tag', '-l')).toBe('');
  });

  it('refuses what needs a shell, an empty line and a repository that is not open', async () => {
    const piped = await run('log | head');
    expect(piped).toMatchObject({ status: 'refused', errorKind: 'commandLine' });
    expect(piped.message).toMatch(/no shell/);
    expect(await run('   ')).toMatchObject({ status: 'refused', errorKind: 'commandLine' });
    expect(log.history().filter((entry) => entry.typed)).toEqual([]);
    await expect(run('status', join(test.path, 'elsewhere'))).rejects.toThrow(/Unknown repository/);
  });

  it('cancels the command running in a repository', async () => {
    await test.git('config', 'alias.wait', '!sleep 30');
    const long = run('wait');
    await expect
      .poll(() => log.history().some((entry) => entry.typed && entry.state === 'running'))
      .toBe(true);
    expect(await run('tag v2')).toMatchObject({ status: 'refused', errorKind: 'busy' });
    await view.call('console.cancel', { repoId: test.path });
    expect(await long).toMatchObject({ status: 'failed', errorKind: 'cancelled' });
    expect(log.history().find((entry) => entry.typed)).toMatchObject({ state: 'cancelled' });
  });

  it('runs a command that only reads at once, and tells no view to reload', async () => {
    const from = view.events.length;
    const result = await run('log --format=%s');
    expect(result).toMatchObject({ status: 'done', title: 'git log --format=%s', message: '' });
    expect(log.history().filter((entry) => entry.typed)).toMatchObject([{ stdout: 'two\none\n' }]);
    // Its console entry, starting and done, and nothing else: no journal, no repository change.
    expect(view.events.slice(from).map((event) => event.event)).toEqual(['console.entry', 'console.entry']);
    expect(log.history().some((entry) => entry.label === 'Safety snapshot')).toBe(false);
  });
});
