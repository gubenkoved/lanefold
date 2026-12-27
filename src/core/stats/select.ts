import { dateRangeOf, type CivilRange } from '../../shared/historyFilter';
import type { SearchQuery } from '../../shared/models';
import { personKey } from '../../shared/stats';
import { CanonicalNames, firstPosition, folderOf, type PreparedScope } from './aggregate';
import type { ZoneCalendar } from './calendar';
import type { CommitStore, LineStore } from './store';

const DAY = 86400;

/** Compare civil times directly. No ambiguous conversion of a repeated local hour to UTC. */
function contains(span: CivilRange, time: number, calendar: ZoneCalendar): boolean {
  const local = time + calendar.offsetAt(time) * 60;
  return local >= span.from && local < span.until;
}

export function selection(query: SearchQuery) {
  const authored = query.authored && dateRangeOf(query.authored);
  const committed = query.committed && dateRangeOf(query.committed);
  const basis = authored ? 'authored' : 'committed';
  const range = authored ?? committed;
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
  const predicate = (calendar: ZoneCalendar, commits: CommitStore) => {
    const people =
      query.contributor && new Set(query.contributor.map((name) => commits.personId(personKey(name))));
    return (id: number) => {
      if (people && !people.has(commits.personOf(id))) return false;
      if (kind && commits.isMerge(id) !== (kind === 'merge')) return false;
      if (authored && !contains(authored, commits.time[id]!, calendar)) return false;
      if (committed && !contains(committed, commits.commitTime[id]!, calendar)) return false;
      return true;
    };
  };
  return {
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
