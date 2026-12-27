import { useEffect, useMemo, useState } from 'react';
import { FETCHED_LAST, hasHistoryFilter, parseSearch, type ViewConfig } from '../../../shared/models';
import { completedSearch } from '../../../shared/searchTerms';
import { parseExpression, type SearchExpression, type SearchLeaf } from '../../../shared/searchExpression';
import { LogModel } from '../../graph/logModel';
import { SearchMarks, type FoundCommits } from '../../graph/searchMarks';
import { useHost } from '../../hostContext';
import { useQuery, useRepoVersion } from '../../state/queries';
import { useModelPhase } from './parts';

export interface SearchMatches {
  readonly shas: ReadonlySet<string>;
  /** More commits match than were returned. */
  readonly truncated: boolean;
}

const SEARCH_LIMIT = 5000;
/** What a fetch brought is found at once, however much it is: as many as the host gives. */
const FETCHED_LIMIT = 20_000;
const DEBOUNCE_MS = 220;
/** A search for what commits changed reads every commit: it waits for a longer pause in the typing. */
const CONTENT_DEBOUNCE_MS = 500;

/** Negated clauses affect membership but should never paint positive matches. */
function searchPlan(
  text: string,
  regex: boolean,
): {
  query: SearchLeaf;
  expression?: string;
  fetched?: boolean;
  error?: string;
} {
  try {
    const tree = parseExpression(text, regex);
    if (tree.kind === 'term') return { query: tree.query, fetched: tree.query.fetched };
    const highlights: SearchLeaf[] = [];
    let fetched = false;
    function visit(node: SearchExpression, positive: boolean) {
      if (node.kind === 'term') {
        if (node.query.fetched) fetched = true;
        if (positive) highlights.push(node.query);
      } else if (node.kind === 'not') visit(node.child, !positive);
      else for (const child of node.children) visit(child, positive);
    }
    visit(tree, true);
    return { query: { highlights }, expression: text, fetched };
  } catch (error) {
    return { query: {}, error: (error as Error).message };
  }
}

/**
 * The log's search box: parses operators, asks git for message/author/path/date matches and for
 * the commits that changed some text, and resolves hashes locally against the loaded history.
 * Results refresh with the history. A search still running when the query changes, or when the
 * view goes away, is cancelled (git is stopped).
 * `repoIds`: the repositories searched (a log of several finds the matches of every one).
 * `initialText`: the search the view opens with (it runs as soon as the history is loaded).
 * `regex`: the words are regular expressions (the box's switch).
 */
