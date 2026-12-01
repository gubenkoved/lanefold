import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { versionAtLeast } from '../../src/core/git/binary';
import { testGitBinary, type TestRepo } from './repoBuilder';

/** An SSH key made for a test, to sign commits and tags with (git 2.34 and later). */
export interface SshSigning {
  /** The folder the key is in (and where a test may put more). */
  readonly dir: string;
  /** The public key's file: what `user.signingKey` names. */
  readonly publicKey: string;
  /** Sets `repo` up to sign with the key (`git commit -S`, `git tag -s`). */
  use(repo: TestRepo): Promise<void>;
  /** Writes an allowed signers file naming `principal` for the key, and sets `repo` to use it. */
  allow(repo: TestRepo, principal: string): Promise<string>;
  dispose(): void;
}

/**
 * A new SSH key for signing, or undefined where that cannot be tested: git older than 2.34, or
 * no `ssh-keygen` that can make a key. No key ring, agent or password is involved.
 */
export async function sshSigning(): Promise<SshSigning | undefined> {
  const { version } = await testGitBinary();
  if (!versionAtLeast(version, 2, 34)) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'lanefold-signing-'));
  const key = join(dir, 'key');
  try {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test key', '-f', key], {
      stdio: 'ignore',
    });
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return undefined;
  }
  const publicKey = `${key}.pub`;
  return {
    dir,
    publicKey,
    async use(repo) {
      await repo.git('config', 'gpg.format', 'ssh');
      await repo.git('config', 'user.signingKey', publicKey);
    },
    async allow(repo, principal) {
      const file = join(dir, 'allowed_signers');
      writeFileSync(file, `${principal} ${readFileSync(publicKey, 'utf8')}`);
      await repo.git('config', 'gpg.ssh.allowedSignersFile', file);
      return file;
    },
    dispose() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
