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

/** A GnuPG key ring made for a test, with one key of its own to sign with. */
export interface GpgSigning {
  /** The key ring's folder: what `GNUPGHOME` names. */
  readonly home: string;
  /** The fingerprint of its key: what `user.signingKey` names. */
  readonly fingerprint: string;
  /** The key's ID, as git names it (`%GK`): the end of its fingerprint. */
  readonly keyId: string;
  /** Its user ID ("Name <email>"). */
  readonly userId: string;
  /** Another key ring: empty, or with this key imported (`withKey`), which nothing there trusts. */
  ring(withKey?: boolean): string;
  /** A key ring with this key imported, and then revoked. */
  revokedRing(): string;
  dispose(): void;
}

/**
 * A new GnuPG key ring with a key that signs (`expires`: for how long, as gpg takes it:
 * "seconds=8"; never, by default), or undefined where there is no `gpg` that can make one.
 * No password and no key server are involved.
 */
export function gpgSigning(
  options: { name?: string; email?: string; expires?: string } = {},
): GpgSigning | undefined {
  const base = mkdtempSync(join(tmpdir(), 'lanefold-gpg-'));
  const homes: string[] = [];
  const newHome = (): string => {
    const home = mkdtempSync(join(base, 'ring-'));
    homes.push(home);
    return home;
  };
  const gpg = (home: string, args: string[], input?: string | Buffer): Buffer =>
    execFileSync('gpg', ['--homedir', home, '--batch', '--quiet', '--no-tty', ...args], {
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  const dispose = () => {
    // Each key ring started an agent of its own.
    for (const home of homes) {
      try {
        execFileSync('gpgconf', ['--homedir', home, '--kill', 'all'], { stdio: 'ignore' });
      } catch {
        // No gpgconf, or no agent running: nothing to stop.
      }
    }
    rmSync(base, { recursive: true, force: true });
  };
  const userId = `${options.name ?? 'Gina Signer'} <${options.email ?? 'gina@example.com'}>`;
  try {
    const home = newHome();
    gpg(home, [
      '--passphrase',
      '',
      '--quick-generate-key',
      userId,
      'ed25519',
      'sign',
      options.expires ?? 'never',
    ]);
    const listed = gpg(home, ['--list-keys', '--with-colons']).toString('utf8');
    const fingerprint = /^fpr:(?:[^:]*:){8}([0-9A-F]+):/m.exec(listed)?.[1];
    if (!fingerprint) throw new Error('no key');
    const publicKey = gpg(home, ['--export', fingerprint]);
    const importing = (): string => {
      const other = newHome();
      gpg(other, ['--import'], publicKey);
      return other;
    };
    return {
      home,
      fingerprint,
      keyId: fingerprint.slice(-16),
      userId,
      ring: (withKey = false) => (withKey ? importing() : newHome()),
      revokedRing() {
        const other = importing();
        // GnuPG keeps a revocation certificate for each key it makes, a colon before its first
        // line so that it is not imported by accident.
        const certificate = readFileSync(join(home, 'openpgp-revocs.d', `${fingerprint}.rev`), 'utf8');
        gpg(other, ['--import'], certificate.replace(/^:(-----BEGIN)/m, '$1'));
        return other;
      },
      dispose,
    };
  } catch {
    dispose();
    return undefined;
  }
}
