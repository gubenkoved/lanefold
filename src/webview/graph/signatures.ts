/**
 * What commits' and tags' signatures are worth, as far as they were checked: one memory for the
 * graph's Signature column and the details that word a signature. A check runs GnuPG or
 * ssh-keygen, so the column asks for the signed commits on screen only, a few at a time.
 */

import type { SignatureStatus } from '../../shared/signature';
import { CommitLoader } from './commitLoader';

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

/** Has the signatures checked of the commits a graph shows; see the file's comment. */
export class SignatureLoader extends CommitLoader {
  constructor(
    known: (sha: string) => boolean,
    /** Checks commits and remembers what comes of it. */
    check: (shas: readonly string[], signal: AbortSignal) => Promise<void>,
  ) {
    super(known, check, { batch: SIGNATURE_BATCH, settleMs: SIGNATURE_SETTLE_MS });
  }
}
