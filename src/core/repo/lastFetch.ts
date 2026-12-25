/*
 * What the last fetch brought, to find it again. Not a list of its commits, which can be thousands:
 * where the remotes' branches came to be, and where what was here already begins. Git lists the
 * commits between the two whenever they are asked for, without those that are gone by then.
 */

import { isObjectId } from '../../shared/oid';
import { Emitter, type Disposable } from '../util/emitter';
import type { Repository } from './repository';

/** The commits a fetch brought: all that `tips` reach and `known` do not. */
interface Fetched {
  /** How many they were when they came. */
  readonly count: number;
  readonly tips: readonly string[];
  /** The commits that were here and that the new ones follow. */
  readonly known: readonly string[];
}

/** Where it is kept between sessions (the workspace's storage). */
export interface LastFetchStore {
  load(): unknown;
  save(value: unknown): void;
}

/** More tips than this, in all, are kept in memory only: storage is not for megabytes. */
const STORED_MAX = 10_000;

interface Stored extends Fetched {
  readonly v: 1;
}

const areObjectIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(isObjectId);

function isStored(value: unknown): value is Stored {
  if (typeof value !== 'object' || value === null) return false;
  const { v, count, tips, known } = value as Partial<Stored>;
  return v === 1 && typeof count === 'number' && areObjectIds(tips) && areObjectIds(known);
}

/**
 * Where every branch, remote branch and tag points, by full name: read before a fetch, to tell
 * afterwards what it brought. Symbolic refs (origin/HEAD) only follow the others.
 */
export async function readTips(
  repo: Repository,
  under: readonly string[] = ['refs/heads', 'refs/remotes', 'refs/tags'],
): Promise<Map<string, string>> {
  const { stdout } = await repo.git(
    ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', ...under],
    { readOnly: true, background: true, label: 'Branches and tags' },
  );
  const tips = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const [name, object, symref] = line.split('\0');
    if (name && object && !symref) tips.set(name, object);
  }
  return tips;
}

/** The commits `tips` reach and `known` do not (and, with `boundary`, "-" and each known one they follow). */
async function readBetween(
  repo: Repository,
  tips: readonly string[],
  known: Iterable<string>,
  options: { readonly boundary?: boolean; readonly signal?: AbortSignal } = {},
): Promise<string[]> {
  const { stdout } = await repo.git(
    // One that is gone by now (rewritten or pruned, then cleaned up) is left out.
    ['rev-list', '--ignore-missing', ...(options.boundary ? ['--boundary'] : []), '--stdin'],
    {
      readOnly: true,
      background: true,
      label: 'Fetched commits',
      stdin: `${[...tips, ...[...known].map((sha) => `^${sha}`)].join('\n')}\n`,
      signal: options.signal,
    },
  );
  return stdout.split('\n').filter(Boolean);
}

/** The commits the last fetch brought to a repository (its worktrees share them, as they share its remotes). */
export class LastFetch implements Disposable {
  private last: Fetched | undefined;
  private readonly changeEmitter = new Emitter<void>();
  /** Another fetch brought something. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly store?: LastFetchStore) {
    const stored = store?.load();
    if (isStored(stored)) this.last = { count: stored.count, tips: stored.tips, known: stored.known };
  }

  /** How many commits it brought; 0 when none is known to have brought any. */
  get count(): number {
    return this.last?.count ?? 0;
  }

  /**
   * Notes what a fetch brought, `before` being what was here then (see {@link readTips}), and
   * returns how many commits that is. One that brought none leaves what the last one did.
   */
  async note(repo: Repository, before: ReadonlyMap<string, string>): Promise<number> {
    const had = new Set(before.values());
    const now = await readTips(repo, ['refs/remotes']);
    const moved = new Set([...now.values()].filter((sha) => !had.has(sha)));
    if (moved.size === 0) return 0;
    const commits = new Set<string>();
    const known: string[] = [];
    for (const line of await readBetween(repo, [...moved], had, { boundary: true })) {
      if (line.startsWith('-')) known.push(line.slice(1));
      else commits.add(line);
    }
    if (commits.size === 0) return 0;
    // A branch that only moved back to a commit that was here brought nothing.
    this.last = { count: commits.size, tips: [...moved].filter((sha) => commits.has(sha)), known };
    this.store?.save(
      this.last.tips.length + known.length > STORED_MAX
        ? undefined
        : ({ v: 1, ...this.last } satisfies Stored),
    );
    this.changeEmitter.fire();
    return commits.size;
  }

  /** The commits it brought that are still here, and those they follow; undefined when none is known. */
  async read(
    repo: Repository,
    signal?: AbortSignal,
  ): Promise<{ readonly commits: ReadonlySet<string>; readonly known: readonly string[] } | undefined> {
    if (!this.last) return undefined;
    const { tips, known } = this.last;
    return { commits: new Set(await readBetween(repo, tips, known, { signal })), known };
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}
