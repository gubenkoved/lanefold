import { describe, expect, it } from 'vitest';
import { parseSignatureCheck } from '../../src/core/parsers/signature';
import { describeSignature } from '../../src/shared/signature';

const KEY = 'D26F9C788ABA42D3';
const FPR = '9391BE050F056B4D4C8227B9D26F9C788ABA42D3';
const ALICE = 'Alice Archer <alice@example.com>';
const SSH_KEY = 'SHA256:4Yteqt1YSrWRQMMdtFrrIeLlsJp8YVazUai0v0g7wQo';

/** What GnuPG reports of a signature that checks out, with the trust it has in the key's owner. */
const gpgGood = (trust: string) =>
  [
    '[GNUPG:] NEWSIG',
    `[GNUPG:] KEY_CONSIDERED ${FPR} 0`,
    '[GNUPG:] SIG_ID DjYHznBz6Xz8c/Os2BmmAP3eKe4 2026-12-01 1796117257',
    `[GNUPG:] GOODSIG ${KEY} ${ALICE}`,
    `[GNUPG:] VALIDSIG ${FPR} 2026-12-01 1796117257 0 4 0 22 10 00 ${FPR}`,
    ...(trust ? [`[GNUPG:] TRUST_${trust} 0 pgp`] : []),
  ].join('\n');

describe('parseSignatureCheck: GnuPG', () => {
  it('reads a good signature, and whose it is', () => {
    for (const trust of ['ULTIMATE', 'FULLY', 'MARGINAL'])
      expect(parseSignatureCheck(gpgGood(trust)), trust).toEqual({
        verdict: 'good',
        format: 'gpg',
        signer: ALICE,
        key: KEY,
        fingerprint: FPR,
      });
  });

  it('calls a good signature by a key nothing vouches for untrusted, as git does', () => {
    for (const trust of ['UNDEFINED', 'NEVER', ''])
      expect(parseSignatureCheck(gpgGood(trust)), trust).toMatchObject({
        verdict: 'untrusted',
        signer: ALICE,
        key: KEY,
      });
  });

  it('cannot check a signature whose key is not known', () => {
    const output = [
      '[GNUPG:] NEWSIG',
      `[GNUPG:] ERRSIG ${KEY} 22 10 00 1796117257 9 ${FPR}`,
      `[GNUPG:] NO_PUBKEY ${KEY}`,
      '[GNUPG:] FAILURE gpg-exit 33554433',
    ].join('\n');
    expect(parseSignatureCheck(output)).toEqual({
      verdict: 'unknown',
      format: 'gpg',
      key: KEY,
      reason: `the key ${KEY} is not known here`,
    });
    // An algorithm this GnuPG lacks, and anything else it stumbles on.
    expect(parseSignatureCheck(`[GNUPG:] ERRSIG ${KEY} 22 99 00 1796117257 4 ${FPR}`).reason).toBe(
      `the key ${KEY} uses an algorithm this GnuPG does not know`,
    );
    expect(parseSignatureCheck(`[GNUPG:] ERRSIG ${KEY} 22 10 00 1796117257 2 ${FPR}`).reason).toBe(
      `GnuPG could not check it with the key ${KEY}`,
    );
  });

  it('reads a bad signature, and expired or revoked ones', () => {
    expect(
      parseSignatureCheck(
        [
          '[GNUPG:] NEWSIG',
          `[GNUPG:] KEY_CONSIDERED ${FPR} 0`,
          `[GNUPG:] BADSIG ${KEY} ${ALICE}`,
          '[GNUPG:] FAILURE gpg-exit 33554433',
        ].join('\n'),
      ),
    ).toEqual({ verdict: 'bad', format: 'gpg', signer: ALICE, key: KEY, fingerprint: undefined });
    const verdictOf = (keyword: string) =>
      parseSignatureCheck(
        [
          `[GNUPG:] ${keyword} ${KEY} ${ALICE}`,
          `[GNUPG:] VALIDSIG ${FPR} 2026-12-01 1 0 4 0 22 10 00 ${FPR}`,
        ].join('\n'),
      );
    expect(verdictOf('EXPSIG')).toMatchObject({ verdict: 'expired', signer: ALICE });
    expect(verdictOf('EXPKEYSIG')).toMatchObject({ verdict: 'expiredKey', signer: ALICE, fingerprint: FPR });
    expect(verdictOf('REVKEYSIG')).toMatchObject({ verdict: 'revokedKey', signer: ALICE });
  });

  it('checks nothing of something signed more than once (as git does not)', () => {
    expect(parseSignatureCheck(`${gpgGood('ULTIMATE')}\n${gpgGood('ULTIMATE')}`)).toEqual({
      verdict: 'unknown',
      format: 'gpg',
      reason: 'it carries more than one signature',
    });
  });

  it('reads status lines that end with a carriage return', () => {
    expect(parseSignatureCheck(gpgGood('FULLY').replace(/\n/g, '\r\n')).verdict).toBe('good');
  });
});

