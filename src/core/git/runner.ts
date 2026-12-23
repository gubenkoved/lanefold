import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { StringDecoder } from 'node:string_decoder';
import { redactCredentials } from '../../shared/shell';
import { featuresFor, type GitBinary, type GitFeatures } from './binary';
import { GitError } from './errors';
import { ProgressReader, type GitProgress } from './progress';

/** Configuration applied to every git invocation so output is stable and parseable. */
export const BASE_CONFIG_ARGS: readonly string[] = [
  '-c',
  'core.quotepath=false',
  '-c',
  'color.ui=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'i18n.logOutputEncoding=UTF-8',
  '-c',
  'diff.noprefix=false',
  '-c',
  'diff.mnemonicPrefix=false',
];

/**
 * Environment variables that would redirect git away from the repository we pass via `cwd`
 * (they are set, for example, when VS Code itself is launched from inside a git hook).
 */
const SCRUBBED_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
];

const MAX_CAPTURED_STDERR = 64 * 1024;
const MAX_STDOUT_TAIL = 8 * 1024;
/** How much of a typed command's output the console keeps (of each of its two streams). */
export const MAX_TYPED_OUTPUT = 256 * 1024;

export interface GitRunOptions {
  readonly cwd: string;
  readonly args: readonly string[];
  /** Extra environment; `undefined` values remove a variable. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly stdin?: string | Buffer;
  readonly signal?: AbortSignal;
  /**
   * Read-only commands run with `GIT_OPTIONAL_LOCKS=0` so background refreshes never
   * contend with the user's own git commands for `index.lock`.
   */
  readonly readOnly?: boolean;
  /** Exit codes treated as success (default `[0]`), e.g. `merge-tree` uses 1 for "conflicts". */
  readonly okExitCodes?: readonly number[];
  /** Short human label for the Git Console (e.g. "Load graph"). */
  readonly label?: string;
  /**
   * A chatty background query (status polling, HEAD lookups). Still reported to the Git Console,
   * but de-emphasized there and logged at trace level in the output channel.
   */
  readonly background?: boolean;
  /**
   * The command runs other programs for as long as they take (`git bisect run`): cancelling it
   * stops those too, not git alone (they would go on behind its back).
   */
  readonly withChildren?: boolean;
  /**
   * A command the person typed in the Git Console: reported as theirs, with its output kept from
   * the start (up to {@link MAX_TYPED_OUTPUT}) rather than its last lines only.
   */
  readonly typed?: boolean;
  /**
   * How far the command is, as git says it, for one that takes a while (`git fetch`). Git is asked
   * with `--progress`, right after the command's name; neither that nor what comes of it is part
   * of what is reported (the arguments, stderr).
   */
  readonly onProgress?: (progress: GitProgress) => void;
}

export interface GitResult<T = string> {
  readonly stdout: T;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
}

export interface GitCommandStart {
  readonly id: number;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly label?: string;
  readonly readOnly: boolean;
  readonly background: boolean;
  readonly startedAt: number;
  /** Typed in the Git Console by the person. */
  readonly typed?: boolean;
}

export interface GitCommandEnd extends GitCommandStart {
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly stderr: string;
  /** The last few KB of stdout, for commands that change state (shown in the Git Console). */
  readonly stdoutTail: string;
  readonly cancelled: boolean;
  /** It exited with a code its caller does not expect (`symbolic-ref` on a detached HEAD does not). */
  readonly failed: boolean;
  /** A typed command's output from its start, up to a cap (`stdoutCut`: there was more). */
  readonly stdout?: string;
  readonly stdoutCut?: boolean;
}

export interface GitCommandListener {
  onCommandStart?(event: GitCommandStart): void;
  onCommandEnd?(event: GitCommandEnd): void;
}

