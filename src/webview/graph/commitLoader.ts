/**
 * Reads something of commits for a graph's rows, for those on screen only and a few at a time:
 * what a program has to be run for, such as checking signatures.
 */

interface Request {
  readonly shas: readonly string[];
  readonly controller: AbortController;
}

export interface LoaderLimits {
  /** Commits per request. */
  readonly batch: number;
  /** The graph must show the same rows for this long before anything is read (scrolling reads nothing). */
  readonly settleMs: number;
}

/** Has something read of the commits a graph shows; see the file's comment. */
export class CommitLoader {
  private wanted: readonly string[] = [];
  private request: Request | undefined;
  /** Commits a read brought nothing for: not asked for again until the graph shows other rows. */
  private readonly failed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    private readonly known: (sha: string) => boolean,
    /** Reads it for some commits and remembers what comes of it. */
    private readonly read: (shas: readonly string[], signal: AbortSignal) => Promise<void>,
    private readonly limits: LoaderLimits,
  ) {}

  /** The commits it is wanted of now, first the nearest (none: nothing shows it). */
  want(shas: readonly string[]): void {
    if (this.disposed) return;
    this.wanted = shas;
    this.failed.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (shas.length === 0) this.pump();
    else
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.pump();
      }, this.limits.settleMs);
  }

  /** Stops a read whose result would no longer hold. */
  stop(): void {
    this.request?.controller.abort();
  }

  private pump(): void {
    if (this.disposed) return;
    if (this.request) {
      // What no longer serves a commit on screen stops; its end starts the next one.
      if (!this.request.shas.some((sha) => this.wanted.includes(sha))) this.stop();
      return;
    }
    const shas = this.wanted
      .filter((sha) => !this.known(sha) && !this.failed.has(sha))
      .slice(0, this.limits.batch);
    if (shas.length === 0) return;
    const request: Request = { shas, controller: new AbortController() };
    this.request = request;
    const { signal } = request.controller;
    const done = () => {
      this.request = undefined;
      // Stopped: its commits are asked for again when they are wanted.
      if (!signal.aborted) for (const sha of shas) if (!this.known(sha)) this.failed.add(sha);
      // Rows that are settling start the next read themselves.
      if (!this.timer) this.pump();
    };
    this.read(shas, signal).then(done, done);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.stop();
  }
}
