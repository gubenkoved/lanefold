import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { copyDemo, git, gitRaw } from './support';

/** A copy of the demo repository with signed commits (see {@link signedDemo}). */
export interface SignedDemo {
  readonly repo: string;
  /**
   * Writes an allowed signers file naming `principal` for the key the commits are signed with
   * (`otherKey`: for another key instead), and sets the repository to check signatures with it.
   */
  allowSigner(principal: string, options?: { otherKey?: boolean }): void;
}

/** Makes an SSH key without a password; false where `ssh-keygen` cannot. */
function makeKey(file: string): boolean {
  try {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'e2e', '-f', file], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * A clean copy of the demo repository, set up to sign with an SSH key made for it, with two more
 * commits: “Sign the release notes” on main, signed, and “Rewrite the notes after signing” on the
 * branch `tampered`, a copy of it with another message, which the signature no longer matches.
 * Undefined where that cannot be made: no `ssh-keygen`, or a git that does not sign with SSH
 * keys (before 2.34).
 */
export function signedDemo(): SignedDemo | undefined {
  const [major = 0, minor = 0] = (
    /(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) ?? []
  )
    .slice(1)
    .map(Number);
  if (major < 2 || (major === 2 && minor < 34)) return undefined;
  const repo = copyDemo({ stash: true });
  const dir = dirname(repo);
  const key = join(dir, 'signing-key');
  if (!makeKey(key)) return undefined;
  git(repo, 'config', 'gpg.format', 'ssh');
  git(repo, 'config', 'user.signingKey', `${key}.pub`);
  git(repo, 'commit', '-q', '-S', '--allow-empty', '-m', 'Sign the release notes');
  const changed = gitRaw(repo, 'cat-file', 'commit', 'HEAD').replace(
    /\nSign the release notes\n$/,
    '\nRewrite the notes after signing\n',
  );
  const tampered = execFileSync('git', ['-C', repo, 'hash-object', '-t', 'commit', '-w', '--stdin'], {
    input: changed,
    encoding: 'utf8',
  }).trim();
  git(repo, 'branch', 'tampered', tampered);
  return {
    repo,
    allowSigner(principal, options = {}) {
      let publicKey = `${key}.pub`;
      if (options.otherKey) {
        makeKey(join(dir, 'other-key'));
        publicKey = join(dir, 'other-key.pub');
      }
      const file = join(dir, 'allowed_signers');
      writeFileSync(file, `${principal} ${readFileSync(publicKey, 'utf8')}`);
      git(repo, 'config', 'gpg.ssh.allowedSignersFile', file);
    },
  };
}
