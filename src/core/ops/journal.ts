/*
 * The journal of operations Lanefold ran: what Undo and Redo step through, what a stopped
 * operation needs to be journaled once it finishes, and how both are kept.
 */

import { randomUUID } from 'node:crypto';
import { isObjectId } from '../../shared/oid';
import type {
  CommitFates,
  JournalEntry,
  OperationKind,
  OperationPlan,
  RefState,
  WorkState,
} from '../../shared/operations';
import { groupRewrite, splitCommits } from '../../shared/rewrite';
import { validateRefName } from '../git/args';
import { isFilePath } from '../repo/lineStaging';
import type { StopRecord } from './opState';
import type { PlanRecord } from './planner';
import { diffRefStates, shortRef } from './refState';

export const JOURNAL_LIMIT = 50;

/**
 * An operation git stopped in the middle of (conflicts, an edit stop). It becomes a journal
 * entry once it finishes, so a single Undo reverts all of it.
 */
export interface PendingEntry {
  readonly title: string;
  readonly kind: OperationKind;
  readonly time: number;
  readonly before: RefState;
  /** The stopped operation (see `operationOrigin`): another one in progress is not this one. */
  readonly origin?: string;
  readonly snapshot?: string;
  /** History edits: what is needed to tell which commit each original commit became. */
  readonly rewrite?: {
    /** The commit the resulting commits sit on: what the edit started after, or was rebased onto. */
    readonly base: string | null;
    /** Original commits per resulting commit (head first), oldest group first. */
    readonly groups: readonly (readonly string[])[];
    readonly authors: Readonly<Record<string, { readonly name: string; readonly time: number }>>;
    /** Commits split into parts (each may become several commits). */
    readonly splits?: readonly string[];
    /** A commit made of what a merge changed itself: the merge it stands for. */
    readonly merges?: Readonly<Record<string, string>>;
    /** Commits it leaves out (see `CommitFates.dropped`). */
    readonly dropped?: readonly string[];
    /**
     * The steps done and left as Lanefold saw them last (see `stepsTaken`). None once a step was
     * skipped or taken elsewhere: what became of its commits is not known for certain then.
     */
    readonly steps?: string;
  };
  /** It lays merges out in a straight line where they are: the files should end up the same. */
  readonly flattens?: boolean;
  /** Other branches the operation moves along (`--update-refs`): Undo puts them back too. */
  readonly moves?: readonly string[];
  /** The stash holding the changes it set aside: they come back once it is done or aborted. */
  readonly carried?: string;
  /** The commit the branch's new commits sit on (see `JournalEntry.onto`). */
  readonly onto?: string;
}

export interface Journal {
  /** Names the refs that keep this journal's snapshots (one journal per workspace). */
  id?: string;
  undo: JournalEntry[];
  redo: JournalEntry[];
  pending?: PendingEntry;
  stop?: StopRecord;
}

export interface JournalStore {
  load(): Journal | undefined;
  save(journal: Journal): void;
}

/** Checks a journal read back from storage: it may come from an older version, or worse. */
export function validJournal(value: unknown): Journal | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { id, undo, redo, pending, stop } = value as Record<string, unknown>;
  const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object';
  const optional = (x: unknown, check: (y: unknown) => boolean) => x === undefined || check(x);
  const refState = (x: unknown): boolean => {
    if (!record(x)) return false;
    const { branch, head, refs } = x;
    return (
      optional(branch, (b) => typeof b === 'string' && !b.startsWith('-')) &&
      optional(head, isObjectId) &&
      record(refs) &&
      Object.entries(refs).every(
        ([name, target]) => /^refs\/(?:heads|tags)\/[^-]/.test(name) && isObjectId(target),
      )
    );
  };
  const workState = (x: unknown): boolean =>
    record(x) && isObjectId(x.worktree) && /^[0-9a-f]{64}$/.test(String((x as Partial<WorkState>).index));
  // Written back into git's settings by Undo: branch names that are names, and pairs of text.
  const branchSettings = (x: unknown): boolean =>
    record(x) &&
    Object.entries(x).every(
      ([branch, pairs]) =>
        validateRefName(branch) === undefined &&
        Array.isArray(pairs) &&
        pairs.every(
          (pair) =>
            Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === 'string'),
        ),
    );
  const commits = (x: unknown): boolean => Array.isArray(x) && x.every(isObjectId);
  const fates = (x: unknown): boolean =>
    record(x) &&
    record(x.became) &&
    Object.entries(x.became).every((pair) => pair.every(isObjectId)) &&
    [x.folded, x.split, x.dropped].every(commits);
  const entry = (x: unknown): x is JournalEntry =>
    record(x) &&
    typeof x.id === 'string' &&
    typeof x.title === 'string' &&
    refState(x.before) &&
    refState(x.after) &&
    optional(x.snapshot, isObjectId) &&
    optional(x.onto, isObjectId) &&
    optional(x.paths, (p) => Array.isArray(p) && p.every((path) => typeof path === 'string')) &&
    optional(x.stoppedTracking, (p) => Array.isArray(p) && p.every(isFilePath)) &&
    optional(x.mixedReset, (flag) => typeof flag === 'boolean' && x.kind === 'reset') &&
    optional(x.cleaned, (flag) => typeof flag === 'boolean') &&
    optional(x.afterFiles, workState) &&
    optional(
      x.checkoutReview,
      (paths) =>
        x.kind === 'checkout' &&
        Array.isArray(paths) &&
        paths.length > 0 &&
        paths.every(isFilePath) &&
        record(x.stash) &&
        isObjectId(x.stash.created) &&
        isObjectId(x.snapshot) &&
        workState(x.afterFiles),
    ) &&
    optional(x.keepFiles, (keep) => typeof keep === 'boolean') &&
    optional(x.branchSettings, branchSettings) &&
    optional(x.fates, fates) &&
    optional(
      x.stash,
      (stash) =>
        record(stash) &&
        optional(stash.created, isObjectId) &&
        optional(
          stash.removed,
          (removed) =>
            record(removed) &&
            isObjectId(removed.sha) &&
            optional(removed.below, (below) => Number.isInteger(below) && (below as number) >= 0),
        ),
    );
  const list = (x: unknown): x is JournalEntry[] => Array.isArray(x) && x.every(entry);
  if (!list(undo) || !list(redo)) return undefined;
  return {
    id: typeof id === 'string' ? id : undefined,
    undo,
    redo,
    pending:
      record(pending) &&
      typeof pending.title === 'string' &&
      refState(pending.before) &&
      optional(pending.snapshot, isObjectId) &&
      optional(pending.onto, isObjectId) &&
      optional(pending.carried, isObjectId)
        ? (pending as unknown as PendingEntry)
        : undefined,
    stop: record(stop) && workState(stop.files) ? (stop as unknown as StopRecord) : undefined,
  };
}

