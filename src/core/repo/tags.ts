/** What a tag says about itself, read one tag at a time (a hover, a commit's details, a plan). */

import type { TagDetails } from '../../shared/models';
import { validateRefName } from '../git/args';
import { parseTag } from '../parsers/tag';
import type { Repository } from './repository';

/** A tag as read from the repository: its details, and an annotated tag's message as stored. */
export interface ReadTag {
  readonly details: TagDetails;
  /** The object the tag's ref names: an annotated tag's own, or the commit of a lightweight one. */
  readonly object: string;
  /** The message byte for byte, without the signature (undefined for a lightweight tag). */
  readonly message?: Uint8Array;
}

/**
 * A tag's own details: for an annotated tag, its tagger, date and message (the signature left
 * out) and whether it is signed; a lightweight tag is only a name. Undefined when there is no
 * tag of that name.
 */
export async function readTagDetails(
  repo: Repository,
  name: string,
  signal?: AbortSignal,
): Promise<TagDetails | undefined> {
  return (await readTag(repo, name, signal))?.details;
}

/** Reads a tag (see {@link readTagDetails}): one `git cat-file` reads the ref's object, whatever it is. */
export async function readTag(
  repo: Repository,
  name: string,
  signal?: AbortSignal,
): Promise<ReadTag | undefined> {
  // The name is read by git as an object name: nothing but a plain ref name will do.
  if (validateRefName(name)) return undefined;
  const mailmap = repo.runner.features.catFileMailmap ? ['--use-mailmap'] : [];
  const { stdout } = await repo.gitBuffer(['cat-file', ...mailmap, '--batch'], {
    stdin: `refs/tags/${name}\n`,
    readOnly: true,
    background: true,
    label: 'Tag details',
    signal,
  });
  // "<object> <type> <size>", the contents, a newline; or "<name> missing".
  const newline = stdout.indexOf(10);
  if (newline < 0) return undefined;
  const [object, type, size] = stdout.subarray(0, newline).toString('utf8').split(' ');
  if (!object || !type || size === undefined || type === 'missing') return undefined;
  if (type !== 'tag') return { details: { name, annotated: false }, object };
  const tag = parseTag(stdout.subarray(newline + 1, Math.max(newline + 1, stdout.length - 1)));
  return {
    details: {
      name,
      annotated: true,
      object,
      tagger: tag.tagger?.name,
      taggerEmail: tag.tagger?.email,
      time: tag.tagger?.time,
      message: tag.message,
      signed: tag.signed || undefined,
    },
    message: tag.messageBytes,
    object,
  };
}
