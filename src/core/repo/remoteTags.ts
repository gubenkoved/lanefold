/*
 * What the remotes have of tags, as Lanefold last read it. Git keeps a copy of a remote's
 * branches (refs/remotes) but none of its tags: a fetch writes them among the repository's own,
 * where a tag made here and one fetched look alike. Check the remote after a fetch, pull or
 * push, when another tool writes FETCH_HEAD, or on Refresh. These reads never prompt. The
 * workspace keeps the last successful result and whether the latest check failed.
 */

import { stat } from 'node:fs/promises';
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
  const at = commandIndex(args);
  if (!TALKING.has(args[at] ?? '')) return undefined;
  const rest = args.slice(at + 1);
  if (rest.includes('--all')) return 'all';
  const named = rest.filter((arg) => names.includes(arg));
  return named.length > 0 ? [...new Set(named)] : 'all';
}

/** Whether a git command brings what a remote has: a fetch or a pull. */
export function isFetch(args: readonly string[]): boolean {
  const command = args[commandIndex(args)];
  return command === 'fetch' || command === 'pull';
}

function commandIndex(args: readonly string[]): number {
  let at = 0;
  // Options to git itself come first (`-c name=value`, `-C folder` take a value).
  while (at < args.length && args[at]!.startsWith('-')) at += args[at] === '-c' || args[at] === '-C' ? 2 : 1;
  return at;
}

/** Omit the selection when a command can have talked to any remote. */
function planRemotes(plan: OperationPlan, names: readonly string[]): readonly string[] | undefined {
  const named = new Set<string>();
  for (const command of plan.commands) {
    const to = remotesTalkedTo(command.args, names);
    if (to === 'all') return undefined;
    to?.forEach((remote) => named.add(remote));
  }
  return [...named];
}

/** What is stored: each remote's tags, a tag's object and, after a space, its commit if another. */
interface Stored {
  readonly v: 1;
  readonly remotes: Readonly<
    Record<string, { readonly at: number; readonly stale?: boolean; readonly tags: Record<string, string> }>
  >;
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
  /** A failed check leaves the last observation available to the card, but not to badges. */
  private readonly failed = new Set<string>();
  private names: readonly string[] = [];
  private readonly pending = new Map<string, { controller: AbortController; done: Promise<void> }>();
  /** Worktrees share tags but each has its own FETCH_HEAD. */
  private readonly fetchHeads = new Map<string, bigint>();
  private disposed = false;
  /** What is known changed, or was read anew. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly store?: RemoteTagsStore) {
    this.load();
  }

  /** Include unread remotes once there is something to report. */
  get remotes(): readonly string[] {
    return this.lists.size || this.failed.size ? this.names : [];
  }

  /** Last successful observation, including the object for a replacement lease. */
  list(remote: string): RemoteTagList | undefined {
    return this.lists.get(remote);
  }

  /** A failed check cannot establish what can be pushed or deleted. */
  current(remote: string): RemoteTagList | undefined {
    return this.failed.has(remote) ? undefined : this.list(remote);
  }

  has(name: string, object: string | undefined): Record<string, TagOnRemote> | undefined {
    if (!this.remotes.length) return undefined;
    return Object.fromEntries(
      this.remotes.map((remote) => {
        const list = this.current(remote);
        return [remote, list ? compare(list.tags.get(name), object) : 'unknown'];
      }),
    );
  }

  /** The card includes the date and result of the last successful check, even when stale. */
  describe(name: string, object: string | undefined): TagRemoteInfo[] {
    return this.remotes.map((remote) => {
      const list = this.list(remote);
      const theirs = list?.tags.get(name);
      const has = list ? compare(theirs, object) : 'unknown';
      return {
        remote,
        has,
        ...(has === 'other' && theirs ? { commit: theirs.commit } : {}),
        at: list?.at,
        ...(this.failed.has(remote) ? { stale: true } : {}),
      };
    });
  }

  /** Check only the local remote names when reopening a cache or editing git config. */
  configurationChanged(repo: Repository): void {
    if (this.names.length) void this.refresh(repo, []).catch(() => undefined);
  }

  private cancel(remote: string): void {
    this.pending.get(remote)?.controller.abort();
    this.pending.delete(remote);
  }

