/*
 * What the remotes have of tags, as Lanefold last read it. Git keeps a copy of a remote's
 * branches (refs/remotes) but none of its tags: a fetch writes them among the repository's own,
 * where a tag made here and one fetched look alike. So when Lanefold talks to a remote anyway (a
 * fetch, a pull, a push), it reads the remote's tags too (`git ls-remote --tags`), asking no one
 * for anything; a tag it pushes or deletes there is noted at once. What it read is kept, in the
 * workspace's storage too, until it reads that remote again.
 */

import type { TagOnRemote, TagRemoteInfo } from '../../shared/models';
import type { OperationPlan } from '../../shared/operations';
import { NO_PROMPT_CONFIG, NO_PROMPT_ENV, remoteNames } from '../git/queries';
import { Emitter, type Disposable } from '../util/emitter';
import type { Repository } from './repository';

/** A tag as a remote has it: its object (an annotated tag's own), and the commit it names. */
export interface RemoteTag {
  readonly object: string;
  readonly commit: string;
}

/** A remote's tags by name, and when they were read (milliseconds since the epoch). */
export interface RemoteTagList {
  readonly at: number;
  readonly tags: ReadonlyMap<string, RemoteTag>;
}

/** Where what was read is kept between sessions (the workspace's storage). */
export interface RemoteTagsStore {
  load(): unknown;
  save(value: unknown): void;
}

/** More tags than this, in all, are kept in memory only: storage is not for megabytes. */
const STORED_MAX = 10_000;
/** A remote that has not answered by then is not waited for (it is read again next time). */
const READ_TIMEOUT_MS = 60_000;

/** Parses `git ls-remote --tags`: each tag, with the commit an annotated one names ("^{}"). */
export function parseRemoteTags(output: string): Map<string, RemoteTag> {
  const objects = new Map<string, string>();
  const peeled = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const [oid, ref] = line.split('\t');
    if (!oid || !ref?.startsWith('refs/tags/')) continue;
    const name = ref.slice('refs/tags/'.length);
    if (name.endsWith('^{}')) peeled.set(name.slice(0, -'^{}'.length), oid);
    else objects.set(name, oid);
  }
  const tags = new Map<string, RemoteTag>();
  for (const [name, object] of objects) tags.set(name, { object, commit: peeled.get(name) ?? object });
  return tags;
}

/** Asks `remote` for its tags, without asking anyone for anything (it fails instead). */
export async function readRemoteTags(
  repo: Repository,
  remote: string,
  signal?: AbortSignal,
): Promise<Map<string, RemoteTag>> {
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  const { stdout } = await repo.git([...NO_PROMPT_CONFIG, 'ls-remote', '--tags', '--', remote], {
    env: NO_PROMPT_ENV,
    readOnly: true,
    background: true,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    label: `Tags of ${remote}`,
  });
  return parseRemoteTags(stdout);
}

/** The tags here (the one `name`, or all): each one's object and the commit it names. */
async function tagsHere(repo: Repository, name?: string): Promise<Map<string, RemoteTag>> {
  const { stdout } = await repo.git(
    [
      'for-each-ref',
      '--format=%(refname)%00%(objectname)%00%(*objectname)',
      name === undefined ? 'refs/tags' : `refs/tags/${name}`,
    ],
    { readOnly: true, background: true, label: 'Tags' },
  );
  const tags = new Map<string, RemoteTag>();
  for (const line of stdout.split('\n')) {
    const [ref, object, peeled] = line.split('\0');
    if (!ref?.startsWith('refs/tags/') || !object) continue;
    const tag = ref.slice('refs/tags/'.length);
    // A pattern matches the refs in a folder of that name too.
    if (name === undefined || tag === name) tags.set(tag, { object, commit: peeled || object });
  }
  return tags;
}

