import { useMemo } from 'react';
import { searchTerm } from '../../../shared/historyFilter';
import type { RefInfo } from '../../../shared/models';
import { exactPath } from '../../../shared/pathspec';
import { SharedReads } from '../../../shared/sharedReads';
import { isoDate } from '../../../shared/time';
import type { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { useQuery } from '../../state/queries';

export interface SearchValue {
  readonly token: string;
  readonly label: string;
}

const LIMIT = 8;
const files = new SharedReads<readonly string[]>(32);

/** Construct the presets in the viewer's calendar. Local midnight can be 23 or 25 hours away. */
export function dateValues(key: string, partial: string, today: Date): SearchValue[] {
  const year = today.getFullYear();
  const month = today.getMonth();
  const day = today.getDate();
  const at = (offset: number) => isoDate(new Date(year, month, day + offset).getTime() / 1000);
  const monday = -((today.getDay() + 6) % 7);
  const values = [
    [at(0), 'Today'],
    [at(-1), 'Yesterday'],
    [at(monday) + '..' + at(monday + 6), 'This week'],
    [at(monday - 7) + '..' + at(monday - 1), 'Last week'],
    [at(-29) + '..' + at(0), 'Last 30 days'],
    [at(0).slice(0, 7), 'This month'],
    [at(-day).slice(0, 7), 'Last month'],
    [String(year), 'This year'],
  ] as const;
  return values
    .filter(([value]) => value.startsWith(partial))
    .map(([value, label]) => ({ token: searchTerm(key, value), label }));
}

/** Prefer short names. An ambiguous local/remote pair needs fully qualified refs. */
export function branchValues(refs: readonly RefInfo[], key: string, partial: string): SearchValue[] {
  const needle = partial.toLowerCase();
  const qualified = needle.startsWith('refs/');
  const names = new Map<string, string>();
  const choices = new Map<string, RefInfo>();
  for (const ref of refs) {
    if (ref.kind === 'tag' || ref.name.endsWith('/HEAD')) continue;
    if (!names.has(ref.short) && choices.size >= LIMIT) continue;
    if (!(qualified ? ref.name : ref.short).toLowerCase().includes(needle)) continue;
    const known = names.get(ref.short);
    names.set(ref.short, known === undefined || known === ref.name ? ref.name : '');
    if (choices.size < LIMIT && !choices.has(ref.name)) choices.set(ref.name, ref);
  }
  return [...choices.values()].map((ref) => ({
    token: searchTerm(key, !qualified && names.get(ref.short) === ref.name ? ref.short : ref.name),
    label: ref.isHead ? 'Current branch' : ref.kind === 'remote' ? 'Remote branch' : 'Local branch',
  }));
}

/** Only inspect metadata the graph already has. Never request another page to complete a name. */
function people(model: LogModel, key: string, partial: string): SearchValue[] {
  const choices = new Map<string, SearchValue>();
  const needle = partial.toLowerCase();
  for (let i = 0; i < Math.min(250, model.topology.rowCount) && choices.size < LIMIT; i++) {
    const meta = model.metaAt(i);
    if (!meta) continue;
    const name = key === 'committer' ? meta.committer : meta.author;
    const email = key === 'committer' ? meta.committerEmail : meta.authorEmail;
    const byName = name && name.toLowerCase().includes(needle);
    if (!byName && !email.toLowerCase().includes(needle)) continue;
    const value =
      key === 'contributor' ? name || '<' + email + '>' : byName && !name.includes('"') ? name : email;
    if (!value) continue;
    const token = searchTerm(key === '@' ? 'author' : key, value);
    if (!choices.has(token)) choices.set(token, { token, label: value === email ? name : email });
  }
  return [...choices.values()];
}

/** A chosen file is literal. Hotspot names go to the index directly, bypassing Git pathspecs. */
export function fileValue(key: string, path: string): SearchValue {
  return { token: searchTerm(key, key === 'hotspot' ? path : exactPath(path)), label: 'File' };
}

/** Only paths need the host. Delay the tree walk, share it per immutable tree and
 * prefix, and never display results for a previous repository, tip or input. */
export function useSearchValues(
  model: LogModel | undefined,
  key: string,
  partial: string,
): readonly SearchValue[] {
  const { rpc } = useHost();
  const repoId = model?.repoId;
  const commit = model?.outdated ? undefined : model?.refs.head.sha;
  const needle = partial.trim().toLowerCase();
  const pathKey = key === 'file' || key === 'path' || key === 'f' || key === 'hotspot';
  const request =
    pathKey && repoId && commit && needle.length >= 2 && needle.length <= 400
      ? JSON.stringify([repoId, commit, needle])
      : undefined;
  const paths = useQuery(request, async (signal) => {
    if (!request || !repoId || !commit) return [];
    return files.read(
      request,
      async (stop) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 240);
          stop.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(stop.reason);
            },
            { once: true },
          );
        });
        const { entries } = await rpc.call(
          'tree.find',
          { repoId, commit, query: needle, limit: LIMIT },
          { signal: stop },
        );
        return entries.map((entry) => entry.path);
      },
      signal,
    );
  });
  const refs = model?.outdated ? undefined : model?.refs.refs;
  const branches = useMemo(
    () => (refs && (key === 'branch' || key === 'exclude') ? branchValues(refs, key, partial) : undefined),
    [key, partial, refs],
  );
  if (branches) return branches;
  if (key === 'is' || key === 'counted') {
    const choices: [string, string][] =
      key === 'is'
        ? [
            ['merge', 'Merge commits'],
            ['nonmerge', 'Non-merge commits'],
          ]
        : [
            ['latest', 'Latest non-merge commits'],
            ['all', 'All non-merge commits'],
          ];
    return choices.flatMap(([value, label]) =>
      value.startsWith(needle) ? [{ token: searchTerm(key, value), label }] : [],
    );
  }
  if (key === 'authored' || key === 'committed') return dateValues(key, partial, new Date());
  if (!model || model.outdated) return [];
  if (key === 'author' || key === 'a' || key === '@' || key === 'committer' || key === 'contributor')
    return people(model, key, partial);
  if (pathKey && !paths.loading && paths.data) return paths.data.map((path) => fileValue(key, path));
  return [];
}
