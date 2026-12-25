/*
 * Plans for fetch, pull and push, of branches and tags.
 */

import { createHash } from 'node:crypto';
import type { RefInfo } from '../../../shared/models';
import { isObjectId } from '../../../shared/oid';
import type { DivergedPush, Operation } from '../../../shared/operations';
import { revisions, validateRefName } from '../../git/args';
import { remoteNames } from '../../git/queries';
import { readPullSettings } from '../../repo/pullSettings';
import {
  branchesTracking,
  effectivePushUrls,
  readConfiguredRemotes,
  remoteBranchFor,
  trackingRefFor,
  type ConfiguredRemote,
} from '../../repo/remotes';
import type { Repository } from '../../repo/repository';
import type { PlanBuilder, PlanContext } from '../planner';
import {
  commitTitle,
  count,
  dirtyCount,
  findRef,
  isAncestor,
  plural,
  predictConflicts,
  resolveCommit,
  short,
  warnIfPublished,
} from './common';
import { planFetchBranch, planFetchBranches } from './fetchChoice';
import { commitsOnlyOn, listOf } from './remotes';

/** A tracking ref must resolve to just one server branch before it can guide a pull or a lease. */
function mappedBranch(tracking: string, remotes: readonly ConfiguredRemote[]) {
  const match = remoteBranchFor(tracking, remotes, { unique: true });
  if (!match?.ref.startsWith('refs/heads/') || match.remote.startsWith('-')) return undefined;
  return { remote: match.remote, branch: match.ref.slice('refs/heads/'.length) };
}

/** Git omits the upstream atoms when no fetch setting maps the configured merge ref.
 * Do not turn that into a first push to origin. Recheck settings separately from ref tips. */
async function syncSettings(repo: Repository, branch: RefInfo, b: PlanBuilder, useUpstream: boolean) {
  const read = async () => {
    const option = async (key: string) =>
      (
        await repo.git(['config', '-z', '--get-all', `branch.${branch.short}.${key}`], {
          readOnly: true,
          background: true,
          okExitCodes: [0, 1],
          label: 'Branch settings',
        })
      ).stdout
        .split('\0')
        .slice(0, -1);
    const [remotes, owners, merges] = await Promise.all([
      readConfiguredRemotes(repo),
      option('remote'),
      option('merge'),
    ]);
    const key = JSON.stringify([owners, merges, remotes.map((r) => [r.name, r.fetch])]);
    return { remotes, owners, merges, key };
  };
  const { remotes, owners, merges, key } = await read();
  const upstream = branch.upstreamTarget;
  if (
    useUpstream &&
    (branch.upstream || merges.length) &&
    (!upstream ||
      upstream.remote !== owners.at(-1) ||
      merges.length !== 1 ||
      merges[0] !== `refs/heads/${upstream.branch}`)
  ) {
    b.block(
      `Cannot resolve a single upstream branch for ${branch.short}. Check its upstream and fetch settings.`,
      { final: true },
    );
    return undefined;
  }
  b.recheck = async () =>
    (await read()).key === key
      ? undefined
      : 'The upstream or fetch settings changed. Review the branch again.';
  return remotes;
}

export async function planFetch(ctx: PlanContext, op: Extract<Operation, { kind: 'fetch' }>, b: PlanBuilder) {
  if (op.branches !== undefined) return planFetchBranches(ctx, op.branches, b);
  if (op.branch !== undefined) return planFetchBranch(ctx, op, b);
  const remotes = await remoteNames(ctx.repo);
  if (remotes.length > 1) b.fetchRemotes = remotes;
  if (remotes.length === 0) {
    b.block('This repository has no remotes to fetch from.', { final: true });
    b.needsRemote = true;
  }
  if (op.remote !== undefined && !remotes.includes(op.remote))
    b.block(`There is no remote named ${op.remote}.`, { final: true });
  const args = ['fetch'];
  const flags: [string, string][] = [];
  if (op.prune) {
    args.push('--prune');
    flags.push(['--prune', 'forget remote branches that were deleted on the remote']);
  }
  if (op.tags) {
    args.push('--tags');
    flags.push([
      '--tags',
      'every tag there, also those on commits no branch here has (a plain fetch brings only the tags of the commits it downloads)',
    ]);
  }
  const target = op.remote ?? (remotes.length === 1 ? remotes[0]! : undefined);
  if (target) args.push(target);
  else {
    args.push('--all');
    flags.push(['--all', 'every remote']);
  }
  b.command(
    args,
    op.tags
      ? `Download every tag of ${target ?? 'all remotes'}, with the new commits and branches. Your own branches and files do not change.`
      : `Download new commits, branches and tags from ${target ?? 'all remotes'}. Your own branches and files do not change.`,
    flags,
  );
  if (op.tags)
    b.notice(
      'info',
      'The tags it brings are new tags here. One you already have is never replaced: where the remote’s differs, git keeps yours and says so. Undo cannot take a fetch back.',
    );
  return op.tags ? `Fetch tags from ${target ?? 'all remotes'}` : `Fetch ${target ?? 'all remotes'}`;
}