/** What a remote's tag of a name (if it has one) is to the tag here with `object`. */
function compare(theirs: RemoteTag | undefined, object: string | undefined): TagOnRemote {
  if (!theirs) return 'none';
  return theirs.object === object ? 'same' : 'other';
}

const TALKING = new Set(['fetch', 'pull', 'push']);

/**
 * The remotes a git command talks to (its fetch, pull or push), out of `names`: 'all' when it
 * fetches every remote, or names none (its upstream's, or one a URL stands for); undefined when it
 * talks to none.
 */
export function remotesTalkedTo(
  args: readonly string[],
  names: readonly string[],
): readonly string[] | 'all' | undefined {
  let at = 0;
  // Options to git itself come first (`-c name=value`, `-C folder` take a value).
  while (at < args.length && args[at]!.startsWith('-')) at += args[at] === '-c' || args[at] === '-C' ? 2 : 1;
  if (!TALKING.has(args[at] ?? '')) return undefined;
  const rest = args.slice(at + 1);
  if (rest.includes('--all')) return 'all';
  const named = rest.filter((arg) => names.includes(arg));
  return named.length > 0 ? [...new Set(named)] : 'all';
}

/** What is stored: each remote's tags, a tag's object and, after a space, its commit if another. */
interface Stored {
  readonly v: 1;
  readonly remotes: Readonly<Record<string, { readonly at: number; readonly tags: Record<string, string> }>>;
}

function isStored(value: unknown): value is Stored {
  if (typeof value !== 'object' || value === null) return false;
  const { v, remotes } = value as Partial<Stored>;
  return (
    v === 1 &&
    typeof remotes === 'object' &&
    remotes !== null &&
    Object.values(remotes).every(
      (list) =>
        typeof list === 'object' &&
        list !== null &&
        typeof list.at === 'number' &&
        typeof list.tags === 'object' &&
        list.tags !== null,
    )
  );
}

/**
 * The tags of a repository's remotes, as last read (worktrees of a repository share them, as they
 * share its remotes). Reading never asks anyone for anything: a remote that cannot be read so
 * keeps what was known of it, and one never read is not known.
 */
export class RemoteTags implements Disposable {
  private readonly lists = new Map<string, RemoteTagList>();
  private readonly changeEmitter = new Emitter<void>();
  private readonly stop = new AbortController();
  /** What is known changed, or was read anew. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly store?: RemoteTagsStore) {
    this.load();
  }

  /** The remotes whose tags are known. */
  get remotes(): string[] {
    return [...this.lists.keys()];
  }

  /** A remote's tags, as last read; undefined when they never were. */
  list(remote: string): RemoteTagList | undefined {
    return this.lists.get(remote);
  }

  /**
   * What each remote whose tags are known has of the tag `name`, whose object here is `object`;
   * undefined while none's are known.
   */
  has(name: string, object: string | undefined): Record<string, TagOnRemote> | undefined {
    if (this.lists.size === 0) return undefined;
    return Object.fromEntries(
      [...this.lists].map(([remote, list]) => [remote, compare(list.tags.get(name), object)]),
    );
  }

  /** The same, with the remote's tag of that name when it is another, and when each was read. */
  describe(name: string, object: string | undefined): TagRemoteInfo[] {
    return [...this.lists].map(([remote, list]) => {
      const theirs = list.tags.get(name);
      const has = compare(theirs, object);
      return { remote, has, ...(has === 'other' && theirs ? { commit: theirs.commit } : {}), at: list.at };
    });
  }