describe('parseSignatureCheck: SSH', () => {
  it('reads a good signature by a key the allowed signers file names', () => {
    expect(
      parseSignatureCheck(`Good "git" signature for alice@example.com with ED25519 key ${SSH_KEY}`),
    ).toEqual({ verdict: 'good', format: 'ssh', signer: 'alice@example.com', key: SSH_KEY });
  });

  it('calls a good signature by a key the file does not name untrusted', () => {
    expect(
      parseSignatureCheck(`Good "git" signature with ED25519 key ${SSH_KEY}\nNo principal matched.`),
    ).toEqual({ verdict: 'untrusted', format: 'ssh', key: SSH_KEY });
  });

  it('reads a signature that does not match as bad', () => {
    expect(
      parseSignatureCheck('Could not verify signature.\nSignature verification failed: incorrect signature'),
    ).toEqual({ verdict: 'bad', format: 'ssh' });
  });

  it('cannot check without an allowed signers file', () => {
    expect(
      parseSignatureCheck(
        'error: gpg.ssh.allowedSignersFile needs to be configured and exist for ssh signature verification',
      ),
    ).toEqual({
      verdict: 'unknown',
      format: 'ssh',
      reason: 'no allowed signers file is set up for SSH signatures (gpg.ssh.allowedSignersFile)',
    });
  });
});

describe('parseSignatureCheck: a check that did not run', () => {
  it('says which program git could not run', () => {
    expect(parseSignatureCheck("fatal: cannot exec '/opt/gpg': No such file or directory")).toEqual({
      verdict: 'unknown',
      reason: 'git could not run /opt/gpg',
    });
    expect(
      parseSignatureCheck('error: cannot run gpg: No such file or directory\nerror: could not run gpg.'),
    ).toEqual({ verdict: 'unknown', reason: 'git could not run gpg' });
    expect(parseSignatureCheck('error: cannot spawn gpg: No such file or directory').reason).toBe(
      'git could not run gpg',
    );
  });

  it('passes on what git said of anything else, or that it said nothing', () => {
    expect(parseSignatureCheck('error: no signature found')).toEqual({
      verdict: 'unknown',
      reason: 'git found no signature on it',
    });
    expect(parseSignatureCheck('error: v1: cannot verify a non-commit object of type tag.')).toEqual({
      verdict: 'unknown',
      reason: 'v1: cannot verify a non-commit object of type tag',
    });
    expect(parseSignatureCheck('')).toEqual({ verdict: 'unknown', reason: 'git did not say why' });
  });
});

describe('describeSignature', () => {
  it('says whose a good signature is', () => {
    expect(describeSignature({ verdict: 'good', format: 'gpg', signer: ALICE, key: KEY }, 'commit')).toEqual({
      tone: 'good',
      text: `Signed by ${ALICE}`,
      detail: `The signature is good. Key ${KEY} is trusted here.`,
    });
    expect(describeSignature({ verdict: 'good' }, 'tag').text).toBe('Signed, with a good signature');
  });

  it('says what is the matter with a key that is not trusted, expired or revoked', () => {
    expect(
      describeSignature({ verdict: 'untrusted', format: 'gpg', signer: ALICE, key: KEY }, 'commit'),
    ).toEqual({
      tone: 'warning',
      text: `Signed by ${ALICE}, with a key that is not trusted here`,
      detail: `The signature is good, but nothing here says that the key ${KEY} belongs to who it names.`,
    });
    expect(describeSignature({ verdict: 'untrusted', format: 'ssh', key: SSH_KEY }, 'commit')).toEqual({
      tone: 'warning',
      text: 'Signed, with a key that is not trusted here',
      detail: `The signature is good, but the allowed signers file does not name its key (${SSH_KEY}).`,
    });
    const text = (verdict: 'expired' | 'expiredKey' | 'revokedKey') =>
      describeSignature({ verdict, signer: ALICE, key: KEY }, 'commit');
    expect(text('expired')).toMatchObject({
      tone: 'warning',
      text: `Signed by ${ALICE}, but the signature has expired`,
    });
    expect(text('expiredKey')).toMatchObject({
      tone: 'warning',
      text: `Signed by ${ALICE}, with a key that has expired since`,
    });
    expect(text('revokedKey')).toMatchObject({
      tone: 'warning',
      text: `Signed by ${ALICE}, with a key that has been revoked`,
    });
  });

  it('calls a bad signature a problem, of a commit or a tag', () => {
    expect(describeSignature({ verdict: 'bad', signer: ALICE }, 'commit')).toEqual({
      tone: 'problem',
      text: 'Bad signature: the commit does not match it',
      detail: `The commit was changed after it was signed, or the signature was made for something else. The signature names ${ALICE}.`,
    });
    expect(describeSignature({ verdict: 'bad' }, 'tag').text).toBe(
      'Bad signature: the tag does not match it',
    );
  });

  it('gives the reason a signature cannot be checked', () => {
    expect(
      describeSignature(
        { verdict: 'unknown', key: KEY, reason: `the key ${KEY} is not known here` },
        'commit',
      ),
    ).toEqual({
      tone: 'unknown',
      text: `Signed, but it cannot be checked: the key ${KEY} is not known here`,
      detail: `Whether the signature is good is not known (key ${KEY}).`,
    });
    expect(describeSignature({ verdict: 'unknown' }, 'tag').text).toBe(
      'Signed, but it cannot be checked: git did not say why',
    );
  });
});
