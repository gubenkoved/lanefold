/*
 * What an operation's result says: how the refs moved, what a stash operation did, and git's
 * failures in plain words.
 */

import type {
  Operation,
  OperationChange,
  OperationResult,
  RefState,
  RewritePreview,
  StashChange,
} from '../../shared/operations';
import { filesInUse, GitError, outputLines, type FileInUse } from '../git/errors';
import { commitsAndMerges, describePaths, plural } from '../util/wording';
import { short } from './operations';
import { diffRefStates, headMoved, shortRef } from './refState';
import { describeRemoteFailure } from './syncResults';
import { pastTense } from './verbs';

export const NOTHING_CHANGED = 'Nothing changed';

/**
 * Keep the two sides of each move separate from the start. A ref name may itself contain
 * an arrow. A confirmation already names the operation, so a plain switch needs no detail.
 */
export function describeRefs(
  before: RefState,
  after: RefState,
  context: 'confirmation' | 'changes',
  rewrite?: Pick<RewritePreview, 'before' | 'after' | 'rewritten' | 'merges'>,
) {
  const confirmation = context === 'confirmation';
  const refs = diffRefStates(before, after);
  const moved = headMoved(before, after);
  const changes: OperationChange[] = [];
  if (moved && (!confirmation || refs.length)) {
    changes.push({ from: 'HEAD', to: after.branch ?? short(after.head) });
  }
  for (const change of refs) {
    const name = shortRef(change.ref);
    if (!change.to) changes.push(confirmation ? `${name} was at ${short(change.from)}` : `${name} deleted`);
    else if (!change.from) changes.push(`${name} created at ${short(change.to)}`);
    else changes.push({ from: name, to: short(change.to) });
  }
  const refsText = changes
    .map((change) => (typeof change === 'string' ? change : `${change.from} moved to ${change.to}`))
    .join(', ');
  let count = '';
  if (rewrite) {
    const merges = rewrite.merges ?? 0;
    if (rewrite.before === rewrite.after && merges === 0) {
      count = `${plural(rewrite.rewritten, 'commit')} rewritten`;
      changes.unshift(count);
    } else {
      const from = commitsAndMerges(rewrite.before, merges);
      count = `${from} became ${rewrite.after}`;
      changes.unshift({ from, to: String(rewrite.after) });
    }
  }
  const text = [count, refsText].filter(Boolean).join('. ') || (moved ? '' : NOTHING_CHANGED);
  return { text, changes };
}

/** Keep extra information such as restored staging or saved work in the visible result too. */
export function resultMessage(summary: ReturnType<typeof describeRefs>, message: string) {
  const { text, changes } = summary;
  if (!changes.some((change) => typeof change !== 'string') || !message.startsWith(text)) return { message };
  const rest = message.slice(text.length).replace(/^\.?\s*/, '');
  return { message, changes: rest ? [...changes, rest] : changes };
}

/** Text in quotes (“…”); quotes inside it become single ones (‘…’). */
export function quote(text: string): string {
  return `“${text.replace(/“/g, '‘').replace(/”/g, '’')}”`;
}

/** The first sentence of a message, without its period (a confirmation’s headline). */
export function firstSentence(message: string): string {
  const end = message.search(/\.(?:\s|$)/);
  return end < 0 ? message : message.slice(0, end);
}

export const SAVED_WORK = ' Your changes since git stopped were saved as stash@{0}.';

/** A stop of an operation that set uncommitted changes aside. */
export const CARRIED_WAIT =
  ' Your uncommitted changes wait on the stash list: they come back once it is done or aborted.';

/** It is over, and the changes it set aside are back. */
export const CARRIED_BACK = ' Your uncommitted changes are back.';

export function describeError(error: unknown): string {
  return error instanceof GitError
    ? describeGitFailure(error)
    : error instanceof Error
      ? error.message
      : String(error);
}

/** What a stash operation did, for the toast. */
export function stashMessage(operation: Operation, change: StashChange | undefined): string | undefined {
  switch (operation.kind) {
    case 'stashPush':
      return change?.created ? 'Saved as stash@{0}.' : 'Nothing was stashed.';
    case 'stashApply':
      return change?.removed
        ? 'Changes restored; the stash is off the list.'
        : 'Changes restored; the stash stays on the list.';
    case 'stashDrop':
      return 'Removed from the stash list.';
    case 'stashBranch':
      return change?.removed
        ? 'Its changes are back there, uncommitted; the stash is off the list.'
        : 'The stash stays on the list.';
    case 'stashStore':
      return change?.created ? 'It is stash@{0} now.' : 'The stash list did not change.';
    default:
      return undefined;
  }
}

/** The result of a step taken inside a stopped operation (a part committed while splitting, say). */
export function stepResult(title: string, failure: unknown, head: string | undefined): OperationResult {
  if (!failure) {
    return {
      status: 'done',
      title,
      outcome: pastTense(title),
      message: `Its commit: ${short(head)}. Commit the next part, or continue to commit what is left.`,
    };
  }
  const error = failure instanceof GitError ? failure : undefined;
  return {
    status: 'failed',
    title,
    message: error ? describeGitFailure(error) : String(failure),
    errorKind: error?.kind,
    files: error?.files,
  };
}

