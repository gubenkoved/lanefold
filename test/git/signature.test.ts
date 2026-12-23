import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GitRunner } from '../../src/core/git/runner';
import { Repository } from '../../src/core/repo/repository';
import { verifyCommitSignatures, verifySignature } from '../../src/core/repo/signature';
import { readTagDetails } from '../../src/core/repo/tags';
import { testGitBinary, TestRepo } from '../fixtures/repoBuilder';
import { gpgSigning, sshSigning, type GpgSigning, type SshSigning } from '../fixtures/signing';

/** A copy of a commit with another message, its signature kept: one that no longer matches. */
async function tampered(test: TestRepo, commit: string, env: Record<string, string> = {}): Promise<string> {
  const raw = await test.gitRaw('cat-file', 'commit', commit);
  const result = await test.runner.run({
    cwd: test.path,
    args: ['hash-object', '-t', 'commit', '-w', '--stdin'],
    stdin: raw.replace(/\nsigned\n$/, '\nsigned, then changed\n'),
    env,
  });
  return result.stdout.trim();
}

/** What git itself makes of a commit's signature (`%G?`). */
async function gitVerdict(repo: Repository, commit: string): Promise<string> {
  const result = await repo.git(['log', '-1', '--format=%G?', commit], { okExitCodes: [0, 128] });
  return result.stdout.trim();
}