export async function planPull(ctx: PlanContext, op: Extract<Operation, { kind: 'pull' }>, b: PlanBuilder) {
  const name = ctx.head.branch;
  let title = op.from === undefined ? `Pull ${name ?? 'HEAD'}` : `Pull ${op.from} into ${name ?? 'HEAD'}`;
  const branch = name ? findRef(ctx, name, 'branch') : undefined;
  if (!name || !branch) {
    b.block('Check out a branch to pull into.', { final: true });
    return title;
  }
  // What is pulled: the remote branch asked for, else the branch's upstream.
  let source: RefInfo | undefined;
  if (op.from !== undefined) {
    source = findRef(ctx, op.from, 'remote');
    if (!source) {
      b.block(`There is no remote branch named ${op.from}.`, { final: true });
      return title;
    }
  } else {
    if (!branch.upstream) {
      b.block(`${name} has no upstream branch yet. Push it first (that sets one up).`, { final: true });
      return title;
    }
    source = findRef(ctx, branch.upstream, 'remote');
    if (!source || branch.gone) {
      b.block(
        branch.unfetched
          ? `${branch.upstream} is left out of what is fetched from ${branch.upstreamTarget!.remote}: choose what to fetch to bring it back.`
          : `${branch.upstream} no longer exists on the remote.`,
        { final: true },
      );
      return title;
    }
  }
  const remotes = await syncSettings(ctx.repo, branch, b, op.from === undefined);
  if (!remotes) return title;
  const remote = mappedBranch(source.name, remotes);
  if (
    !remote ||
    (op.from === undefined &&
      (branch.upstreamTarget?.remote !== remote.remote || branch.upstreamTarget.branch !== remote.branch))
  ) {
    b.block(
      `Cannot tell which remote branch ${source.short} tracks. Check the fetch settings before pulling.`,
      { final: true },
    );
    return title;
  }
  const server = `${remote.remote}/${remote.branch}`;
  if (op.from !== undefined) title = `Pull ${server} into ${name}`;
  b.syncTarget = { ...remote, tracking: source.name };
  const head = ctx.head.sha!;
  const incoming = await count(ctx.repo, revisions(source.target, `^${head}`));
  const outgoing = await count(ctx.repo, revisions(head, `^${source.target}`));
  // How: as asked; else as git is set to. With neither, git itself refuses to choose once both
  // sides have commits: forward only then, or, to look over first when the branch has commits of
  // its own, a rebase onto its upstream. Another branch is brought in, not built on: a merge,
  // which rewrites nothing.
  const settings = await readPullSettings(ctx.repo, name);
  const configured = op.mode ? undefined : settings.configured;
  const undecided = op.from === undefined ? 'rebase' : 'merge';
  const mode = op.mode ?? configured?.mode ?? (outgoing > 0 ? undecided : 'ff-only');
  b.pullPreview = {
    mode,
    setting: configured?.setting,
    undecided: !op.mode && !configured && outgoing > 0 ? true : undefined,
  };
  const args = ['pull'];
  const flags: [string, string][] = [];
  const dirty = dirtyCount(ctx.workingTree) > 0;
  switch (mode) {
    case 'ff-only':
      args.push('--ff-only', '--no-rebase');
      flags.push(['--ff-only', 'only move forward; stop if your branch has commits the remote lacks']);
      if (outgoing > 0 && incoming > 0)
        b.block(
          `${name} and ${server} have diverged (${outgoing} local, ${incoming} incoming): choose rebase or merge.`,
        );
      else if (outgoing > 0)
        b.notice(
          'info',
          `${name} has ${plural(outgoing, 'commit')} of its own: if new commits come in, it cannot simply move forward and git stops (then choose rebase or merge).`,
        );
      break;
    case 'rebase': {
      args.push('--rebase', dirty ? '--autostash' : '--no-autostash');
      flags.push(['--rebase', 'replay your local commits on top of the incoming ones (no merge commit)']);
      if (dirty) flags.push(['--autostash', 'set uncommitted changes aside and restore them afterwards']);
      const yours = `your ${plural(outgoing, 'local commit')} ${outgoing === 1 ? 'is' : 'are'}`;
      const hashes = outgoing === 1 ? 'gets a new hash' : 'get new hashes';
      // Only commits that arrive make the local ones move: as of the last fetch, none might.
      if (outgoing > 0 && incoming > 0) {
        b.risk('Rewrites commits');
        b.notice(
          'info',
          `Y${yours.slice(1)} replayed on top of the incoming ones and ${hashes}. Undo puts ${name} back.`,
        );
        // Pulled from another branch than its upstream, its own commits may be there already.
        if (source.short !== branch.upstream) await warnIfPublished(ctx, b, head, source.target);
      } else if (outgoing > 0) {
        b.notice(
          'info',
          `If new commits come in, ${yours} replayed on top of them and ${hashes}. Undo puts ${name} back.`,
        );
      }
      break;
    }
    case 'merge':
      args.push('--no-rebase');
      flags.push([
        '--no-rebase',
        'merge the incoming commits (a merge commit when both sides have new commits)',
      ]);
      // Asked for here although git is set to move forward only: git before 2.34 would still
      // refuse to merge.
      if (settings.ffOnly) {
        args.push('--ff');
        flags.push(['--ff', 'merge, although git is set to move forward only (pull.ff)']);
      }
      args.push('--no-edit');
      flags.push(['--no-edit', 'use the default merge message']);
      break;
  }
  args.push(remote.remote, `refs/heads/${remote.branch}`);
  b.command(args, `Fetch ${server} and bring its new commits into ${name}.`, flags);
  b.notice(
    'info',
    incoming > 0
      ? `As of the last fetch, ${server} has ${plural(incoming, 'commit')} ${name} lacks; pull fetches first, so there may be more.`
      : `As of the last fetch, ${name} ${op.from === undefined ? 'is up to date with' : 'has everything in'} ${server}; pull checks for anything newer.`,
  );
  if (dirty && mode !== 'rebase') {
    b.notice(
      'info',
      'You have uncommitted changes: git stops before touching files that both sides changed.',
    );
  }
  if (mode !== 'ff-only' && incoming > 0 && outgoing > 0) {
    const prediction = await predictConflicts(ctx.repo, head, source.target);
    if (prediction?.predicted) b.conflicts = prediction;
  }
  b.changes.push({
    ref: `refs/heads/${name}`,
    from: head,
    toNew: incoming > 0 ? 'the incoming commits' : 'any new commits',
  });
  return title;
}

/** How many commits a push review names of those the remote branch has more. */
const COMMITS_NAMED = 3;

