/** Characters that make git read a pathspec as a pattern, or as magic when it starts with ':'. */
const PATHSPEC_MAGIC = /[*?[\]\\]|^:/;

export const LITERAL_PATHSPEC = ':(literal)';

/** A path from Git itself names one file, even when it contains wildcards. */
export function exactPath(path: string): string {
  return PATHSPEC_MAGIC.test(path) ? LITERAL_PATHSPEC + path : path;
}
