import type { ShortDiff } from '../../shared/hunks';
import { filePaths, revisions } from '../git/args';
import { parseFilePatch, type PatchHunk, type PatchLine } from '../parsers/unifiedDiff';
import { KINDS, MAX_INLINE_BYTES, display } from './lineStaging';
import type { Repository } from './repository';

/** How many changed lines a short diff shows. */
const SHOWN = 6;
/** A longer line (a minified file's) is cut there: the preview shows its start. */
const LONGEST = 400;
/** In a replacement with more pairs of lines than this, moved indentation is not looked for. */
const MOST_PAIRS = 1_000_000;

export interface ShortDiffRequest {
  /** What the file is compared with: a revision, such as the empty tree. */
  readonly from: string;
  /** A revision, or 'WORKTREE' for the file on disk. */
  readonly target: string;
  /** The file, after the path it was renamed from, if it was. */
  readonly paths: readonly string[];
  /** Leaves out lines that differ only in whitespace at their start or end, as the diff editor can. */
  readonly ignoreTrimWhitespace?: boolean;
}

/** Reads the first changed lines of a file between two revisions, and counts the others. */
export async function readShortDiff(
  repo: Repository,
  { from, target, paths, ignoreTrimWhitespace }: ShortDiffRequest,
  signal?: AbortSignal,
): Promise<ShortDiff> {
  const revs = target === 'WORKTREE' ? revisions(from) : revisions(from, target);
  const flags = [
    '-M',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--unified=0',
    '--inter-hunk-context=0',
  ];
  const chunks: Buffer[] = [];
  let size = 0;
  // Git is stopped as soon as the diff is too large: a file can have millions of changed lines.
  const enough = new AbortController();
  await repo
    .gitStream(
      ['diff', ...flags, ...revs, ...filePaths(...paths)],
      (chunk) => {
        size += chunk.length;
        if (size > MAX_INLINE_BYTES) enough.abort();
        else chunks.push(chunk);
      },
      {
        readOnly: true,
        background: true,
        signal: signal ? AbortSignal.any([signal, enough.signal]) : enough.signal,
        label: 'Preview changes',
      },
    )
    .catch((error: unknown) => {
      if (!enough.signal.aborted || signal?.aborted) throw error;
    });
  const nothing = { places: [], more: 0, respaced: 0 };
  if (enough.signal.aborted) return { ...nothing, without: 'tooLarge' };
  const patch = parseFilePatch(Buffer.concat(chunks).toString('latin1'));
  if (patch.binary) return { ...nothing, without: 'binary' };

  const places: (readonly PatchLine[])[] = [];
  let respaced = 0;
  // Two files: one became the other kind (a link, say), which git shows as deleted and created.
  for (const hunk of patch.files > 1 ? [] : patch.hunks) {
    const parts = ignoreTrimWhitespace ? withoutRespaced(hunk) : [hunk.lines];
    places.push(...parts);
    respaced += hunk.lines.length - parts.reduce((sum, part) => sum + part.length, 0);
  }
  let room = SHOWN;
  let more = 0;
  const shown = places.map((lines) => {
    const some = lines.slice(0, room);
    room -= some.length;
    more += lines.length - some.length;
    return some.map((line) => {
      const text = display(line.text);
      return {
        kind: KINDS[line.kind],
        text: text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text,
        oldLine: line.oldLine,
        newLine: line.newLine,
        noEol: line.noEol || undefined,
      };
    });
  });
  return {
    places: shown.filter((lines) => lines.length > 0),
    more,
    respaced,
    modes: patch.oldMode && patch.newMode ? { from: patch.oldMode, to: patch.newMode } : undefined,
  };
}

/**
 * A replacement without the lines it has on both sides but for whitespace at their start or end:
 * what is left before, between and after those, each a place of its own. Git gives a hunk without
 * context as the removed lines, then the added ones.
 */
function withoutRespaced({ lines }: PatchHunk): (readonly PatchLine[])[] {
  const added = lines.findIndex((line) => line.kind === '+');
  if (added <= 0) return [lines];
  const trimmed = lines.map((line) => display(line.text).trim());
  const before = trimmed.slice(0, added);
  const after = trimmed.slice(added);
  const parts: PatchLine[][] = [];
  let i = 0;
  let j = 0;
  for (const [a, b] of [...commonLines(before, after), [before.length, after.length] as const]) {
    const part = [...lines.slice(i, a), ...lines.slice(added + j, added + b)];
    if (part.length > 0) parts.push(part);
    i = a + 1;
    j = b + 1;
  }
  return parts;
}

/** The pairs of equal lines of two texts, in order: as many as there can be. */
function commonLines(a: readonly string[], b: readonly string[]): (readonly [number, number])[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const pairs: [number, number][] = Array.from({ length: start }, (_, i) => [i, i]);
  const rows = a.length - start - end;
  const columns = b.length - start - end;
  if (rows > 0 && columns > 0 && rows * columns <= MOST_PAIRS) {
    // most[i * width + j]: how many pairs there are from line i of a and line j of b on.
    const width = columns + 1;
    const most = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--)
      for (let j = columns - 1; j >= 0; j--)
        most[i * width + j] =
          a[start + i] === b[start + j]
            ? most[(i + 1) * width + j + 1]! + 1
            : Math.max(most[(i + 1) * width + j]!, most[i * width + j + 1]!);
    for (let i = 0, j = 0; i < rows && j < columns;) {
      if (a[start + i] === b[start + j]) pairs.push([start + i++, start + j++]);
      else if (most[(i + 1) * width + j]! >= most[i * width + j + 1]!) i++;
      else j++;
    }
  }
  for (let k = end; k > 0; k--) pairs.push([a.length - k, b.length - k]);
  return pairs;
}
