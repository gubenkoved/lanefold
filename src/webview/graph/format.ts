/** Formatting helpers for graph rows and details (dates, initials, hashes, counts). */

import type {
  CommitLineStats,
  CommitMeta,
  CommitStats,
  RefInfo,
  WorkingTreeSummary,
} from '../../shared/models';

export {
  absoluteTime,
  dayAndTime,
  detailedDate,
  minimalDate,
  relativeLong,
  relativeTime,
  shortDate,
  shortTime,
} from '../../shared/time';

const initialsCache = new Map<string, string>();

export function initials(name: string): string {
  let value = initialsCache.get(name);
  if (value === undefined) {
    value = computeInitials(name);
    if (initialsCache.size > 2000) initialsCache.clear();
    initialsCache.set(name, value);
  }
  return value;
}

function computeInitials(name: string): string {
  // Whole characters (never half of a surrogate pair), from words that start with a letter or
  // digit: "Zoë Ångström 🚀" is "ZÅ".
  const words = name
    .normalize('NFC')
    .trim()
    .split(/\s+/)
    .map((word) => Array.from(word)[0] ?? '')
    .filter((first) => /[\p{L}\p{N}]/u.test(first));
  if (words.length === 0) return '?';
  const first = words[0]!;
  const last = words.length > 1 ? words[words.length - 1]! : '';
  return (first + last).toUpperCase();
}

/** FNV-1a 32-bit hash. */
export function stringHash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/** Why the upstream of a branch is not here (`gone`): “is gone”, or left out by the choice of what to fetch. */
export const goneText = (branch: Pick<RefInfo, 'unfetched'>) =>
  branch.unfetched ? 'is not fetched here' : 'is gone';

/** How a local branch stands with its upstream, in words: "tracks origin/main (2 ahead)", "origin/main is gone". */
export function upstreamText(ref: RefInfo): string | undefined {
  if (!ref.upstream) return undefined;
  if (ref.gone) return `${ref.upstream} ${goneText(ref)}`;
  const sync = [ref.ahead ? `${ref.ahead} ahead` : '', ref.behind ? `${ref.behind} behind` : '']
    .filter(Boolean)
    .join(', ');
  return `tracks ${ref.upstream}${sync ? ` (${sync})` : ''}`;
}

/** The comparison graph uses native tooltips instead of branch hover cards. */
export function branchTooltip(ref: RefInfo): string {
  const tracking = upstreamText(ref);
  if (!tracking) return `${ref.short} (local only)`;
  return ref.gone ? `${ref.short} (${tracking})` : `${ref.short} ${tracking}`;
}

/** The abbreviation the UI shows for an object name ('' for none). */
export function shortSha(sha: string | undefined, length = 8): string {
  return sha ? sha.slice(0, length) : '';
}

/**
 * A name cut in the middle to fit `width` px ("alice/AOS-6…-flap-timeout"): a ref's start (whose
 * branch, which kind) and its end (the topic) both say more than the rest. `measure` gives a
 * text's width; a name that fits stays whole.
 */
export function cutName(name: string, width: number, measure: (text: string) => number): string {
  if (measure(name) <= width) return name;
  const chars = [...name];
  const cut = (kept: number) => {
    const head = Math.ceil(kept * 0.45);
    return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - (kept - head)).join('')}`;
  };
  // The most characters kept that fit, around one ellipsis.
  let low = 0;
  let high = chars.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (measure(cut(mid)) <= width) low = mid;
    else high = mid - 1;
  }
  return cut(low);
}

/** How much of a text's start fits `width` px with an ellipsis after it (`measure` as in cutName). */
export function cutEnd(text: string, width: number, measure: (text: string) => number): string {
  const chars = [...text];
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (measure(`${chars.slice(0, mid).join('')}…`) <= width) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join('').trimEnd();
}

export function workingTreeCounts(tree: WorkingTreeSummary): string[] {
  return [
    tree.conflicted ? `${tree.conflicted} conflicted` : '',
    tree.staged ? `${tree.staged} staged` : '',
    tree.unstaged ? `${tree.unstaged} modified` : '',
    tree.untracked ? `${tree.untracked} untracked` : '',
    tree.settled ? `${tree.settled} resolved` : '',
  ].filter(Boolean);
}

/** A commit was made by someone else than its author (a patch applied, another's work rebased). */
export function committedByOther(meta: CommitMeta): boolean {
  return meta.committer !== meta.author || meta.committerEmail !== meta.authorEmail;
}

/** True for the all-zero object ID Lanefold uses for the "uncommitted changes" row. */
export function isWorkingTreeSha(sha: string): boolean {
  return /^0+$/.test(sha);
}

/**
 * A count in four characters at most: as it is below a thousand, then in thousands ("1.4K",
 * "48K") and millions ("1.5M", "14M"), with a decimal only where it fits. A count that rounds
 * up to the next unit takes it (999,700 is "1M", not "1000K").
 */
export function compactCount(count: number): string {
  const short = (value: number, unit: string) => `${value.toFixed(1).replace(/\.0$/, '')}${unit}`;
  if (count < 1000) return String(count);
  if (count < 9950) return short(count / 1000, 'K');
  if (count < 999_500) return `${Math.round(count / 1000)}K`;
  if (count < 9_950_000) return short(count / 1_000_000, 'M');
  if (count < 999_500_000) return `${Math.round(count / 1_000_000)}M`;
  return short(count / 1_000_000_000, 'B');
}

/** The longest bar under a count of lines (px): the room the count itself has. */
export const LINES_BAR_MAX = 38;

/**
 * How long the bar under a count of lines is (px). Commits change from one line to millions, so it
 * grows by about 3 px each time the count doubles, and is full from some 3,400 lines on. The scale
 * is the same for every commit: a huge one does not shrink the bars around it.
 */
export function linesBarWidth(count: number): number {
  return Math.min(LINES_BAR_MAX, Math.round(Math.log2(count + 1) * 3.2));
}

const exact = new Intl.NumberFormat('en-US');
const counted = (count: number, one: string) => `${exact.format(count)} ${count === 1 ? one : `${one}s`}`;
/** A merge's counts are against its first parent, as its file list is. */
const AGAINST = ' (against the first parent)';

/** A commit's files in words, with exact counts: "9 files: 2 added, 6 changed, 1 removed". */
export function filesChangedText(stats: CommitStats, merge = false): string {
  const total = stats.added + stats.modified + stats.removed;
  if (total === 0) return `No files changed${merge ? AGAINST : ''}`;
  const parts = [
    stats.added > 0 ? `${exact.format(stats.added)} added` : '',
    stats.modified > 0 ? `${exact.format(stats.modified)} changed` : '',
    stats.removed > 0 ? `${exact.format(stats.removed)} removed` : '',
  ].filter(Boolean);
  return `${counted(total, 'file')}: ${parts.join(', ')}${merge ? AGAINST : ''}`;
}

/** A commit's lines in words, with exact counts: "184 lines added, 23 removed". */
export function linesChangedText(lines: CommitLineStats, merge = false): string {
  const parts = [
    lines.added > 0 ? `${counted(lines.added, 'line')} added` : '',
    lines.removed > 0
      ? `${lines.added > 0 ? exact.format(lines.removed) : counted(lines.removed, 'line')} removed`
      : '',
  ].filter(Boolean);
  const binary = lines.binary > 0 ? `${counted(lines.binary, 'binary file')} not counted` : '';
  const text = parts.length > 0 ? parts.join(', ') : binary ? '' : 'No lines changed';
  return `${[text, binary].filter(Boolean).join('; ')}${merge ? AGAINST : ''}`;
}
