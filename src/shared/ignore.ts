/*
 * Ignore rules: the pattern that covers a file, its folder or its extension, and how patterns
 * are added to the text of an ignore file (.gitignore, .git/info/exclude).
 */

/** What of a file a pattern covers: the file itself, the folder it is in, or its extension. */
export type IgnoreWhat = 'file' | 'folder' | 'extension';

/** Where a pattern goes: `.gitignore`, for everyone, or `.git/info/exclude`, for this clone only. */
export type IgnoreScope = 'shared' | 'local';

/**
 * Text as a gitignore pattern matches it literally: the wildcard characters and the backslash
 * are escaped, and so are trailing spaces (git drops them otherwise). Undefined for a name with
 * a line break, which no pattern can hold.
 */
function escaped(text: string): string | undefined {
  if (/[\r\n]/.test(text)) return undefined;
  return text.replace(/[\\*?[]/g, '\\$&').replace(/ +$/, (spaces) => '\\ '.repeat(spaces.length));
}

/** The pattern for one file (`/logs/debug.log`): anchored at the root, so no namesake matches. */
export function filePattern(path: string): string | undefined {
  const name = escaped(path);
  return name === undefined || name === '' ? undefined : `/${name}`;
}

/** The pattern for a folder and all it holds (`/logs/`). */
export function folderPattern(folder: string): string | undefined {
  const name = escaped(folder.replace(/\/+$/, ''));
  return name === undefined || name === '' ? undefined : `/${name}/`;
}

/** A file's extension (“log” for `logs/debug.log`); undefined for `Makefile` and for `.env`. */
export function extensionOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : undefined;
}

/** The folder a file is in (“logs” for `logs/debug.log`); undefined at the repository's root. */
export function folderOf(path: string): string | undefined {
  const slash = path.lastIndexOf('/');
  return slash > 0 ? path.slice(0, slash) : undefined;
}

/**
 * The pattern that ignores a file (by its path in the repository), the folder it is in, or
 * every file with its extension, wherever it is (`*.log`). Undefined where there is none: a
 * file at the root has no folder to ignore, `Makefile` no extension.
 */
export function ignorePattern(path: string, what: IgnoreWhat): string | undefined {
  if (what === 'file') return filePattern(path);
  if (what === 'folder') {
    const folder = folderOf(path);
    return folder === undefined ? undefined : folderPattern(folder);
  }
  const extension = extensionOf(path);
  const name = extension === undefined ? undefined : escaped(extension);
  return name === undefined ? undefined : `*.${name}`;
}

/** A line of an ignore file as git reads it: without the spaces at its end that are not escaped. */
function asRead(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === ' ') {
    // Escaped by an odd number of backslashes before it: it counts.
    let slashes = 0;
    while (end - 2 - slashes >= 0 && line[end - 2 - slashes] === '\\') slashes++;
    if (slashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

/**
 * Adds patterns to the text of an ignore file, each on a line of its own at the end. A pattern
 * the file already has is not added again. The file keeps its line endings, and ends with a line
 * break only if it did (a new file does). `added` lists the patterns that went in.
 */
export function appendIgnorePatterns(
  text: string,
  patterns: readonly string[],
): { readonly text: string; readonly added: readonly string[] } {
  const present = new Set(
    text
      // A byte order mark, as text or as its bytes (the file is read byte for byte).
      .replace(/^(?:\uFEFF|\u00EF\u00BB\u00BF)/, '')
      .split(/\r?\n/)
      .map(asRead),
  );
  const added: string[] = [];
  for (const pattern of patterns) {
    if (!pattern || present.has(asRead(pattern))) continue;
    present.add(asRead(pattern));
    added.push(pattern);
  }
  if (added.length === 0) return { text, added };
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = added.join(eol);
  if (text === '') return { text: `${lines}${eol}`, added };
  return { text: text.endsWith('\n') ? `${text}${lines}${eol}` : `${text}${eol}${lines}`, added };
}
