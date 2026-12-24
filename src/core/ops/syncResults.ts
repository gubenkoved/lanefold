/**
 * What fetch, pull and push did, in words. They move remote branches and tags, which the journal
 * (local branches only) does not compare: those are read before and after, cheaply (names and
 * values, no objects opened). And why talking to a remote failed, plainly.
 */

import type { BranchesOf } from '../../shared/fetchChoice';
import type { Operation, OperationPlan, RefState } from '../../shared/operations';
import { outputLines, type GitError } from '../git/errors';
import { remoteNames } from '../git/queries';
import type { Repository } from '../repo/repository';
import { plural, short } from '../util/wording';

/** Remote branches and tags by full name, with the object each points to. */
export type SyncRefs = ReadonlyMap<string, string>;

const SYNC_KINDS: ReadonlySet<Operation['kind']> = new Set([
  'fetch',
  'pull',
  'push',
  'pushTag',
  'deleteRemoteTag',
  'deleteRemoteBranch',
  'deleteRemoteBranches',
]);

/** Operations that talk to a remote (their results are worded here). */
export function isSyncOperation(operation: Operation): boolean {
  return SYNC_KINDS.has(operation.kind);
}

export async function readSyncRefs(repo: Repository): Promise<SyncRefs> {
  const { stdout } = await repo.git(
    ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', 'refs/remotes', 'refs/tags'],
    { readOnly: true, background: true, label: 'Remote branches and tags' },
  );
  const refs = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const [name, object, symref] = line.split('\0');
    // Symbolic refs (origin/HEAD) only follow the others.
    if (name && object && !symref) refs.set(name, object);
  }
  return refs;
}

/** How the refs under a prefix moved (full names). */
export interface RefMoves {
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly removed: readonly string[];
}

/** The refs under `prefix`, but none under `skip` (a remote nested in the name), that came, moved or went. */
export function refMoves(
  before: SyncRefs,
  after: SyncRefs,
  prefix: string,
  skip: readonly string[] = [],
): RefMoves {
  const mine = (name: string) => name.startsWith(prefix) && !skip.some((other) => name.startsWith(other));
  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];
  for (const [name, object] of after) {
    if (!mine(name)) continue;
    const was = before.get(name);
    if (was === undefined) added.push(name);
    else if (was !== object) updated.push(name);
  }
  for (const name of before.keys()) if (mine(name) && !after.has(name)) removed.push(name);
  return { added, updated, removed };
}

/**
 * "5 new branches, 2 updated, 1 removed (14 new commits)": the first part names what it counts.
 * Empty when nothing moved.
 */
export function describeMoves(moves: RefMoves, commits: number): string {
  const parts: string[] = [];
  const { added, updated, removed } = moves;
  if (added.length > 0) parts.push(plural(added.length, 'new branch', 'new branches'));
  if (updated.length > 0)
    parts.push(
      parts.length > 0
        ? `${updated.length} updated`
        : `${plural(updated.length, 'branch', 'branches')} updated`,
    );
  if (removed.length > 0)
    parts.push(
      parts.length > 0
        ? `${removed.length} removed`
        : `${plural(removed.length, 'branch', 'branches')} removed`,
    );
  if (parts.length === 0) return '';
  return `${parts.join(', ')}${commits > 0 ? ` (${plural(commits, 'new commit')})` : ''}`;
}

/** Commits reachable from `include` but from none of `exclude` (and, with `branches`, no local branch). */
async function countCommits(
  repo: Repository,
  include: readonly string[],
  exclude: Iterable<string>,
  branches = false,
): Promise<number> {
  if (include.length === 0) return 0;
  // Read from stdin they count as given: the --not of the command line is not theirs.
  const result = await repo.git(
    ['rev-list', '--count', '--stdin', ...(branches ? ['--not', '--branches'] : [])],
    {
      readOnly: true,
      background: true,
      label: 'Count commits',
      stdin: `${[...include, ...[...exclude].map((sha) => `^${sha}`)].join('\n')}\n`,
      okExitCodes: [0, 128],
    },
  );
  return result.exitCode === 0 ? Number(result.stdout.trim()) || 0 : 0;
}

