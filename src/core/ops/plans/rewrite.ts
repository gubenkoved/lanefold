/*
 * Plans for editing history: an arranged history edit (interactive rebase with the planned todo),
 * and amending a commit with the staged changes.
 */

import { isObjectId } from '../../../shared/oid';
import type { Operation } from '../../../shared/operations';
import {
  execProblem,
  firstRewritten,
  replaysAll,
  groupMessage,
  groupRewrite,
  layoutTodo,
  normalizeRewrite,
  renderTodo,
  staysInPlace,
  validateRewrite,
} from '../../../shared/rewrite';
import { revisions } from '../../git/args';
import {
  listedCommits,
  MAX_REWRITE_COMMITS,
  readRange,
  readRewriteRange,
  simulateAmendInto,
  type Range,
} from '../../rebase/rewrite';
import { startName, StartProblem } from '../../rebase/setup';
import { commitsAndMerges } from '../../util/wording';
import type { PlanBuilder, PlanContext } from '../planner';
import {
  otherBranchesAt,
  commitName,
  commitTitle,
  count,
  describeDirty,
  dirtyCount,
  findRef,
  isAncestor,
  noteLeftOut,
  parentsOf,
  plural,
  replayFlags,
  resolveCommit,
  revLabel,
  short,
  warnIfPublished,
} from './common';
import { noteFlattened, noteMergeCommits } from './flatten';

/**
 * Puts the staged changes into a commit of the current branch: HEAD is simply amended; an
 * older commit (after the branch's last merge) gets them from a “fixup!” commit that
 * Lanefold places immediately after the target, replaying every other commit in order.
 */
export async function planAmendInto(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'amendInto' }>,
  b: PlanBuilder,
) {
  const name = ctx.head.branch ?? 'HEAD';
  const head = ctx.head.sha;
  const commit = await resolveCommit(ctx.repo, op.commit);
  const title = `Amend ${commit ? await commitTitle(ctx.repo, commit) : op.commit} with the staged changes`;
  if (!head) {
    b.block('There is no commit to amend yet.');
    return title;
  }
  if (!commit) {
    b.block(`${op.commit} is not a commit.`);
    return title;
  }
  const tree = ctx.workingTree;
  if (tree.conflicted > 0) {
    b.block('Resolve the conflicts first.');
    return title;
  }
  if (tree.staged === 0) {
    b.block(`Stage what belongs in ${short(commit)} first: only staged changes go into it.`);
    return title;
  }
  const keepUnstaged = tree.unstaged > 0 ? 'Changes that are not staged stay out of it, as they are.' : '';

  if (commit === head) {
    b.command(
      ['commit', '--amend', '--no-edit'],
      `Put the staged changes into ${short(commit)}, keeping its message.`,
      [
        ['--amend', 'replace the last commit instead of adding one'],
        ['--no-edit', 'keep its message'],
      ],
    );
    b.changes.push({
      ref: ctx.head.branch ? `refs/heads/${ctx.head.branch}` : 'HEAD',
      from: head,
      toNew: 'the amended commit',
    });
    const [parent] = await parentsOf(ctx.repo, head);
    await warnIfPublished(ctx, b, head, parent);
    b.notice('info', `Undo brings the changes back as staged. ${keepUnstaged}`.trim());
    return title;
  }

  if (!(await isAncestor(ctx.repo, commit, head))) {
    b.block(`${short(commit)} is not in the history of ${name}.`);
    return title;
  }
  // The target keeps its message, so the todo only needs plain fixup, never fixup -C.
  if (!ctx.canRewrite) {
    b.block('Amending an earlier commit needs Lanefold’s rebase helper.');
    return title;
  }
  const [parent] = await parentsOf(ctx.repo, commit);
  const range = await readRewriteRange(ctx.repo, parent ?? null);
  if (!range || range.tooMany) {
    b.block(`${short(commit)} is too far back (more than ${MAX_REWRITE_COMMITS.toLocaleString()} commits).`);
    return title;
  }
  if (range.merges > 0) {
    b.block(
      `${name} has ${plural(range.merges, 'merge commit')} after ${short(commit)}: replaying the history would flatten ${range.merges === 1 ? 'it' : 'them'}. Amend a commit after the last merge.`,
    );
    return title;
  }
  if (range.commits[0]?.sha !== commit || range.commits.at(-1)?.sha !== head) {
    b.block('The history changed. Review the commit again.');
    return title;
  }
  const later = range.commits.length - 1;
  b.amendRange = range.commits.map(({ sha }) => sha);

  b.command(
    ['commit', '-m', `fixup! ${commit}`],
    `Commit the staged changes as a “fixup!” commit naming ${short(commit)}.`,
    [['-m', 'its message: “fixup!” and the commit to fold it into']],
  );
  const args = ['rebase', '-i', '--no-autosquash', '--no-rebase-merges', '--empty=keep'];
  const flags: [string, string][] = [
    ['-i', `fold only the new commit into ${short(commit)}`],
    ['--no-autosquash', 'keep existing “fixup!”, “squash!” and “amend!” commits separate'],
    ['--no-rebase-merges', 'replay a straight line of commits'],
    ['--empty=keep', 'keep commits even if their changes are already present'],
  ];
  if (ctx.repo.runner.features.rebaseUpdateRefs) {
    args.push('--no-update-refs');
    flags.push(['--no-update-refs', 'leave other branches where they are']);
  }
  if (tree.unstaged > 0) {
    args.push('--autostash');
    flags.push(['--autostash', 'set the unstaged changes aside meanwhile and bring them back afterwards']);
  } else args.push('--no-autostash');
  if (parent) args.push(parent);
  else {
    args.push('--root');
    flags.push(['--root', 'from the very first commit']);
  }
  b.command(
    args,
    later === 0
      ? `Fold it into ${short(commit)}.`
      : `Fold it into ${short(commit)} and replay the ${plural(later, 'commit')} after it on top.`,
    flags,
  );
  b.risk('Rewrites commits');
  b.changes.push({
    ref: ctx.head.branch ? `refs/heads/${ctx.head.branch}` : 'HEAD',
    from: head,
    toNew: plural(range.commits.length, 'rewritten commit'),
  });
  b.notice(
    'info',
    `${short(commit)}${later > 0 ? ` and the ${plural(later, 'commit')} after it get new hashes` : ' gets a new hash'}; messages, authors and dates stay. Undo puts ${name} back and the changes back as staged. ${keepUnstaged}`.trim(),
  );
  await warnIfPublished(ctx, b, head, parent);

  const simulation = await simulateAmendInto(ctx.repo, range, commit).catch(() => undefined);
  const conflict = simulation?.steps.find((step) => step.status === 'conflict');
  if (conflict) {
    b.conflicts = { predicted: true, files: [...(conflict.files ?? [])] };
    b.notice(
      'warning',
      conflict.sha === commit
        ? `The staged changes do not apply cleanly to ${short(commit)}: git stops there so you can resolve the conflict.`
        : `Replaying ${short(conflict.sha)} on top conflicts with the staged changes: git stops there so you can resolve it.`,
    );
  }
  return title;
}

