import type { CommitMeta } from '../../../shared/models';
import { isWorkingTreeSha } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';

export type SelectionView = 'changes' | 'compare';
export type SelectionRange =
  | { kind: 'chain'; base?: string; merge: boolean }
  | { kind: 'gap'; missing: number; span: () => readonly string[] }
  | { kind: 'hidden' | 'separate' | 'unavailable' };

/** The working tree heads an ordered selection but is never a commit. */
export function selectionLabel(selection: readonly string[], format: 'full' | 'summary' = 'full'): string {
  const tree = isWorkingTreeSha(selection[0]!);
  const count = selection.length - Number(tree);
  const commits = `${count} commit${count === 1 ? '' : 's'}`;
  if (format === 'summary') return tree ? `Working tree, ${commits}` : `${commits} selected`;
  return tree ? `${commits} and working tree` : commits;
}

export function defaultView(range: SelectionRange, selection: readonly string[]): SelectionView {
  // Comparing HEAD with the working tree is the usual way to see uncommitted changes.
  return selection.length === 2 && (range.kind !== 'chain' || isWorkingTreeSha(selection[0]!))
    ? 'compare'
    : 'changes';
}

/** Path and line histories rewrite parents in git itself. Verify their actual commit metadata. */
export function historyRange(selection: readonly string[], metas: readonly CommitMeta[]): SelectionRange {
  const parents = new Map(metas.map((m) => [m.sha, m.parents]));
  if (selection.some((sha) => !parents.has(sha))) return { kind: 'unavailable' };
  if (selection.some((sha, i) => i > 0 && parents.get(selection[i - 1]!)![0] !== sha))
    return { kind: 'hidden' };
  return {
    kind: 'chain',
    base: parents.get(selection.at(-1)!)![0],
    merge: metas.some((m) => m.parents.length > 1),
  };
}

/**
 * Follow first parents, not neighboring rows or the edges a search filter drew over hidden
 * commits. A gap can be filled only if every missing commit is selectable in this graph.
 */
export function selectionRange(model: LogModel, selection: readonly string[]): SelectionRange {
  const source = model.source ?? model;
  const topo = source.topology;
  const rows = selection.map((sha) => topo.rowOfHex(sha));
  if (rows.some((row) => row < 0)) return { kind: 'unavailable' };
  let row = rows[0]!;
  let merge = false;
  let missing = 0;
  for (const next of rows.slice(1)) {
    if (row >= next) return { kind: 'unavailable' };
    merge ||= topo.parentCount(row) > 1;
    while (row < next) {
      if (!topo.parentCount(row)) return { kind: 'separate' };
      const parent = topo.parentRow(row, 0);
      if (parent <= row || parent > next) return { kind: 'separate' };
      row = parent;
      if (row !== next) missing++;
    }
  }
  if (!missing)
    return { kind: 'chain', base: source.firstParent(row), merge: merge || topo.parentCount(row) > 1 };
  // Distant endpoints can be hundreds of thousands of commits apart. Materialize the
  // hashes only when selecting the full range (or labeling a small gap).
  const span = () => {
    const shas: string[] = [];
    for (let at = rows[0]!; ; at = topo.parentRow(at, 0)) {
      shas.push(source.sha(at));
      if (at === row) break;
    }
    return shas;
  };
  if (source !== model) {
    for (let at = rows[0]!; at < row; at = topo.parentRow(at, 0)) {
      if (model.topology.rowOfId(topo.rowId(at)) < 0) return { kind: 'hidden' };
    }
  }
  return { kind: 'gap', missing, span };
}
