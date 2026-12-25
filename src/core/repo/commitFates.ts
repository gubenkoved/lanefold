/*
 * What became of the commits of a branch that a rewrite replaced, as far as Lanefold knows it from
 * the edits of history it made: which commit holds the changes of each now, or that it was left
 * out. git pairs commits by what they are like, which cannot tell a commit that was folded into
 * another one from one that is gone.
 */

import type { CommitFates } from '../../shared/operations';
import type { RangeDiffPair } from '../parsers/rangeDiff';

/** An edit of history that Lanefold made, and that was not undone. */
export interface KnownEdit {
  /** Where it left the branch. */
  readonly tip: string | undefined;
  readonly fates: CommitFates;
}

export type Fate =
  /** It is `sha` now, or was folded into it. */
  { readonly kind: 'became' | 'folded'; readonly sha: string } | { readonly kind: 'dropped' | 'split' };

interface Edit {
  readonly tip: string | undefined;
  readonly became: ReadonlyMap<string, string>;
  readonly folded: ReadonlySet<string>;
  readonly split: ReadonlySet<string>;
  readonly dropped: ReadonlySet<string>;
}

/** What is known of the commits before, in a comparison with the commits `after`, up to `tip`. */
export class KnownFates {
  private readonly edits: readonly Edit[];
  private readonly found = new Map<string, Fate | undefined>();

  /** `edits`: the latest first. */
  constructor(
    edits: readonly KnownEdit[],
    private readonly after: ReadonlySet<string>,
    private readonly tip: string,
  ) {
    this.edits = edits.map(({ tip, fates }) => ({
      tip,
      became: new Map(Object.entries(fates.became)),
      folded: new Set(fates.folded),
      split: new Set(fates.split),
      dropped: new Set(fates.dropped),
    }));
  }

  /** What became of a commit, through one edit after another; undefined when that is not known. */
  of(sha: string): Fate | undefined {
    if (!this.found.has(sha)) {
      // Asked for again on the way (edits that led back to where they started): no answer there.
      this.found.set(sha, undefined);
      this.found.set(sha, this.trace(sha));
    }
    return this.found.get(sha);
  }

  private trace(sha: string): Fate | undefined {
    // A commit after that an edit made of it is all the proof there is to want.
    for (const edit of this.edits) {
      const to = edit.became.get(sha);
      if (to === undefined) continue;
      const next: Fate | undefined = this.after.has(to) ? { kind: 'became', sha: to } : this.of(to);
      const fate = next && next.kind !== 'dropped' ? step(edit, sha, next) : undefined;
      if (fate) return fate;
    }
    // Without one, it is gone if the latest edit that had it, and that led to the commits after, says so.
    const last = this.edits.find((edit) => covers(edit, sha) && this.led(edit));
    if (last?.dropped.has(sha)) return { kind: 'dropped' };
    const to = last?.became.get(sha);
    return to !== undefined && this.of(to)?.kind === 'dropped' ? { kind: 'dropped' } : undefined;
  }

  /**
   * Whether the commits after came from what an edit left. That it left a commit they still have
   * proves it only for a commit it made: one that was there before is there without it as well.
   */
  private led(edit: Edit, asked: ReadonlySet<Edit> = new Set()): boolean {
    const { tip } = edit;
    if (tip === undefined || asked.has(edit)) return false;
    if (tip === this.tip || (this.after.has(tip) && [...edit.became.values()].includes(tip))) return true;
    const seen = new Set([...asked, edit]);
    return this.edits.some((other) => other !== edit && covers(other, tip) && this.led(other, seen));
  }
}

const covers = (edit: Edit, sha: string) => edit.became.has(sha) || edit.dropped.has(sha);

/** What an edit made of a commit, with what became of the result since. */
function step(edit: Edit, sha: string, next: Exclude<Fate, { kind: 'dropped' }>): Fate | undefined {
  const folded = edit.folded.has(sha);
  // Which of the parts has the changes of a commit that was folded in before, nobody knows.
  if (edit.split.has(sha) || next.kind === 'split') return folded ? undefined : { kind: 'split' };
  if (!('sha' in next)) return undefined;
  return { kind: folded || next.kind === 'folded' ? 'folded' : 'became', sha: next.sha };
}

/** A pair as git found it, with what is known of a commit git found nothing like. */
export interface KnownPair extends RangeDiffPair {
  /** The commit after it was folded into. */
  readonly into?: string;
  readonly gone?: 'dropped' | 'split';
}

/**
 * Adds to git's pairs what is known of the commits before that have none. Where git took a commit
 * that was folded into another one for what that one was before (it may be most of it), the pair
 * goes to the one it was.
 */
export function withFates(pairs: readonly RangeDiffPair[], fates: KnownFates): KnownPair[] {
  /** What git paired with each commit after. */
  const paired = new Map(pairs.flatMap((pair) => (pair.new ? [[pair.new, pair.old] as const] : [])));
  /** Commits after with what they were before, where git has it otherwise. */
  const joined = new Map<string, string>();
  for (const { old, new: now } of pairs) {
    const fate = old && !now ? fates.of(old) : undefined;
    if (fate?.kind !== 'became' || !paired.has(fate.sha)) continue;
    const other = paired.get(fate.sha);
    const taken = other === undefined ? undefined : fates.of(other);
    if (other === undefined || (taken?.kind === 'folded' && taken.sha === fate.sha))
      joined.set(fate.sha, old!);
  }
  return pairs.flatMap((pair): KnownPair[] => {
    if (pair.new) {
      const old = joined.get(pair.new);
      return [old ? { ...pair, old, mark: '!' } : pair];
    }
    const fate = fates.of(pair.old!);
    if (!fate) return [pair];
    if (!('sha' in fate)) return [{ ...pair, gone: fate.kind }];
    if (fate.kind === 'folded') return [{ ...pair, into: fate.sha }];
    // Two commits git has unlike, and nothing known that settles it.
    if (joined.get(fate.sha) !== pair.old) return [pair];
    const freed = paired.get(fate.sha);
    return freed ? [{ mark: '<', old: freed, subject: '', into: fate.sha }] : [];
  });
}