/**
 * The journal entry of a stopped operation that finished. Undo restores what it changed: HEAD
 * and the branch it ran on. Refs made or moved meanwhile (by anyone) are not Undo's to touch.
 */
export function entryFrom(pending: PendingEntry, after: RefState): JournalEntry {
  const { title, kind, before: started, snapshot, onto } = pending;
  const refs = { ...after.refs };
  const branch = started.branch ? `refs/heads/${started.branch}` : undefined;
  // The branch it ran on, and the branches it moved along with it.
  for (const ref of [...(branch ? [branch] : []), ...(pending.moves ?? [])]) {
    if (!ref.startsWith('refs/heads/')) continue;
    const value = started.refs[ref];
    if (value) refs[ref] = value;
    else delete refs[ref];
  }
  const before: RefState = { branch: started.branch, head: started.head, refs };
  return { id: randomUUID(), title, kind, time: Date.now(), before, after, snapshot, onto };
}

/** Branches a plan moves besides the one checked out (a history edit's `--update-refs`). */
export function movedAlong(plan: OperationPlan, before: RefState): string[] | undefined {
  const checkedOut = before.branch ? `refs/heads/${before.branch}` : undefined;
  const moves = plan.changes
    .map((change) => change.ref)
    .filter((ref) => ref.startsWith('refs/heads/') && ref !== checkedOut);
  return moves.length > 0 ? moves : undefined;
}

/** The part of a history edit plan needed after it finishes. */
export function rewriteInfo(record: PlanRecord): NonNullable<PendingEntry['rewrite']> {
  const rewrite = record.rewrite!;
  const authors: Record<string, { name: string; time: number }> = {};
  const merges: Record<string, string> = {};
  for (const commit of rewrite.range.commits) {
    authors[commit.sha] = { name: commit.authorName, time: commit.authorTime };
    if (commit.fromMerge) merges[commit.sha] = commit.fromMerge.merge;
  }
  const groups = groupRewrite(rewrite.entries).map((group) => [
    group.head.sha,
    ...group.members.map((m) => m.sha),
  ]);
  const kept = new Set([...groups.flat(), ...(rewrite.range.alreadyThere ?? [])]);
  return {
    base: rewrite.range.onto?.sha ?? rewrite.range.base,
    groups,
    authors,
    splits: splitCommits(rewrite.entries),
    merges,
    dropped: rewrite.range.commits.map((commit) => commit.sha).filter((sha) => !kept.has(sha)),
  };
}

/** What a finished history edit made of its commits; `became`: the commit each of them became. */
export function commitFates(
  { groups, splits = [], dropped = [], merges = {} }: NonNullable<PendingEntry['rewrite']>,
  became: Readonly<Record<string, string>>,
): CommitFates {
  const named = (shas: readonly string[]) => shas.map((sha) => merges[sha] ?? sha);
  return {
    became: Object.fromEntries(Object.entries(became).filter(([from, to]) => from !== to)),
    folded: named(groups.flatMap((group) => group.slice(1))),
    split: named(splits),
    dropped: named(dropped),
  };
}

/** The branch names of a pure rename between two states (one ref gone, one ref new, same value). */
export function renamedBranches(from: RefState, to: RefState): { from: string; to: string } | undefined {
  const changes = diffRefStates(from, to);
  const gone = changes.find((c) => c.from && !c.to && c.ref.startsWith('refs/heads/'));
  const added = changes.find((c) => !c.from && c.to && c.ref.startsWith('refs/heads/'));
  if (changes.length !== 2 || !gone || !added || gone.from !== added.to) return undefined;
  return { from: shortRef(gone.ref), to: shortRef(added.ref) };
}
