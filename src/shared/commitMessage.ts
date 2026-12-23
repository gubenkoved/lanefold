/*
 * The people on a commit: an identity as git writes one (“Name <email>”), and the
 * “Co-authored-by” trailers that credit co-authors at the end of a message.
 */

export interface Identity {
  readonly name: string;
  readonly email: string;
}

/** “Name <email>”: a name and an address, neither with angle brackets or line breaks in it. */
const IDENTITY = /^([^<>\r\n]+?)\s*<([^<>\s]+)>$/;

/** Reads “Name <email>”; undefined when the text is anything else (a name alone, say). */
export function parseIdentity(text: string): Identity | undefined {
  const match = IDENTITY.exec(text.trim());
  return match ? { name: match[1]!.trim(), email: match[2]! } : undefined;
}

export const formatIdentity = ({ name, email }: Identity) => `${name} <${email}>`;

const CO_AUTHOR = /^co-authored-by:\s*(.*)$/i;
/** A trailer line: a key without spaces, a colon, a value. */
const TRAILER = /^[A-Za-z0-9][A-Za-z0-9-]*:\s*\S/;

/** Whether a paragraph is trailers: nothing but “Key: value” lines. */
export function isTrailers(lines: readonly string[]): boolean {
  return lines.length > 0 && lines.every((line) => TRAILER.test(line));
}

/** Whether a message ends in trailers: a last paragraph, not its only one, of “Key: value” lines. */
function endsInTrailers(lines: readonly string[]): boolean {
  const blank = lines.lastIndexOf('');
  return blank >= 0 && isTrailers(lines.slice(blank + 1));
}

/**
 * A message with a “Co-authored-by” trailer for each co-author (“Name <email>”) at its end:
 * after one blank line, or right after the trailers the message already ends in. Nobody is
 * credited twice (people are told apart by their address), and what is no identity is left out.
 */
export function withCoAuthors(message: string, coAuthors: readonly string[]): string {
  const text = message.replace(/\s+$/, '');
  const lines = text.split('\n');
  const credited = new Set(
    lines.flatMap((line) => {
      const identity = parseIdentity(CO_AUTHOR.exec(line)?.[1] ?? '');
      return identity ? [identity.email.toLowerCase()] : [];
    }),
  );
  const trailers: string[] = [];
  for (const coAuthor of coAuthors) {
    const identity = parseIdentity(coAuthor);
    if (!identity || credited.has(identity.email.toLowerCase())) continue;
    credited.add(identity.email.toLowerCase());
    trailers.push(`Co-authored-by: ${formatIdentity(identity)}`);
  }
  if (trailers.length === 0) return message;
  const gap = text === '' ? '' : endsInTrailers(lines) ? '\n' : '\n\n';
  return `${text}${gap}${trailers.join('\n')}`;
}