/** Why a push was rejected, in plain words (git's reason in parentheses). */
const PUSH_REJECTIONS: [RegExp, string][] = [
  [
    /\(stale info\)/,
    'the remote branch changed since your last fetch, so the lease refused to overwrite it. Fetch, review what arrived, then push again.',
  ],
  [
    /\((?:fetch first|non-fast-forward)\)/,
    'the remote has commits you do not have yet. Pull first, then push.',
  ],
  [/\(already exists\)/, 'a tag with that name already exists on the remote.'],
];

/** Why a remote refused to delete a branch or tag (`git push --delete`), in plain words. */
const DELETE_REJECTIONS: [RegExp, string][] = [
  [
    /\(stale info\)/,
    'it changed on the remote since your last fetch, so the lease kept it. Fetch to see what is new there, then delete it again if you still want to.',
  ],
  [
    /\(deletion of the current branch prohibited\)/,
    'it is the remote’s current branch, which the remote does not let anyone delete.',
  ],
];

/** What usually holds files git could not replace. */
const holders = (count: number) =>
  `another program may have ${count === 1 ? 'it' : 'them'} open, such as an editor, a build or antivirus`;

/** Files git could not replace or write, with git's reason: "dir/a.txt (Permission denied)". */
function namedInUse(files: readonly FileInUse[]): string {
  const reason = files.find((file) => file.reason)?.reason;
  return `${describePaths(files.map((file) => file.path))}${reason ? ` (${reason})` : ''}`;
}

/** A file git could not replace or write: what usually holds it, and what to do. */
function describeFileInUse(error: GitError): string {
  const files = filesInUse(error.stderr);
  if (files.length === 0)
    return `Git could not replace ${error.files[0] ?? 'a file'}: ${holders(1)}. Close it, then retry.`;
  const writing = files.every((file) => file.writing);
  return `Git could not ${writing ? 'write' : 'replace'} ${namedInUse(files)}: ${holders(files.length)}. Close it, then retry.`;
}

/**
 * Files git left with their old content, though the command succeeded (a checkout goes on past
 * a file it cannot replace): what holds them, and what to do. Short: its toast has two buttons.
 */
export function describeStaleFiles(files: readonly FileInUse[]): string {
  const them = files.length === 1 ? 'it' : 'them';
  const reason = files.find((file) => file.reason)?.reason;
  return `${describePaths(files.map((file) => file.path))} still ${files.length === 1 ? 'has' : 'have'} the old content: git could not update ${them}${reason ? ` (${reason})` : ''}. Close the program that has ${them} open, then update ${them}.`;
}

/** After a failure half-way: what git had written is back as it was (see halfDone). */
export const PUT_BACK = 'What git had already changed is back as before.';

/** The most useful line of a git failure (git's own words, minus "error:"/"fatal:"). */
export function describeGitFailure(error: GitError): string {
  if (error.kind === 'identityUnknown')
    return 'Git does not know your name and email yet, so it cannot record commits.';
  if (error.kind === 'fileInUse') return describeFileInUse(error);
  // A branch fetched by its name was deleted there: git then fetches nothing at all.
  const missing = /couldn't find remote ref refs\/heads\/(\S+)/.exec(error.stderr)?.[1];
  if (missing && error.args[0] === 'fetch' && !error.args.some((arg) => arg.includes(missing)))
    return `The remote no longer has the branch ${missing}, which this repository is set to fetch by its name: nothing was fetched. Take it out with “Choose what to fetch…” in the Branches view.`;
  // Talking to a remote: what stood in the way, plainly.
  const remote = describeRemoteFailure(error);
  if (remote) return remote;
  const raw = outputLines(error.stderr)
    .map((line) => line.trim())
    .filter(Boolean);
  // Lanefold's own sequence editor explains a refused history edit best.
  const ours = raw.find((line) => line.startsWith('lanefold: '));
  if (ours) return ours.slice('lanefold: '.length);
  const rejected = raw.find((line) => /^! \[(?:remote )?rejected\]/.test(line));
  if (rejected) {
    const what = rejected.replace(/^! \[(?:remote )?rejected\]\s*/, '');
    if (error.args[0] === 'push' && error.args.includes('--delete')) {
      const reason = DELETE_REJECTIONS.find(([pattern]) => pattern.test(rejected));
      // The remote's reason, in the parentheses that end the line.
      const why = /\(([^()]+)\)\s*$/.exec(rejected)?.[1];
      return `Not deleted: ${reason ? reason[1] : `the remote refused${why ? ` (${why})` : ''}.`}`;
    }
    const reason = PUSH_REJECTIONS.find(([pattern]) => pattern.test(rejected));
    return reason ? `Push rejected: ${reason[1]}` : `Push rejected: ${what}`;
  }
  const strip = (line: string) => line.replace(/^(?:error|fatal|hint|remote): /, '');
  const important = raw.find((line) => /^(?:fatal|error): /.test(line));
  return strip(important ?? raw[0] ?? '') || error.message;
}