/**
 * The commits of `theirs` that `ours` lacks: how many of them the branch `ref` never had (by its
 * reflog, as --force-if-includes checks), and the first few of all. `unseen` is undefined when
 * there is no reflog to tell.
 */
async function commitsLacked(
  repo: Repository,
  ref: string,
  theirs: string,
  ours: string,
): Promise<Pick<DivergedPush, 'unseen' | 'commits'>> {
  const options = { readOnly: true, background: true } as const;
  const reflog = await repo.git(['reflog', 'show', '--format=%H', ...revisions(ref)], {
    ...options,
    okExitCodes: [0, 128],
  });
  const had = [...new Set(reflog.stdout.split('\n').filter(isObjectId))];
  const lacked = [theirs, `^${ours}`].join('\n') + '\n';
  // (An entry can name a commit that is gone: `--ignore-missing`.)
  const never = [theirs, `^${ours}`, ...had.map((sha) => `^${sha}`)].join('\n') + '\n';
  const first = async (stdin: string, unseen: boolean) => {
    const format = '--format=%H%x00%an%x00%at%x00%s';
    const args = ['log', format, `--max-count=${COMMITS_NAMED}`, '--ignore-missing', '--stdin'];
    const log = await repo.git(args, { ...options, stdin });
    return log.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha = '', author = '', time = '', ...subject] = line.split('\0');
        return { sha, subject: subject.join('\0'), author, time: Number(time), unseen };
      });
  };
  if (had.length === 0) return { commits: await first(lacked, false) };
  const [all, strange, counted] = await Promise.all([
    first(lacked, false),
    first(never, true),
    repo.git(['rev-list', '--count', '--ignore-missing', '--stdin'], { ...options, stdin: never }),
  ]);
  const others = all.filter(({ sha }) => !strange.some((commit) => commit.sha === sha));
  return {
    unseen: Number(counted.stdout.trim()) || 0,
    commits: [...strange, ...others].slice(0, COMMITS_NAMED),
  };
}

