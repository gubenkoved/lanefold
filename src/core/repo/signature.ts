/** Checking the signature of one commit or tag, when it is looked at. */

import type { SignatureStatus } from '../../shared/signature';
import { GitError } from '../git/errors';
import { parseSignatureCheck } from '../parsers/signature';
import { plural } from '../util/wording';
import type { Repository } from './repository';

/** A check that takes longer is stopped: a key server that does not answer must not hold a pane. */
export const VERIFY_TIMEOUT_MS = 10_000;

/**
 * Checks the signature of a commit or of an annotated tag (`object`: its full ID) with
 * `git verify-commit` or `git verify-tag`, which run GnuPG or `ssh-keygen` as git is set to.
 * Whatever comes of it is a status, never an error: a key that is not known, a program that is
 * missing and a check that takes too long all read as “cannot be checked”, with the reason.
 * Aborting `signal` stops the check (that is the caller's doing, and throws).
 */
export async function verifySignature(
  repo: Repository,
  kind: 'commit' | 'tag',
  object: string,
  signal?: AbortSignal,
  timeoutMs = VERIFY_TIMEOUT_MS,
): Promise<SignatureStatus> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    // --raw: the checker's own status lines (GnuPG's are made for programs to read).
    const result = await repo.git([kind === 'tag' ? 'verify-tag' : 'verify-commit', '--raw', object], {
      readOnly: true,
      background: true,
      label: 'Check a signature',
      // 1: the signature is not good, or could not be checked; 128: git could not start checking.
      okExitCodes: [0, 1, 128],
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return parseSignatureCheck(result.stderr);
  } catch (error) {
    if (error instanceof GitError && error.kind === 'cancelled' && timeout.aborted && !signal?.aborted)
      return {
        verdict: 'unknown',
        reason: `the check took more than ${plural(Math.round(timeoutMs / 1000), 'second')} and was stopped`,
      };
    throw error;
  }
}
