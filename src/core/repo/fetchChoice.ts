import type { FetchChoice, FetchedBranches } from '../../shared/fetchChoice';
import type { RefInfo } from '../../shared/models';
import { readConfiguredRemotes, trackingRefFor, type ConfiguredRemote } from './remotes';
import type { Repository } from './repository';

/*
 * Which branches a remote's fetches bring, as git keeps it: `remote.<name>.fetch`, one refspec
 * for each name or pattern ("+refs/heads/release/*:refs/remotes/origin/release/*"), and one with
 * a "^" for each that is left out ("^refs/heads/bot/*").
 */

const HEADS = 'refs/heads/';

/** Names shorter than this, of a single part, are kept as they are (see {@link lasting}). */
const SHORT_NAME = 8;

/**
 * A branch's name as the settings keep it. With just the name, every fetch fails once the branch
 * is deleted on the remote ("couldn't find remote ref"), and brings nothing at all: a pattern
 * that finds nothing is no error. So a "*" goes inside its longest word ("feature/lo*gin"), where
 * another branch's name hardly ever fits. Not in a short name ("dev"): others would fit, and
 * such branches are there to stay.
 */
export function lasting(name: string): string {
  if (name.includes('*') || (name.length < SHORT_NAME && !name.includes('/'))) return name;
  let longest: { at: number; word: string } | undefined;
  for (const { 0: word, index } of name.matchAll(/[A-Za-z]{2,}/g))
    if (!longest || word.length > longest.word.length) longest = { at: index, word };
  if (!longest) return name;
  const at = longest.at + Math.ceil(longest.word.length / 2);
  return `${name.slice(0, at)}*${name.slice(at)}`;
}

/**
 * The refspec that fetches one branch and is no error once the remote no longer has it, when just
 * its name would stop the whole fetch: that takes a pattern (see {@link lasting}). This one fits no
 * other branch: its "*" stands for nothing, inside "heads".
 */
export const refspecIfThere = (branch: string, destination: string) =>
  `+refs/h*eads/${branch}:${destination}*`;

/** The name or pattern that the settings keep as `source`. */
function chosenAs(source: string): string {
  const name = source.replace('*', '');
  return source.includes('*') && lasting(name) === source ? name : source;
}

/** What a remote's refspecs say of its branches; `others`: those that say something else. */
export function choiceOf(remote: ConfiguredRemote): { choice: FetchChoice; others: string[] } {
  const listed: string[] = [];
  const left: string[] = [];
  const others: string[] = [];
  for (const spec of remote.fetch) {
    const [source, destination] = spec.replace(/^\+/, '').split(':');
    if (spec.startsWith(`^${HEADS}`)) left.push(spec.slice(HEADS.length + 1));
    else if (
      spec.startsWith('+') &&
      source?.startsWith(HEADS) &&
      destination === `refs/remotes/${remote.name}/${source.slice(HEADS.length)}`
    )
      listed.push(chosenAs(source.slice(HEADS.length)));
    else others.push(spec);
  }
  const choice: FetchChoice = listed.includes('*')
    ? left.length > 0
      ? { mode: 'except', patterns: left }
      : { mode: 'all', patterns: [] }
    : { mode: 'only', patterns: listed, except: left };
  return { choice, others };
}

/** The refspecs that say a choice (`exact`: names that stay as they are). */
export function refspecsOf(remote: string, choice: FetchChoice, exact: readonly string[] = []): string[] {
  const only = choice.mode === 'only';
  const brought = only
    ? [...new Set(choice.patterns.map((name) => (exact.includes(name) ? name : lasting(name))))]
    : ['*'];
  const left = choice.mode === 'except' ? choice.patterns : only ? (choice.except ?? []) : [];
  return [
    ...brought.map((name) => `+${HEADS}${name}:refs/remotes/${remote}/${name}`),
    ...[...new Set(left)].map((name) => `^${HEADS}${name}`),
  ];
}

/**
 * Marks the branches whose upstream only looks deleted: git says the same of one that the remote's
 * fetches leave out, and so has no copy here.
 */
export function markUnfetched(refs: RefInfo[], remotes: readonly ConfiguredRemote[]): RefInfo[] {
  const byName = new Map(remotes.map((remote) => [remote.name, remote]));
  return refs.map((ref) => {
    const remote = ref.gone && ref.upstreamTarget && byName.get(ref.upstreamTarget.remote);
    return remote && trackingRefFor(remote, HEADS + ref.upstreamTarget!.branch) === undefined
      ? { ...ref, unfetched: true }
      : ref;
  });
}

/** A local branch, and the branch of a remote it pulls from (by its name there). */
export interface PullsFrom {
  readonly branch: string;
  readonly from: string;
}

/** The local branches that pull from a remote's branches, whether these are fetched or not. */
export async function pullingFrom(repo: Repository, remote: string): Promise<PullsFrom[]> {
  const { stdout } = await repo.git(
    ['for-each-ref', '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)', HEADS],
    { readOnly: true, background: true, label: 'Upstreams' },
  );
  return stdout.split('\n').flatMap((line) => {
    const [ref, owner, from] = line.split('\0');
    if (!ref || owner !== remote || !from?.startsWith(HEADS)) return [];
    return [{ branch: ref.slice(HEADS.length), from: from.slice(HEADS.length) }];
  });
}

/** The remote's main branch, as last heard of (`refs/remotes/<remote>/HEAD`). */
async function mainOf(repo: Repository, remote: string): Promise<string | undefined> {
  const prefix = `refs/remotes/${remote}/`;
  const { stdout } = await repo.git(['symbolic-ref', '--quiet', `${prefix}HEAD`], {
    readOnly: true,
    background: true,
    label: 'Main branch of the remote',
    okExitCodes: [0, 1, 128],
  });
  const target = stdout.trim();
  return target.startsWith(prefix) ? target.slice(prefix.length) : undefined;
}

/** What is fetched from a remote now, and what is whatever is chosen. */
export async function readFetched(
  repo: Repository,
  name: string,
): Promise<
  | {
      remote: ConfiguredRemote;
      /** The names of all remotes. */
      remotes: string[];
      fetched: FetchedBranches;
      /** The choice as the settings say it, with what is fetched anyway. */
      current: FetchChoice;
      pulling: PullsFrom[];
    }
  | undefined
> {
  const remotes = await readConfiguredRemotes(repo);
  const remote = remotes.find((candidate) => candidate.name === name);
  if (!remote) return undefined;
  const [pulling, main] = await Promise.all([pullingFrom(repo, name), mainOf(repo, name)]);
  const { choice, others } = choiceOf(remote);
  const kept = [...new Set([...(main === undefined ? [] : [main]), ...pulling.map(({ from }) => from)])];
  return {
    remote,
    remotes: remotes.map((candidate) => candidate.name),
    current: choice,
    fetched: {
      // What is fetched anyway is no choice of anyone's: it is not listed among those made.
      choice:
        choice.mode === 'only'
          ? { ...choice, patterns: choice.patterns.filter((pattern) => !kept.includes(pattern)) }
          : choice,
      kept,
      main,
      others,
    },
    pulling,
  };
}