/** Capture Git's upstream and effective push URLs before committing. URLs stay in the host. */
export async function commitPushDestination(repo: Repository, branch: string) {
  const [remotes, upstream] = await Promise.all([
    remoteNames(repo),
    repo.git(
      ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`],
      {
        readOnly: true,
        background: true,
        label: 'Push upstream',
      },
    ),
  ]);
  const [name, ref] = upstream.stdout.trimEnd().split('\0');
  const remote = name || (remotes.includes('origin') ? 'origin' : remotes[0]);
  if (!remote || !remotes.includes(remote)) return undefined;
  const target = ref || `refs/heads/${branch}`;
  const urls = await effectivePushUrls(repo, remote);
  const key = createHash('sha256')
    .update(JSON.stringify([repo.root, branch, remote, target, urls]))
    .digest('hex');
  return { remote, target, key };
}

export async function planPush(ctx: PlanContext, op: Extract<Operation, { kind: 'push' }>, b: PlanBuilder) {
  const name = op.branch ?? ctx.head.branch;
  // Under a name on the remote that the review asks for (“Push to another branch”).
  const elsewhere = op.to !== undefined;
  let title = elsewhere ? `Push ${name ?? 'HEAD'} to another branch` : `Push ${name ?? 'HEAD'}`;
  const branch = name ? findRef(ctx, name, 'branch') : undefined;
  if (!name || !branch) {
    b.block(name ? `There is no branch named ${name}.` : 'Check out a branch to push.', { final: true });
    return title;
  }
  const configured = await syncSettings(ctx.repo, branch, b, !elsewhere);
  if (!configured) return title;
  const remotes = configured.map((r) => r.name);
  if (remotes.length === 0) {
    b.block('This repository has no remote to push to. Add one first.', { final: true });
    b.needsRemote = true;
    return title;
  }
  const upstream = branch.upstreamTarget;
  const remote = op.remote ?? upstream?.remote ?? (remotes.includes('origin') ? 'origin' : remotes[0]!);
  const selected = configured.find((r) => r.name === remote);
  if (!selected || remote.startsWith('-')) {
    b.block(
      !selected
        ? `There is no remote named ${remote}.`
        : `Git would read the remote name ${remote} as an option.`,
      { final: true },
    );
    return title;
  }
  const asked = op.to?.trim();
  const toUpstream = !elsewhere && upstream?.remote === remote;
  const target = asked ?? (toUpstream ? upstream.branch : name);
  if (op.afterCommit) {
    const { head, destination } = op.afterCommit;
    const recheck = async () => {
      const [current, tip] = await Promise.all([commitPushDestination(ctx.repo, name), ctx.repo.head()]);
      if (tip.sha !== head || tip.branch !== name)
        return 'The branch or its tip changed after the commit. Review it before pushing.';
      if (
        !current ||
        current.key !== destination ||
        current.remote !== remote ||
        current.target !== `refs/heads/${target}`
      )
        return 'The push destination changed. Review the remote and branch before pushing.';
      return undefined;
    };
    const changed =
      ctx.state.branch !== name || ctx.state.head !== head || branch.target !== head || op.upTo
        ? 'The branch or its tip changed after the commit. Review it before pushing.'
        : await recheck();
    if (changed) {
      b.block(changed, { final: true });
      return title;
    }
    const settingsChanged = b.recheck;
    b.recheck = async () => (await settingsChanged?.()) ?? recheck();
  }
  let named = true;
  if (asked !== undefined) {
    const onRemote = ctx.refs.refs.flatMap((ref) => {
      if (ref.kind !== 'remote') return [];
      const mapped = mappedBranch(ref.name, configured);
      return mapped?.remote === remote ? [mapped.branch] : [];
    });
    b.pushPreview = {
      branch: name,
      remote,
      remotes,
      branches: onRemote.filter((other) => other.includes(asked)).slice(0, PUSH_TARGETS_OFFERED),
    };
    const problem = validateRefName(asked);
    if (asked === '')
      b.block(`Name the branch on ${remote} to push ${name} to.`, { field: 'to', missing: true });
    else if (problem) b.block(`${problem}.`, { field: 'to' });
    named = !problem;
    if (named) title = `Push ${name} to ${remote}/${target}`;
  }
  const tracking = named ? trackingRefFor(selected, `refs/heads/${target}`) : undefined;
  /** Its upstream is left out of what is fetched: only the remote knows what it has. */
  const unfetched = toUpstream && !!branch.unfetched && target === upstream.branch;
  const mapped = tracking && mappedBranch(tracking, configured);
  if (
    (tracking &&
      (!tracking.startsWith('refs/remotes/') ||
        !mapped ||
        mapped.remote !== remote ||
        mapped.branch !== target)) ||
    (toUpstream && !unfetched && tracking !== `refs/remotes/${branch.upstream}`)
  ) {
    b.block(
      `Cannot verify which local ref tracks ${remote}/${target}. Check the fetch settings before pushing.`,
      { final: true },
    );
    return title;
  }
  const remoteRef = tracking
    ? ctx.refs.refs.find((ref) => ref.kind === 'remote' && ref.name === tracking)
    : undefined;
  if (named) b.syncTarget = { remote, branch: target, tracking };
  // What is pushed: the branch, or its commits up to the one asked for.
  let tip = branch.target;
  let staying = 0;
  if (op.upTo !== undefined) {
    const commit = await resolveCommit(ctx.repo, op.upTo);
    if (!commit || !(await isAncestor(ctx.repo, commit, branch.target))) {
      b.block(commit ? `${short(commit)} is not a commit of ${name}.` : `${op.upTo} is not a commit.`, {
        final: true,
      });
      return title;
    }
    tip = commit;
    staying = await count(ctx.repo, revisions(branch.target, `^${commit}`));
    title = `Push ${name} up to ${await commitTitle(ctx.repo, commit)}`;
  }
  const partly = op.upTo !== undefined;
  const upTo = partly ? `, up to ${short(tip)},` : '';
  const [outgoing, incoming] = await Promise.all([
    remoteRef
      ? count(ctx.repo, revisions(tip, `^${remoteRef.target}`))
      : count(ctx.repo, ['--not', '--remotes', '--not', ...revisions(tip)]),
    remoteRef ? count(ctx.repo, revisions(remoteRef.target, `^${tip}`)) : 0,
  ]);
  // The remote has commits the branch lacks. Rewritten or dropped here, they are to be replaced;
  // somebody else's are to be pulled first. Which they are tells the branch's reflog.
  const plain = !elsewhere && !partly;
  const lacked =
    remoteRef && incoming > 0 && (plain || op.force)
      ? await commitsLacked(ctx.repo, `refs/heads/${name}`, remoteRef.target, tip)
      : undefined;
  // (Behind only, with nothing to push, is no case for a choice, unless commits were dropped here.)
  if (plain && lacked && remoteRef && (outgoing > 0 || lacked.unseen === 0)) {
    const shared = PROTECTED.test(target);
    const fitting =
      shared || lacked.unseen === undefined ? undefined : lacked.unseen > 0 ? 'pull' : 'replace';
    const way = op.force === undefined ? fitting : op.force ? 'replace' : 'pull';
    b.diverged = {
      local: name,
      checkedOut: !!branch.isHead,
      remote,
      branch: target,
      from: toUpstream ? undefined : remoteRef.short,
      total: incoming,
      ahead: outgoing > 0,
      shared,
      way,
      ...lacked,
    };
    if (way) b.action = way === 'replace' ? 'Force push' : 'Pull first…';
  }
  const force = b.diverged ? b.diverged.way === 'replace' : op.force;
  // Pushed elsewhere, or in part, the branch keeps the upstream it has (or none) unless asked.
  const setUpstream = !partly && (op.setUpstream ?? (!elsewhere && !branch.upstream));

  b.pushRemote = remote;
  const args = ['push'];
  const flags: [string, string][] = [];
  if (setUpstream) {
    args.push('--set-upstream');
    flags.push(['--set-upstream', `remember ${remote}/${target} as ${name}’s upstream (for pull and push)`]);
  }
  // A branch to create elsewhere is created, or nothing is done: one of that name that was not
  // fetched yet is never moved unseen.
  const creating = elsewhere && named && !remoteRef;
  if (force || creating) {
    // The lease: replace the remote branch only if it is still what this plan showed. (With an
    // explicit value, git's --force-if-includes does nothing: the plan checks that instead.)
    args.push(`--force-with-lease=refs/heads/${target}:${remoteRef?.target ?? ''}`);
    flags.push([
      '--force-with-lease',
      remoteRef
        ? `replace ${remote}/${target}, but only if it is still at ${short(remoteRef.target)} (as shown here)`
        : `create ${remote}/${target}, but only if it does not exist yet`,
    ]);
  }
  if (op.tags) {
    args.push('--follow-tags');
    flags.push(['--follow-tags', 'also push annotated tags on the pushed commits']);
  }
  if (op.noVerify) {
    args.push('--no-verify');
    flags.push(['--no-verify', 'skip the local pre-push hook for this push only']);
    b.notice('warning', 'This push skips the local pre-push hook. Server checks still apply.');
  }
  // Pin the object sent by Commit & Push even if another tool advances the branch while
  // Git starts. A first publication needs the branch name for --set-upstream.
  const pinned = partly || (!!op.afterCommit && !setUpstream);
  // Qualify both ends: a tag can share the source name, and remote.<name>.push can redirect a bare push.
  args.push(remote, `${pinned ? tip : branch.name}:refs/heads/${target}`);
  const left =
    staying > 0 ? ` ${plural(staying, 'newer commit')} ${staying === 1 ? 'stays' : 'stay'} local.` : '';
  b.command(
    args,
    !named
      ? `Push ${name} to a branch on ${remote}.`
      : elsewhere
        ? remoteRef
          ? `Move the branch ${target} on ${remote} to where ${name} is (${plural(outgoing, 'new commit')}).`
          : `Create the branch ${target} on ${remote} from ${name}${outgoing > 0 ? ` (${plural(outgoing, 'new commit')})` : ''}.`
        : (remoteRef
            ? force && outgoing === 0 && incoming > 0
              ? `Put ${remote}/${target} back to ${short(tip)}, where ${name} is.`
              : `Send ${plural(outgoing, 'commit')} of ${name}${upTo} to ${remote}/${target}.`
            : unfetched
              ? `Send ${name}${upTo} to ${remote}/${target}.`
              : `Publish ${name}${upTo} as ${remote}/${target}${outgoing > 0 ? ` (${plural(outgoing, 'new commit')})` : ''}.`) +
          left,
    flags,
  );

  if (b.diverged && !force) {
    // Not refused: the review asks which way to go on, and runs none of this.
    b.blocked = true;
  } else if (incoming > 0 && !force) {
    if (outgoing === 0)
      b.block(
        elsewhere || partly
          ? `${remote}/${target} is ahead of ${partly ? short(tip) : name}: there is nothing to push to it.`
          : `${remote}/${target} is ahead of ${name}: nothing to push. Pull to get its ${plural(incoming, 'commit')}.`,
      );
    else
      b.block(
        elsewhere
          ? `${remote}/${target} has ${plural(incoming, 'commit')} that ${name} lacks, so the push would be rejected. A force push (with lease) replaces ${incoming === 1 ? 'it' : 'them'}.`
          : `${remote}/${target} has ${plural(incoming, 'commit')} that ${name} lacks, so the push would be rejected. Pull first — or, if you rewrote ${name} on purpose, force push (with lease).`,
      );
  } else if (outgoing === 0 && remoteRef && !force && !op.tags) {
    b.block(
      partly
        ? `${remote}/${target} already has ${short(tip)} and the commits before it.`
        : `${remote}/${target} already has everything in ${name}.`,
    );
  }
  if (unfetched) {
    if (force)
      b.block(
        `${remote}/${target} is left out of what is fetched from ${remote}, so there is no telling what a force push would replace. Choose what to fetch, and bring it back first.`,
        { final: true },
      );
    else
      b.notice(
        'info',
        `${remote}/${target} is left out of what is fetched from ${remote}: ${remote} refuses the push if it has commits that ${name} lacks.`,
      );
  }
  if (creating)
    b.notice(
      'info',
      `As of the last fetch, ${remote} has no branch named ${target}: the push creates it, and git refuses if there is one by now.`,
    );
  else if (elsewhere && remoteRef && incoming === 0 && outgoing > 0)
    b.notice('info', `${remote}/${target} exists: it moves forward by ${plural(outgoing, 'commit')}.`);
  if (elsewhere && named && !setUpstream && (upstream?.remote !== remote || upstream.branch !== target))
    b.notice(
      'info',
      upstream
        ? `${name} keeps its upstream, ${upstream.remote}/${upstream.branch}: pull and push still go there.`
        : `${name} still has no upstream after this.`,
    );
  if (force && incoming > 0) {
    b.risk('Removes commits from the remote');
    b.notice(
      'danger',
      `${plural(incoming, 'commit')} on ${remote}/${target} will be removed from the remote. Anyone who built on ${incoming === 1 ? 'it' : 'them'} will have to recover; git refuses if the remote changed since your last fetch.`,
    );
    // Commits a fetch brought in that this branch never had: replacing them unseen is how
    // someone else's work gets lost.
    const unseen = lacked?.unseen;
    if (unseen === undefined)
      b.notice(
        'warning',
        `Git keeps no record here of what ${name} had before, so there is no telling whether ${incoming === 1 ? 'it is' : 'they are'} yours. Look at ${incoming === 1 ? 'it' : 'them'} in the graph before replacing ${incoming === 1 ? 'it' : 'them'}.`,
      );
    else if (unseen > 0)
      b.notice(
        'danger',
        `${unseen === incoming ? (unseen === 1 ? 'It' : 'They') : `${unseen} of them`} never ${unseen === 1 ? 'was' : 'were'} in your ${name}: ${unseen === 1 ? 'it' : 'they'} arrived with a fetch. Look at ${unseen === 1 ? 'it' : 'them'} in the graph before replacing ${unseen === 1 ? 'it' : 'them'}.`,
      );
    if (PROTECTED.test(target))
      b.notice('warning', `${target} looks like a shared branch: force pushing it affects everyone.`);
  } else if (force) {
    b.notice('info', 'Nothing on the remote would be lost: this is a plain push with a safety check.');
  }
  if (!b.diverged || force) b.notice('info', 'A push changes the remote, which Undo cannot take back.');
  // Until the branch it goes to is named, there is no saying what moves.
  if (named && !unfetched)
    b.changes.push({
      ref: `refs/remotes/${remote}/${target}`,
      from: remoteRef?.target,
      to: tip,
    });
  return force ? title.replace(/^Push/, 'Force push') : title;
}

const PROTECTED = /^(?:main|master|trunk|develop|release\/.+)$/;

/** How many of a remote's branches the review of a push to another branch offers as its name is typed. */
const PUSH_TARGETS_OFFERED = 50;

/** The remote a tag operation talks to: the one asked for, else origin, else the only one. */
async function tagRemote(
  ctx: PlanContext,
  asked: string | undefined,
  b: PlanBuilder,
): Promise<string | undefined> {
  const remotes = await remoteNames(ctx.repo);
  if (remotes.length === 0) {
    b.block('This repository has no remote.', { final: true });
    b.needsRemote = true;
    return undefined;
  }
  const remote =
    asked ?? (remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : undefined);
  if (!remote) {
    b.block(`Choose a remote: ${remotes.join(', ')}.`, { final: true });
    return undefined;
  }
  if (!remotes.includes(remote)) {
    b.block(`There is no remote named ${remote}.`, { final: true });
    return undefined;
  }
  return remote;
}

export async function planPushTag(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'pushTag' }>,
  b: PlanBuilder,
) {
  const title = op.name ? `${op.replace ? 'Replace' : 'Push'} tag ${op.name}` : 'Push all tags';
  if (op.name !== undefined) {
    if (validateRefName(op.name) || !ctx.state.refs[`refs/tags/${op.name}`]) {
      b.block(`There is no tag named ${op.name}.`);
      return title;
    }
  }
  const remote = await tagRemote(ctx, op.remote, b);
  if (!remote) return title;
  b.pushRemote = remote;
  // What the remote has of tags, as Lanefold last read it (as of a fetch, a pull or a push).
  const known = ctx.remoteTags?.current(remote)?.tags;
  if (op.name === undefined) {
    b.command(['push', remote, '--tags'], `Publish every local tag on ${remote}.`, [
      ['--tags', 'all tags under refs/tags'],
    ]);
    if (known) describeTagsSent(ctx, remote, known, b);
    else
      b.notice(
        'info',
        'A tag that already exists on the remote is not replaced. Undo cannot take back a push.',
      );
    return `Push all tags to ${remote}`;
  }
  const ref = `refs/tags/${op.name}`;
  const theirs = op.replace ? ctx.remoteTags?.list(remote)?.tags.get(op.name) : known?.get(op.name);
  if (op.replace) {
    // Replaced only if it is still the one last read there (someone may have changed it since).
    const lease = theirs ? `--force-with-lease=${ref}:${theirs.object}` : '--force';
    b.command(['push', remote, lease, ref], `Put the tag ${op.name} here in the place of ${remote}’s.`, [
      theirs
        ? [
            '--force-with-lease',
            `replace it only if it is still the one ${remote} had when its tags were read`,
          ]
        : ['--force', 'replace it, whatever it is there'],
    ]);
    b.risk('Replaces it on the remote');
    b.notice(
      'danger',
      `Everyone who fetched ${op.name} from ${remote} keeps the old one: git does not replace a tag someone already has. Undo cannot take back a push.`,
    );
    return `Replace tag ${op.name} on ${remote}`;
  }
  if (theirs && theirs.object !== ctx.state.refs[ref]) {
    b.block(
      `${remote} has another ${op.name}, on ${short(theirs.commit)}: a push does not replace a tag. Replace it there instead.`,
    );
    return title;
  }
  b.command(['push', remote, ref], `Publish the tag ${op.name} on ${remote}.`);
  b.notice(
    'info',
    theirs
      ? `${remote} has ${op.name} already: there is nothing to send. Undo cannot take back a push.`
      : known
        ? 'Undo cannot take back a push.'
        : 'A tag that already exists on the remote is not replaced. Undo cannot take back a push.',
  );
  return `Push tag ${op.name} to ${remote}`;
}

/** What pushing every tag to `remote` sends, and leaves, by what it has of tags (`known`). */
function describeTagsSent(
  ctx: PlanContext,
  remote: string,
  known: ReadonlyMap<string, { readonly object: string }>,
  b: PlanBuilder,
): void {
  const sent: string[] = [];
  const kept: string[] = [];
  let there = 0;
  for (const [ref, object] of Object.entries(ctx.state.refs)) {
    if (!ref.startsWith('refs/tags/')) continue;
    const name = ref.slice('refs/tags/'.length);
    const theirs = known.get(name);
    if (!theirs) sent.push(name);
    else if (theirs.object === object) there++;
    else kept.push(name);
  }
  const already =
    there > 0 ? `; ${plural(there, 'other tag')} ${there === 1 ? 'is' : 'are'} there already` : '';
  b.notice(
    'info',
    sent.length > 0
      ? `Sends ${listOf(sent)} to ${remote}${already}. Undo cannot take back a push.`
      : `Every tag here is on ${remote} already: there is nothing to send.`,
  );
  if (kept.length > 0) {
    const one = kept.length === 1;
    b.notice(
      'warning',
      `${remote} has another ${listOf(kept)}: git does not replace ${one ? 'it' : 'them'}, and the push fails for ${one ? 'it' : 'them'}. To replace ${one ? 'it' : 'one'}, use Replace on ${remote} in ${one ? 'its' : 'the tag’s'} menu.`,
    );
  }
}

export async function planDeleteRemoteTag(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'deleteRemoteTag' }>,
  b: PlanBuilder,
) {
  const title = `Delete tag ${op.name} from the remote`;
  if (validateRefName(op.name)) {
    b.block(`${op.name} is not a valid tag name.`);
    return title;
  }
  const remote = await tagRemote(ctx, op.remote, b);
  if (!remote) return title;
  b.pushRemote = remote;
  b.command(
    ['push', remote, '--delete', `refs/tags/${op.name}`],
    `Delete the tag ${op.name} from ${remote}.`,
    [['--delete', 'remove the ref from the remote']],
  );
  b.risk('Deletes it from the remote');
  const known = ctx.remoteTags?.current(remote)?.tags;
  if (known && !known.has(op.name))
    b.notice('info', `${remote} did not have ${op.name} when its tags were last read.`);
  b.notice(
    'danger',
    `Everyone who fetches from ${remote} loses the tag; Undo cannot bring it back there. Your local tag stays.`,
  );
  return `Delete tag ${op.name} from ${remote}`;
}

/** A branch on a remote, and the remote branch here that stands for it. */
export interface RemoteBranchTarget {
  readonly remote: string;
  /** Its full name on the remote (“refs/heads/feature”). */
  readonly ref: string;
  /** Its name on the remote (“feature”). */
  readonly branch: string;
  /** The remote branch here (“origin/feature”). */
  readonly tracking: RefInfo;
}

/**
 * The branch on a remote that the remote branch `name` (“origin/feature”) stands for, or
 * undefined after blocking the plan: the remote's fetch settings tell (see remoteBranchFor).
 * Without `b`, nothing is blocked: whether there is one is the question.
 */
export async function remoteBranchTarget(
  ctx: PlanContext,
  name: string,
  b?: PlanBuilder,
): Promise<RemoteBranchTarget | undefined> {
  const target = targetAmong(ctx, name, await readConfiguredRemotes(ctx.repo));
  if (typeof target !== 'string') return target;
  b?.block(target, { final: true });
  return undefined;
}

/** What {@link remoteBranchTarget} finds, given the remotes: the branch, or why there is none. */
function targetAmong(
  ctx: PlanContext,
  name: string,
  remotes: readonly ConfiguredRemote[],
): RemoteBranchTarget | string {
  const tracking = findRef(ctx, name, 'remote');
  if (!tracking) return `There is no remote branch named ${name}.`;
  const found = remoteBranchFor(tracking.name, remotes);
  if (!found)
    return remotes.some((remote) => name.startsWith(`${remote.name}/`))
      ? `Lanefold cannot tell which branch of the remote ${name} stands for: the remote’s fetch settings do not name it. Delete it in a terminal.`
      : `${name} belongs to no remote of this repository any more: there is nowhere to delete it from.`;
  if (!found.ref.startsWith('refs/heads/'))
    return `${name} stands for ${found.ref} on ${found.remote}, which is not a branch.`;
  // A name configured by hand may start with "-": git would read it as an option.
  if (found.remote.startsWith('-'))
    return `git would read the remote name ${found.remote} as an option: delete it in a terminal.`;
  return { ...found, branch: found.ref.slice('refs/heads/'.length), tracking };
}

/**
 * Plans `git push --delete` of a branch on its remote, leased to the commit it was at when last
 * fetched: someone's commits pushed since are never deleted unseen. Git deletes the remote
 * branch here as it pushes. `risk`: what that means, for the sheet's badge; `doneFirst`: what the
 * steps planned before it did, should it fail (see PlanRecord.doneFirst).
 */
export function deleteOnRemote(
  b: PlanBuilder,
  target: RemoteBranchTarget,
  { risk = 'Deletes it from the remote', doneFirst }: { risk?: string; doneFirst?: string } = {},
): void {
  const { remote, ref, branch, tracking } = target;
  b.pushRemote = remote;
  if (doneFirst) b.doneFirst[b.commands.length] = doneFirst;
  b.command(
    ['push', `--force-with-lease=${ref}:${tracking.target}`, remote, '--delete', ref],
    `Delete the branch ${branch} from ${remote} (and ${tracking.short} here).`,
    [
      [
        '--force-with-lease',
        `only if it is still at ${short(tracking.target)}, as last fetched: git refuses if someone pushed to it since`,
      ],
      ['--delete', 'remove the branch from the remote'],
    ],
  );
  b.risk(risk);
  b.changes.push({ ref: tracking.name, from: tracking.target });
}

/** The remote's default branch, as last fetched (git refuses to delete a bare repository's own). */
async function defaultBranchOf(ctx: PlanContext, remote: string): Promise<string> {
  const { stdout } = await ctx.repo.git(['symbolic-ref', '-q', `refs/remotes/${remote}/HEAD`], {
    readOnly: true,
    background: true,
    label: 'Default branch',
    okExitCodes: [0, 1, 128],
  });
  return stdout.trim();
}

/**
 * What deleting a branch from its remote means: for everyone, for commits only it has
 * (`orphaned`, 0 when the plan says so itself), for the remote's default branch, and for local
 * branches tracking it (but `deleted`, going too). `renamedTo`: a rename, which pushed it there
 * under that name first.
 */
export async function remoteDeleteNotices(
  ctx: PlanContext,
  b: PlanBuilder,
  target: RemoteBranchTarget,
  orphaned: number,
  deleted?: string,
  renamedTo?: string,
): Promise<void> {
  const { remote, branch, tracking } = target;
  const them = orphaned === 1 ? 'it' : 'them';
  if (orphaned > 0) {
    b.risk('Leaves commits behind');
    b.orphaned = orphaned;
  }
  b.notice(
    'danger',
    (renamedTo
      ? `Everyone who fetches from ${remote} loses ${branch} and gets ${renamedTo} instead; Undo renames the branch back here only, not on ${remote}.`
      : `Everyone who fetches from ${remote} loses ${branch}; Undo cannot bring it back there.`) +
      (orphaned > 0
        ? ` ${plural(orphaned, 'commit')} ${orphaned === 1 ? 'is' : 'are'} only on it: no branch keeps ${them} after that. To keep ${them}, create a branch at ${tracking.short} first.`
        : ''),
  );
  if ((await defaultBranchOf(ctx, remote)) === tracking.name)
    b.notice(
      'warning',
      `${branch} is ${remote}’s default branch: the remote will most likely refuse to delete it` +
        (renamedTo ? `, leaving ${remote} with both ${branch} and ${renamedTo}.` : '.'),
    );
  else if (PROTECTED.test(branch))
    b.notice(
      'warning',
      `${branch} looks like a shared branch: ${renamedTo ? 'renaming' : 'deleting'} it affects everyone who uses ${remote}.`,
    );
  const tracked = (await branchesTracking(ctx.repo, remote))
    .filter((local) => local.upstream === tracking.short && local.branch !== deleted)
    .map((local) => local.branch);
  if (tracked.length > 0) {
    const one = tracked.length === 1;
    b.notice(
      'info',
      `${listOf(tracked, 3)} ${one ? 'tracks' : 'track'} it: afterwards, ${one ? 'its' : 'their'} upstream shows as gone, and a push publishes ${one ? 'it' : 'them'} again.`,
    );
  }
}

export async function planDeleteRemoteBranch(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'deleteRemoteBranch' }>,
  b: PlanBuilder,
) {
  const target = await remoteBranchTarget(ctx, op.name, b);
  if (!target) return `Delete ${op.name}`;
  deleteOnRemote(b, target);
  await remoteDeleteNotices(ctx, b, target, await commitsOnlyOn(ctx, [target.tracking.name]));
  return `Delete branch ${target.branch} from ${target.remote}`;
}

/** Arguments of one push at most: Windows limits a command line to 32K characters. */
const MAX_PUSH = 24_000;

/** The branches in as few pushes as their names allow. */
function inPushes(targets: readonly RemoteBranchTarget[]): RemoteBranchTarget[][] {
  const pushes: RemoteBranchTarget[][] = [];
  let length = 0;
  for (const target of targets) {
    // Its lease ("--force-with-lease=<ref>:<commit>") and itself.
    const own = 2 * target.ref.length + target.tracking.target.length + 24;
    if (pushes.length === 0 || length + own > MAX_PUSH) {
      pushes.push([]);
      length = 0;
    }
    pushes.at(-1)!.push(target);
    length += own;
  }
  return pushes;
}

export async function planDeleteRemoteBranches(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'deleteRemoteBranches' }>,
  b: PlanBuilder,
) {
  const remotes = await readConfiguredRemotes(ctx.repo);
  const targets: RemoteBranchTarget[] = [];
  const staying: string[] = [];
  for (const name of new Set(op.names)) {
    const target = targetAmong(ctx, name, remotes);
    if (typeof target === 'string') staying.push(target);
    else targets.push(target);
  }
  const remote = targets[0]?.remote;
  if (remote === undefined) {
    if (staying.length === 0) b.block('There are no branches to delete.', { final: true });
    for (const reason of staying) b.block(reason, { final: true });
    return 'Delete remote branches';
  }
  if (targets.some((target) => target.remote !== remote)) {
    b.block('These branches are on several remotes: delete those of one remote at a time.', { final: true });
    return 'Delete remote branches';
  }
  for (const reason of staying) b.notice('info', reason);
  b.pushRemote = remote;
  const pushes = inPushes(targets);
  const deletes = (some: readonly RemoteBranchTarget[], how = '') =>
    `Delete ${listOf(
      some.map(({ branch }) => branch),
      3,
    )} from ${remote}, and ${some.length === 1 ? 'its remote branch' : 'their remote branches'} here${how}.`;
  // Each push says which are its own; above them, all are named once.
  if (pushes.length > 1) b.summary = deletes(targets, `, in ${pushes.length} pushes`);
  let done = 0;
  for (const some of pushes) {
    if (done > 0)
      b.doneFirst[b.commands.length] =
        `${done} of the ${targets.length} branches are deleted from ${remote}, the others are not`;
    done += some.length;
    b.command(
      [
        'push',
        ...some.map(({ ref, tracking }) => `--force-with-lease=${ref}:${tracking.target}`),
        remote,
        '--delete',
        ...some.map(({ ref }) => ref),
      ],
      deletes(some),
      [
        [
          '--force-with-lease',
          'only those still at the commit they were last fetched at: git leaves out any that someone pushed to since',
        ],
        ['--delete', 'remove the branches from the remote'],
      ],
    );
  }
  for (const { tracking } of targets) b.changes.push({ ref: tracking.name, from: tracking.target });
  b.risk('Deletes them from the remote');
  await remoteDeletesNotices(ctx, b, remote, targets);
  return targets.length === 1
    ? `Delete branch ${targets[0]!.branch} from ${remote}`
    : `Delete ${plural(targets.length, 'branch', 'branches')} from ${remote}`;
}

/** What deleting several branches from a remote means (see {@link remoteDeleteNotices}, for one). */
async function remoteDeletesNotices(
  ctx: PlanContext,
  b: PlanBuilder,
  remote: string,
  targets: readonly RemoteBranchTarget[],
): Promise<void> {
  const one = targets.length === 1;
  const orphaned = await commitsOnlyOn(
    ctx,
    targets.map(({ tracking }) => tracking.name),
  );
  if (orphaned > 0) {
    b.risk('Leaves commits behind');
    b.orphaned = orphaned;
  }
  b.notice(
    'danger',
    `Everyone who fetches from ${remote} loses ${one ? targets[0]!.branch : `these ${targets.length} branches`}; Undo cannot bring ${one ? 'it' : 'them'} back there.` +
      (orphaned > 0
        ? ` ${plural(orphaned, 'commit')} ${orphaned === 1 ? 'is' : 'are'} only on ${one ? 'it' : 'them'}: no branch keeps ${orphaned === 1 ? 'it' : 'them'} after that.`
        : ''),
  );
  const defaultBranch = await defaultBranchOf(ctx, remote);
  const main = targets.find(({ tracking }) => tracking.name === defaultBranch);
  if (main)
    b.notice(
      'warning',
      `${main.branch} is ${remote}’s default branch: the remote will most likely refuse to delete it.`,
    );
  const shared = targets.filter((target) => target !== main && PROTECTED.test(target.branch));
  if (shared.length > 0)
    b.notice(
      'warning',
      `${listOf(
        shared.map(({ branch }) => branch),
        3,
      )} ${shared.length === 1 ? 'looks like a shared branch: deleting it' : 'look like shared branches: deleting them'} affects everyone who uses ${remote}.`,
    );
  const names = new Set(targets.map(({ tracking }) => tracking.short));
  const tracked = (await branchesTracking(ctx.repo, remote))
    .filter((local) => names.has(local.upstream))
    .map((local) => local.branch);
  if (tracked.length > 0)
    b.notice(
      'info',
      tracked.length === 1
        ? `${tracked[0]} tracks ${one ? 'it' : 'one of them'}: afterwards, its upstream shows as gone, and a push publishes it again.`
        : `${listOf(tracked, 3)} track ${one ? 'it' : 'some of them'}: afterwards, their upstreams show as gone, and a push publishes them again.`,
    );
}
