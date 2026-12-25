import type { GraphTopology } from '../../../shared/graph/topology';
import {
  distinctRefName,
  type RefInfo,
  type RefScope,
  type RefsSnapshot,
  type ViewConfig,
} from '../../../shared/models';
import { shortSha } from '../../graph/format';

/*
 * What the checked-out history holds, read off the loaded graph (nothing here asks git): whether
 * HEAD already has a commit, and why the history editor cannot reach one. Menus use it to disable
 * what would do nothing, and to say why.
 */

/** The parts of a log model read here (a LogModel is one); a filtered model is read through its source. */
export interface HistoryGraph {
  readonly topology: GraphTopology;
  readonly refs: RefsSnapshot;
  readonly source?: HistoryGraph | undefined;
  /** What the graph shows, when it is a view's. */
  readonly view?: ViewConfig;
}

/** The most commits the history editor takes. */
export const EDIT_LIMIT = 1000;

const unfiltered = (graph: HistoryGraph): HistoryGraph => graph.source ?? graph;

/**
 * Whether `tip`'s history (`tip` included) contains every one of `shas`: true or false when the
 * loaded rows show it, undefined when they cannot (a commit not loaded, a way down that leaves
 * the history). One pass over the rows between them, however many commits are asked about.
 */
export function containsCommits(
  graph: HistoryGraph,
  tip: string,
  shas: readonly string[],
): boolean | undefined {
  const { topology } = unfiltered(graph);
  const start = topology.rowOfHex(tip);
  if (start < 0) return undefined;
  const goals: number[] = [];
  let end = start;
  for (const sha of shas) {
    const row = topology.rowOfHex(sha);
    if (row < 0) return undefined;
    // Rows list children before their parents: a commit above the tip is not in its history,
    // and every way down to one below stays between them.
    if (row < start) return false;
    goals.push(row);
    end = Math.max(end, row);
  }
  const reached = new Uint8Array(end - start + 1);
  reached[0] = 1;
  let unknown = false;
  for (let row = start; row < end; row++) {
    if (!reached[row - start]) continue;
    for (let k = 0, count = topology.parentCount(row); k < count; k++) {
      const parent = topology.parentRow(row, k);
      if (parent < 0) unknown = true;
      else if (parent <= end) reached[parent - start] = 1;
    }
  }
  if (goals.every((goal) => reached[goal - start])) return true;
  return unknown ? undefined : false;
}

/**
 * Whether the history of any of `tips` contains `sha`: true or false when the loaded rows show
 * it, undefined when they cannot. One pass over the rows, however many tips.
 */
export function anyContains(graph: HistoryGraph, tips: readonly string[], sha: string): boolean | undefined {
  const { topology } = unfiltered(graph);
  const goal = topology.rowOfHex(sha);
  if (goal < 0) return undefined;
  let unknown = false;
  const starts: number[] = [];
  for (const tip of tips) {
    const row = topology.rowOfHex(tip);
    if (row < 0) unknown = true;
    // A tip below the commit is not one of its descendants.
    else if (row <= goal) starts.push(row);
  }
  if (starts.length === 0) return unknown ? undefined : false;
  const start = Math.min(...starts);
  const reached = new Uint8Array(goal - start + 1);
  for (const row of starts) reached[row - start] = 1;
  for (let row = start; row < goal && !reached[goal - start]; row++) {
    if (!reached[row - start]) continue;
    for (let k = 0, count = topology.parentCount(row); k < count; k++) {
      const parent = topology.parentRow(row, k);
      if (parent < 0) unknown = true;
      else if (parent <= goal) reached[parent - start] = 1;
    }
  }
  if (reached[goal - start]) return true;
  return unknown ? undefined : false;
}

/** Whether what is checked out already has a commit, or all of some (undefined when the graph cannot tell). */
export function headContains(graph: HistoryGraph, shas: string | readonly string[]): boolean | undefined {
  const head = unfiltered(graph).refs.head.sha;
  return head ? containsCommits(graph, head, typeof shas === 'string' ? [shas] : shas) : false;
}

/** An edit of the checked-out branch that reaches some of its commits. */
export interface EditReach {
  /** The commit the edit starts after (null: it starts at the very first one). */
  readonly base: string | null;
  /** The commits after that one, merges aside: what there is to arrange. */
  readonly commits: number;
  /** The merges after that one: the edit lays them out in a straight line. */
  readonly merges: number;
}

/**
 * The smallest edit that covers every one of `shas`: it starts after the newest commit of HEAD's
 * own line (first parents) that has none of them. For a commit of that line this is its parent;
 * for one that a merge brought in, what the branch was before that merge. Undefined when there is
 * none: a merge, a commit HEAD does not hold or that is not loaded, or more commits than the
 * editor takes.
 */
