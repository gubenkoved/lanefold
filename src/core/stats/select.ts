import { dateRangeOf, type CivilRange } from '../../shared/historyFilter';
import type { SearchQuery } from '../../shared/models';
import type { SearchExpression } from '../../shared/searchExpression';
import { personKey, type DateBasis } from '../../shared/stats';
import { CanonicalNames, firstPosition, folderOf, type PreparedScope } from './aggregate';
import type { ZoneCalendar } from './calendar';
import type { CommitStore, LineStore } from './store';

const DAY = 86400;

/** Compare civil times directly. No ambiguous conversion of a repeated local hour to UTC. */
function contains(span: CivilRange, time: number, calendar: ZoneCalendar): boolean {
  const local = time + calendar.offsetAt(time) * 60;
  return local >= span.from && local < span.until;
}

export function selection(query: SearchQuery, plan?: Plan) {
  const authored = query.authored && dateRangeOf(query.authored);
  const committed = query.committed && dateRangeOf(query.committed);
  const basis = plan?.bounds?.basis ?? (authored ? 'authored' : 'committed');
  const range = plan?.bounds?.range ?? authored ?? committed;
  const kind = query.is?.[0];
  const paths = query.hotspot || query.folder;
  const window = query.counted?.[0] ?? 'latest';
  if (query.counted?.length && query.counted.length > 1) throw new Error('Choose one line counting window.');
  const runs =
    window === 'latest' || window === 'all'
      ? []
      : window.split(',').map((part) => {
          const match = /^(?:(\d+)\.\.)?(\d+)$/.exec(part);
          if (!match) throw new Error('Use counted:latest, counted:all or a positive commit count.');
          const from = Number(match[1] ?? 1),
            to = Number(match[2]);
          if (from < 1 || to < from || !Number.isSafeInteger(to))
            throw new Error('Invalid line counting range.');
          return { from, to };
        });
  const size = window === 'all' ? Infinity : (runs.at(-1)?.to ?? 'latest');
  if (runs.some((run, i) => i > 0 && runs[i - 1]!.to >= run.from))
    throw new Error('Line counting ranges must be ordered and separate.');
  const predicate: Predicate =
    plan?.predicate ??
    ((calendar, commits) => {
      const people =
        query.contributor && new Set(query.contributor.map((name) => commits.personId(personKey(name))));
      return (id: number) => {
        if (people && !people.has(commits.personOf(id))) return false;
        if (kind && commits.isMerge(id) !== (kind === 'merge')) return false;
        if (authored && !contains(authored, commits.time[id]!, calendar)) return false;
        if (committed && !contains(committed, commits.commitTime[id]!, calendar)) return false;
        return true;
      };
    });
  return {
    bounds: range ? { basis, range } : undefined,
    predicate,
    timeZone: query.timeZone,
    needsLines: !!paths,
    basis,
    window: paths || query.counted ? size : undefined,
    select(
      scope: PreparedScope,
      calendar: ZoneCalendar,
      commits: CommitStore,
      lines: LineStore,
      candidates?: ReadonlySet<string>,
    ) {
      const test = predicate(calendar, commits);
      const matches: string[] = [];
      const { days, byDay, ids } = scope;
      const accept = (position: number) => {
        const id = ids[position]!;
        if (!test(id)) return;
        const sha = commits.sha(id);
        if (!candidates || candidates.has(sha)) matches.push(sha);
      };
      if (paths || query.counted) {
        const names = paths ? new CanonicalNames(lines.paths.length) : undefined;
        const files = new Set(query.hotspot),
          folders = new Set(query.folder);
        const fileIds = new Set<number>();
        const folderIds = new Set<number>();
        if (paths)
          lines.paths.forEach((path, i) => {
            if (files.has(path)) fileIds.add(i);
            if (folders.size && folders.has(folderOf(path))) folderIds.add(i);
          });
        let ordinal = 0,
          run = 0;
        for (let i = 0; i < scope.linesEnd; i++) {
          const id = ids[i]!;
          if (commits.isMerge(id)) continue;
          ordinal++;
          if (runs.length) {
            while (run < runs.length && runs[run]!.to < ordinal) run++;
            if (run >= runs.length || ordinal < runs[run]!.from) continue;
          }
          if (!names) {
            accept(i);
            continue;
          }
          const diff = lines.get(id);
          if (!diff) continue;
          const resolved = names.resolve(diff.files);
          if (files.size && !resolved.some((p) => fileIds.has(p))) continue;
          if (folders.size && !resolved.some((p) => folderIds.has(p))) continue;
          accept(i);
        }
      } else {
        const first = range ? firstPosition(scope, Math.floor(range.from / DAY)) : 0;
        const end = range ? Math.ceil(range.until / DAY) : Infinity;
        for (let i = first; i < byDay.length; i++) {
          const position = byDay[i]!;
          if (days[position]! >= end) break;
          accept(position);
        }
      }
      return matches;
    },
  } as const;
}

/** A positive date range bounds an entire AND. An OR is bounded only if all
 * arms have bounds on the same clock. NOT alone needs the full scope. */
type Bounds = { basis: DateBasis; range: CivilRange };
type Predicate = (calendar: ZoneCalendar, commits: CommitStore) => (id: number) => boolean;
interface Plan {
  bounds?: Bounds;
  predicate: Predicate;
}

function indexedPlan(node: SearchExpression): Plan | undefined {
  if (node.kind === 'term') {
    const { authored, committed, contributor, is, ...other } = node.query;
    if (Object.values(other).some((value) => value !== undefined)) return;
    if (is?.some((kind) => kind !== is[0] || (kind !== 'merge' && kind !== 'nonmerge')))
      throw new Error('Choose either is:merge or is:nonmerge.');
    const filter = selection({ authored, committed, contributor, is });
    return { predicate: filter.predicate, bounds: filter.bounds };
  }
  if (node.kind === 'not') {
    const inner = indexedPlan(node.child);
    if (!inner) return;
    return {
      predicate(calendar, commits) {
        const match = inner.predicate(calendar, commits);
        return (id) => !match(id);
      },
    };
  }
  const children: Plan[] = [];
  for (const child of node.children) {
    const plan = indexedPlan(child);
    if (!plan) return;
    children.push(plan);
  }
  const and = node.kind === 'and';
  let bounds: Bounds | undefined;
  const spans = children.flatMap((child) => child.bounds ?? []);
  if (and) {
    bounds = spans.sort((a, b) => a.range.until - a.range.from - (b.range.until - b.range.from))[0];
  } else if (spans.length === children.length && spans.every((span) => span.basis === spans[0]!.basis)) {
    bounds = {
      basis: spans[0]!.basis,
      range: {
        from: Math.min(...spans.map((s) => s.range.from)),
        until: Math.max(...spans.map((s) => s.range.until)),
      },
    };
  }
  return {
    bounds,
    predicate(calendar, commits) {
      const tests = children.map((child) => child.predicate(calendar, commits));
      return (id) => {
        for (const test of tests) if (test(id) !== and) return !and;
        return and;
      };
    },
  };
}

/** Fuse metadata-only expressions. Test integer IDs before materializing any hashes. */
export function indexedSelection(expression: SearchExpression, timeZone?: string) {
  const plan = indexedPlan(expression);
  return plan && selection({ timeZone }, plan);
}
