import {
  fetches,
  matcher,
  MAX_FETCH_PATTERNS,
  patternError,
  withBranches,
  type FetchChoice,
} from '../../../shared/fetchChoice';
import type { Operation } from '../../../shared/operations';
import { validateRefName } from '../../git/args';
import { lasting, readFetched, refspecsOf } from '../../repo/fetchChoice';
import { remoteBranchesOf, remoteBranchFor, trackingRefFor } from '../../repo/remotes';
import { plural } from '../../util/wording';
import type { PlanBuilder, PlanContext } from '../planner';
import { listOf } from './remotes';

/** About how long a command's arguments may get: Windows takes 32,767 characters. */
const MAX_ARGS = 24_000;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Names in groups that each fit on a command line. */
function inGroups(names: readonly string[]): string[][] {
  const groups: string[][] = [[]];
  let length = 0;
  for (const name of names) {
    if (length > MAX_ARGS) {
      groups.push([]);
      length = 0;
    }
    groups.at(-1)!.push(name);
    length += name.length + 3;
  }
  return groups;
}

/** Why the names and patterns of a choice cannot be, or undefined. */
function choiceError({ patterns, except = [] }: FetchChoice): string | undefined {
  for (const pattern of [...patterns, ...except]) {
    const error = patternError(pattern) ?? validateRefName(pattern.replace('*', 'x'));
    if (error) return `${pattern}: ${error.replace(/^Name\b/, 'A branch name').replace(/\.?$/, '.')}`;
  }
  const count = patterns.length + except.length;
  return count > MAX_FETCH_PATTERNS
    ? `That is ${count.toLocaleString('en-US')} names, and git reads them all at every fetch: use patterns such as release/*, up to ${MAX_FETCH_PATTERNS.toLocaleString('en-US')} in all.`
    : undefined;
}

/**
 * Chooses which of a remote's branches this repository fetches, and drops the copies it has of
 * the others. Both are needed: git leaves the copies where they are when the setting changes
 * (even with --prune), and with the setting as it was the next fetch brings them back.
 */
export async function planChooseFetched(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'chooseFetched' }>,
  b: PlanBuilder,
): Promise<string> {
  const name = typeof op.remote === 'string' ? op.remote : '';
  const title = `Branches to fetch from ${name}`;
  b.summary = `Which of its branches this repository keeps a copy of. Nothing changes on ${name} itself.`;
  b.outcome = `Chose what to fetch from ${name}`;
  const now = name.startsWith('-') ? undefined : await readFetched(ctx.repo, name);
  if (!now) {
    b.block(
      name.startsWith('-')
        ? `git would read the name ${name} as an option: rename it in a terminal.`
        : `There is no remote named ${name}.`,
      { final: true },
    );
    return title;
  }
  const { remote, pulling } = now;
  const { kept, main, others } = now.fetched;
  const mode = op.mode === 'only' || op.mode === 'except' ? op.mode : 'all';
  const asked: FetchChoice = {
    mode,
    patterns: mode === 'all' ? [] : [...new Set(strings(op.patterns))],
    except: mode === 'only' ? [...new Set(strings(op.except))] : [],
  };
  const error = choiceError(asked);
  if (error) b.block(error, { field: 'patterns' });
  // What local branches pull from stays: without it git takes their upstream for deleted.
  const has = fetches(asked);
  const choice: FetchChoice =
    mode === 'only'
      ? {
          mode,
          patterns: [...kept.filter((branch) => !matcher(asked.patterns)(branch)), ...asked.patterns],
          except: asked.except!.filter((pattern) => !kept.some(matcher([pattern]))),
        }
      : asked;
  if (mode === 'only' && choice.patterns.length === 0)
    b.block('Add the name of a branch to fetch, or a pattern.', { field: 'patterns', missing: true });
  if (mode === 'except') {
    if (asked.patterns.length === 0)
      b.block('Add the name of a branch to leave out, or a pattern.', { field: 'patterns', missing: true });
    else if (main !== undefined && !has(main))
      b.block(`${main} is the main branch of ${name}: it cannot be left out.`, { field: 'patterns' });
  }

  const specs = refspecsOf(name, choice, main === undefined ? [] : [main]);
  const next = { ...remote, fetch: [...specs, ...others] };
  const here = remoteBranchesOf(ctx.refs.refs, name, now.remotes);
  const leaving = here.filter((ref) => !remoteBranchFor(ref, [next]));
  const cutOff = mode === 'except' ? pulling.filter(({ from }) => !has(from)) : [];
  b.fetchPreview = {
    kept,
    main,
    others,
    stay: here.length - leaving.length,
    leave: leaving.length,
    cutOff: cutOff.map(({ branch }) => branch),
  };
  const before = new Set(remote.fetch);
  const after = new Set(next.fetch);
  const added = next.fetch.filter((spec) => !before.has(spec));
  const removed = remote.fetch.filter((spec) => !after.has(spec));
  if (b.blocked) return title;
  if (added.length + removed.length + leaving.length === 0) {
    b.block('This is what is fetched already.', { missing: true });
    return title;
  }

  // ---- the settings ---------------------------------------------------------------------------
  const key = `remote.${name}.fetch`;
  const leaveOut = (some: readonly string[], explanation: (branch: string) => string) => {
    for (const spec of some)
      b.command(
        ['config', '--add', key, spec],
        spec.startsWith('^') ? explanation(spec.slice('^refs/heads/'.length)) : `Keep the setting ${spec}.`,
      );
  };
  const outOf = (branch: string) => `Leave ${branch} out when fetching from ${name}.`;
  if (removed.length === 0) leaveOut(added, outOf);
  else {
    const brought = specs
      .filter((spec) => !spec.startsWith('^'))
      .map((spec) => spec.slice('+refs/heads/'.length, spec.indexOf(':')));
    const inside = mode === 'only' && brought.some((source) => !choice.patterns.includes(source));
    inGroups(brought).forEach((group, index) =>
      b.command(
        ['remote', 'set-branches', ...(index > 0 ? ['--add'] : []), name, ...group],
        mode === 'only'
          ? index > 0
            ? 'And these.'
            : `Fetch only these from now on${kept.length > 0 ? ', with the main branch and those your local branches pull from' : ''}.`
          : `Fetch every branch of ${name}, new ones too.`,
        inside && index === 0 ? [['*', insideAName(name)]] : [],
      ),
    );
    leaveOut(
      next.fetch.filter((spec) => spec.startsWith('^') || others.includes(spec)),
      outOf,
    );
  }

  // ---- the copies here ------------------------------------------------------------------------
  if (leaving.length > 0) {
    const target = new Map(ctx.refs.refs.map((ref) => [ref.name, ref.target]));
    b.stdin = {
      ...b.stdin,
      [b.commands.length]: Buffer.from(leaving.map((ref) => `delete ${ref} ${target.get(ref)!}\n`).join('')),
    };
    b.command(
      ['update-ref', '--no-deref', '--stdin'],
      `Remove the ${leaving.length === 1 ? 'copy' : `${leaving.length.toLocaleString('en-US')} copies`} left out (${listOf(
        leaving.map((ref) => ref.slice('refs/remotes/'.length)),
        2,
      )}): git would keep ${leaving.length === 1 ? 'it' : 'them'}, even when pruning.`,
      [['--stdin', 'reads the names to remove, one a line']],
    );
  }
  // More is fetched than before: brought right away.
  if (widens(now.current, choice))
    b.command(['fetch', name], `Download the branches that are chosen now and are not here yet.`);

  if (cutOff.length > 0)
    b.notice(
      'warning',
      `${plural(cutOff.length, 'local branch', 'local branches')} would have no branch to pull from: ${listOf(cutOff.map(({ branch }) => branch))}. ${cutOff.length === 1 ? 'It stays' : 'They stay'} here, and can still be pushed.`,
    );
  if (others.length > 0) b.notice('info', `Set by hand, and kept: ${listOf(others)}.`);
  if (mode !== 'all')
    b.notice(
      'info',
      'To take this back, choose All branches again: Undo does not cover settings. One that is left out can still be fetched by itself, from the Branches view.',
    );
  const stay = here.length - leaving.length;
  b.action =
    leaving.length > 0
      ? `Leave out ${leaving.length.toLocaleString('en-US')}`
      : mode === 'all'
        ? 'Fetch all'
        : 'Save';
  b.doneMessage =
    leaving.length > 0
      ? `${plural(leaving.length, 'branch', 'branches')} left this repository, ${stay.toLocaleString('en-US')} ${stay === 1 ? 'stays' : 'stay'}.`
      : mode === 'all'
        ? `Every branch of ${name} is fetched now.`
        : `Fetches bring what you chose from now on.`;
  return title;
}

