import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitError } from '../../src/core/git/errors';
import { RUN_MARK, type GitCommandEnd, type GitCommandStart } from '../../src/core/git/runner';
import { TestRepo } from '../fixtures/repoBuilder';

/**
 * A shell command that writes the shell's process number to `file` (Git for Windows' shell
 * numbers its processes apart: there, the number Windows knows).
 */
const sayPid = (file: string) =>
  process.platform === 'win32' ? `cat /proc/$$/winpid > ${file}` : `echo $$ > ${file}`;

/** The process number written to `file`, once it is there. */
async function pidIn(file: string): Promise<number> {
  for (let waited = 0; ; waited += 50) {
    const pid = Number((await readFile(file, 'utf8').catch(() => '')).trim());
    if (pid > 0) return pid;
    expect(waited, `${file} should be written by now`).toBeLessThan(20_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('GitRunner (real git)', () => {
  let repo: TestRepo | undefined;
  afterEach(async () => {
    await repo?.dispose();
    repo = undefined;
  });

  it('runs commands and reports them to the listener', async () => {
    const started: GitCommandStart[] = [];
    const ended: GitCommandEnd[] = [];
    repo = await TestRepo.create({
      runnerOptions: {
        listener: { onCommandStart: (e) => started.push(e), onCommandEnd: (e) => ended.push(e) },
      },
    });
    await repo.commit('first');
    const out = await repo.runner.run({
      cwd: repo.path,
      args: ['log', '--format=%s'],
      label: 'Read log',
      readOnly: true,
    });
    expect(out.stdout.trim()).toBe('first');
    expect(out.exitCode).toBe(0);
    const logStart = started.find((e) => e.label === 'Read log');
    expect(logStart?.readOnly).toBe(true);
    const logEnd = ended.find((e) => e.id === logStart?.id);
    expect(logEnd?.exitCode).toBe(0);
    expect(logEnd?.durationMs).toBeGreaterThanOrEqual(0);
    // Read-only commands do not keep stdout for the console.
    expect(logEnd?.stdoutTail).toBe('');
  });

  it('never reports credentials written into URLs, in the command or its errors', async () => {
    const started: GitCommandStart[] = [];
    const ended: GitCommandEnd[] = [];
    repo = await TestRepo.create({
      runnerOptions: {
        listener: { onCommandStart: (e) => started.push(e), onCommandEnd: (e) => ended.push(e) },
      },
    });
    const url = 'https://ann:s3cret-token@example.invalid/x.git';
    await repo.runner.run({ cwd: repo.path, args: ['remote', 'add', 'origin', url], label: 'Add' });
    const error = await repo.runner
      .run({ cwd: repo.path, args: ['remote', 'add', 'origin', url], label: 'Add again' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitError);
    const seen = JSON.stringify([started, ended, (error as GitError).message, (error as GitError).args]);
    expect(seen).not.toContain('s3cret');
    expect(seen).toContain('https://***@example.invalid/x.git');
    // git itself still gets the real URL.
    expect((await repo.git('remote', 'get-url', 'origin')).trim()).toBe(url);
  });

  it('produces deterministic hashes for identical fixture histories', async () => {
    repo = await TestRepo.create();
    const [a, b] = await repo.commits('one', 'two');
    const other = await TestRepo.create();
    try {
      const [c, d] = await other.commits('one', 'two');
      expect([c, d]).toEqual([a, b]);
    } finally {
      await other.dispose();
    }
  });

  it('throws a classified GitError on failure', async () => {
    repo = await TestRepo.create();
    await repo.commit('base', { files: { 'a.txt': 'one\n' } });
    await repo.checkoutNew('topic');
    await repo.commit('topic change', { files: { 'a.txt': 'two\n' } });
    await repo.checkout('main');
    await repo.write('a.txt', 'local edit\n');
    const error = await repo.runner
      .run({ cwd: repo.path, args: ['checkout', 'topic'] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).kind).toBe('dirtyWorkTree');
    expect((error as GitError).files).toEqual(['a.txt']);
  });

  it('accepts custom success exit codes', async () => {
    repo = await TestRepo.create();
    await repo.commit('base');
    const result = await repo.runner.run({
      cwd: repo.path,
      args: ['diff', '--quiet', 'HEAD', 'HEAD~0'],
      okExitCodes: [0, 1],
    });
    expect(result.exitCode).toBe(0);
  });

  it('streams stdout chunks', async () => {
    repo = await TestRepo.create();
    await repo.commits('a', 'b', 'c');
    const chunks: Buffer[] = [];
    await repo.runner.stream({ cwd: repo.path, args: ['log', '--format=%s'], readOnly: true }, (c) =>
      chunks.push(c),
    );
    expect(Buffer.concat(chunks).toString('utf8').trim().split('\n')).toEqual(['c', 'b', 'a']);
  });

  it('feeds stdin', async () => {
    repo = await TestRepo.create();
    const result = await repo.runner.run({
      cwd: repo.path,
      args: ['hash-object', '--stdin'],
      stdin: 'hello\n',
    });
    expect(result.stdout.trim()).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('can be cancelled', async () => {
    repo = await TestRepo.create();
    const controller = new AbortController();
    const pending = repo.runner.run({
      cwd: repo.path,
      args: ['-c', 'alias.slow=!sleep 10', 'slow'],
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 100);
    const error = await pending.catch((e: unknown) => e);
    expect((error as GitError).kind).toBe('cancelled');
  });

  it('is done once a cancelled git exits, whatever it started lives on, and says so when it never started', async () => {
    const ended: GitCommandEnd[] = [];
    repo = await TestRepo.create({ runnerOptions: { listener: { onCommandEnd: (e) => ended.push(e) } } });
    const controller = new AbortController();
    const started = Date.now();
    const pending = repo.runner.run({
      cwd: repo.path,
      args: ['-c', 'alias.slow=!sleep 20', 'slow'],
      signal: controller.signal,
      label: 'Slow',
    });
    // Long enough for git to have started the program, which holds git's output open.
    setTimeout(() => controller.abort(), 1500);
    expect(((await pending.catch((e: unknown) => e)) as GitError).kind).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(ended.find((event) => event.label === 'Slow')).toMatchObject({ cancelled: true, failed: false });

    // Cancelled before it started: the listener, told that it started, is told that it ended.
    const never = await repo.runner
      .run({ cwd: repo.path, args: ['status'], signal: controller.signal, label: 'Never' })
      .catch((e: unknown) => e);
    expect((never as GitError).kind).toBe('cancelled');
    expect(ended.find((event) => event.label === 'Never')).toMatchObject({ cancelled: true, exitCode: null });
  });

  it('stops the programs a cancelled command started with it, and those they started', async () => {
    repo = await TestRepo.create();
    const controller = new AbortController();
    // A shell the command starts, running a program: on Windows, both are out of git's process
    // tree (Git for Windows' shell starts them through a process that ends at once).
    const pending = repo.runner.run({
      cwd: repo.path,
      args: ['-c', `alias.slow=!sh -c '${sayPid('.git/inner-pid')}; sleep 300; :'; :`, 'slow'],
      signal: controller.signal,
      withChildren: true,
    });
    const inner = await pidIn(join(repo.path, '.git', 'inner-pid'));
    controller.abort();
    expect(((await pending.catch((e: unknown) => e)) as GitError).kind).toBe('cancelled');
    for (let waited = 0; alive(inner); waited += 50) {
      expect(waited, 'the shell should be gone by now').toBeLessThan(10_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  it('is done once a cancelled command is killed, whatever survives that', async () => {
    repo = await TestRepo.create();
    const controller = new AbortController();
    // Out of the stop's reach (a session of its own; on Windows, without the run's mark and with
    // its parent gone), and keeps git's output open for longer than the run is waited for.
    const survive = [
      'use POSIX; exit if fork; setsid;',
      'my $pid = $$; if (open my $w, "<", "/proc/$$/winpid") { $pid = <$w>; chomp $pid }',
      'open my $out, ">", ".git/survivor-pid"; print $out $pid; close $out;',
      'sleep 30',
    ].join(' ');
    const pending = repo.runner.run({
      cwd: repo.path,
      args: ['-c', `alias.slow=!env -u ${RUN_MARK} perl -e '${survive}'; sleep 300; :`, 'slow'],
      signal: controller.signal,
      withChildren: true,
    });
    const survivor = await pidIn(join(repo.path, '.git', 'survivor-pid'));
    try {
      controller.abort();
      expect(((await pending.catch((e: unknown) => e)) as GitError).kind).toBe('cancelled');
      // Not waited for.
      expect(alive(survivor)).toBe(true);
    } finally {
      try {
        process.kill(survivor, 'SIGKILL');
      } catch {
        // Gone already.
      }
    }
  });

  it('keeps a typed command’s output from the start, and its last lines as for any command', async () => {
    const ended: GitCommandEnd[] = [];
    repo = await TestRepo.create({ runnerOptions: { listener: { onCommandEnd: (e) => ended.push(e) } } });
    await repo.commits('first', 'second');
    await repo.runner.stream(
      { cwd: repo.path, args: ['log', '--format=%s'], typed: true, label: 'Typed' },
      () => undefined,
    );
    expect(ended.find((event) => event.typed)).toMatchObject({
      stdout: 'second\nfirst\n',
      stdoutCut: false,
      stdoutTail: 'second\nfirst\n',
    });
    // Any other command is not said to be typed, and keeps no output of its own.
    await repo.runner.run({ cwd: repo.path, args: ['log', '--format=%s'], label: 'Read' });
    const read = ended.find((event) => event.label === 'Read')!;
    expect(read.typed).toBeUndefined();
    expect(read.stdout).toBeUndefined();
  });

  it('never lets the caller environment redirect git', async () => {
    repo = await TestRepo.create();
    await repo.commit('first');
    const env = repo.runner.buildEnv({ env: {} });
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_EDITOR).toBe('true');
    process.env.GIT_DIR = '/definitely/not/here';
    try {
      const result = await repo.runner.run({ cwd: repo.path, args: ['rev-parse', '--is-inside-work-tree'] });
      expect(result.stdout.trim()).toBe('true');
    } finally {
      delete process.env.GIT_DIR;
    }
  });
});
