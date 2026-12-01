/**
 * Reading what `git verify-commit --raw` and `git verify-tag --raw` print: the status lines of
 * GnuPG (OpenPGP and X.509 signatures), the words of `ssh-keygen` (SSH signatures), or git's own
 * account of why it could not check at all. The verdicts are git's (`%G?`), except where git
 * calls a check that never ran a bad or a missing signature: that is “cannot be checked” here.
 */

import type { SignatureStatus, SignatureVerdict } from '../../shared/signature';
import { outputLines } from '../git/errors';

/** GnuPG's status lines that say how a signature fared, with git's verdict for each. */
const GPG_VERDICTS: Readonly<Record<string, SignatureVerdict>> = {
  GOODSIG: 'good',
  BADSIG: 'bad',
  EXPSIG: 'expired',
  EXPKEYSIG: 'expiredKey',
  REVKEYSIG: 'revokedKey',
  ERRSIG: 'unknown',
};

/** The trust in a key's owner that makes a good signature count as good (as git has it). */
const TRUSTED = new Set(['MARGINAL', 'FULLY', 'ULTIMATE']);

const SSH_GOOD = /^Good "git" signature for (.+) with (\S+) key (\S+)$/;
const SSH_UNTRUSTED = /^Good "git" signature with (\S+) key (\S+)$/;
/** git could not run the program that checks (gpg, ssh-keygen, or what it is set to use instead). */
const NOT_RUN = /cannot (?:exec|run|spawn) '?(.+?)'?: /;

/** Why GnuPG could not check a signature, from its ERRSIG line (and NO_PUBKEY). */
function gpgProblem(key: string | undefined, noKey: boolean, code: string | undefined): string {
  const named = key ? `the key ${key}` : 'its key';
  // 9: no public key; 4: an algorithm this GnuPG does not know.
  if (noKey || code === '9') return `${named} is not known here`;
  if (code === '4') return `${named} uses an algorithm this GnuPG does not know`;
  return `GnuPG could not check it with ${named}`;
}

/** What a check printed, as a verdict with whose signature it is, or why there is none. */
export function parseSignatureCheck(output: string): SignatureStatus {
  const lines = outputLines(output).map((line) => line.trim());
  let verdict: SignatureVerdict | undefined;
  let verdicts = 0;
  let signer: string | undefined;
  let key: string | undefined;
  let fingerprint: string | undefined;
  let trust: string | undefined;
  let errorCode: string | undefined;
  let noKey = false;
  for (const line of lines) {
    const status = /^\[GNUPG:\] (\S+)(?: (.*))?$/.exec(line);
    if (!status) continue;
    const [, keyword = '', rest = ''] = status;
    const fields = rest.split(' ');
    if (keyword in GPG_VERDICTS) {
      verdicts++;
      verdict = GPG_VERDICTS[keyword];
      key = fields[0] || undefined;
      // "<key> <user ID>", but ERRSIG: "<key> <algorithms> <class> <time> <reason> <fingerprint>".
      if (keyword === 'ERRSIG') errorCode = fields[5];
      else signer = fields.slice(1).join(' ') || undefined;
    } else if (keyword === 'VALIDSIG') fingerprint = fields[0] || undefined;
    else if (keyword.startsWith('TRUST_')) trust = keyword.slice('TRUST_'.length);
    else if (keyword === 'NO_PUBKEY') noKey = true;
  }
  // More than one signature: git checks none of them (they are hard to make, and so suspect).
  if (verdicts > 1)
    return { verdict: 'unknown', format: 'gpg', reason: 'it carries more than one signature' };
  if (verdict === 'unknown')
    return { verdict, format: 'gpg', key, reason: gpgProblem(key, noKey, errorCode) };
  if (verdict)
    return {
      // Good, but by whom? Without trust in the key's owner, git calls it of unknown validity.
      verdict: verdict === 'good' && !TRUSTED.has(trust ?? '') ? 'untrusted' : verdict,
      format: 'gpg',
      signer,
      key,
      fingerprint,
    };

  for (const line of lines) {
    const good = SSH_GOOD.exec(line);
    if (good) return { verdict: 'good', format: 'ssh', signer: good[1], key: good[3] };
    const untrusted = SSH_UNTRUSTED.exec(line);
    if (untrusted) return { verdict: 'untrusted', format: 'ssh', key: untrusted[2] };
  }
  const text = lines.join('\n');
  if (/gpg\.ssh\.allowedSignersFile needs to be configured/.test(text))
    return {
      verdict: 'unknown',
      format: 'ssh',
      reason: 'no allowed signers file is set up for SSH signatures (gpg.ssh.allowedSignersFile)',
    };
  const program = NOT_RUN.exec(text)?.[1];
  if (program) return { verdict: 'unknown', reason: `git could not run ${program}` };
  if (/Could not verify signature|Signature verification failed|incorrect signature/i.test(text))
    return { verdict: 'bad', format: 'ssh' };
  if (/no signature found/.test(text)) return { verdict: 'unknown', reason: 'git found no signature on it' };
  const said = lines.find((line) => /^(?:fatal|error): /.test(line)) ?? lines.find(Boolean);
  return {
    verdict: 'unknown',
    reason: said ? said.replace(/^(?:fatal|error): /, '').replace(/\.$/, '') : 'git did not say why',
  };
}
