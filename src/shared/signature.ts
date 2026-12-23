/** What checking a commit's or a tag's signature said, and how to say it. */

/**
 * The outcome of a check: `good` (and whose), `untrusted` (good, but the key is not trusted
 * here), `expired` (good, but the signature has expired), `expiredKey` and `revokedKey` (good,
 * made with a key that has expired or was revoked since), `bad` (it does not match), `unknown`
 * (it could not be checked: `reason` says why).
 */
export type SignatureVerdict =
  'good' | 'untrusted' | 'expired' | 'expiredKey' | 'revokedKey' | 'bad' | 'unknown';

export interface SignatureStatus {
  readonly verdict: SignatureVerdict;
  /** How it was signed: with GPG (OpenPGP or X.509) or with an SSH key. */
  readonly format?: 'gpg' | 'ssh';
  /**
   * Who signed: the user ID of the key (GPG), or the name the allowed signers file gives the key
   * (SSH). Not known for a key that is not trusted here (SSH), or not known at all.
   */
  readonly signer?: string;
  /** The key: its ID (GPG) or its fingerprint (SSH). */
  readonly key?: string;
  /** The key's whole fingerprint (GPG), when the check gave it. */
  readonly fingerprint?: string;
  /** `unknown`: why it could not be checked, as the end of “…cannot be checked: ”. */
  readonly reason?: string;
}

/** A commit with what its signature is worth. */
export interface CommitSignature {
  readonly sha: string;
  readonly status: SignatureStatus;
}

/** How a line about a signature reads: fine, worth a look, a problem, or nothing to judge by. */
export type SignatureTone = 'good' | 'warning' | 'problem' | 'unknown';

export interface SignatureWording {
  readonly tone: SignatureTone;
  /** The line itself (“Signed by Alice Archer <alice@example.com>”). */
  readonly text: string;
  /** More, for a tooltip: the key, and what the verdict means. */
  readonly detail: string;
}

/** A signature check in plain words, for a commit or a tag. */
export function describeSignature(status: SignatureStatus, what: 'commit' | 'tag'): SignatureWording {
  const by = status.signer ? ` by ${status.signer}` : '';
  const key = status.key ? `Key ${status.key}` : 'Its key';
  switch (status.verdict) {
    case 'good':
      return {
        tone: 'good',
        text: status.signer ? `Signed by ${status.signer}` : 'Signed, with a good signature',
        detail: `The signature is good. ${key} is trusted here.`,
      };
    case 'untrusted':
      return {
        tone: 'warning',
        text: `Signed${by}, with a key that is not trusted here`,
        detail:
          status.format === 'ssh'
            ? `The signature is good, but the allowed signers file does not name its key${status.key ? ` (${status.key})` : ''}.`
            : `The signature is good, but nothing here says that ${status.key ? `the key ${status.key}` : 'its key'} belongs to who it names.`,
      };
    case 'expired':
      return {
        tone: 'warning',
        text: `Signed${by}, but the signature has expired`,
        detail: `The signature was good while it was valid. ${key} made it.`,
      };
    case 'expiredKey':
      return {
        tone: 'warning',
        text: `Signed${by}, with a key that has expired since`,
        detail: `The signature is good. ${key} has expired.`,
      };
    case 'revokedKey':
      return {
        tone: 'warning',
        text: `Signed${by}, with a key that has been revoked`,
        detail: `The signature is good, but ${status.key ? `the key ${status.key}` : 'its key'} was revoked: whoever holds it may not be who it names.`,
      };
    case 'bad':
      return {
        tone: 'problem',
        text: `Bad signature: the ${what} does not match it`,
        detail: `The ${what} was changed after it was signed, or the signature was made for something else.${status.signer ? ` The signature names ${status.signer}.` : ''}`,
      };
    default:
      return {
        tone: 'unknown',
        text: `Signed, but it cannot be checked: ${status.reason ?? 'git did not say why'}`,
        detail: `Whether the signature is good is not known${status.key ? ` (key ${status.key})` : ''}.`,
      };
  }
}
