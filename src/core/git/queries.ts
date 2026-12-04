/** Small read-only questions to git that many parts of Lanefold ask. */

import type { Repository } from '../repo/repository';
import { revisions } from './args';

/** The commit a revision names, or undefined when it names none. */
export async function resolveCommit(repo: Repository, rev: string): Promise<string | undefined> {
  const result = await repo.git(['rev-parse', '-q', '--verify', ...revisions(`${rev}^{commit}`)], {
    readOnly: true,
    background: true,
    label: 'Resolve a commit',
    okExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0 ? result.stdout.trim() : undefined;
}

/** Whether `ancestor` is in the history of `descendant` (false when either is not a commit). */
export async function isAncestor(repo: Repository, ancestor: string, descendant: string): Promise<boolean> {
  const result = await repo.git(['merge-base', '--is-ancestor', ...revisions(ancestor, descendant)], {
    readOnly: true,
    background: true,
    label: 'Check ancestry',
    okExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0;
}

/** How many commits `git rev-list` lists for these arguments. */
export async function count(repo: Repository, args: string[]): Promise<number> {
  const { stdout } = await repo.git(['rev-list', '--count', ...args], {
    readOnly: true,
    background: true,
    label: 'Count commits',
  });
  return Number(stdout.trim()) || 0;
}

/** The names of the remotes. */
export async function remoteNames(repo: Repository): Promise<string[]> {
  const { stdout } = await repo.git(['remote'], { readOnly: true, background: true, label: 'Remotes' });
  return stdout.split('\n').filter(Boolean);
}

/**
 * Environment under which neither git, nor ssh, nor a credential helper asks for anything: a
 * command that needs a password, a passphrase or a host key confirmed fails instead. Pair it with
 * `-c core.askPass=` (see {@link NO_PROMPT_CONFIG}), for where an environment variable cannot be
 * empty.
 */
export const NO_PROMPT_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: '0',
  // Set, but to nothing: git then runs no askpass program (Lanefold's included).
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  // OpenSSH 8.4 and later: never an askpass program, not its default one either.
  SSH_ASKPASS_REQUIRE: 'never',
  // Git Credential Manager: no window of its own.
  GCM_INTERACTIVE: 'never',
};

/** Git's own setting for an askpass program, set to nothing (with {@link NO_PROMPT_ENV}). */
export const NO_PROMPT_CONFIG: readonly string[] = ['-c', 'core.askPass='];
