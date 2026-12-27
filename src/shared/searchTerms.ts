export const FETCHED_LAST = 'fetched:last';

export const HISTORY_OPERATORS = [
  'authored',
  'committed',
  'contributor',
  'committer',
  'branch',
  'exclude',
  'is',
  'hotspot',
  'folder',
  'counted',
] as const;

export function isHistoryOperator(key: string | undefined): key is (typeof HISTORY_OPERATORS)[number] {
  return HISTORY_OPERATORS.some((op) => op === key);
}

const aliases = new Map([
  ['author', 'author'],
  ['a', 'author'],
  ['message', 'message'],
  ['msg', 'message'],
  ['m', 'message'],
  ['file', 'file'],
  ['path', 'file'],
  ['f', 'file'],
  ['hash', 'hash'],
  ['sha', 'hash'],
  ['commit', 'hash'],
  ['after', 'after'],
  ['since', 'after'],
  ['before', 'before'],
  ['until', 'before'],
  ['changed', 'changed'],
]);

/**
 * One scanner for parsing, completion and colouring. Offsets refer to the unmodified
 * input (UTF-16, like selectionStart). Only the first colon can introduce a field.
 * A quote starts a string at the beginning of a value, never inside a regex or path.
 */
export function* searchTerms(text: string) {
  // The final group is the closing quote, or the end of an unfinished quote
  // (possibly after a trailing backslash). Each alternative consumes a whole token.
  for (const match of text.matchAll(/(?=\S)([^\s":]+:)?("(?:\\.|[^"\\])*("|\\?$)|\S*)/g)) {
    const raw = match[0];
    const field = match[1]?.slice(0, -1).toLowerCase();
    let key = isHistoryOperator(field) ? field : field ? aliases.get(field) : undefined;
    let prefix = match[1]?.length ?? 0;
    const open = match[3] !== undefined && match[3] !== '"';
    const quoted = match[3] === '"';
    if (raw.toLowerCase() === FETCHED_LAST) key = 'fetched';
    else if (raw.startsWith('@') && raw.length > 1) {
      key = 'author';
      prefix = 1;
    } else if (/^#[0-9a-f]{4,64}$/i.test(raw)) {
      key = 'hash';
      prefix = 1;
    }
    const incomplete = open || (!!key && prefix === raw.length) || raw === '@' || raw === '#';
    yield { start: match.index, raw, prefix, key, quoted, incomplete, open };
  }
}

// While a value picker is open, a bare operator must not turn into a message
// search over the entire history. Keep completed filters in force.
export function completedSearch(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.includes('"') && !/[:@#]$/.test(trimmed)) return trimmed;
  let last;
  for (const term of searchTerms(trimmed)) last = term;
  return last?.incomplete ? trimmed.slice(0, last.start).trimEnd() : trimmed;
}
