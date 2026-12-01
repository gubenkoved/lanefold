/** Parsing of raw annotated tag objects (as printed by `git cat-file --batch`). */

import { parseIdent, type Ident } from './commit';

export interface RawTag {
  /** The object it tags. */
  readonly object: string;
  /** That object's type: "commit" (nearly always), "tag", "tree" or "blob". */
  readonly type: string;
  /** The name it was given (the ref may have another). */
  readonly tag: string;
  /** Who tagged, and when; tags made by very old versions of git have none. */
  readonly tagger?: Ident;
  /** The message, without the signature. */
  readonly message: string;
  /** The message as it is stored, byte for byte (to make the tag again with it). */
  readonly messageBytes: Uint8Array;
  /** True when the tag carries a GPG, SSH or X.509 signature. */
  readonly signed: boolean;
}

/**
 * The lines a signature starts with, as git knows them (OpenPGP, X.509, SSH). A tag's signature
 * follows its message: from the first such line to the end.
 */
const SIGNATURE_START = /^-----BEGIN (?:PGP SIGNATURE|PGP MESSAGE|SIGNED MESSAGE|SSH SIGNATURE)-----$/m;

/**
 * Parses a raw tag object: its headers, then the message after the first empty line. The
 * signature (when there is one) ends the message, and is left out of it.
 */
export function parseTag(raw: Uint8Array): RawTag {
  // A character per byte: where the message starts and ends is found in bytes.
  const bytes = new TextDecoder('latin1').decode(raw);
  const headerEnd = bytes.indexOf('\n\n');
  const bodyStart = headerEnd < 0 ? raw.length : headerEnd + 2;
  const utf8 = new TextDecoder('utf-8');
  const header = utf8.decode(raw.subarray(0, headerEnd < 0 ? raw.length : headerEnd));
  let object = '';
  let type = '';
  let tag = '';
  let tagger: Ident | undefined;
  // A signature kept in a header (a tag converted between hash formats) counts too.
  let signed = false;
  for (const line of header.split('\n')) {
    if (line.startsWith(' ')) continue;
    const space = line.indexOf(' ');
    const key = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? '' : line.slice(space + 1);
    if (key === 'object') object = value;
    else if (key === 'type') type = value;
    else if (key === 'tag') tag = value;
    else if (key === 'tagger') tagger = parseIdent(value);
    else if (key === 'gpgsig' || key === 'gpgsig-sha256') signed = true;
  }
  const signature = SIGNATURE_START.exec(bytes.slice(bodyStart));
  const messageBytes = raw.subarray(bodyStart, signature ? bodyStart + signature.index : raw.length);
  return {
    object,
    type,
    tag,
    tagger,
    message: utf8.decode(messageBytes),
    messageBytes,
    signed: signed || !!signature,
  };
}