export interface GitRunnerOptions {
  /** Environment applied to every command (askpass/editor bridges, etc.). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly listener?: GitCommandListener;
}

let nextCommandId = 1;

/** How long programs a cancelled command ran get to end by themselves before they are killed. */
const STOP_GRACE_MS = 3000;

/**
 * On Windows, the environment variable that marks the programs a run started (with a value of
 * its own). Git for Windows' shell starts a program through a process that ends at once, so the
 * program is out of git's process tree; the mark finds it all the same.
 */
export const RUN_MARK = 'LANEFOLD_RUN';

/**
 * A bash script (for the shell Git for Windows runs commands in) that lists, by the numbers
 * Windows knows them by, the shell's processes whose environment holds `$LANEFOLD_FIND`, and
 * those they started (a program can drop the mark).
 */
const FIND_MARKED = `
declare -A parent marked
for dir in /proc/[0-9]*; do
  pid=\${dir#/proc/}
  read -r ppid < "$dir/ppid" || continue
  parent[$pid]=$ppid
  while IFS= read -r -d '' entry; do
    if [ "$entry" = "$LANEFOLD_FIND" ]; then marked[$pid]=1; break; fi
  done < "$dir/environ"
done
more=1
while [ -n "$more" ]; do
  more=
  for pid in "\${!parent[@]}"; do
    if [ -z "\${marked[$pid]}" ] && [ -n "\${marked[\${parent[$pid]:-0}]}" ]; then marked[$pid]=1; more=1; fi
  done
done
for pid in "\${!marked[@]}"; do
  read -r winpid < "/proc/$pid/winpid" && echo "$winpid"
done
`;

/** The bash of the shell git runs commands in (Git for Windows, MSYS2), from git's own path. */
function shellOf(git: string): string | undefined {
  for (let dir = dirname(git), up = 0; up < 4; dir = dirname(dir), up++) {
    const bash = join(dir, 'usr', 'bin', 'bash.exe');
    if (existsSync(bash)) return bash;
  }
  return undefined;
}

/** The Windows numbers of the shell's processes marked `mark` (see {@link RUN_MARK}), and of their children. */
function findMarked(git: string, mark: string): Promise<string[]> {
  const bash = shellOf(git);
  if (!bash) return Promise.resolve([]);
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, LANEFOLD_FIND: `${RUN_MARK}=${mark}` };
    delete env.BASH_ENV;
    // The script comes on its input: Windows' quoting of a command line has no say in it.
    const finder = spawn(bash, [], {
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 10_000,
    });
    let out = '';
    finder.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
    finder.on('error', () => resolve([]));
    finder.on('close', () => resolve(out.split(/\s+/).filter((pid) => /^\d+$/.test(pid))));
    finder.stdin.on('error', () => undefined);
    finder.stdin.end(FIND_MARKED);
  });
}

