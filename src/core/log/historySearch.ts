import {
  HISTORY_OPERATORS,
  hasHistoryFilter,
  type SearchQuery,
  type ViewConfig,
  type SearchResult,
} from '../../shared/models';
import type { RepoData } from '../repo/repoData';
import type { RepoStats } from '../stats/repoStats';
import { selection } from '../stats/select';

/** Names from the search box resolve only to real branches. Never interpret them as revisions,
 * ref patterns, pathspecs or command-line options. Pass the resolved object IDs to git. */
async function branchView(data: RepoData, query: SearchQuery): Promise<ViewConfig> {
  const snapshot = await data.refs({ shared: true });
  const branches = snapshot.refs.filter((ref) => ref.kind === 'branch' || ref.kind === 'remote');
  const resolve = (name: string) => {
    const exact = branches.find((ref) => ref.name === name);
    if (exact) return exact.target;
    const matches = branches.filter((ref) => ref.short === name);
    if (matches.length > 1) throw new Error('Ambiguous branch. Use its full ref name: ' + name);
    if (!matches[0]) throw new Error('Unknown branch: ' + name);
    return matches[0].target;
  };
  const include = query.branch?.map(resolve) ?? [
    ...branches.map((ref) => ref.target),
    ...snapshot.refs.filter((ref) => ref.kind === 'tag').map((ref) => ref.target),
    ...(snapshot.head.sha ? [snapshot.head.sha] : []),
  ];
  const refs = [...new Set(include), ...(query.exclude ?? []).map((name) => '^' + resolve(name))];
  return { scope: { type: 'refs', refs } };
}

/** Keep ordinary searches on their established git path. Apply constraints before any cap.
 * A generated search must never silently discard the tail of a large period. */
export async function searchHistory(
  data: RepoData,
  index: () => RepoStats,
  view: ViewConfig,
  query: SearchQuery,
  limit: number,
  signal?: AbortSignal,
): Promise<SearchResult> {
  if (!hasHistoryFilter(query))
    return data.search(view, await data.head({ shared: true }), query, limit, signal);
  for (const key of HISTORY_OPERATORS) {
    const values = query[key];
    if (
      values !== undefined &&
      (!Array.isArray(values) ||
        !values.length ||
        values.some((v) => typeof v !== 'string' || (!v && key !== 'folder')))
    )
      throw new Error('Expected a value for ' + key + '.');
  }
  if (query.is?.some((kind) => kind !== query.is![0] || (kind !== 'merge' && kind !== 'nonmerge')))
    throw new Error('Choose either is:merge or is:nonmerge.');
  const metadata =
    query.authored || query.committed || query.contributor || query.hotspot || query.folder || query.counted;
  // Validate once before a potentially expensive Git search, even if it would find nothing.
  const filter = metadata ? selection(query) : undefined;
  const branch = query.branch || query.exclude ? await branchView(data, query) : undefined;
  const all = view.scope.type === 'all' && !view.hidden?.length;
  const head = view.scope.type === 'head' && !view.extra?.length;
  const plain = (all || head) && !view.firstParent && !view.noMerges && !view.lines && !view.paths?.length;
  const git =
    !filter ||
    !plain ||
    query.text ||
    query.message ||
    query.changed ||
    query.paths ||
    query.author ||
    query.committer ||
    query.after ||
    query.before ||
    query.fetched;
  let candidates: Set<string> | undefined;
  if (git || branch) {
    const current = await data.head({ shared: true });
    const read = async (target: ViewConfig, criteria: SearchQuery) =>
      (await data.search(target, current, criteria, Infinity, signal)).shas;
    if (branch && all && plain) {
      candidates = new Set(await read(branch, query));
    } else {
      const [visible, reachable] = await Promise.all([
        git ? read(view, query) : undefined,
        branch ? read(branch, {}) : undefined,
      ]);
      candidates = new Set(visible ?? reachable);
      if (visible && reachable) {
        const inBranch = new Set(reachable);
        for (const sha of candidates) if (!inBranch.has(sha)) candidates.delete(sha);
      }
    }
  }
  if (!filter || candidates?.size === 0) return { shas: [...(candidates ?? [])], truncated: false };
  const explicit = view.scope.type === 'refs' || !!view.extra?.length;
  const shas = await index().matches(explicit ? 'refs' : head ? 'head' : 'all', filter, candidates, signal);
  return { shas, truncated: false };
}
