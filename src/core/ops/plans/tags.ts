/*
 * Plans for moving a tag to another commit.
 */

import type { Operation } from '../../../shared/operations';
import { revisions, validateRefName } from '../../git/args';
import { remoteNames } from '../../git/queries';
import type { Repository } from '../../repo/repository';
import { readTag } from '../../repo/tags';
import type { PlanBuilder, PlanContext } from '../planner';
import { commitName, count, plural, resolveCommit, short } from './common';
import { listOf } from './remotes';

/** Whether git is set to sign every tag it makes (`tag.gpgSign`). */
async function signsTags(repo: Repository): Promise<boolean> {
  const result = await repo.git(['config', '--type=bool', '--get', 'tag.gpgSign'], {
    readOnly: true,
    background: true,
    label: 'Tag signing',
    okExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0 && result.stdout.trim() === 'true';
}

/**
 * Commits only the tag `name` holds, of those reachable from `from` but not from `to`: once it
 * moves, no branch or tag has them.
 */
function onlyOnTag(repo: Repository, name: string, from: string, to: string): Promise<number> {
  // --exclude applies to the next --tags only, by short or full name (as git versions differ).
  return count(repo, [
    '--not',
    '--branches',
    `--exclude=${name}`,
    `--exclude=refs/tags/${name}`,
    '--tags',
    '--remotes',
    '--not',
    ...revisions(from, `^${to}`),
  ]);
}

export async function planMoveTag(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'moveTag' }>,
  b: PlanBuilder,
) {
  const ref = `refs/tags/${op.name}`;
  const title = `Move tag ${op.name}`;
  if (!ctx.state.refs[ref]) {
    b.block(`There is no tag named ${op.name}.`, { final: true });
    return title;
  }
  // A name made behind git's back ("-x") would be read as an option.
  if (validateRefName(op.name)) {
    b.block(`git cannot be given the tag name ${op.name} safely: move it in a terminal.`, { final: true });
    return title;
  }
  const target = await resolveCommit(ctx.repo, op.to);
  if (!target) {
    b.block(`${op.to} is not a commit.`, { final: true });
    return title;
  }
  const [tag, current, signs, remotes] = await Promise.all([
    readTag(ctx.repo, op.name),
    resolveCommit(ctx.repo, ref),
    signsTags(ctx.repo),
    remoteNames(ctx.repo),
  ]);
  if (current === target) b.block(`${op.name} is already at ${short(target)}.`, { final: true });
  const from = current ? ` instead of ${short(current)}` : '';
  const details = tag?.details;
  if (details?.annotated) {
    // The message goes to git as it is stored, byte for byte (not as an argument to look at).
    b.stdin = { [b.commands.length]: Buffer.from(tag?.message ?? new Uint8Array()) };
    b.command(
      ['tag', '-f', '-a', '--cleanup=verbatim', '-F', '-', op.name, target],
      `Make the annotated tag ${op.name} again at ${short(target)}${from}, with the message it has.`,
      [
        ['-f', 'replace the tag that exists'],
        ['-a', 'annotated: records who tagged, when, and the message'],
        ['--cleanup=verbatim', 'keep the message exactly as it is'],
        ['-F -', 'the tag message, which Lanefold hands to git: the one the tag has now'],
      ],
    );
    b.notice(
      'info',
      `${op.name} is an annotated tag: it cannot be pointed elsewhere, so git makes it again at the new commit, with its message and with you as the tagger, as of now. Undo puts the old tag back exactly as it was.`,
    );
    if (signs) b.notice('info', 'Git is set to sign tags (tag.gpgSign): the new tag is signed as you.');
    else if (details.signed)
      b.notice(
        'warning',
        `${op.name} is signed, and its signature covers the old tag only: the tag made at the new commit is not signed.`,
      );
  } else {
    // Set to sign every tag, git would turn a plain one into a signed, annotated one.
    b.command(
      ['tag', '-f', ...(signs ? ['--no-sign'] : []), op.name, target],
      `Point the tag ${op.name} at ${short(target)}${from}.`,
      [
        ['-f', 'replace the tag that exists'],
        ...(signs
          ? ([['--no-sign', 'keep it a lightweight tag, though git is set to sign tags']] as [
              string,
              string,
            ][])
          : []),
      ],
    );
  }
  if (current) {
    const orphaned = await onlyOnTag(ctx.repo, op.name, current, target);
    if (orphaned > 0) {
      b.risk('Leaves commits behind');
      b.orphaned = orphaned;
      b.notice(
        'warning',
        `${plural(orphaned, 'commit')} ${orphaned === 1 ? 'is' : 'are'} only on ${op.name} and will no longer be on any branch or tag.`,
        'Undo moves the tag back.',
      );
    }
  }
  // The remotes that have the tag (as their tags were last read), and those not known.
  const holders = remotes.filter((remote) => ctx.remoteTags?.current(remote)?.tags.has(op.name));
  const unknown = remotes.filter((remote) => !ctx.remoteTags?.current(remote));
  if (holders.length > 0) {
    const one = holders.length === 1;
    b.notice(
      'warning',
      `${listOf(holders)} ${one ? 'has' : 'have'} ${op.name} and ${one ? 'keeps its' : 'keep their'} own until it is replaced there (Replace on ${holders[0]}, in the tag’s menu). People who fetched it keep the old one too: git does not replace a tag someone already has.`,
    );
  } else if (unknown.length > 0)
    b.notice(
      'warning',
      `A remote that already has ${op.name} keeps the old one until the tag is deleted there and pushed again. People who fetched it keep the old one too: git does not replace a tag someone already has.`,
    );
  b.changes.push({ ref, from: current ?? ctx.state.refs[ref], to: target });
  if (current) b.doneMessage = `It was at ${short(current)}.`;
  return `Move tag ${op.name} to ${(await commitName(ctx, target)) || short(target)}`;
}