/** Which of the branches asked for are here now, and which a remote turned out not to have. */
function branchesMessage(asked: readonly BranchesOf[], after: SyncRefs): string {
  const isHere = (remote: string) => (name: string) => after.has(`refs/remotes/${remote}/${name}`);
  const came = asked
    .map(({ remote, names }) => ({ remote, names: names.filter(isHere(remote)) }))
    .filter(({ names }) => names.length > 0);
  const total = came.reduce((sum, { names }) => sum + names.length, 0);
  const count = (n: number) => n.toLocaleString('en-US');
  const [first] = came;
  const gone = asked.flatMap(({ remote, names }) => {
    const missing = names.filter((name) => !isHere(remote)(name));
    return missing.length > 0 ? [`${remote} no longer has ${listOf(missing, 3)}.`] : [];
  });
  const fetched = !first
    ? []
    : total === 1
      ? [`Fetched ${first.remote}/${first.names[0]!}.`]
      : came.length === 1
        ? [`Fetched ${count(total)} branches from ${first.remote}.`]
        : [
            `Fetched ${count(total)} branches: ${listOf(came.map(({ remote, names }) => `${count(names.length)} from ${remote}`))}.`,
          ];
  return [...fetched, ...gone].join(' ');
}

/** The remote branches a fetch brought, per remote, and the tags. */
async function fetchMessage(
  repo: Repository,
  plan: OperationPlan,
  before: SyncRefs,
  after: SyncRefs,
): Promise<string> {
  const { operation } = plan;
  if (operation.kind === 'fetch' && operation.branch !== undefined) {
    const name = `${operation.remote}/${operation.branch}`;
    const [was, now] = [before, after].map((refs) => refs.get(`refs/remotes/${name}`));
    return now !== undefined && now === was ? `${name} is up to date.` : `Fetched ${name}.`;
  }
  if (operation.kind === 'fetch' && operation.branches) return branchesMessage(operation.branches, after);
  // The plan fetches one remote (named last) or every one (--all).
  const target = plan.commands[0]?.args.at(-1);
  const one = target && target !== '--all' ? target : undefined;
  const remotes = one ? [one] : await remoteNames(repo);
  const changed: string[] = [];
  for (const remote of remotes) {
    const nested = remotes
      .filter((other) => other !== remote && other.startsWith(`${remote}/`))
      .map((other) => `refs/remotes/${other}/`);
    const moves = refMoves(before, after, `refs/remotes/${remote}/`, nested);
    const tips = [...moves.added, ...moves.updated].map((name) => after.get(name)!);
    const said = describeMoves(moves, await countCommits(repo, tips, before.values(), true));
    if (said) changed.push(`${remote}: ${said}`);
  }
  const tags = refMoves(before, after, 'refs/tags/').added.length;
  if (changed.length > 0)
    return `Fetched ${changed.join('; ')}.${tags > 0 ? ` ${plural(tags, 'new tag')}.` : ''}`;
  if (tags > 0) return `Fetched ${plural(tags, 'new tag')}${one ? ` from ${one}` : ''}.`;
  if (!one) return 'Every remote is up to date.';
  const empty = ![...after.keys()].some((name) => name.startsWith(`refs/remotes/${one}/`));
  return empty ? `${one} has no branches yet.` : `${one} is up to date.`;
}