export function editReach(graph: HistoryGraph, shas: string | readonly string[]): EditReach | undefined {
  const { topology, refs } = unfiltered(graph);
  const wanted = typeof shas === 'string' ? [shas] : shas;
  const head = refs.head.sha ? topology.rowOfHex(refs.head.sha) : -1;
  if (head < 0 || wanted.length === 0) return undefined;
  const goals = wanted.map((sha) => topology.rowOfHex(sha));
  if (goals.some((row) => row < head || topology.parentCount(row) > 1)) return undefined;
  if (containsCommits(graph, refs.head.sha!, wanted) !== true) return undefined;

  // Which rows from HEAD down have one of them in their history, themselves included: rows list
  // children before their parents, so one pass from the oldest up tells.
  const last = Math.max(...goals);
  const holds = new Uint8Array(last - head + 1);
  for (const row of goals) holds[row - head] = 1;
  for (let row = last - 1; row >= head; row--) {
    if (holds[row - head]) continue;
    for (let k = 0, count = topology.parentCount(row); k < count; k++) {
      const parent = topology.parentRow(row, k);
      if (parent >= 0 && parent <= last && holds[parent - head]) {
        holds[row - head] = 1;
        break;
      }
    }
  }
  let base: string | null = null;
  let baseRow = -1;
  for (let row = head; ;) {
    if (topology.parentCount(row) === 0) break;
    const parent = topology.parentRow(row, 0);
    // A parent that is not loaded comes after every loaded row: it has none of them.
    if (parent < 0 || parent > last || !holds[parent - head]) {
      base = topology.oidHexOfId(topology.parentId(row, 0));
      baseRow = parent;
      break;
    }
    row = parent;
  }

  // What HEAD has and the base does not, down to where nothing of it is left to follow.
  const HEAD = 1;
  const BASE = 2;
  const seen = new Uint8Array(topology.rowCount - head);
  seen[0] = HEAD;
  if (baseRow >= 0) seen[baseRow - head]! |= BASE;
  let open = 1;
  let commits = 0;
  let merges = 0;
  for (let row = head; open > 0 && row < topology.rowCount; row++) {
    const mark = seen[row - head]!;
    if (mark === 0) continue;
    const parents = topology.parentCount(row);
    if (mark === HEAD) {
      open--;
      if (parents > 1) merges++;
      else if (++commits > EDIT_LIMIT) return undefined;
    }
    for (let k = 0; k < parents; k++) {
      const parent = topology.parentRow(row, k);
      if (parent < 0) continue;
      const before = seen[parent - head]!;
      const after = before | mark;
      if (after === before) continue;
      seen[parent - head] = after;
      if (after === HEAD) open++;
      else if (before === HEAD) open--;
    }
  }
  return { base, commits, merges };
}

/** The newest merge on HEAD's first-parent line (within the editor's reach): where amending stops. */
export function lastMerge(graph: HistoryGraph): string | undefined {
  const { topology, refs } = unfiltered(graph);
  let row = refs.head.sha ? topology.rowOfHex(refs.head.sha) : -1;
  for (let steps = 0; row >= 0 && steps <= EDIT_LIMIT; steps++) {
    const parents = topology.parentCount(row);
    if (parents > 1) return topology.oidHex(row);
    if (parents === 0) return undefined;
    row = topology.parentRow(row, 0);
  }
  return undefined;
}

/**
 * Whether a merge lies between HEAD and `sha`, a commit HEAD holds, on HEAD's own line. A rebase
 * onto `sha` then has something to do: it lays the commits after it out in a straight line
 * (git's own test for "up to date"). Undefined when the loaded rows cannot tell.
 */
export function mergeSince(graph: HistoryGraph, sha: string): boolean | undefined {
  const { topology, refs } = unfiltered(graph);
  let row = refs.head.sha ? topology.rowOfHex(refs.head.sha) : -1;
  for (let steps = 0; row >= 0 && steps <= EDIT_LIMIT; steps++) {
    if (topology.oidHex(row) === sha) return false;
    const parents = topology.parentCount(row);
    if (parents > 1) return true;
    if (parents === 0) return false;
    row = topology.parentRow(row, 0);
  }
  return undefined;
}

/**
 * A branch whose recent line of history (back to its last merge) has `sha`: where the history
 * editor would reach it. Local branches first, then the nearest tip.
 */
function branchWith(graph: HistoryGraph, sha: string): string | undefined {
  const { topology, refs } = graph;
  const goal = topology.rowOfHex(sha);
  if (goal < 0) return undefined;
  let best: { name: string; distance: number; remote: boolean } | undefined;
  for (const ref of refs.refs) {
    if ((ref.kind !== 'branch' && ref.kind !== 'remote') || ref.isHead || ref.short.endsWith('/HEAD'))
      continue;
    const remote = ref.kind === 'remote';
    let row = topology.rowOfHex(ref.target);
    for (let distance = 0; row >= 0 && row <= goal && distance < EDIT_LIMIT; distance++) {
      if (topology.parentCount(row) > 1) break;
      if (row === goal) {
        if (!best || (best.remote && !remote) || (best.remote === remote && distance < best.distance))
          best = { name: ref.short, distance, remote };
        break;
      }
      if (topology.parentCount(row) === 0) break;
      row = topology.parentRow(row, 0);
    }
  }
  return best?.name;
}