/** Ends a Windows process and the processes it started (its tree), by force. */
function endTree(pid: string) {
  // By its full path: a bare name would be looked up in the repository's folder first.
  const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  return spawn(taskkill, ['/pid', pid, '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}

/**
 * Stops git and the programs it started (`force`: without leaving them a say). POSIX signals the
 * process group git leads. Windows has none to signal, and ends process trees, by force: git's,
 * and those of the programs that carry the run's mark (`windows`), wherever they are.
 */
function stopWithChildren(
  child: ChildProcessWithoutNullStreams,
  force: boolean,
  windows: { git: string; mark: string } | undefined,
): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (!windows) {
    try {
      process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
    } catch {
      // Gone already.
    }
    return;
  }
  endTree(String(pid)).on('error', () => child.kill());
  void findMarked(windows.git, windows.mark).then((pids) => {
    for (const marked of pids) endTree(marked).on('error', () => undefined);
  });
}

/** Spawns git (never through a shell) and reports every command to the listener. */
export class GitRunner {
  readonly features: GitFeatures;

  constructor(
    readonly binary: GitBinary,
    private readonly options: GitRunnerOptions = {},
  ) {
    this.features = featuresFor(binary.version);
  }

  /** Runs git and returns stdout decoded as UTF-8. Throws {@link GitError} on failure. */
  async run(opts: GitRunOptions): Promise<GitResult> {
    const chunks: Buffer[] = [];
    const result = await this.exec(opts, (chunk) => chunks.push(chunk));
    return { ...result, stdout: Buffer.concat(chunks).toString('utf8') };
  }

  /** Runs git and returns raw stdout bytes (file contents at a revision, patches, ...). */
  async runBuffer(opts: GitRunOptions): Promise<GitResult<Buffer>> {
    const chunks: Buffer[] = [];
    const result = await this.exec(opts, (chunk) => chunks.push(chunk));
    return { ...result, stdout: Buffer.concat(chunks) };
  }

  /** Runs git, handing each stdout chunk to `onStdout` as it arrives (nothing is buffered). */
  stream(opts: GitRunOptions, onStdout: (chunk: Buffer) => void): Promise<GitResult<undefined>> {
    return this.exec(opts, onStdout).then((result) => ({ ...result, stdout: undefined }));
  }

  buildEnv(opts: Pick<GitRunOptions, 'env' | 'readOnly'>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of SCRUBBED_ENV) delete env[name];
    Object.assign(env, {
      // Never block on a terminal prompt: credentials go through the askpass bridge.
      GIT_TERMINAL_PROMPT: '0',
      // Accept default messages unless an operation installs its own editor (rebase plans).
      GIT_EDITOR: 'true',
      GIT_SEQUENCE_EDITOR: 'true',
      GIT_MERGE_AUTOEDIT: 'no',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      // English messages so errors can be classified, without touching the encoding locale.
      LANGUAGE: 'en_US:en',
    });
    if (opts.readOnly) env.GIT_OPTIONAL_LOCKS = '0';
    for (const source of [this.options.env, opts.env]) {
      if (!source) continue;
      for (const [key, value] of Object.entries(source)) {
        if (value === undefined) delete env[key];
        else env[key] = value;
      }
    }
    return env;
  }

  /**
   * Starts a long-lived git process with an open stdin (e.g. `cat-file --batch`). The caller owns
   * the process; its whole lifetime is reported to the console as one command.
   */
  spawnProcess(
    opts: Omit<GitRunOptions, 'stdin' | 'signal' | 'okExitCodes'>,
  ): ChildProcessWithoutNullStreams {
    const listener = this.options.listener;
    const start: GitCommandStart = {
      id: nextCommandId++,
      cwd: opts.cwd,
      args: opts.args.map(redactCredentials),
      label: opts.label,
      readOnly: opts.readOnly ?? false,
      background: true,
      startedAt: Date.now(),
    };
    const t0 = performance.now();
    listener?.onCommandStart?.(start);
    const child = spawn(this.binary.path, [...BASE_CONFIG_ARGS, ...opts.args], {
      cwd: opts.cwd,
      env: this.buildEnv(opts),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURED_STDERR) stderr += chunk.toString('utf8');
    });
    let reported = false;
    const report = (exitCode: number | null) => {
      if (reported) return;
      reported = true;
      listener?.onCommandEnd?.({
        ...start,
        durationMs: performance.now() - t0,
        exitCode: exitCode ?? 0,
        stderr: redactCredentials(stderr),
        stdoutTail: '',
        cancelled: false,
        failed: (exitCode ?? 0) !== 0,
      });
    };
    child.on('close', (code) => report(code));
    child.on('error', () => report(null));
    return child;
  }

  private exec(
    opts: GitRunOptions,
    onStdout: (chunk: Buffer) => void,
  ): Promise<{ stderr: string; exitCode: number; durationMs: number }> {
    const listener = this.options.listener;
    const start: GitCommandStart = {
      id: nextCommandId++,
      cwd: opts.cwd,
      args: opts.args.map(redactCredentials),
      label: opts.label,
      readOnly: opts.readOnly ?? false,
      background: opts.background ?? false,
      startedAt: Date.now(),
      ...(opts.typed ? { typed: true } : {}),
    };
    listener?.onCommandStart?.(start);
    const t0 = performance.now();

    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        // Cancelled before it started: the listener was told it started, so it is told it ended.
        listener?.onCommandEnd?.({
          ...start,
          durationMs: 0,
          exitCode: null,
          stderr: '',
          stdoutTail: '',
          cancelled: true,
          failed: false,
        });
        reject(new GitError(start.args, null, 'Cancelled', '', { kind: 'cancelled', files: [] }));
        return;
      }

      // A process group of its own (where there are such) can be stopped as a whole. Windows has
      // none: what git starts there carries a mark of the run instead.
      const grouped = !!opts.withChildren && process.platform !== 'win32';
      const windows =
        opts.withChildren && !grouped ? { git: this.binary.path, mark: randomUUID() } : undefined;
      const env = this.buildEnv(opts);
      if (windows) env[RUN_MARK] = windows.mark;
      const progress = opts.onProgress && new ProgressReader(opts.onProgress);
      const args = progress ? [opts.args[0]!, '--progress', ...opts.args.slice(1)] : opts.args;
      const child = spawn(this.binary.path, [...BASE_CONFIG_ARGS, ...args], {
        cwd: opts.cwd,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: grouped,
      });

      let stderr = '';
      let stdoutTail = '';
      const keepTail = !opts.readOnly;
      // A typed command's output is what the person asked for: kept from the start, whole
      // characters only (a chunk can end in the middle of one).
      const typed = opts.typed ? { stdout: '', cut: false, decoder: new StringDecoder('utf8') } : undefined;
      const maxStderr = typed ? MAX_TYPED_OUTPUT : MAX_CAPTURED_STDERR;
      let cancelled = false;
      let settled = false;
      let unstoppable: ReturnType<typeof setTimeout> | undefined;
      /** Its programs were killed (or were to be): nothing is waited for after that. */
      let forced = false;
      /** git's exit code, once git has exited (`null`: ended by a signal). */
      let exited: { code: number | null } | undefined;

      const onAbort = () => {
        cancelled = true;
        if (!opts.withChildren) {
          child.kill();
          return;
        }
        stopWithChildren(child, false, windows);
        // A program that ignores the request keeps the output open, and git's exit unseen.
        unstoppable = setTimeout(() => {
          forced = true;
          stopWithChildren(child, true, windows);
          if (exited) leave(exited.code);
        }, STOP_GRACE_MS);
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk: Buffer) => {
        if (keepTail) {
          stdoutTail += chunk.toString('utf8');
          if (stdoutTail.length > MAX_STDOUT_TAIL) stdoutTail = stdoutTail.slice(-MAX_STDOUT_TAIL);
        }
        if (typed && !typed.cut) {
          typed.stdout += typed.decoder.write(chunk);
          if (typed.stdout.length > MAX_TYPED_OUTPUT) {
            typed.stdout = typed.stdout.slice(0, MAX_TYPED_OUTPUT);
            typed.cut = true;
          }
        }
        onStdout(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        const said = progress ? progress.write(chunk) : chunk.toString('utf8');
        if (stderr.length < maxStderr) stderr += said;
      });
      // A process that exits before reading stdin raises EPIPE; the exit code tells the real story.
      child.stdin.on('error', () => undefined);

      const finish = (exitCode: number | null, spawnError?: Error) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener('abort', onAbort);
        clearTimeout(unstoppable);
        const durationMs = performance.now() - t0;
        if (progress) stderr += progress.end();
        stderr = redactCredentials(stderr);
        stdoutTail = redactCredentials(stdoutTail);
        const failed = !cancelled && (exitCode === null || !(opts.okExitCodes ?? [0]).includes(exitCode));
        listener?.onCommandEnd?.({
          ...start,
          durationMs,
          exitCode,
          stderr,
          stdoutTail,
          cancelled,
          failed,
          ...(typed ? { stdout: redactCredentials(typed.stdout), stdoutCut: typed.cut } : {}),
        });
        if (spawnError) {
          reject(new GitError(start.args, null, spawnError.message, '', { kind: 'spawnFailed', files: [] }));
        } else if (cancelled) {
          reject(new GitError(start.args, exitCode, 'Cancelled', '', { kind: 'cancelled', files: [] }));
        } else if (exitCode === null || !(opts.okExitCodes ?? [0]).includes(exitCode)) {
          reject(new GitError(start.args, exitCode, stderr, stdoutTail));
        } else {
          resolve({ stderr, exitCode, durationMs });
        }
      };

      /** Over without waiting for git's output to close, which a program git started may hold open. */
      const leave = (code: number | null) => {
        finish(code);
        child.stdout.destroy();
        child.stderr.destroy();
      };

      child.on('error', (error) => finish(null, error));
      child.on('close', (code) => finish(code));
      // Stopped: it is over once git is gone. A process git started may outlive it and keep its
      // output open (a remote helper waiting for the network, an alias running a program):
      // nothing it prints is used, and nobody waits for it. Where the programs git started are
      // stopped with it, it is over once they are gone too (the output closes then), or once
      // they are killed: one that survives even that (out of reach) is not waited for.
      child.on('exit', (code) => {
        exited = { code };
        if (cancelled && (!opts.withChildren || forced)) leave(code);
      });

      if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
      else child.stdin.end();
    });
  }
}
