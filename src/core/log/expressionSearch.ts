import { followedPath, type RefsSnapshot, type SearchResult, type ViewConfig } from '../../shared/models';
import type { SearchExpression, SearchLeaf } from '../../shared/searchExpression';
import type { RepoData } from '../repo/repoData';
import type { RepoStats } from '../stats/repoStats';
import { indexedSelection } from '../stats/select';
import { pathKind, viewTip } from './follow';
import { searchHistory } from './historySearch';
import { revListArgs, viewStarts } from './revList';

/** Defer the complement to the very end. A AND NOT B only needs A and B. */
interface Matches {
  shas: Set<string>;
  negative: boolean;
}

/** Inputs are owned by this operation. Grow the larger set or shrink the smaller one. */
function combine(a: Matches, b: Matches, and: boolean): Matches {
  if (a.negative !== b.negative) {
    // A AND NOT B = A minus B. A OR NOT B = NOT (B minus A).
    const [keep, drop] = a.negative === and ? [b, a] : [a, b];
    if (drop.shas.size < keep.shas.size) {
      for (const sha of drop.shas) keep.shas.delete(sha);
    } else {
      for (const sha of keep.shas) if (drop.shas.has(sha)) keep.shas.delete(sha);
    }
    return keep;
  }
  const [small, large] = a.shas.size <= b.shas.size ? [a, b] : [b, a];
  // De Morgan's laws exchange intersection and union when both sides are negative.
  if (and !== a.negative) {
    for (const sha of small.shas) if (!large.shas.has(sha)) small.shas.delete(sha);
    return small;
  }
  for (const sha of small.shas) large.shas.add(sha);
  return large;
}

/** Fold a conjunction of independent fields into a single normal search. A repeated
 * field may have OR semantics inside a term. Paths and counting windows can change
 * the meaning of another predicate, so leave those in separate searches too. */
function singleQuery(expression: SearchExpression): SearchLeaf | undefined {
  if (expression.kind !== 'and') return;
  const fields: Record<string, unknown> = {};
  for (const child of expression.children) {
    if (child.kind !== 'term') return;
    const q = child.query;
    if (q.text || q.paths || q.hotspot || q.folder || q.counted) return;
    for (const [key, value] of Object.entries(q)) {
      if (value === undefined) continue;
      if (key in fields) return;
      fields[key] = value;
    }
  }
  return fields;
}

/** Graph options like first-parent and -L restrict which rows exist, separately
 * from Git's search criteria. Use the same traversal as log.open for these views. */
async function graphRows(data: RepoData, view: ViewConfig, refs: RefsSnapshot, signal?: AbortSignal) {
  const path = followedPath(view);
  const kind = path === undefined ? undefined : await pathKind(data.repo, viewTip(view), path);
  const names =
    path !== undefined && kind !== 'folder' && view.follow !== false
      ? data.earlierNames.recall(viewStarts(view, refs.head, refs.refs), path).names
      : undefined;
  const { args, stdin } = revListArgs(view, refs.head, 'date', {
    refs: refs.refs,
    names,
    exact: kind === 'file',
  });
  if (!args) return new Set<string>();
  const { stdout } = await data.repo.git(args, { stdin, readOnly: true, signal, label: 'Search view' });
  const rows = new Set<string>();
  for (const line of stdout.split('\n')) if (line) rows.add(line.split(' ', 1)[0]!);
  return rows;
}

/** Evaluate complete, uncapped term results, with at most one search in flight.
 * Cache only repeated leaves so large histories need not stay resident for every clause. */
export async function searchExpression(
  data: RepoData,
  index: () => RepoStats,
  view: ViewConfig,
  expression: SearchExpression,
  timeZone: string | undefined,
  regex: boolean,
  signal?: AbortSignal,
): Promise<SearchResult> {
  signal?.throwIfAborted();
  const search = async (query: SearchLeaf) => {
    const result = await searchHistory(data, index, view, { ...query, timeZone, regex }, Infinity, signal);
    signal?.throwIfAborted();
    return result.shas;
  };
  const restricted = !!(view.firstParent || view.noMerges || view.lines || view.paths?.length);
  const plainScope =
    (view.scope.type === 'head' && !view.extra?.length) ||
    (view.scope.type === 'all' && !view.hidden?.length);
  if (!restricted && plainScope) {
    const filter = indexedSelection(expression, timeZone);
    if (filter) {
      const scope = view.scope.type === 'head' ? 'head' : 'all';
      return { shas: await index().matches(scope, filter, undefined, signal), truncated: false };
    }
  }
  let snapshot: RefsSnapshot | undefined;
  const refs = async () => (snapshot ??= await data.refs({ shared: true }));
  let universe: Set<string> | undefined;
  const visible = async () =>
    (universe ??= restricted ? await graphRows(data, view, await refs(), signal) : new Set(await search({})));

  const read = async ({ hash, ...query }: SearchLeaf) => {
    const fields = Object.values(query).filter((value) => value !== undefined).length;
    if (!fields) {
      const result = new Set<string>();
      for (const sha of await visible()) if (!hash || sha.startsWith(hash)) result.add(sha);
      return result;
    }
    const result = new Set(await search(query));
    if (hash) {
      for (const sha of result) if (!sha.startsWith(hash)) result.delete(sha);
    } else if (query.text && fields === 1) {
      // As in the log, a bare word can also identify a commit by hash, branch or tag.
      const word = query.text;
      if (/^[0-9a-f]{7,64}$/i.test(word)) {
        const prefix = word.toLowerCase();
        for (const sha of await visible()) if (sha.startsWith(prefix)) result.add(sha);
      }
      for (const ref of (await refs()).refs) {
        if (ref.short !== word && !ref.short.endsWith('/' + word)) continue;
        if ((view.scope.type === 'all' && !view.hidden?.length) || (await visible()).has(ref.target))
          result.add(ref.target);
      }
    }
    return result;
  };

  const seen = new Set<string>();
  const repeated = new Map<string, Set<string> | undefined>();
  const count = (node: SearchExpression): void => {
    if (node.kind === 'not') count(node.child);
    else if (node.kind === 'term') {
      const key = JSON.stringify(node.query);
      if (seen.has(key)) repeated.set(key, undefined);
      seen.add(key);
    } else node.children.forEach(count);
  };

  const evaluate = async (node: SearchExpression): Promise<Matches> => {
    signal?.throwIfAborted();
    if (node.kind === 'term') {
      const key = JSON.stringify(node.query);
      if (!repeated.has(key)) return { shas: await read(node.query), negative: false };
      const cached = repeated.get(key) ?? (await read(node.query));
      repeated.set(key, cached);
      return { shas: new Set(cached), negative: false };
    }
    if (node.kind === 'not') {
      const result = await evaluate(node.child);
      result.negative = !result.negative;
      return result;
    }
    let merged = await evaluate(node.children[0]!);
    for (let i = 1; i < node.children.length; i++)
      merged = combine(merged, await evaluate(node.children[i]!), node.kind === 'and');
    return merged;
  };

  const direct = singleQuery(expression);
  if (!direct) count(expression);
  const result = direct ? { shas: await read(direct), negative: false } : await evaluate(expression);
  signal?.throwIfAborted();
  const matches =
    result.negative || restricted
      ? combine({ shas: await visible(), negative: false }, result, true)
      : result;
  signal?.throwIfAborted();
  return { shas: [...matches.shas], truncated: false };
}