/** Where a push went and how many commits it took (from the remote branch git updates as it pushes). */
async function pushMessage(
  repo: Repository,
  plan: OperationPlan,
  before: SyncRefs,
  after: SyncRefs,
  stateBefore: RefState,
): Promise<string | undefined> {
  const operation = plan.operation;
  if (operation.kind !== 'push' || !plan.syncTarget) return undefined;
  const { remote, branch: target, tracking } = plan.syncTarget;
  const branch = operation.branch ?? stateBefore.branch;
  if (!branch) return undefined;
  const partly = operation.upTo !== undefined;
  const where = target === branch ? remote : `${remote}/${target}`;
  const was = tracking ? before.get(tracking) : undefined;
  const now = tracking ? after.get(tracking) : undefined;
  // A missing or unrelated tracking update cannot establish that the server was up to date.
  if (!now || now !== plan.changes[0]?.to) return `Pushed ${branch} to ${where}.`;
  if (now === was)
    return operation.tags
      ? `${branch} was already on ${where}; git pushed the annotated tags it lacked.`
      : `Everything was already on ${where}.`;
  // Pushed up to a commit: where to, and how many newer commits stay behind.
  const tip = partly ? stateBefore.refs[`refs/heads/${branch}`] : undefined;
  const staying = tip ? await countCommits(repo, [tip], [now]) : 0;
  const upTo = partly ? `, up to ${short(now)}` : '';
  const left =
    staying > 0 ? ` ${plural(staying, 'newer commit')} ${staying === 1 ? 'stays' : 'stay'} local.` : '';
  if (was === undefined) {
    const remoteTips = [...before].filter(([name]) => name.startsWith('refs/remotes/')).map(([, sha]) => sha);
    const commits = await countCommits(repo, [now], remoteTips);
    return `Published ${branch} to ${where}${upTo}${commits > 0 ? ` (${plural(commits, 'commit')})` : ''}.${left}`;
  }
  const [pushed, dropped] = await Promise.all([
    countCommits(repo, [now], [was]),
    countCommits(repo, [was], [now]),
  ]);
  return dropped > 0
    ? `Replaced ${remote}/${target} with ${branch}${upTo}: ${plural(pushed, 'commit')} pushed, ${plural(dropped, 'commit')} taken off the remote.${left}`
    : `Pushed ${branch} to ${where}${upTo} (${plural(pushed, 'commit')}).${left}`;
}

/** What a pull brought into the branch, and how: fast-forward, merge or rebase (read from the result). */
async function pullMessage(
  repo: Repository,
  stateBefore: RefState,
  stateAfter: RefState,
  after: SyncRefs,
  plan: OperationPlan,
): Promise<string | undefined> {
  const branch = stateBefore.branch;
  if (!branch || plan.operation.kind !== 'pull' || !plan.syncTarget?.tracking) return undefined;
  const ref = `refs/heads/${branch}`;
  const was = stateBefore.refs[ref];
  const now = stateAfter.refs[ref];
  const { from } = plan.operation;
  const upstream = `${plan.syncTarget.remote}/${plan.syncTarget.branch}`;
  const incoming = after.get(plan.syncTarget.tracking);
  if (!was || !now || !incoming) return undefined;
  if (now === was)
    return from === undefined
      ? `${branch} is up to date with ${upstream}.`
      : `${branch} already has everything in ${upstream}.`;
  const brought = await countCommits(repo, [incoming], [was]);
  if (now === incoming) return `Fast-forwarded ${branch} by ${plural(brought, 'commit')} from ${upstream}.`;
  const parents = await repo.git(['rev-list', '--parents', '-n', '1', '--end-of-options', now], {
    readOnly: true,
    background: true,
    label: 'Parents',
  });
  if (parents.stdout.trim().split(' ').slice(2).includes(incoming))
    return `Merged ${plural(brought, 'commit')} from ${upstream} into ${branch}.`;
  const replayed = await countCommits(repo, [now], [incoming]);
  return `Rebased ${plural(replayed, 'local commit')} of ${branch} onto ${brought > 0 ? `${plural(brought, 'new commit')} from ` : ''}${upstream}.`;
}

/**
 * A tag sent to, or taken off, a remote (named in the plan's push); `printed`, what git said: a
 * push with nothing to send is "up-to-date", and a remote that had no such tag to delete warns.
 */
