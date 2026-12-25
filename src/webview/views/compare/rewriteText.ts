/*
 * A comparison of a branch with what it was before a rewrite, in words: what became of each
 * commit, how many of each, and which commits were compared.
 */

import type { RewriteComparison, RewritePair, RewriteStatus } from '../../../shared/models';
import { revLabel } from '../../state/tabs';

interface StatusText {
  /** In the list ("Message only"). */
  readonly label: string;
  /** In the count ("2 message only"). */
  readonly counted: string;
  readonly icon: string;
}

/** The statuses in the order the counts name them. */
export const REWRITE_STATUSES: readonly RewriteStatus[] = [
  'unchanged',
  'changed',
  'message',
  'author',
  'added',
  'folded',
  'split',
  'dropped',
  'before',
];

export const STATUS_TEXT: Readonly<Record<RewriteStatus, StatusText>> = {
  unchanged: { label: 'Unchanged', counted: 'unchanged', icon: 'check' },
  changed: { label: 'Changed', counted: 'changed', icon: 'diff-modified' },
  message: { label: 'Message only', counted: 'message only', icon: 'edit' },
  author: { label: 'Author only', counted: 'author only', icon: 'person' },
  added: { label: 'Added', counted: 'added', icon: 'diff-added' },
  folded: { label: 'Folded in', counted: 'folded in', icon: 'combine' },
  split: { label: 'Split', counted: 'split', icon: 'split-vertical' },
  dropped: { label: 'Dropped', counted: 'dropped', icon: 'diff-removed' },
  before: { label: 'Only before', counted: 'only before', icon: 'circle-slash' },
};

const plural = (count: number, word: string) =>
  `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

/** "5 commits: 3 unchanged, 1 changed, 1 dropped". */
export function countsText(pairs: readonly RewritePair[]): string {
  const counts = new Map<RewriteStatus, number>();
  for (const pair of pairs) counts.set(pair.status, (counts.get(pair.status) ?? 0) + 1);
  const parts = REWRITE_STATUSES.flatMap((status) => {
    const count = counts.get(status);
    return count ? [`${count.toLocaleString('en-US')} ${STATUS_TEXT[status].counted}`] : [];
  });
  return `${plural(pairs.length, 'commit')}${parts.length > 0 ? `: ${parts.join(', ')}` : ''}`;
}

/** Which commits of the two sides were compared, after the counts ("the commits main lacks"). */
export function basisText(comparison: RewriteComparison): string {
  const { basis, basisName, old, new: now } = comparison;
  switch (basis) {
    case 'target':
      // An edit in place starts after one commit; a rebase puts the branch on another.
      return old.base === now.base
        ? `the commits after ${revLabel(now.base ?? '')}`
        : `the commits replayed onto ${revLabel(now.base ?? '')}`;
    case 'upstream':
      return `the commits on top of ${basisName ?? 'the upstream'}`;
    case 'trunk':
      return `the commits ${basisName ?? 'the main branch'} lacks`;
    case 'ancestor':
      return `the commits since the two part, at ${revLabel(old.base ?? '')}`;
    case 'none':
      return 'every commit: the two share none';
  }
}

/** What else is worth saying about a comparison: what was left out, or that nothing was rewritten. */
export function comparisonNotes(comparison: RewriteComparison): string[] {
  const { a, b, old, new: now, basis, cap } = comparison;
  const notes: string[] = [];
  if (old.tip === now.tip) return notes;
  if (basis === 'ancestor' && old.base === old.tip)
    notes.push(
      `${revLabel(b)} has every commit of ${revLabel(a)}: nothing was rewritten, commits were added.`,
    );
  else if (basis === 'ancestor' && now.base === now.tip)
    notes.push(
      `${revLabel(a)} has every commit of ${revLabel(b)}: nothing was rewritten, commits were left behind.`,
    );
  if (old.capped || now.capped) {
    const sides = [
      old.capped ? `${plural(old.commits, 'commit')} before` : '',
      now.capped ? `${plural(now.commits, 'commit')} after` : '',
    ].filter(Boolean);
    notes.push(
      `Only the newest ${cap.toLocaleString('en-US')} commits of a side are compared: there are ${sides.join(' and ')}. Commits near the cut may show as added or only before.`,
    );
  }
  const merges = old.merges + now.merges;
  if (merges > 0)
    notes.push(
      `${plural(merges, 'merge commit')} ${merges === 1 ? 'is' : 'are'} left out: git compares the commits they brought in.`,
    );
  return notes;
}

/**
 * What a pair's status means, as a sentence for its details; `tookIn`: how many commits were
 * folded into the one after.
 */
export function statusSentence(pair: RewritePair, tookIn = 0): string {
  switch (pair.status) {
    case 'unchanged':
      return pair.old?.sha === pair.new?.sha
        ? 'The same commit on both sides: it was not rewritten.'
        : 'The same message and the same changes, as a new commit.';
    case 'changed':
      return tookIn > 0
        ? `Its changes differ: ${tookIn === 1 ? 'a commit was' : `${tookIn.toLocaleString('en-US')} commits were`} folded into it.`
        : 'Its changes differ.';
    case 'message':
      return 'Only its message changed: the changes are the same.';
    case 'author':
      return 'Only its author changed: the message and the changes are the same.';
    case 'added':
      return 'Only after: no commit before is like it.';
    case 'dropped':
      return 'It was left out: no commit after is like it.';
    case 'folded':
      return 'It was folded into another commit.';
    case 'split':
      return 'It was split into several commits.';
    case 'before':
      return 'No commit after is like it: it was dropped, or folded into another one.';
  }
}

/**
 * A pair for a screen reader: "Changed: 1a2b3c4d Fix the lexer, now 5d6e7f8a Fix the lexer", or
 * "Folded in: 1a2b3c4d fixup! Fix the lexer, now in 5d6e7f8a Fix the lexer".
 */
export function pairLabel(pair: RewritePair): string {
  const commit = (side: RewritePair['old']) => (side ? `${side.sha.slice(0, 8)} ${side.subject}` : '');
  const sides =
    pair.old && pair.new
      ? pair.old.sha === pair.new.sha
        ? commit(pair.new)
        : `${commit(pair.old)}, now ${commit(pair.new)}`
      : commit(pair.old ?? pair.new);
  const into = pair.into ? `, now in ${commit(pair.into)}` : '';
  return `${STATUS_TEXT[pair.status].label}: ${sides}${into}`;
}

export interface DiffedLine {
  readonly kind: 'same' | 'removed' | 'added';
  readonly text: string;
}

/** Messages longer than this are shown one after the other, not line by line. */
const MAX_DIFFED_LINES = 400;

/**
 * Two texts line by line: the lines both have, those only the first has (removed) and those
 * only the second has (added), in reading order, by their longest common subsequence.
 */
export function diffLines(before: string, after: string): DiffedLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > MAX_DIFFED_LINES || b.length > MAX_DIFFED_LINES)
    return [
      ...a.map((text): DiffedLine => ({ kind: 'removed', text })),
      ...b.map((text): DiffedLine => ({ kind: 'added', text })),
    ];
  // lengths[i][j]: the longest common subsequence of a[i..] and b[j..].
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i]![j] =
        a[i] === b[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  const lines: DiffedLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) {
      lines.push({ kind: 'removed', text: a[i++]! });
    } else {
      lines.push({ kind: 'added', text: b[j++]! });
    }
  }
  return lines;
}