describe('checking a signature made with an SSH key (real git)', () => {
  let signing: SshSigning | undefined;
  let test: TestRepo;
  let repo: Repository;
  let signed: string;

  beforeAll(async () => {
    signing = await sshSigning();
  });
  afterAll(() => signing?.dispose());

  beforeEach(async (context) => {
    if (!signing) return context.skip();
    test = await TestRepo.create();
    await signing.use(test);
    await test.commit('one');
    await test.git('commit', '-q', '-S', '--allow-empty', '-m', 'signed');
    signed = await test.rev('HEAD');
    repo = (await Repository.open(test.runner, test.path))!;
  });
  afterEach(() => test?.dispose());

  it('cannot check without an allowed signers file, and says so', async () => {
    expect(await verifySignature(repo, 'commit', signed)).toEqual({
      verdict: 'unknown',
      format: 'ssh',
      reason: 'no allowed signers file is set up for SSH signatures (gpg.ssh.allowedSignersFile)',
    });
    // git calls it no signature at all.
    expect(await gitVerdict(repo, signed)).toBe('N');
  });

  it('finds a good signature, and whose the allowed signers file says it is', async () => {
    await signing!.allow(test, 'alice@example.com');
    expect(await verifySignature(repo, 'commit', signed)).toEqual({
      verdict: 'good',
      format: 'ssh',
      signer: 'alice@example.com',
      key: expect.stringMatching(/^SHA256:/) as string,
    });
    expect(await gitVerdict(repo, signed)).toBe('G');
  });

  it('calls a signature by a key the file does not name untrusted', async () => {
    const other = await sshSigning();
    try {
      await other!.allow(test, 'mallory@example.com');
      expect(await verifySignature(repo, 'commit', signed)).toEqual({
        verdict: 'untrusted',
        format: 'ssh',
        key: expect.stringMatching(/^SHA256:/) as string,
      });
      expect(await gitVerdict(repo, signed)).toBe('U');
    } finally {
      other?.dispose();
    }
  });

  it('finds a signature that does not match its commit bad', async () => {
    await signing!.allow(test, 'alice@example.com');
    const changed = await tampered(test, signed);
    expect(await verifySignature(repo, 'commit', changed)).toEqual({ verdict: 'bad', format: 'ssh' });
    expect(await gitVerdict(repo, changed)).toBe('B');
  });

  it('checks several commits, each as it does one', async () => {
    await signing!.allow(test, 'alice@example.com');
    const changed = await tampered(test, signed);
    const unsigned = await test.rev('HEAD~1');
    const missing = '1'.repeat(40);
    const found = await verifyCommitSignatures(repo, [signed, changed, unsigned, missing, signed]);
    expect(Object.fromEntries(found.map(({ sha, status }) => [sha, status.verdict]))).toEqual({
      [signed]: 'good',
      [changed]: 'bad',
      [unsigned]: 'unknown',
      [missing]: 'unknown',
    });
    expect(found).toHaveLength(4);
    await expect(verifyCommitSignatures(repo, [signed], AbortSignal.abort())).rejects.toThrow();
  });

  it('cannot check when the program that checks is missing', async () => {
    await signing!.allow(test, 'alice@example.com');
    const missing = join(signing!.dir, 'no-such-ssh-keygen');
    await test.git('config', 'gpg.ssh.program', missing);
    expect(await verifySignature(repo, 'commit', signed)).toEqual({
      verdict: 'unknown',
      reason: `git could not run ${missing}`,
    });
  });

  it('checks a signed tag the same way', async () => {
    await signing!.allow(test, 'alice@example.com');
    await test.git('tag', '-s', '-m', 'Signed release', 'v1');
    const tag = await readTagDetails(repo, 'v1');
    expect(tag).toMatchObject({ signed: true });
    expect(await verifySignature(repo, 'tag', tag!.object!)).toMatchObject({
      verdict: 'good',
      signer: 'alice@example.com',
    });
    // A commit is no tag: git says so, and that is the reason given.
    expect(await verifySignature(repo, 'tag', signed)).toEqual({
      verdict: 'unknown',
      reason: expect.stringContaining('cannot verify a non-tag object of type commit') as string,
    });
  });

  it('says of a commit that is not signed that there is nothing to check', async () => {
    const plain = await test.rev('HEAD~1');
    expect(await verifySignature(repo, 'commit', plain)).toEqual({
      verdict: 'unknown',
      reason: 'git did not say why',
    });
    await test.tag('plain', { message: 'Not signed' });
    const tag = await readTagDetails(repo, 'plain');
    expect(await verifySignature(repo, 'tag', tag!.object!)).toEqual({
      verdict: 'unknown',
      reason: 'git found no signature on it',
    });
  });

  it('gives up on a check that takes too long, and stops one that is cancelled', async (context) => {
    // A checker that hangs is a shell script here: not on Windows.
    if (process.platform === 'win32') return context.skip();
    await signing!.allow(test, 'alice@example.com');
    const slow = join(signing!.dir, 'slow-keygen');
    await writeFile(slow, '#!/bin/sh\nsleep 20\n');
    await chmod(slow, 0o755);
    await test.git('config', 'gpg.ssh.program', slow);

    const started = Date.now();
    expect(await verifySignature(repo, 'commit', signed, undefined, 1000)).toEqual({
      verdict: 'unknown',
      reason: 'the check took more than 1 second and was stopped',
    });
    expect(Date.now() - started).toBeLessThan(10_000);

    const controller = new AbortController();
    const check = verifySignature(repo, 'commit', signed, controller.signal);
    setTimeout(() => controller.abort(), 200);
    await expect(check).rejects.toMatchObject({ kind: 'cancelled' });
  });
});

