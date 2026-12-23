/**
 * What commits' and tags' signatures are worth, as far as they were checked: one memory for the
 * graph's Signature column and the details that word a signature. A check runs GnuPG or
 * ssh-keygen, so the column asks for the signed commits on screen only, a few at a time.
 */

import type { SignatureStatus } from '../../shared/signature';

const CACHE_LIMIT = 20_000;
const checked = new Map<string, SignatureStatus>();
const listeners = new Set<() => void>();
let forgotten = 0;

const keyOf = (repoId: string, object: string) => `${repoId}\0${object}`;

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/** What the last check of a commit or tag said (`object`: its full ID); undefined: not checked yet. */
export function signatureOf(repoId: string, object: string): SignatureStatus | undefined {
  return checked.get(keyOf(repoId, object));
}

export function rememberSignatures(
  repoId: string,
  found: readonly { readonly object: string; readonly status: SignatureStatus }[],
): void {
  if (found.length === 0) return;
  for (const { object, status } of found) {
    const key = keyOf(repoId, object);
    // Checked again, it is the newest remembered.
    checked.delete(key);
    checked.set(key, status);
  }
  while (checked.size > CACHE_LIMIT) checked.delete(checked.keys().next().value as string);
  changed();
}

/**
 * Forgets what was checked, in one repository or in all: keys and trust are set up outside the
 * commits, so the verdicts may no longer hold.
 */
export function forgetSignatures(repoId?: string): void {
  if (repoId === undefined) checked.clear();
  else for (const key of [...checked.keys()]) if (key.startsWith(`${repoId}\0`)) checked.delete(key);
  forgotten++;
  changed();
}

/** Grows each time verdicts are forgotten: a check started before says nothing of what holds now. */
export function signatureEpoch(): number {
  return forgotten;
}

/** Calls `listener` when a verdict arrives or verdicts are forgotten; returns how to stop. */
export function onSignatures(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Commits checked per request: few, so that verdicts come in as they are found. */
export const SIGNATURE_BATCH = 12;
/** The graph must show the same rows for this long before anything is checked (scrolling checks nothing). */
export const SIGNATURE_SETTLE_MS = 150;

interface Request {
  readonly shas: readonly string[];
  readonly controller: AbortController;
}

/** Has the signatures checked of the commits a graph shows; see the file's comment. */
export class SignatureLoader {
  private wanted: readonly string[] = [];
  private request: Request | undefined;
  /** Commits a check failed for: not asked for again until the graph shows other rows. */
  private readonly failed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    private readonly known: (sha: string) => boolean,
    /** Checks commits and remembers what comes of it. */
    private readonly check: (shas: readonly string[], signal: AbortSignal) => Promise<void>,
  ) {}

  /** The signed commits on screen now, first the nearest (none: the column does not show). */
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
      }, SIGNATURE_SETTLE_MS);
  }

  /** Stops a check whose result would no longer hold. */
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
      .slice(0, SIGNATURE_BATCH);
    if (shas.length === 0) return;
    const request: Request = { shas, controller: new AbortController() };
    this.request = request;
    const { signal } = request.controller;
    const done = () => {
      this.request = undefined;
      // Stopped: its commits are asked for again when they are wanted.
      if (!signal.aborted) for (const sha of shas) if (!this.known(sha)) this.failed.add(sha);
      // Rows that are settling start the next check themselves.
      if (!this.timer) this.pump();
    };
    this.check(shas, signal).then(done, done);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.stop();
  }
}
