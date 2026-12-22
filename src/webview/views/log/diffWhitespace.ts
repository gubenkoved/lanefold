import type { DiffLine } from '../../../shared/hunks';

/** Character offsets in the original line, including the complete run on this side of the edit. */
export interface Gap {
  readonly start: number;
  readonly end: number;
}

export interface WhitespaceChange {
  readonly gaps: Gap[];
  readonly ending?: 'LF' | 'CRLF';
}

const blank = (char: string | undefined) => char === ' ' || char === '\t';

/** With the same non-whitespace characters, each gap has a counterpart, possibly empty. */
function compare(a: DiffLine, b: DiffLine): [WhitespaceChange, WhitespaceChange] {
  const left: Gap[] = [];
  const right: Gap[] = [];
  for (let i = 0, j = 0; i < a.text.length || j < b.text.length; i++, j++) {
    if (!blank(a.text[i]) && !blank(b.text[j])) continue;
    const start = i;
    const other = j;
    while (blank(a.text[i])) i++;
    while (blank(b.text[j])) j++;
    if (a.text.slice(start, i) === b.text.slice(other, j)) continue;
    if (start < i) left.push({ start, end: i });
    if (other < j) right.push({ start: other, end: j });
  }
  const changedEnding = !!a.cr !== !!b.cr;
  return [
    { gaps: left, ending: changedEnding ? (a.cr ? 'CRLF' : 'LF') : undefined },
    { gaps: right, ending: changedEnding ? (b.cr ? 'CRLF' : 'LF') : undefined },
  ];
}

/**
 * Git lists removals before additions within each replacement. Pair repeated lines in order
 * and never match past a context line. Each removal is used at most once.
 */
export function whitespaceChanges(lines: readonly DiffLine[]): Map<number, WhitespaceChange> {
  const changes = new Map<number, WhitespaceChange>();
  const removed = new Map<string, { indices: number[]; next: number }>();
  for (const [i, line] of lines.entries()) {
    if (line.kind === 'context') {
      removed.clear();
      continue;
    }
    const key = line.text.replace(/[ \t]+/g, '');
    const group = removed.get(key);
    if (line.kind === 'removed') {
      if (group) group.indices.push(i);
      else removed.set(key, { indices: [i], next: 0 });
    } else if (group && group.next < group.indices.length) {
      const index = group.indices[group.next++]!;
      const [before, after] = compare(lines[index]!, line);
      if (before.gaps.length || before.ending) changes.set(index, before);
      if (after.gaps.length || after.ending) changes.set(i, after);
    }
  }
  return changes;
}