  /**
   * Reads the tags of `remotes` anew (every remote of the repository when omitted), and forgets
   * those of remotes it no longer has.
   */
  async refresh(repo: Repository, remotes?: readonly string[]): Promise<void> {
    const names = await remoteNames(repo).catch(() => undefined);
    if (!names || this.stop.signal.aborted) return;
    let changed = false;
    for (const remote of [...this.lists.keys()]) {
      if (!names.includes(remote)) changed = this.lists.delete(remote) || changed;
    }
    // A name set by hand that git would read as an option: not asked.
    const wanted = (remotes ?? names).filter((remote) => names.includes(remote) && !remote.startsWith('-'));
    const read = await Promise.all(
      wanted.map((remote) =>
        readRemoteTags(repo, remote, this.stop.signal).then(
          (tags) => [remote, tags] as const,
          () => undefined,
        ),
      ),
    );
    if (this.stop.signal.aborted) return;
    const at = Date.now();
    for (const entry of read) {
      if (!entry) continue;
      this.lists.set(entry[0], { at, tags: entry[1] });
      changed = true;
    }
    if (changed) this.changed();
  }

  /**
   * What an operation that went through did to the remotes' tags, noted without asking them: a
   * tag pushed to a remote or deleted there (when that remote's tags are known), a remote renamed
   * or removed.
   */
  async noteDone(repo: Repository, plan: OperationPlan): Promise<void> {
    const operation = plan.operation;
    if (operation.kind === 'renameRemote') {
      const list = this.lists.get(operation.from);
      if (!list) return;
      this.lists.delete(operation.from);
      this.lists.set(operation.to, list);
    } else if (operation.kind === 'removeRemote') {
      if (!this.lists.delete(operation.name)) return;
    } else if (operation.kind === 'pushTag' || operation.kind === 'deleteRemoteTag') {
      const remote = plan.commands[0]?.args[1];
      const list = remote === undefined ? undefined : this.lists.get(remote);
      if (!remote || !list) return;
      const tags = new Map(list.tags);
      if (operation.kind === 'deleteRemoteTag') tags.delete(operation.name);
      else {
        // Pushing every tag sends those the remote does not have: git replaces none.
        for (const [name, tag] of await tagsHere(repo, operation.name)) {
          if (operation.name !== undefined || !tags.has(name)) tags.set(name, tag);
        }
      }
      this.lists.set(remote, { at: list.at, tags });
    } else return;
    this.changed();
  }

  /** Reads anew the tags of the remotes a plan's commands talked to (fetches, pulls, pushes). */
  async refreshAfter(repo: Repository, plan: OperationPlan): Promise<void> {
    const names = await remoteNames(repo).catch(() => [] as string[]);
    let all = false;
    const named = new Set<string>();
    for (const command of plan.commands) {
      const to = remotesTalkedTo(command.args, names);
      if (to === 'all') all = true;
      else to?.forEach((remote) => named.add(remote));
    }
    if (all || named.size > 0) await this.refresh(repo, all ? undefined : [...named]);
  }

  private changed(): void {
    this.save();
    this.changeEmitter.fire();
  }

  private load(): void {
    const stored = this.store?.load();
    if (!isStored(stored)) return;
    for (const [remote, { at, tags }] of Object.entries(stored.remotes)) {
      const list = new Map<string, RemoteTag>();
      for (const [name, value] of Object.entries(tags)) {
        if (typeof value !== 'string') continue;
        const [object, commit] = value.split(' ');
        if (object) list.set(name, { object, commit: commit || object });
      }
      this.lists.set(remote, { at, tags: list });
    }
  }

  private save(): void {
    if (!this.store) return;
    let count = 0;
    for (const list of this.lists.values()) count += list.tags.size;
    if (count > STORED_MAX) {
      this.store.save(undefined);
      return;
    }
    const remotes = Object.fromEntries(
      [...this.lists].map(([remote, list]) => [
        remote,
        {
          at: list.at,
          tags: Object.fromEntries(
            [...list.tags].map(([name, tag]) => [
              name,
              tag.commit === tag.object ? tag.object : `${tag.object} ${tag.commit}`,
            ]),
          ),
        },
      ]),
    );
    this.store.save({ v: 1, remotes } satisfies Stored);
  }

  dispose(): void {
    this.stop.abort();
    this.changeEmitter.dispose();
  }
}