  /** Concurrent manual checks share a read. A push or fetch supersedes a pre-operation read. */
  private read(repo: Repository, remote: string, supersede: boolean): Promise<void> {
    const running = this.pending.get(remote);
    if (running && !supersede) return running.done;
    this.cancel(remote);
    const controller = new AbortController();
    const done = readRemoteTags(repo, remote, controller.signal)
      .catch(() => undefined)
      .then((tags) => {
        // A transport can finish after cancellation. Never let it undo a newer observation.
        if (controller.signal.aborted) return;
        this.pending.delete(remote);
        if (tags) {
          this.lists.set(remote, { at: Date.now(), tags });
          this.failed.delete(remote);
        } else {
          this.failed.add(remote);
        }
        this.changed();
      });
    this.pending.set(remote, { controller, done });
    return done;
  }

  /** A missing selection means every remote. An empty selection only reconciles the names. */
  refresh(repo: Repository, remotes?: readonly string[]): Promise<void> {
    return this.check(repo, { remotes });
  }

  private async check(
    repo: Repository,
    options: { remotes?: readonly string[]; plan?: OperationPlan; afterSync?: boolean },
  ): Promise<void> {
    const names = await remoteNames(repo).catch(() => undefined);
    if (!names || this.disposed) return;
    const changed = this.names.length !== names.length || this.names.some((name) => !names.includes(name));
    for (const remote of this.names) {
      if (names.includes(remote)) continue;
      this.cancel(remote);
      this.lists.delete(remote);
      this.failed.delete(remote);
    }
    const hadNames = this.names.length > 0;
    this.names = names;
    if (changed && hadNames) this.changed();
    const remotes = options.plan ? planRemotes(options.plan, names) : options.remotes;
    const wanted = names.filter(
      (remote) => !remote.startsWith('-') && (!remotes || remotes.includes(remote)),
    );
    await Promise.all(wanted.map((remote) => this.read(repo, remote, !!options.afterSync)));
  }

  /**
   * An external fetch only leaves FETCH_HEAD. The same file changes on our own fetches:
   * remember the write so a late watcher notification does not ask a second time.
   */
  async afterFetch(
    repo: Repository,
    options: { observed?: boolean; plan?: OperationPlan } = {},
  ): Promise<void> {
    const file = await stat(repo.gitPath('FETCH_HEAD'), { bigint: true }).catch(() => undefined);
    if (this.disposed) return;
    if (options.observed && (!file || this.fetchHeads.get(repo.gitDir) === file.mtimeNs)) return;
    if (file) this.fetchHeads.set(repo.gitDir, file.mtimeNs);
    await this.check(repo, { plan: options.plan, afterSync: true });
  }

  /**
   * What an operation that went through did to the remotes' tags, noted without asking them: a
   * tag pushed to a remote or deleted there (when that remote's tags are known), a remote renamed
   * or removed.
   */
  async noteDone(repo: Repository, plan: OperationPlan): Promise<void> {
    const operation = plan.operation;
    if (operation.kind === 'renameRemote') {
      this.cancel(operation.from);
      this.names = this.names.map((name) => (name === operation.from ? operation.to : name));
      if (this.failed.delete(operation.from)) this.failed.add(operation.to);
      const list = this.lists.get(operation.from);
      this.lists.delete(operation.from);
      if (list) this.lists.set(operation.to, list);
    } else if (operation.kind === 'removeRemote') {
      this.cancel(operation.name);
      this.names = this.names.filter((name) => name !== operation.name);
      this.failed.delete(operation.name);
      this.lists.delete(operation.name);
    } else if (operation.kind === 'pushTag' || operation.kind === 'deleteRemoteTag') {
      const remote = plan.commands[0]?.args[1];
      if (remote) this.cancel(remote);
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
    if (!plan.commands.some(({ args }) => TALKING.has(args[commandIndex(args)] ?? ''))) return;
    if (plan.commands.some(({ args }) => isFetch(args))) await this.afterFetch(repo, { plan });
    else await this.check(repo, { plan, afterSync: true });
  }

  private changed(): void {
    this.save();
    this.changeEmitter.fire();
  }

  private load(): void {
    const stored = this.store?.load();
    if (!isStored(stored)) return;
    this.names = Object.keys(stored.remotes);
    for (const [remote, { at, tags, stale }] of Object.entries(stored.remotes)) {
      if (stale) this.failed.add(remote);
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
          ...(this.failed.has(remote) ? { stale: true } : {}),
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
    this.disposed = true;
    for (const remote of this.pending.keys()) this.cancel(remote);
    this.changeEmitter.dispose();
  }
}