export function useLogSearch(
  repoId: string,
  view: ViewConfig,
  source: LogModel | undefined,
  repoIds: readonly string[] = [repoId],
  initialText = '',
  regex = false,
) {
  const host = useHost();
  const [text, setText] = useState(initialText);
  const trimmed = useMemo(() => completedSearch(text), [text]);
  const [debounced, setDebounced] = useState(trimmed);
  const phase = useModelPhase(source);

  useEffect(() => {
    const wait = !trimmed ? 0 : /(?:^|[\s(])changed:/i.test(trimmed) ? CONTENT_DEBOUNCE_MS : DEBOUNCE_MS;
    const timer = setTimeout(() => setDebounced(trimmed), wait);
    return () => clearTimeout(timer);
  }, [trimmed]);

  const ready = !!source && phase === 'ready';
  // Another fetch brought something: what the last one brought is another search then.
  const fetches = useRepoVersion(host.rpc, repoIds, ['lastFetch']);
  // The same words are another search as regular expressions.
  const plan = useMemo(() => searchPlan(debounced, regex), [debounced, regex]);
  const parsed = plan.query;
  const asked = `${regex ? 'regex' : 'words'}\0${debounced}${plan.fetched ? `\0${fetches}` : ''}`;
  const key = debounced && ready && !plan.error ? `${source.id}\0${asked}` : undefined;
  const result = useQuery<SearchMatches>(key, async (signal) => {
    const { hash, highlights: _highlights, ...filters } = parsed;
    const query = {
      ...filters,
      regex: regex || undefined,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    const structured = !!plan.expression || hasHistoryFilter(query);
    let shas: Set<string> | undefined;
    let truncated = false;
    const needsGit = !!(
      query.text ||
      query.author ||
      query.message ||
      query.changed ||
      query.paths ||
      query.after ||
      query.before ||
      query.fetched ||
      structured
    );
    const limit = query.fetched ? FETCHED_LIMIT : SEARCH_LIMIT;
    if (needsGit) {
      const settled = await Promise.allSettled(
        repoIds.map((id) =>
          host.rpc.call(
            'log.search',
            { repoId: id, view, query, expression: plan.expression, limit },
            { signal },
          ),
        ),
      );
      // A repository that cannot be searched does not hide the others' matches.
      const found = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      if (found.length === 0 && settled[0]?.status === 'rejected') throw settled[0].reason;
      shas = new Set(found.flatMap((result) => result.shas));
      truncated = found.some((result) => result.truncated);
    }
    // "#abc123" narrows to that commit; plain text that looks like a hash also finds it.
    const hashLike =
      hash ?? (!structured && query.text && /^[0-9a-f]{7,64}$/i.test(query.text) ? query.text : undefined);
    if (hashLike && source) {
      const byHash = source.rowsWithPrefix(hashLike, 200).map((row) => source.sha(row));
      if (hash) shas = shas ? new Set(byHash.filter((sha) => shas!.has(sha))) : new Set(byHash);
      else {
        shas ??= new Set();
        for (const sha of byHash) shas.add(sha);
      }
    }
    // A branch or tag name finds the commit it points at ("main", "v1.0").
    const refName = query.text?.trim();
    if (refName && source && !structured) {
      for (const ref of source.refs.refs) {
        if (ref.short === refName || ref.short.endsWith(`/${refName}`)) (shas ??= new Set()).add(ref.target);
      }
    }
    if (
      structured &&
      source &&
      shas &&
      (view.firstParent || view.lines || view.noMerges || view.paths?.length)
    )
      shas = new Set(source.rowsOf(shas).keys());
    return { shas: shas ?? new Set(), truncated };
  });

  const active = debounced !== '' && trimmed !== '';
  // While the same query runs again (the history reloaded), its last matches stay shown.
  const [last, setLast] = useState<{ query: string; matches: SearchMatches } | undefined>(undefined);
  const fresh = active && !result.loading ? result.data : undefined;
  if (fresh && (last?.matches !== fresh || last.query !== asked)) setLast({ query: asked, matches: fresh });
  const kept = active && !result.error && last?.query === asked ? last.matches : undefined;
  const matches = fresh ?? kept;

  // Matches survive ref moves, but a replacement or a new mailmap can change a known commit.
  const { rpc } = host;
  const metadataVersion = useRepoVersion(rpc, repoIds, ['history', 'mailmap', 'config']);
  const marks = useMemo(
    () => (debounced ? new SearchMarks({ ...parsed, regex: regex || undefined }, rpc) : undefined),
    // A changed identity invalidates the marks cached inside SearchMarks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [debounced, parsed, regex, rpc, metadataVersion],
  );
  // Another search, or none: what is still read for this one stops.
  useEffect(() => () => marks?.stop(), [marks]);
  const shas = matches?.shas;
  const found = useMemo<FoundCommits | undefined>(
    () => (shas && marks ? { shas, marks } : undefined),
    [shas, marks],
  );
  /** What was typed when what the last fetch brought took its place: ending that brings it back. */
  const [behind, setBehind] = useState('');
  const [timesShown, setTimesShown] = useState(0);
  return {
    text,
    setText,
    /** Searches for what the last fetch brought, until the search is ended. */
    showFetched() {
      if (!parseSearch(text).fetched) setBehind(text);
      setText(FETCHED_LAST);
      setTimesShown((times) => times + 1);
    },
    /** Counts the times it was asked for: each goes to the first of them. */
    timesShown,
    /** Ends the search. */
    end() {
      setText(parseSearch(text).fetched ? behind : '');
      setBehind('');
    },
    /** The query the matches are for (debounced). */
    query: active ? debounced : '',
    /** The query is being typed or run. */
    pending: trimmed !== debounced || (active && result.loading) || (active && !ready),
    /** git is running the search (for what commits changed, that takes a while). */
    searching: active && result.loading,
    matches,
    /** The commits it found and where it matched them, for the rows and the details to mark. */
    found,
    error: active ? (plan.error ?? result.error) : undefined,
  };
}

/**
 * Where the arrows are among the matches: the commit they went to last. It keeps its place when the
 * history reloads and the same query finds more, or less. The index is -1 when they are at none.
 */
export function useMatchPlace(
  model: LogModel | undefined,
  matches: SearchMatches | undefined,
  query: string,
): readonly [index: number, goTo: (sha: string) => void] {
  const [at, setAt] = useState<{ query: string; sha: string } | undefined>(undefined);
  const phase = useModelPhase(model);
  const index = useMemo(() => {
    // (Rows of a history that is still being read: once it is there.)
    if (!phase || !model || !matches || !at || at.query !== query) return -1;
    const rows = model.rowsOf(matches.shas);
    const row = rows.get(at.sha);
    if (row === undefined) return -1;
    let before = 0;
    for (const other of rows.values()) if (other < row) before++;
    return before;
  }, [at, model, phase, matches, query]);
  return [index, (sha) => setAt({ query, sha })];
}

/** A model showing only the matches (graph kept connected), or undefined when not filtering. */
export function useFilteredModel(
  source: LogModel | undefined,
  matches: SearchMatches | undefined,
  enabled: boolean,
): LogModel | undefined {
  const phase = useModelPhase(source);
  const filtered = useMemo(() => {
    if (!enabled || !source || !matches || phase !== 'ready') return undefined;
    const keep = new Uint8Array(source.topology.rowCount);
    for (const row of source.rowsOf(matches.shas).values()) keep[row] = 1;
    return LogModel.derive(source, keep);
  }, [enabled, source, matches, phase]);
  // While a reload streams in, the last filtered graph stays up rather than the whole history.
  const [kept, setKept] = useState<LogModel | undefined>(undefined);
  if (filtered && filtered !== kept) setKept(filtered);
  else if (!enabled && kept) setKept(undefined);
  // A filtered model is disposed once it is no longer the one kept (or on unmount).
  useEffect(() => () => kept?.dispose(), [kept]);
  if (!enabled) return undefined;
  return filtered ?? (matches ? kept : undefined);
}