/** Why a "*" is inside a name (see `lasting`). */
const insideAName = (remote: string) =>
  `inside a name, it keeps fetching going once that branch is deleted on ${remote} (with the plain name, git stops with an error)`;

/** Whether a choice brings branches that the one before did not. */
function widens(before: FetchChoice, after: FetchChoice): boolean {
  if (before.mode === 'all') return false;
  const one = (pattern: string) => pattern.replace('*', 'x');
  const [had, has] = [fetches(before), fetches(after)];
  const leftOut = (before.mode === 'except' ? before.patterns : before.except) ?? [];
  if (leftOut.some((pattern) => has(one(pattern)))) return true;
  if (before.mode === 'except') return false;
  return (
    after.mode !== 'only' ||
    after.patterns.some((pattern) => !before.patterns.includes(pattern) && !had(one(pattern)))
  );
}

/**
 * Fetches one branch of a remote, also one its fetches leave out. Once, it stays as it was then;
 * with `keep` they bring it from now on, unless a pattern leaves it out: nothing takes a single
 * branch back from that.
 */
export async function planFetchBranch(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'fetch' }>,
  b: PlanBuilder,
): Promise<string> {
  const { remote: name = '', branch = '' } = op;
  const title = `Fetch ${name}/${branch}`;
  const now = name.startsWith('-') ? undefined : await readFetched(ctx.repo, name);
  if (!now) b.block(`There is no remote named ${name}.`, { final: true });
  const error = validateRefName(branch);
  if (error) b.block(`${error}.`, { final: true });
  if (!now || error) return title;
  const ref = `refs/heads/${branch}`;
  const { current, remote } = now;
  const brought = fetches(current)(branch);
  const keeps = !brought && !!op.keep && fetches(withBranches(current, [branch]))(branch);
  if (keeps) {
    const key = `remote.${name}.fetch`;
    if (remote.fetch.includes(`^${ref}`))
      b.command(['config', '--unset-all', '--fixed-value', key, `^${ref}`], `Leave ${branch} out no longer.`);
    if (current.mode === 'only' && !matcher(current.patterns)(branch))
      b.command(
        ['remote', 'set-branches', '--add', name, lasting(branch)],
        `Fetch ${branch} as well from now on.`,
        lasting(branch) === branch ? [] : [['*', insideAName(name)]],
      );
  }
  b.command(
    ['fetch', name, `+${ref}:${trackingRefFor(remote, ref) ?? `refs/remotes/${name}/${branch}`}`],
    brought || keeps
      ? `Download the branch ${branch} of ${name}.`
      : `Download the branch ${branch} of ${name} this once: later fetches leave it out, and it stays here as it is now.`,
  );
  return title;
}