function tagMessage(plan: OperationPlan, printed: string): string | undefined {
  const operation = plan.operation;
  const remote = plan.commands[0]?.args[1];
  if (!remote) return undefined;
  if (operation.kind === 'pushTag') {
    if (/^Everything up-to-date$/m.test(printed))
      return operation.name
        ? `${operation.name} was on ${remote} already: there was nothing to send.`
        : `Every local tag was on ${remote} already: there was nothing to send.`;
    if (operation.replace) return `${operation.name} on ${remote} is the one here now.`;
    return operation.name ? `${operation.name} is on ${remote} now.` : `Every local tag is on ${remote} now.`;
  }
  if (operation.kind === 'deleteRemoteTag') {
    if (/deleting a non-existent ref/.test(printed))
      return `${remote} did not have ${operation.name}: there was nothing to delete. Your local tag stays.`;
    return `${operation.name} is gone from ${remote}; your local tag stays.`;
  }
  return undefined;
}

interface RemoteDeletion {
  readonly remote: string;
  readonly ref: string;
  readonly branch: string;
  /** The remote branch here that goes with it. */
  readonly tracking?: string;
}

/** The branches a plan deletes from a remote, from its `git push … <remote> --delete <ref>…`. */
function remoteDeletions(plan: OperationPlan): RemoteDeletion[] {
  // The remote branches here it deletes too (the plan says so in its changes, in the same order).
  const tracking = plan.changes.filter((change) => change.ref.startsWith('refs/remotes/') && !change.to);
  return plan.commands
    .flatMap(({ args }) => {
      const at = args[0] === 'push' ? args.indexOf('--delete') : -1;
      const remote = args[at - 1];
      return at < 1 || !remote ? [] : args.slice(at + 1).map((ref) => ({ remote, ref }));
    })
    .filter(({ ref }) => ref.startsWith('refs/heads/'))
    .map((deletion, index) => ({
      ...deletion,
      branch: deletion.ref.slice('refs/heads/'.length),
      tracking: tracking[index]?.ref,
    }));
}

/** Branches deleted from a remote, and where one was (its remote branch here was read before). */
function deletedMessage(plan: OperationPlan, before: SyncRefs): string | undefined {
  const deletions = remoteDeletions(plan);
  const [first] = deletions;
  if (!first) return undefined;
  if (deletions.length > 1)
    return `Deleted ${deletions.length <= 3 ? listOf(deletions.map(({ branch }) => branch)) : `${deletions.length} branches`} from ${first.remote}.`;
  const was = first.tracking ? before.get(first.tracking) : undefined;
  return `Deleted ${first.branch} from ${first.remote}.${was ? ` It was at ${short(was)}.` : ''}`;
}

/** A branch a remote did not delete, by name, and git's reason ("stale info"). */
export interface RefusedDeletion {
  readonly branch: string;
  readonly reason: string;
}

/**
 * The branches a push that was to delete several left alone: git goes on to the others, and fails
 * in the end. Empty when it failed for another reason (then it deleted none).
 */
export function refusedDeletions(error: GitError): RefusedDeletion[] {
  if (error.args[0] !== 'push' || !error.args.includes('--delete')) return [];
  return outputLines(error.stderr).flatMap((line) => {
    const [, branch, reason] =
      /^ ! \[(?:remote )?rejected\]\s+(?:\(delete\) -> )?(\S+) \((.+)\)\s*$/.exec(line) ?? [];
    return branch && reason ? [{ branch, reason }] : [];
  });
}

/**
 * What became of several branches to delete from a remote that left some alone. Those the remote
 * had deleted already (see {@link deletedAlready}) go here too: they were not in the way.
 */