export async function planRewrite(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'rewrite' }>,
  b: PlanBuilder,
) {
  const name = ctx.head.branch ?? 'HEAD';
  // A rebase: the arranged commits are replayed onto another commit.
  const onto = op.onto === undefined ? undefined : await resolveCommit(ctx.repo, op.onto);
  const label =
    op.onto === undefined
      ? ''
      : isObjectId(op.onto) && onto
        ? await commitName(ctx, onto, ctx.head.branch)
        : revLabel(op.onto);
  const title = op.onto === undefined ? `Edit history of ${name}` : `Rebase ${name} onto ${label}`;
  const head = ctx.head.sha;
  if (!head) {
    b.block('There is no history to edit yet.');
    return title;
  }
  if (op.onto !== undefined && !onto) {
    b.block(`${label} is not a commit.`);
    return title;
  }
  if (!ctx.canRewrite) {
    b.block('History editing is not available here (Lanefold’s rebase helper is missing).');
    return title;
  }
  if (!ctx.repo.runner.features.fixupWithMessage) {
    b.block('History editing needs git 2.32 or newer.');
    return title;
  }
  let base: string | null = null;
  // A rebase starts where the branch and its target part, or after `op.base`: the range says where.
  if (op.onto === undefined && op.base !== null) {
    const resolved = await resolveCommit(ctx.repo, op.base);
    if (!resolved) {
      b.block(`${op.base} is not a commit.`);
      return title;
    }
    if (!(await isAncestor(ctx.repo, resolved, head))) {
      b.block(`${short(resolved)} is not in the history of ${name}.`);
      return title;
    }
    base = resolved;
  }
  let range: Range | undefined;
  try {
    range = await readRange(ctx.repo, op.onto === undefined ? base : op.base, op.onto);
  } catch (error) {
    // Where the rebase was asked to start cannot be a start.
    if (!(error instanceof StartProblem)) throw error;
    b.block(error.message);
    return title;
  }
  if (!range) {
    b.block('There is no history to edit yet.');
    return title;
  }
  const target = range.onto;
  if (op.onto !== undefined) {
    if (!target) {
      b.block(`${name} already contains ${label}: there is nothing to rebase.`);
      return title;
    }
    base = range.base;
    b.pinned.push({ rev: op.onto, sha: target.sha });
    b.action = 'Rebase';
  }
  if (range.tooMany) {
    b.block(
      target
        ? `That is ${range.tooMany.toLocaleString()} commits to arrange (at most ${MAX_REWRITE_COMMITS.toLocaleString()}). Rebase without arranging them instead.`
        : `That is ${range.tooMany.toLocaleString()} commits; start from a more recent commit (at most ${MAX_REWRITE_COMMITS.toLocaleString()}).`,
    );
    return title;
  }
  // Every commit there is to arrange, with those made of what a merge changed itself. Only the
  // ones git lists are commits of the history: the others stand for their merge.
  const original = range.commits.map((commit) => commit.sha);
  const listed = new Set(listedCommits(range).map((commit) => commit.sha));
  const mergeOf = new Map(range.commits.map((commit) => [commit.sha, commit.fromMerge?.merge]));
  const shown = (sha: string | undefined) => short((sha && mergeOf.get(sha)) ?? sha);
  const { merges } = range;
  const given = new Set(op.entries.map((entry) => entry.sha));
  if (op.entries.length !== original.length || original.some((sha) => !given.has(sha))) {
    b.block(`${name} changed since this edit was arranged. Start the edit again.`);
    return title;
  }
  const problem = validateRewrite(op.entries, { fromRoot: base === null });
  if (problem) b.block(problem);

  const messages = new Map(range.commits.map((commit) => [commit.sha, commit.message]));
  const messageOf = (sha: string) => messages.get(sha);
  const entries = normalizeRewrite(op.entries, messageOf);
  // A command to run after each resulting commit: one line of the todo each time.
  const execProblemText = op.exec === undefined ? undefined : execProblem(op.exec);
  if (execProblemText) b.block(execProblemText);
  const exec = op.exec === undefined || execProblemText ? undefined : op.exec.trim();
  // Replayed onto another commit, every commit changes: as they are is a plan too (a plain rebase).
  // So is running a command on commits that stay as they are.
  // A sign-off or other dates make every commit anew, even one that stays where it is.
  const from = replaysAll(op) ? 0 : firstRewritten(entries, range);
  // Laying a merge out in a straight line is a change, even if every commit stays as it is.
  if (from === entries.length && merges === 0 && !exec)
    b.block('Nothing changes yet: reorder commits or choose an action.');
  const groups = groupRewrite(entries);
  const keep = from > 0 ? original[from - 1]! : base;
  // The commits that change: what the last commit that stays (or the target) does not hold.
  const start = range.rebase?.start;
  // The start by the name of a branch there, when it has one.
  const startBranch =
    start &&
    ctx.refs.refs.find((ref) => ref.kind === 'branch' && !ref.isHead && ref.target === start.sha)?.short;
  const startLabel = start ? (startBranch ?? startName(ctx.refs, start.sha)) : '';
  const since = from > 0 ? keep : target && !start ? target.sha : base;
  const rewrittenRevs = since ? [head, `^${since}`] : [head];
  const rewritten = original.slice(from).filter((sha) => listed.has(sha)).length;
  const rewrittenSet = new Set(original.slice(from));

  // --- the commands -------------------------------------------------------------------
  const features = ctx.repo.runner.features;
  const carriers = groups.filter((group) => group.newMessage);
  if (carriers.length > 0) {
    b.command(
      ['commit-tree', '<tree>', '-p', '<commit>', '-F', '-'],
      `Store ${carriers.length === 1 ? 'the new message' : `each of the ${carriers.length} new messages`} in an empty commit; the rebase folds ${carriers.length === 1 ? 'it' : 'them'} in with “fixup -C”, so git never opens an editor.`,
      [['-F -', 'read the message from standard input']],
    );
  }
  noteMergeCommits(b, range, entries);
  const args = ['-i', '--no-autosquash', '--no-rebase-merges', '--empty=keep'];
  const flags: [string, string][] = [
    ['-i', 'interactive: follow the todo below instead of replaying the commits as they are'],
    ['--no-autosquash', 'ignore “fixup!” subjects: the todo is exactly what you arranged'],
    ['--no-rebase-merges', 'replay a straight line of commits'],
    [
      '--empty=keep',
      'keep a commit whose changes are already there (as an empty commit) instead of stopping',
    ],
  ];
  const otherBranches = otherBranchesAt(ctx, rewrittenSet);
  const updateRefs = !!op.updateRefs && features.rebaseUpdateRefs;
  if (features.rebaseUpdateRefs) {
    args.push(updateRefs ? '--update-refs' : '--no-update-refs');
    flags.push(
      updateRefs
        ? ['--update-refs', 'move other branches that point into this history along with their commits']
        : ['--no-update-refs', 'leave other branches where they are'],
    );
  }
  const dirty = dirtyCount(ctx.workingTree) > 0;
  if (dirty) {
    args.push('--autostash');
    flags.push([
      '--autostash',
      'set your uncommitted changes aside during the edit and restore them afterwards',
    ]);
  } else {
    args.push('--no-autostash');
  }
  const replay = replayFlags(op, { target: label || (base ? short(base) : 'the root'), branch: name });
  args.push(...replay.args);
  flags.push(...replay.flags);
  if (exec) {
    args.push('--reschedule-failed-exec');
    flags.push([
      '--reschedule-failed-exec',
      `“${exec}”, run after each commit by the todo below, runs again after it failed when the rebase goes on`,
    ]);
  }
  if (target) {
    args.push('--reapply-cherry-picks');
    flags.push([
      '--reapply-cherry-picks',
      'take the commits exactly as arranged: git leaves none out on its own for being there already',
    ]);
    if (start) {
      // Named by its branch, that branch must not have moved by the time git reads it.
      if (startBranch) b.pinned.push({ rev: startBranch, sha: start.sha });
      args.push('--onto', op.onto!, '--end-of-options', startBranch ?? start.sha);
      flags.push([
        '--onto',
        `replay onto ${label} only the commits after ${startLabel}, not the older ones ${label} lacks`,
      ]);
    } else {
      // Naming the target is enough: git replays what the target lacks, the commits arranged
      // here (the sequence editor refuses anything else), and every commit when they share no
      // history.
      args.push('--end-of-options', op.onto!);
    }
  } else if (base) args.push('--end-of-options', base);
  else {
    args.push('--root');
    flags.push(['--root', 'edit from the very first commit']);
  }
  const splits = groups.filter((group) => group.head.action === 'split').map((group) => group.head.sha);
  const before = commitsAndMerges(listed.size, merges);
  const outcome = `${before} become ${plural(groups.length, 'commit')}${splits.length > 0 ? ', plus the parts split off' : ''}`;
  b.command(
    ['rebase', ...args.filter((arg) => arg !== '--end-of-options')],
    target
      ? groups.length === 0
        ? `Move ${name} to ${label}: none of its ${plural(listed.size, 'commit')} is kept.`
        : `Replay ${name} on top of ${label}, following the todo: ${outcome}.`
      : `Rewrite ${name} from ${shown(original[from]) || (merges > 0 ? 'the merge' : 'its first change')} on, following the todo: ${outcome}.`,
    flags,
  );

  // --- what to know first ----------------------------------------------------------------
  b.risk('Rewrites history');
  let published = 0;
  if (rewritten + merges > 0) {
    // The commits before the first change stay as they are, one result each.
    const results = groups.length - from;
    const leaving = commitsAndMerges(rewritten, merges);
    const single = rewritten + merges === 1;
    b.notice(
      'info',
      results === 0
        ? target && from === 0
          ? `${name} moves to ${label}: ${single ? `its ${merges ? 'merge' : 'commit'} leaves` : `its ${leaving} leave`} the branch. Undo puts ${name} back.`
          : `${name} ${keep ? `goes back to ${short(keep)}` : 'is left with no commits'}: ${single ? `the ${merges ? 'merge' : 'commit'} after it leaves` : `the ${leaving} after it leave`} the branch. Undo puts ${name} back.`
        : `${leaving} ${single ? 'becomes' : 'become'} ${plural(results, 'new commit')}${target ? ` on top of ${label}` : ''}${splits.length > 0 ? ', plus the parts split off' : ''}; authors and author dates are kept. Undo puts ${name} back.`,
    );
    const notPushed = await count(ctx.repo, [
      '--no-merges',
      '--not',
      '--remotes',
      '--not',
      ...revisions(...rewrittenRevs),
    ]);
    published = rewritten - notPushed;
    if (published > 0) {
      const branch = ctx.head.branch ? findRef(ctx, ctx.head.branch, 'branch') : undefined;
      b.notice(
        'warning',
        `${published === rewritten ? (published === 1 ? 'It is' : 'They are') : `${published} of them are`} already pushed${branch?.upstream ? ` (${branch.upstream})` : ''}. Publishing the result needs a force push, which affects anyone who built on them.`,
      );
    } else if (merges > 0) {
      // No commit that changes is pushed, but a merge that goes may be.
      const kept = await count(ctx.repo, [
        '--merges',
        '--not',
        '--remotes',
        '--not',
        ...revisions(...rewrittenRevs),
      ]);
      if (kept < merges)
        b.notice(
          'warning',
          `${merges === 1 ? 'The merge is' : `${merges - kept} of the merges are`} already pushed. Publishing the result needs a force push, which affects anyone who built on ${merges - kept === 1 ? 'it' : 'them'}.`,
        );
    }
  }
  noteFlattened(b, range, entries);
  for (const text of replay.notices) b.notice('warning', text);
  if (target && start)
    await noteLeftOut(ctx, b, {
      leftOut: range.rebase?.leftOut ?? 0,
      start: start.sha,
      label: startLabel,
      target: target.sha,
    });
  const edits = groups.filter((group) => group.head.action === 'edit').length;
  if (edits > 0) {
    b.notice(
      'info',
      `Git stops at ${edits === 1 ? 'the commit' : `${edits} commits`} marked “edit” so you can change ${edits === 1 ? 'it' : 'them'}; continue from the banner when done.`,
    );
  }
  if (splits.length > 0) {
    b.notice(
      'info',
      `Stops at ${splits.length === 1 ? shown(splits[0]) : `each of ${splits.map(shown).join(', ')}`} with ${splits.length === 1 ? 'its' : 'the'} changes uncommitted so you can commit them in parts; Continue from the banner commits what is left with the original message and author.`,
    );
  }
  if (dirty) {
    b.notice(
      'info',
      `Your uncommitted changes (${describeDirty(ctx.workingTree)}) are set aside during the edit and restored afterwards.`,
    );
  }
  const updated = updateRefs ? otherBranches.map((ref) => ref.short) : [];
  // Nothing replays a merge commit: what points at one stays where it is.
  const merged = new Set(range.mergeCommits);
  const stranded = [
    ...(updateRefs ? [] : otherBranches),
    ...ctx.refs.refs.filter((ref) => ref.kind === 'tag' && rewrittenSet.has(ref.target)),
    ...ctx.refs.refs.filter((ref) => ref.kind !== 'remote' && !ref.isHead && merged.has(ref.target)),
  ].map((ref) => ref.short);
  if (stranded.length > 0) {
    b.notice(
      'info',
      `${stranded.join(', ')} ${stranded.length === 1 ? 'points' : 'point'} at commits being rewritten and will keep pointing at the old ones.`,
    );
  }

  const placeholder = (group: (typeof groups)[number]) => {
    const subject = groupMessage(group, messageOf).split('\n', 1)[0] ?? '';
    return `<message: “${subject.length > 48 ? `${subject.slice(0, 47)}…` : subject}”>`;
  };
  const layout = layoutTodo(entries, placeholder, original, exec);
  const branchesAt = new Map<string, string[]>();
  if (updateRefs) {
    for (const ref of otherBranches) {
      const list = branchesAt.get(ref.target) ?? [];
      list.push(ref.name);
      branchesAt.set(ref.target, list);
    }
  }
  b.rewritePreview = {
    todo: renderTodo(layout, (sha) => branchesAt.get(sha) ?? []),
    before: listed.size,
    after: groups.length,
    merges: merges || undefined,
    rewritten,
    published: published > 0 ? published : undefined,
    strandedRefs: stranded,
    updatedRefs: updated,
    splits: splits.length || undefined,
  };
  b.rewrite = { range, entries, args, exec };
  b.flattens = merges > 0 && staysInPlace(range);
  if (exec)
    b.notice(
      'info',
      `Git stops where “${exec}” fails, to fix the commit and run it again, or to go on without it there. What the command does cannot be predicted.`,
    );
  b.changes.push({
    ref: ctx.head.branch ? `refs/heads/${ctx.head.branch}` : 'HEAD',
    from: head,
    ...(target && groups.length === 0
      ? { to: target.sha }
      : {
          toNew:
            splits.length > 0
              ? `${groups.length} or more ${target ? 'rebased' : 'rewritten'} commits`
              : plural(groups.length, target ? 'rebased commit' : 'rewritten commit'),
        }),
  });
  for (const ref of updateRefs ? otherBranches : []) {
    b.changes.push({ ref: ref.name, from: ref.target, toNew: 'its rewritten commit' });
  }
  return title;
}