describe('checking a signature made with GnuPG (real git)', () => {
  let gpg: GpgSigning | undefined;
  let test: TestRepo;
  let signed: string;

  /** The repository, with git (and so gpg) using the key ring in `home`. */
  async function withRing(home: string): Promise<Repository> {
    const runner = new GitRunner(await testGitBinary(), { env: { ...test.env, GNUPGHOME: home } });
    return (await Repository.open(runner, test.path))!;
  }

  beforeAll(() => {
    gpg = gpgSigning();
  });
  afterAll(() => gpg?.dispose());

  beforeEach(async (context) => {
    if (!gpg) return context.skip();
    test = await TestRepo.create({ runnerOptions: { env: { GNUPGHOME: gpg.home } } });
    await test.git('config', 'user.signingKey', gpg.fingerprint);
    await test.commit('one');
    await test.git('commit', '-q', '-S', '--allow-empty', '-m', 'signed');
    signed = await test.rev('HEAD');
  });
  afterEach(() => test?.dispose());

  it('finds a good signature by a trusted key, and whose it is', async () => {
    const repo = await withRing(gpg!.home);
    expect(await verifySignature(repo, 'commit', signed)).toEqual({
      verdict: 'good',
      format: 'gpg',
      signer: gpg!.userId,
      key: gpg!.keyId,
      fingerprint: gpg!.fingerprint,
    });
    expect(await gitVerdict(repo, signed)).toBe('G');
  });

  it('calls a good signature by a key nothing here vouches for untrusted', async () => {
    const repo = await withRing(gpg!.ring(true));
    expect(await verifySignature(repo, 'commit', signed)).toMatchObject({
      verdict: 'untrusted',
      signer: gpg!.userId,
      key: gpg!.keyId,
    });
    expect(await gitVerdict(repo, signed)).toBe('U');
  });

  it('cannot check a signature whose key is not in the key ring', async () => {
    const repo = await withRing(gpg!.ring());
    expect(await verifySignature(repo, 'commit', signed)).toEqual({
      verdict: 'unknown',
      format: 'gpg',
      key: gpg!.keyId,
      reason: `the key ${gpg!.keyId} is not known here`,
    });
    expect(await gitVerdict(repo, signed)).toBe('E');
  });

  it('finds a signature that does not match its commit bad', async () => {
    const repo = await withRing(gpg!.home);
    const changed = await tampered(test, signed);
    expect(await verifySignature(repo, 'commit', changed)).toMatchObject({
      verdict: 'bad',
      signer: gpg!.userId,
      key: gpg!.keyId,
    });
    expect(await gitVerdict(repo, changed)).toBe('B');
  });

  it('says that the key was revoked', async () => {
    const repo = await withRing(gpg!.revokedRing());
    expect(await verifySignature(repo, 'commit', signed)).toMatchObject({
      verdict: 'revokedKey',
      signer: gpg!.userId,
    });
    expect(await gitVerdict(repo, signed)).toBe('R');
  });

  it('says that the key has expired since', async (context) => {
    const brief = gpgSigning({ name: 'Eve Expired', email: 'eve@example.com', expires: 'seconds=6' });
    if (!brief) return context.skip();
    try {
      const made = Date.now();
      const signing = { GNUPGHOME: brief.home };
      await test.runner.run({
        cwd: test.path,
        args: ['-c', `user.signingKey=${brief.fingerprint}`, 'commit', '-qS', '--allow-empty', '-m', 'brief'],
        env: signing,
      });
      const commit = await test.rev('HEAD');
      // Once the key has expired (seven seconds after it was made, to be sure).
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, made + 7000 - Date.now())));
      const repo = await withRing(brief.home);
      expect(await verifySignature(repo, 'commit', commit)).toMatchObject({
        verdict: 'expiredKey',
        signer: brief.userId,
      });
      expect(await gitVerdict(repo, commit)).toBe('Y');
    } finally {
      brief.dispose();
    }
  });

  it('checks a signed tag the same way', async () => {
    await test.git('tag', '-s', '-m', 'Signed release', 'v1');
    const trusted = await withRing(gpg!.home);
    const tag = await readTagDetails(trusted, 'v1');
    expect(tag).toMatchObject({ signed: true, message: 'Signed release\n' });
    expect(await verifySignature(trusted, 'tag', tag!.object!)).toMatchObject({
      verdict: 'good',
      signer: gpg!.userId,
    });
    expect(await verifySignature(await withRing(gpg!.ring()), 'tag', tag!.object!)).toMatchObject({
      verdict: 'unknown',
      reason: `the key ${gpg!.keyId} is not known here`,
    });
  });

  it('cannot check when gpg is missing', async () => {
    const missing = join(gpg!.home, 'no-such-gpg');
    await test.git('config', 'gpg.program', missing);
    expect(await verifySignature(await withRing(gpg!.home), 'commit', signed)).toEqual({
      verdict: 'unknown',
      reason: `git could not run ${missing}`,
    });
  });
});