export async function deletedSome(
  repo: Repository,
  plan: OperationPlan,
  refused: readonly RefusedDeletion[],
  label: string,
): Promise<{ readonly done: boolean; readonly message: string }> {
  const deletions = remoteDeletions(plan);
  const remote = deletions[0]!.remote;
  const stale = new Set(refused.filter(({ reason }) => reason === 'stale info').map(({ branch }) => branch));
  const gone: string[] = [];
  if (stale.size > 0 && provesDeletion(plan)) {
    const listed = await repo
      .git(['ls-remote', '--heads', remote], { readOnly: true, label })
      .then(({ stdout }) => new Set(stdout.split('\n').map((line) => line.split('\t')[1])))
      .catch(() => undefined);
    for (const { ref, branch, tracking } of deletions) {
      if (!listed || !stale.has(branch) || listed.has(ref)) continue;
      const expected = plan.changes.find((change) => change.ref === tracking)?.from;
      if (tracking && expected)
        await repo.git(['update-ref', '-d', tracking, expected], { label, okExitCodes: [0, 1, 128] });
      gone.push(branch);
    }
  }
  // Each once: a remote that pushes to two addresses may have refused at both.
  const left = [...new Map(refused.map((one) => [one.branch, one])).values()].filter(
    ({ branch }) => !gone.includes(branch),
  );
  // Git takes the remote branch here away with the one it deletes there.
  const here = await readSyncRefs(repo);
  const deleted = deletions.filter(
    ({ branch, tracking }) => tracking && !here.has(tracking) && !gone.includes(branch),
  ).length;
  const parts: string[] = [];
  if (deleted > 0)
    parts.push(
      `Deleted ${plural(deleted, 'branch', 'branches')}${left.length > 0 ? ` of ${deletions.length}` : ''} from ${remote}.`,
    );
  if (gone.length > 0) parts.push(`${remote} had deleted ${listOf(gone, 3)} already.`);
  const kept = (test: (reason: string) => boolean) =>
    left.filter(({ reason }) => test(reason)).map(({ branch }) => branch);
  const moved = kept((reason) => reason === 'stale info');
  if (moved.length > 0)
    parts.push(
      `${listOf(moved, 3)} changed on ${remote} since your last fetch, so the lease kept ${moved.length === 1 ? 'it' : 'them'}: fetch to see what is new.`,
    );
  const [current] = kept((reason) => reason === CURRENT_BRANCH);
  if (current) parts.push(`${current} is ${remote}’s current branch, which it does not let anyone delete.`);
  const others = left.filter(({ reason }) => reason !== 'stale info' && reason !== CURRENT_BRANCH);
  if (others.length > 0)
    parts.push(
      `${remote} refused to delete ${listOf(
        others.map(({ branch }) => branch),
        3,
      )} (${others[0]!.reason}).`,
    );
  return { done: left.length === 0, message: parts.join(' ') };
}

/** How a bare repository refuses to lose the branch its HEAD names. */
const CURRENT_BRANCH = 'deletion of the current branch prohibited';

/** Whether asking the remote can prove a branch deleted: ls-remote only checks the fetch URL. */
function provesDeletion({ pushDestinations }: OperationPlan): boolean {
  return !pushDestinations?.separate && (pushDestinations?.urls.length ?? 0) <= 1;
}

/**
 * Whether a push that was to delete a branch from a remote failed because the remote had deleted
 * it already (a merged pull request's branch, say): the lease expected it where it was last
 * fetched. Asks the remote; if it is gone there, the remote branch here that still stood for it
 * goes too, as it would have. Returns what happened, in words, or undefined (a real failure).
 */
export async function deletedAlready(
  repo: Repository,
  plan: OperationPlan,
  error: GitError,
  label: string,
): Promise<string | undefined> {
  const [deletion] = remoteDeletions(plan);
  if (
    !deletion ||
    !provesDeletion(plan) ||
    error.args[0] !== 'push' ||
    !error.args.includes('--delete') ||
    !/\(stale info\)/.test(error.stderr)
  )
    return undefined;
  const listed = await repo.git(['ls-remote', deletion.remote, deletion.ref], { readOnly: true, label });
  if (listed.stdout.split('\n').some((line) => line.split('\t')[1] === deletion.ref)) return undefined;
  const { branch } = deletion;
  const lease = error.args.find((arg) => arg.startsWith(`--force-with-lease=${deletion.ref}:`));
  const expected = lease?.slice(`--force-with-lease=${deletion.ref}:`.length);
  // Only if it is still where it was (a fetch meanwhile may have moved it, or taken it away).
  const forgotten =
    !!deletion.tracking &&
    !!expected &&
    (await repo.git(['update-ref', '-d', deletion.tracking, expected], { label, okExitCodes: [0, 1, 128] }))
      .exitCode === 0;
  return `${deletion.remote} had deleted ${branch} already.${forgotten ? ` ${deletion.tracking!.slice('refs/remotes/'.length)} is gone from here now too.` : ''}`;
}