/** Why the history editor cannot reach `sha` (undefined when it can, see {@link editReach}). */
export function editBlocker(graph: HistoryGraph, sha: string): string | undefined {
  if (editReach(graph, sha)) return undefined;
  const contained = headContains(graph, sha);
  return (
    commonBlocker(graph, sha, 'edited') ??
    (contained
      ? `Editing reaches back ${EDIT_LIMIT.toLocaleString()} commits`
      : elsewhere(graph, sha, contained, 'edit', 'can be edited'))
  );
}

/**
 * Why staged changes cannot be amended into `sha` (undefined when they can): `amendable` is what
 * that reaches, the current branch back to its last merge (see entryPoints' `amendableHistory`).
 */
export function amendBlocker(
  graph: HistoryGraph,
  sha: string,
  amendable: { has(sha: string): boolean; readonly size: number },
): string | undefined {
  if (amendable.has(sha)) return undefined;
  const contained = headContains(graph, sha);
  const merge = contained ? lastMerge(graph) : undefined;
  return (
    commonBlocker(graph, sha, 'amended') ??
    (merge
      ? `Amending reaches back to the last merge, ${shortSha(merge)}`
      : contained
        ? `Amending reaches back ${amendable.size.toLocaleString()} commits`
        : elsewhere(graph, sha, contained, 'amend', 'since its last merge can be amended'))
  );
}

function commonBlocker(graph: HistoryGraph, sha: string, done: string): string | undefined {
  const { refs, topology } = unfiltered(graph);
  if (!refs.head.sha) return `${refs.head.branch ?? 'HEAD'} has no commits yet`;
  const row = topology.rowOfHex(sha);
  return row >= 0 && topology.parentCount(row) > 1 ? `Merge commits can’t be ${done} here` : undefined;
}

/** For a commit the current branch does not have: the branch to check out, when one is known. */
function elsewhere(
  graph: HistoryGraph,
  sha: string,
  contained: boolean | undefined,
  verb: string,
  which: string,
): string {
  const source = unfiltered(graph);
  const branch = contained === false ? branchWith(source, sha) : undefined;
  return branch
    ? `Check out ${branch} to ${verb} it`
    : `Only commits of ${source.refs.head.branch ?? 'HEAD'} ${which}`;
}

/**
 * Where to read history from so that it has `sha`: what is checked out when that has the commit;
 * else the main branch, the nearest local branch, or the nearest remote one; the commit itself
 * where none does. `containing` is what git said has the commit, once it was asked: without it the
 * loaded rows tell, which a view of some commits only (a file's history) cannot always.
 */
export function historyScope(graph: HistoryGraph, sha: string, containing?: readonly RefInfo[]): RefScope {
  const { topology, refs, view } = unfiltered(graph);
  const head: RefScope = { type: 'head' };
  if (view?.scope.type === 'head' && !view.extra?.length) return head;
  // Which rows have the commit in their history: children come before their parents.
  const goal = topology.rowOfHex(sha);
  const holds = new Uint8Array(goal + 1);
  if (goal >= 0) holds[goal] = 1;
  for (let row = goal - 1; row >= 0; row--) {
    for (let k = 0, count = topology.parentCount(row); k < count && !holds[row]; k++) {
      const parent = topology.parentRow(row, k);
      if (parent >= 0 && parent <= goal && holds[parent]) holds[row] = 1;
    }
  }
  const has = (tip: string): boolean => holds[topology.rowOfHex(tip)] === 1;
  const said = new Set(containing?.map((ref) => ref.name));
  if (refs.head.sha && (has(refs.head.sha) || containing?.some((ref) => ref.isHead))) return head;

  let best: { readonly ref: RefInfo; readonly rank: number; readonly row: number } | undefined;
  for (const ref of refs.refs) {
    if ((ref.kind !== 'branch' && ref.kind !== 'remote') || ref.short.endsWith('/HEAD')) continue;
    if (!said.has(ref.name) && !has(ref.target)) continue;
    const rank = ref.kind === 'remote' ? 2 : ref.short === refs.trunk ? 0 : 1;
    // The nearest tip is the lowest of those above the commit.
    const row = topology.rowOfHex(ref.target);
    if (!best || rank < best.rank || (rank === best.rank && row > best.row)) best = { ref, rank, row };
  }
  return { type: 'refs', refs: [best ? distinctRefName(best.ref, refs.refs) : sha] };
}