/** A tag a fetch did not replace: the one here differs from the remote's (git keeps it). */
const TAG_KEPT = /^ ! \[rejected\]\s+(\S+)\s+-> \S+\s+\(would clobber existing tag\)\s*$/;

/**
 * Whether a fetch failed only for tags that differ here from the remote's: git keeps those,
 * fetches everything else, and still reports an error. Returns what to say of them, or undefined
 * (something else went wrong too: a real failure).
 */
export function tagsKept(error: GitError): string | undefined {
  if (error.args[0] !== 'fetch') return undefined;
  const kept = new Set<string>();
  // With --all, git goes from remote to remote: each one it "could not fetch" must have kept a tag.
  let keptHere = false;
  for (const line of outputLines(error.stderr)) {
    const tag = TAG_KEPT.exec(line)?.[1];
    if (tag) {
      kept.add(tag);
      keptHere = true;
    } else if (/^Fetching \S+$/.test(line)) keptHere = false;
    else if (/^error: [Cc]ould not fetch \S+$/.test(line)) {
      if (!keptHere) return undefined;
      keptHere = false;
    } else if (/^ ! |^(?:fatal|error): /.test(line)) return undefined;
  }
  if (kept.size === 0) return undefined;
  const tags = [...kept];
  const one = tags.length === 1;
  const names = tags.length > 4 ? `${tags.slice(0, 3).join(', ')} and ${tags.length - 3} more` : listOf(tags);
  return `${names} ${one ? 'differs' : 'differ'} from the remote’s: git kept ${one ? 'the tag' : 'the tags'} you have. To take the remote’s, delete ${one ? 'it' : 'them'} here and fetch again.`;
}

/**
 * What a fetch, pull or push that ran did, in words; `before` are the remote branches and tags
 * read before it ran, `stateBefore`/`stateAfter` the local branches, `printed` what git said.
 */
export async function syncMessage(
  repo: Repository,
  plan: OperationPlan,
  before: SyncRefs,
  stateBefore: RefState,
  stateAfter: RefState,
  printed = '',
): Promise<string | undefined> {
  switch (plan.operation.kind) {
    case 'fetch':
      return fetchMessage(repo, plan, before, await readSyncRefs(repo));
    case 'push':
      return pushMessage(repo, plan, before, await readSyncRefs(repo), stateBefore);
    case 'pull':
      return pullMessage(repo, stateBefore, stateAfter, await readSyncRefs(repo), plan);
    case 'pushTag':
    case 'deleteRemoteTag':
      return tagMessage(plan, printed);
    case 'deleteRemoteBranch':
    case 'deleteRemoteBranches':
      return deletedMessage(plan, before);
    default:
      return undefined;
  }
}

/** Commands that talk to a remote. */
const REMOTE_COMMANDS = new Set(['fetch', 'pull', 'push', 'ls-remote', 'clone', 'submodule']);

/** The host a failure names: in a URL (its credentials already hidden), or in ssh's own words. */
function hostIn(text: string): string | undefined {
  return (
    /\b(?:https?|ssh|git|ftps?):\/\/(?:[^@/\s']*@)?([^/:\s']+)/.exec(text)?.[1] ??
    /ssh: (?:connect to host|Could not resolve hostname) ([^\s:]+)/.exec(text)?.[1] ??
    /[\w.+-]+@([\w.-]+): Permission denied/.exec(text)?.[1] ??
    /[Hh]ost key (?:is known )?for ([\w.-]+)/.exec(text)?.[1] ??
    /Could not resolve host: ([^\s']+)/.exec(text)?.[1]
  );
}

/** Why talking to a remote failed: in a few words (for a list), and in a sentence. */
interface Cause {
  readonly short: string;
  readonly long: string;
}

/** What stood in the way, from git's (or ssh's) words; undefined when git's own line says it best. */
function causeOf(text: string): Cause | undefined {
  const host = hostIn(text);
  const at = host ?? 'the remote';
  const At = host ?? 'The remote';
  if (/unable to read askpass response/.test(text))
    return { short: 'signing in was cancelled', long: `Signing in to ${at} was cancelled.` };
  if (/could not read (?:Username|Password) for/.test(text))
    return {
      short: `${at} wants a user name and password`,
      long: `${At} asks for a user name and password (or a token), and git could not ask you for them here. A credential helper can provide them.`,
    };
  if (/Authentication failed for/.test(text))
    return {
      short: `${at} did not accept the user name and password`,
      long: `Signing in to ${at} failed: the user name and password (or token) were not accepted.`,
    };
  if (/Permission denied \(publickey/.test(text))
    return { short: `${at} did not accept your SSH key`, long: `${At} did not accept your SSH key.` };
  if (/Host key verification failed/.test(text))
    return {
      short: `the SSH host key of ${at} is unknown or changed`,
      long: `The SSH host key of ${at} is unknown or has changed, so git did not connect.`,
    };
  if (/Could not resolve host|Could not resolve hostname|Temporary failure in name resolution/.test(text))
    return {
      short: `${at} cannot be reached`,
      long: `Could not reach ${at}: there is no such host. Check the URL and your connection.`,
    };
  if (
    /Failed to connect to|Connection refused|Connection timed out|Operation timed out|Network is unreachable|No route to host|Couldn't connect to server/.test(
      text,
    )
  )
    return {
      short: `${at} does not answer`,
      long: `Could not connect to ${at}. Check the URL and your connection.`,
    };
  const missing = /'(.+)' does not appear to be a git repository/.exec(text);
  if (missing)
    return { short: 'no git repository there', long: `There is no git repository at ${missing[1]}.` };
  const notFound = /repository '(.+?)\/?' not found/.exec(text);
  if (notFound)
    return {
      short: 'no repository there',
      long: `There is no repository at ${notFound[1]}, or you have no access to it.`,
    };
  return undefined;
}

/** "a", "a and b", "a, b and c". */
function listOf(items: readonly string[], max = Infinity): string {
  if (items.length > max) return `${items.slice(0, max).join(', ')} and ${items.length - max} more`;
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * The remotes a `git fetch --all` could not fetch, each with why: git goes on to the next remote,
 * printing "Fetching <name>" before each and "error: could not fetch <name>" after a failure.
 */
function failedFetches(text: string): string[] {
  const failed: string[] = [];
  let segment: string[] = [];
  for (const line of text.split('\n')) {
    const name = /^error: [Cc]ould not fetch (\S+)/.exec(line)?.[1];
    if (name) {
      const cause = causeOf(segment.join('\n'));
      failed.push(cause ? `${name} (${cause.short})` : name);
      segment = [];
    } else if (/^Fetching \S+$/.test(line)) segment = [];
    else segment.push(line);
  }
  return failed;
}

/**
 * Why talking to a remote failed, in plain words: it could not be reached, signing in was
 * cancelled or refused, there is no repository there. Undefined when git's own line says it best.
 */
export function describeRemoteFailure(error: GitError): string | undefined {
  if (!REMOTE_COMMANDS.has(error.args[0] ?? '')) return undefined;
  const failed = error.args[0] === 'fetch' && error.args.includes('--all') ? failedFetches(error.stderr) : [];
  if (failed.length > 0) return `Could not fetch ${listOf(failed)}.`;
  return causeOf(error.stderr)?.long;
}

/**
 * What a fetch of every remote brought from those it reached, when others failed ("Fetched
 * origin: …"); undefined when it brought nothing.
 */
export async function fetchedDespiteFailure(
  repo: Repository,
  plan: OperationPlan,
  before: SyncRefs,
): Promise<string | undefined> {
  if (plan.operation.kind !== 'fetch') return undefined;
  const said = await fetchMessage(repo, plan, before, await readSyncRefs(repo));
  return said.startsWith('Fetched') ? said : undefined;
}
