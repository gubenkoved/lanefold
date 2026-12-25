import {
  distinctRefName,
  type ChangedFile,
  type RefInfo,
  type RefScope,
  type RefsSnapshot,
  type RemoteInfo,
} from '../../../shared/models';
import { errorText } from '../../bridge/errorText';
import type { HostRpc } from '../../bridge/host';
import {
  directionTitle,
  openMenu,
  type MenuAnchor,
  type MenuEntry,
  type MenuPoint,
} from '../../components/Menu';
import { NAMES } from '../../components/names';
import { openPicker } from '../../components/Picker';
import { toast } from '../../components/Toast';
import { isWorkingTreeSha, shortSha } from '../../graph/format';
import type { DragItem, GraphView } from '../../graph/GraphView';
import type { LogModel } from '../../graph/logModel';
import { changeIndex } from '../../state/indexChanges';
import { stopFetching } from '../../state/fetchChoice';
import { runOperation, useOperations } from '../../state/operations';
import { requestReveal } from '../../state/reveal';
import { discardAll } from '../../state/paletteCommands';
import { rebaseInteractively } from '../../state/rewrite';
import { fetchCommitDetails } from '../../state/queries';
import { hostRpc, showInLog, showReflog, showStashes, useApp } from '../../state/store';
import { compareAsRewrite } from '../../state/rewriteCompare';
import { compareTitle, revLabel, scopeTitle, type CompareMode } from '../../state/tabs';
import { customRevision, refPickerItems } from '../refItems';
import {
  amendableHistory,
  commitRewriteEntries,
  dropRewriteEntries,
  selectionRewriteEntries,
} from '../rewrite/entryPoints';
import { commitLinkEntries, refLinkEntries } from './codeLinks';
import { knownContainment } from './ContainedIn';
import { diffTitle, openAllDiffs, openFileDiff } from './diffActions';
import { followed, followedChanges } from './followed';
import { copyWithToast } from './parts';
import {
  amendBlocker,
  containsCommits,
  editBlocker,
  editReach,
  headContains,
  historyScope,
  mergeSince,
} from './reach';
import { pillAnchor, refLines, type PillEvent } from './refLines';
import { selectionLabel, selectionRange } from './selectionRange';
import { deleteGoneEntries } from './remoteMenu';
import { goneBranches, remoteOfName, upstreamLabel } from './upstreams';

export interface MenuContext {
  readonly rpc: HostRpc;
  readonly repoId: string;
  readonly model: LogModel;
  readonly graph: GraphView;
  readonly remotes?: readonly RemoteInfo[];
}

/** A commit named for people in a menu: its subject, quoted (its short hash until that is loaded). */
function commitName(model: LogModel, sha: string): string {
  const subject = model.metaOf(sha)?.subject;
  return subject ? `“${subject}”` : shortSha(sha);
}

/** The fold entries of a drop, naming the commit folded into by its subject (not its hash). */
function namedFolds(model: LogModel, entries: readonly MenuEntry[], target: string): MenuEntry[] {
  const name = commitName(model, target);
  return entries.map((entry) =>
    'onSelect' in entry && (entry.id === 'squash-into' || entry.id === 'fixup-into')
      ? { ...entry, label: `${entry.id === 'squash-into' ? 'Squash' : 'Fixup'} into ${name}…` }
      : entry,
  );
}

/** Whether a menu offers anything to do (not only disabled items). */
const actionable = (entries: readonly MenuEntry[]) =>
  entries.some(
    (entry) =>
      (entry.kind === undefined || entry.kind === 'item' || entry.kind === 'submenu') && !entry.disabled,
  );

/** What throws uncommitted work away, each naming how much of it there is. */
function throwAwayEntries({ model, repoId }: MenuContext): MenuEntry[] {
  const { unstaged = 0, submodules = 0, untracked = 0 } = model.workingTree ?? {};
  const changed = unstaged - submodules;
  const entries: MenuEntry[] = [];
  if (changed > 0)
    entries.push({
      id: 'discard-all',
      label: `Discard ${changed} unstaged change${changed === 1 ? '' : 's'}…`,
      icon: NAMES.discard.icon,
      danger: true,
      hint: 'git restore --worktree',
      onSelect: () => void discardAll(repoId),
    });
  if (untracked > 0)
    entries.push({
      id: 'clean',
      label: `Clean ${untracked} untracked file${untracked === 1 ? '' : 's'}…`,
      icon: 'trash',
      danger: true,
      hint: 'git clean',
      onSelect: () => void runOperation({ kind: 'clean' }),
    });
  return entries.length > 0 ? [{ kind: 'separator' }, ...entries] : [];
}

/** Why nothing can be done on top of HEAD yet (an unborn branch), if so. */
function unbornReason(model: LogModel): string | undefined {
  const head = model.refs.head;
  return head.unborn ? `${head.branch ?? 'HEAD'} has no commits yet` : undefined;
}

function rewriteMenu(model: LogModel, sha: string): MenuEntry {
  const entries = commitRewriteEntries(model, sha);
  return {
    kind: 'submenu',
    id: 'rewrite',
    label: 'Edit history',
    icon: 'git-pull-request-draft',
    entries,
    disabled: entries.length === 0,
    reason: entries.length === 0 ? editBlocker(model, sha) : undefined,
  };
}

/** Stages every uncommitted change (conflicts aside), then reviews amending `commit` with them. */
async function stageAllAndAmend({ rpc, repoId }: MenuContext, commit: string): Promise<void> {
  if (useApp.getState().activeRepoId !== repoId) return;
  try {
    const changes = await rpc.call('repo.worktreeChanges', { repoId });
    if (useApp.getState().activeRepoId !== repoId) return;
    const paths = [...changes.unstaged, ...changes.untracked]
      // A submodule whose folder is gone is checked out again, not staged as removed.
      .filter((file) => !(file.submodule && file.status === 'D'))
      .map((file) => file.path);
    if (paths.length === 0) {
      toast('There are no changes to stage');
      return;
    }
    await changeIndex(repoId, rpc.call('index.stage', { repoId, paths }));
    void runOperation({ kind: 'amendInto', commit }, { repoId, review: true });
  } catch (error) {
    toast('Could not stage the changes', { kind: 'error', detail: errorText(error) });
  }
}

export function openCompareTab(a: string, b: string, mode: CompareMode): void {
  const compare = { a, b, mode };
  useApp.getState().addTab({ kind: 'compare', title: compareTitle(compare), compare });
}

export function openHistoryTab(rev: string, title = rev): void {
  openRefsTab([rev], title);
}

/** A view of these refs (or patterns of refs) alone. */
export function openRefsTab(refs: readonly string[], title?: string): void {
  const scope: RefScope = { type: 'refs', refs };
  useApp.getState().addTab({ kind: 'log', title: title ?? scopeTitle(scope), view: { scope } });
}

/** A folder next to the repository's for a branch's worktree ("../aurora-feature-login"). */
export function siblingFolder(repoRoot: string, branch: string): string {
  const root = repoRoot.replace(/[\\/]+$/, '');
  const parent = root.replace(/[\\/][^\\/]*$/, '');
  const name = root.slice(parent.length + 1);
  return `${parent}/${name}-${branch.replace(/[\\/]+/g, '-')}`;
}

/** A folder typed relative to the repository, made absolute (as git resolves it). */
function absoluteFolder(repoRoot: string, folder: string): string {
  if (/^(?:[a-zA-Z]:)?[\\/]/.test(folder)) return folder;
  const parts = `${repoRoot.replace(/[\\/]+$/, '')}/${folder}`.split(/[\\/]+/);
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') out.pop();
    else if (part !== '.') out.push(part);
  }
  return out.join('/');
}

/** Checks a branch out in a new worktree (reviewed in a form), then offers to open it. */
export function openInNewWorktree(repoId: string, branch: string): void {
  void runOperation(
    { kind: 'addWorktree', path: siblingFolder(repoId, branch), branch },
    {
      onDone: (result, operation) => {
        if (result.status !== 'done' || operation.kind !== 'addWorktree') return;
        const folder = absoluteFolder(repoId, operation.path);
        toast(`${operation.branch ?? operation.newBranch} is checked out in ${folder}`, {
          kind: 'success',
          action: {
            label: 'Open in New Window',
            run: () => void hostRpc().call('host.command', { command: 'openFolder', args: { path: folder } }),
          },
          durationMs: 8000,
          group: 'operation',
        });
      },
    },
  );
}

/** The commit a file's history is opened from, and where that history starts. */
export interface HistoryFrom {
  readonly sha: string;
  /** What is checked out, or a branch, that has the commit; the commit itself when not said. */
  readonly scope?: RefScope;
}

/** A commit of `model` to open the history of its files from (`refs`: its repository's, see historyScope). */
export function historyFrom(model: LogModel, repoId: string, sha: string, refs?: RefsSnapshot): HistoryFrom {
  const graph = refs ? { topology: (model.source ?? model).topology, refs } : model;
  return { sha, scope: historyScope(graph, sha, knownContainment(repoId, sha, model.refs)) };
}

/** Where the history starts, as git is told: nothing for the current branch, else a word and a space. */
export function historyStart(from: HistoryFrom | undefined): string {
  if (!from) return '';
  if (!from.scope) return `${shortSha(from.sha)} `;
  return from.scope.type === 'refs' ? `${from.scope.refs.map(revLabel).join(' ')} ` : '';
}

/**
 * The history of a file or folder in a new tab: on the current branch, or so that it has the
 * commit it is opened `from`, which is then selected.
 */
export function openFileHistoryTab(path: string, from?: HistoryFrom): void {
  const { addTab, activeRepoId } = useApp.getState();
  const scope: RefScope = from ? (from.scope ?? { type: 'refs', refs: [from.sha] }) : { type: 'head' };
  addTab({
    kind: 'log',
    title: path.slice(path.lastIndexOf('/') + 1) || path,
    view: { scope, paths: [path] },
  });
  if (from && activeRepoId) requestReveal(activeRepoId, from.sha, 'ifHere');
}

/** "main" when HEAD is on a branch (reads better in titles), else "HEAD". */
function headName(model: LogModel): string {
  return model.refs.head.branch ?? 'HEAD';
}

/** Lets the user pick the other side of a comparison. */
export function pickCompareTarget(anchor: MenuAnchor, model: LogModel, onPick: (rev: string) => void): void {
  openPicker(anchor, {
    title: 'Compare with',
    placeholder: 'Branch, tag or commit hash',
    items: refPickerItems(model.refs, { includeHead: true }),
    custom: customRevision,
    onPick: ([rev]) => rev && onPick(rev),
  });
}

/**
 * Opens the changes of one commit (against its first parent) in the multi-file diff. With `only`,
 * just the files it takes, one alone in the diff editor; a commit that has none of them opens whole.
 */
export async function openCommitChanges(
  { rpc, repoId }: Pick<MenuContext, 'rpc' | 'repoId'>,
  sha: string,
  only?: (file: ChangedFile) => boolean,
): Promise<void> {
  try {
    const details = await fetchCommitDetails(rpc, repoId, sha);
    if (details.files.length === 0) {
      toast('This commit changes no files');
      return;
    }
    const chosen = only ? details.files.filter(only) : [];
    if (chosen.length === 1) {
      openFileDiff(rpc, repoId, chosen[0]!, details.diffBase, sha);
      return;
    }
    const files = chosen.length > 0 ? chosen : details.files;
    openAllDiffs(rpc, repoId, `${shortSha(sha)} ${details.subject}`, files, details.diffBase, sha);
  } catch (error) {
    toast('Could not load the commit', { kind: 'error', detail: errorText(error) });
  }
}

export async function openWorkingTreeChanges({ rpc, repoId, model }: MenuContext): Promise<void> {
  const changes = await rpc.call('repo.worktreeChanges', { repoId });
  const files = [
    ...new Map(
      [...changes.conflicted, ...changes.staged, ...changes.unstaged].map((f) => [f.path, f]),
    ).values(),
  ];
  if (files.length === 0) {
    toast('No changes to tracked files', {
      detail: changes.untracked.length ? `${changes.untracked.length} untracked` : undefined,
    });
    return;
  }
  openAllDiffs(
    rpc,
    repoId,
    'Uncommitted changes',
    files,
    model.refs.head.unborn ? undefined : 'HEAD',
    'WORKTREE',
  );
}

/**
 * Bisect entries for a commit: while bisecting, mark it; otherwise start a bisect from it (as the
 * bad commit) or from two selected commits (newer bad, older good).
 */
function bisectEntries(sha: string, olderGood?: string): MenuEntry[] {
  const state = useOperations.getState().opState;
  if (state?.kind === 'bisect') {
    return [
      { kind: 'header', label: 'Bisect' },
      ...(['good', 'bad', 'skip'] as const).map((verdict): MenuEntry => ({
        id: `bisect-${verdict}`,
        label: verdict === 'skip' ? 'Skip this commit' : `Mark as ${verdict}`,
        icon: verdict === 'good' ? 'pass' : verdict === 'bad' ? 'error' : 'debug-step-over',
        hint: `git bisect ${verdict} ${shortSha(sha)}`,
        onSelect: () => void runOperation({ kind: 'bisectMark', verdict, commit: sha }),
      })),
    ];
  }
  if (state?.kind) return [];
  return [
    {
      id: 'bisect-start',
      label: olderGood ? 'Find the commit that broke it (bisect)…' : 'Find what broke this commit (bisect)…',
      icon: 'search',
      hint: olderGood
        ? `git bisect start ${shortSha(sha)} ${shortSha(olderGood)}`
        : `git bisect start ${shortSha(sha)} <good>`,
      onSelect: () =>
        void runOperation({ kind: 'bisectStart', bad: sha, good: olderGood ? [olderGood] : [] }),
    },
  ];
}

/** Selected SHAs in graph order (newest first). */
function orderedSelection(context: MenuContext): string[] {
  const { model, graph } = context;
  return graph.selection
    .map((sha) => ({ sha, row: model.rowOf(sha) }))
    .sort((a, b) => a.row - b.row)
    .map((entry) => entry.sha);
}

function selectionHeading(model: LogModel, selection: readonly string[]): string {
  const count = `${selectionLabel(selection)} selected`;
  // Path and line histories can rewrite parents. Only the details pane checks
  // those against actual metadata, so don't guess at gaps here.
  if (model.view.paths?.length || model.view.lines) return count;
  const range = selectionRange(model, selection);
  switch (range.kind) {
    case 'chain':
      return `${count}, consecutive`;
    case 'gap':
      return `${count}, ${range.missing} skipped`;
    case 'hidden':
      return `${count}, hidden commits`;
    case 'separate':
      return `${count}, separate histories`;
    default:
      return count;
  }
}

/** The most names on a commit that its menu lists itself. */
const MOST_NAMES = 3;

/** The branches and tags a commit's row has pills for (its branch's pill stands for a remote one in sync). */
function namesAt(model: LogModel, row: number): readonly RefInfo[] {
  const refs = model.refsAt(row) ?? [];
  const tracked = new Set(refs.map((ref) => ref.kind === 'branch' && ref.upstream));
  return refs.filter((ref) => ref.kind !== 'remote' || !tracked.has(ref.short));
}

/** The names on a commit, first in its menu: each opens the menu its pill has. */
function nameEntries(
  refs: readonly RefInfo[],
  entriesOf: (ref: RefInfo) => readonly MenuEntry[],
): MenuEntry[] {
  const lines = refLines(refs, entriesOf);
  if (lines.length <= MOST_NAMES) return lines;
  return [
    lines[0]!,
    {
      kind: 'submenu',
      id: 'more-names',
      label: `${lines.length - 1} more branches and tags`,
      icon: 'list-unordered',
      entries: lines.slice(1),
    },
  ];
}

/** These groups with a line between them, without the empty ones. */
function grouped(...groups: readonly (readonly MenuEntry[])[]): MenuEntry[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) => (index === 0 ? group : [{ kind: 'separator' }, ...group]));
}

const usable = (entry: MenuEntry): boolean => !('disabled' in entry && entry.disabled);

/** What a view adds to a branch's or tag's menu (`showRefMenu`'s `extra`). */
export type ExtraEntries = (ref: RefInfo) => readonly MenuEntry[];

export function showRowMenu(
  context: MenuContext,
  row: number,
  anchor: MenuPoint,
  reviewSelection: (shas: readonly string[]) => void,
  extraOf: ExtraEntries = () => [],
): void {
  const { rpc, repoId, model, graph } = context;
  const sha = model.sha(row);
  const selection = orderedSelection(context);
  const patchEntries = (commits: readonly string[]): MenuEntry[] => {
    const what = commits.length === 1 ? 'patch' : `patch of ${commits.length} commits`;
    return [
      {
        id: 'copy-patch',
        label: commits.length === 1 ? 'Copy as patch' : `Copy ${commits.length} commits as a patch`,
        icon: 'clippy',
        hint: 'git format-patch --stdout',
        onSelect: () =>
          void rpc
            .call('patch.text', { repoId, shas: commits })
            .then((text) => copyWithToast(text, what))
            .catch((error: unknown) =>
              toast('Could not create the patch', { kind: 'error', detail: errorText(error) }),
            ),
      },
      {
        id: 'save-patch',
        label: 'Save as patch file…',
        icon: 'save-as',
        hint: 'git format-patch',
        onSelect: () =>
          void rpc
            .call('patch.save', { repoId, shas: commits })
            .then((file) => file && toast('Patch saved', { kind: 'success', detail: file }))
            .catch((error: unknown) =>
              toast('Could not save the patch', { kind: 'error', detail: errorText(error) }),
            ),
      },
    ];
  };
  const copyHashes = (commits: readonly string[]): MenuEntry => ({
    id: 'copy-sha',
    label: `Copy ${commits.length} commit hashes`,
    icon: 'copy',
    shortcut: 'Ctrl+C',
    onSelect: () => void copyWithToast(commits.join('\n'), 'hashes'),
  });
  const copyMenu = (sha: string, link?: MenuEntry): MenuEntry => ({
    kind: 'submenu',
    id: 'copy',
    label: 'Copy',
    icon: 'copy',
    entries: [
      {
        id: 'copy-sha',
        label: 'Commit hash',
        shortcut: 'Ctrl+C',
        hint: sha,
        onSelect: () => void copyWithToast(sha, 'hash'),
      },
      {
        id: 'copy-short',
        label: 'Short hash',
        hint: shortSha(sha),
        onSelect: () => void copyWithToast(shortSha(sha), 'short hash'),
      },
      {
        id: 'copy-subject',
        label: 'Subject',
        onSelect: () => void copyWithToast(model.metaOf(sha)?.subject ?? '', 'subject'),
      },
      {
        id: 'copy-message',
        label: 'Full message',
        onSelect: () =>
          void fetchCommitDetails(rpc, repoId, sha).then(
            (details) =>
              copyWithToast(
                details.body ? `${details.subject}\n\n${details.body}` : details.subject,
                'message',
              ),
            (error: unknown) =>
              toast('Could not read the message', { kind: 'error', detail: errorText(error) }),
          ),
      },
      ...(link ? [link] : []),
      { kind: 'separator' },
      ...patchEntries([sha]),
    ],
  });

  const unborn = unbornReason(model);
  if (selection.length > 1) {
    const commitsOnly = selection.filter((s) => !isWorkingTreeSha(s));
    const worktree = commitsOnly.length !== selection.length;
    const pair = selection.length === 2;
    const newer = commitsOnly[0]!;
    const older = commitsOnly.at(-1)!;
    const diff: MenuEntry = {
      id: 'diff',
      label: worktree
        ? pair
          ? 'Compare with working tree'
          : 'Compare oldest with working tree'
        : 'Open changes between them',
      icon: worktree ? 'git-compare' : NAMES.openAllChanges.icon,
      hint: worktree ? `git diff ${shortSha(older)}` : `git diff ${shortSha(older)} ${shortSha(newer)}`,
      onSelect: () => {
        const target = worktree ? 'WORKTREE' : newer;
        void rpc
          .call('diff.files', { repoId, base: older, target })
          .then((files) =>
            files.length === 0
              ? toast('No differences')
              : openAllDiffs(
                  rpc,
                  repoId,
                  diffTitle(shortSha(older), worktree ? 'Working Tree' : shortSha(newer)),
                  files,
                  older,
                  target,
                ),
          )
          .catch((error: unknown) => toast('Could not compare', { kind: 'error', detail: errorText(error) }));
      },
    };
    const entries: MenuEntry[] = [
      { kind: 'header', label: worktree ? selectionLabel(selection) : selectionHeading(model, selection) },
    ];
    if (commitsOnly.length > 1) {
      entries.push({
        id: 'review-selection',
        label: 'Review selected changes',
        icon: 'files',
        hint: worktree
          ? 'Show the selected edits and tracked working tree changes'
          : 'Show only the changes made by the selected commits',
        onSelect: () => reviewSelection(selection),
      });
    }
    if (worktree) {
      entries.push(
        diff,
        { kind: 'separator' },
        { kind: 'header', label: pair ? 'Commit only' : 'Commits only' },
      );
    } else {
      if (pair) entries.push(diff);
      entries.push({
        id: 'compare-tab',
        label: pair ? 'Compare in a new tab' : 'Compare endpoints',
        icon: pair ? 'split-horizontal' : 'git-compare',
        hint: `git diff ${shortSha(older)} ${shortSha(newer)}`,
        onSelect: () => openCompareTab(older, newer, 'two-dot'),
      });
      if (pair) entries.push(...compareLinks(context, older, newer));
    }
    // Everything below the comparison acts on commits, never the working tree.
    if (commitsOnly.length === 1) {
      openMenu(anchor, [...entries, copyMenu(older)]);
      return;
    }
    const allOnBranch = headContains(model, commitsOnly) === true;
    entries.push(copyHashes(commitsOnly));
    if (!worktree) entries.push({ kind: 'separator' });
    entries.push(
      {
        id: 'cherry-pick-all',
        label: `Cherry-pick ${commitsOnly.length} commits onto ${model.refs.head.branch ?? 'HEAD'}`,
        icon: 'git-commit',
        hint: 'git cherry-pick <oldest> … <newest>',
        disabled: !!unborn || allOnBranch,
        reason: unborn ?? `${model.refs.head.branch ?? 'HEAD'} already contains them`,
        onSelect: () => void runOperation({ kind: 'cherryPick', commits: commitsOnly }, { review: true }),
      },
      {
        id: 'revert-all',
        label: `Revert ${commitsOnly.length} commits`,
        icon: NAMES.revert.icon,
        hint: 'git revert <newest> … <oldest>',
        disabled: !!unborn,
        reason: unborn,
        onSelect: () => void runOperation({ kind: 'revert', commits: commitsOnly }, { review: true }),
      },
    );
    const edits = selectionRewriteEntries(model, commitsOnly);
    if (edits.length) {
      if (!worktree) entries.push({ kind: 'separator' });
      entries.push({
        kind: 'submenu',
        id: 'rewrite',
        label: 'Edit history',
        icon: 'git-pull-request-draft',
        entries: edits,
      });
    }
    const bisect = !worktree && pair ? bisectEntries(newer, older) : [];
    if (bisect.length) entries.push({ kind: 'separator' }, ...bisect);
    entries.push(...patchEntries(commitsOnly));
    openMenu(anchor, entries);
    return;
  }

  if (isWorkingTreeSha(sha)) {
    openMenu(anchor, [
      { kind: 'header', label: 'Uncommitted changes' },
      {
        id: 'open-all',
        ...NAMES.openAllChanges,
        shortcut: 'Enter',
        hint: 'git diff HEAD',
        onSelect: () => void openWorkingTreeChanges(context),
      },
      { kind: 'separator' },
      {
        id: 'stash',
        label: 'Stash changes…',
        icon: 'git-stash',
        hint: 'git stash push',
        onSelect: () =>
          void runOperation({ kind: 'stashPush', includeUntracked: (model.workingTree?.untracked ?? 0) > 0 }),
      },
      { id: 'stashes', label: 'Show stashes', icon: 'list-unordered', onSelect: showStashes },
      ...throwAwayEntries(context),
    ]);
    return;
  }

  const parents = model.topology.parentCount(row);
  const parentRow = parents > 0 ? model.topology.parentRow(row, 0) : -1;
  const children = model.childrenOf(row);
  const head = model.refs.head;
  const isHead = head.sha === sha;
  const current = head.branch ?? 'HEAD';
  // What HEAD's history has already: picking, merging or rebasing onto it does nothing. The
  // commit checked out is that history itself: those are not offered for it at all.
  const contained = !isHead && headContains(model, sha) === true;
  const already = contained ? `${current} already contains it` : undefined;
  // With a merge after it, a rebase onto it is not nothing: it lays the commits after it out in
  // a straight line.
  const settled = already && mergeSince(model, sha) !== true ? already : undefined;
  // Where one local branch stands (besides the one checked out), checking out, merging and rebasing
  // onto the commit take the branch, as a drop on it does.
  const names = namesAt(model, row);
  const standing = names.filter((ref) => ref.kind === 'branch' && !ref.isHead);
  const named = standing.length === 1 ? standing[0] : undefined;
  const pick: MenuEntry[] =
    isHead || already || unborn
      ? []
      : [
          {
            id: 'cherry-pick',
            label: `Cherry-pick onto ${current}`,
            icon: 'git-commit',
            hint: `git cherry-pick ${shortSha(sha)}`,
            onSelect: () => void runOperation({ kind: 'cherryPick', commits: [sha] }),
          },
        ];
  // Within the branch's own line of history, "Edit history" arranges the commits after it.
  const interactive = interactiveRebaseEntry(
    named?.name ?? sha,
    named?.name ?? shortSha(sha),
    unborn ?? settled,
  );
  const onto: MenuEntry[] = isHead
    ? []
    : named
      ? [...intoHeadEntries(model, named), interactive]
      : [
          {
            id: 'merge',
            label: `Merge into ${current}`,
            icon: 'git-merge',
            hint: `git merge ${shortSha(sha)}`,
            disabled: !!(unborn ?? already),
            reason: unborn ?? already,
            onSelect: () => void runOperation({ kind: 'merge', source: sha, strategy: 'auto' }),
          },
          {
            id: 'rebase',
            label: `Rebase ${current} onto here`,
            icon: NAMES.rebase.icon,
            hint: `git rebase ${shortSha(sha)}`,
            disabled: !!(unborn ?? settled),
            reason: unborn ?? settled,
            onSelect: () => void runOperation({ kind: 'rebase', onto: sha }),
          },
          interactive,
        ];
  // A commit of the branch that its upstream lacks: the commits up to it can be pushed, and the
  // newer ones kept back. (Where the loaded rows cannot tell, the review does.)
  const branch = head.branch
    ? model.refs.refs.find((ref) => ref.kind === 'branch' && ref.short === head.branch)
    : undefined;
  const upstream =
    branch?.upstream && !branch.gone
      ? model.refs.refs.find((ref) => ref.kind === 'remote' && ref.short === branch.upstream)
      : undefined;
  const target = branch?.upstreamTarget;
  const pushUpTo: MenuEntry[] =
    contained &&
    upstream &&
    (branch?.ahead ?? 0) > 0 &&
    containsCommits(model, upstream.target, [sha]) !== true
      ? [
          {
            id: 'push-up-to',
            label: `Push ${current} up to here…`,
            icon: 'arrow-up',
            hint: target
              ? `git push ${target.remote} ${shortSha(sha)}:refs/heads/${target.branch}`
              : 'Review the destination and commits to push.',
            onSelect: () => void runOperation({ kind: 'push', upTo: sha }, { review: true }),
          },
        ]
      : [];
  const links = commitLinkEntries(context, { kind: 'commit', sha }, [sha], { copy: 'Link' });
  // In the history of a file, folder or lines, Enter opens what the commit did to that.
  const about = followedChanges(model);
  const checkout: MenuEntry = {
    id: named ? 'checkout-detached' : 'checkout',
    label: named ? 'Check out this commit (detached)' : 'Check out this commit',
    icon: NAMES.checkOut.icon,
    hint: `git switch --detach ${shortSha(sha)}`,
    disabled: isHead && head.detached,
    reason: 'It is checked out',
    onSelect: () => void runOperation({ kind: 'checkout', target: sha, detach: true }),
  };
  const editing = rewriteMenu(model, sha);
  // Its first lines are the common ones and fit a low panel, so what cannot be used here is left
  // out. The rest is in "More", where a line that cannot be used says why, as in other menus.
  const more: MenuEntry = {
    kind: 'submenu',
    id: 'more',
    label: 'More',
    icon: 'ellipsis',
    entries: grouped(
      [
        ...(named ? [checkout] : []),
        {
          id: 'history',
          label: 'Show history from here',
          icon: 'history',
          hint: `git log ${shortSha(sha)}`,
          onSelect: () => openHistoryTab(sha, shortSha(sha)),
        },
        ...(links ? [links.open] : []),
      ],
      bisectEntries(sha),
      [
        {
          id: 'parent',
          label: parents > 1 ? 'First parent' : 'Parent',
          icon: 'arrow-down',
          shortcut: { arrow: 'right' },
          disabled: parentRow < 0,
          reason: parents === 0 ? 'The first commit has no parent' : 'Its parent is not in this view',
          onSelect: () => graph.selectRow(parentRow),
        },
        ...(parents > 1 && model.topology.parentRow(row, 1) >= 0
          ? ([
              {
                id: 'parent-2',
                label: 'Merged parent',
                icon: 'git-merge',
                onSelect: () => graph.selectRow(model.topology.parentRow(row, 1)),
              },
            ] satisfies MenuEntry[])
          : []),
        {
          id: 'child',
          label: 'Child',
          icon: 'arrow-up',
          shortcut: { arrow: 'left' },
          disabled: children.length === 0,
          reason: 'No newer commit in this view',
          onSelect: () => graph.selectRow(children[children.length - 1]!),
        },
      ],
      [
        ...(usable(editing) ? [] : [editing]),
        // Onto a commit the branch has, a rebase has something to do when a merge lies after it.
        ...(contained ? onto.filter(usable) : []),
        {
          id: 'reset',
          label: `Reset ${current} to here…`,
          icon: NAMES.reset.icon,
          hint: `git reset --mixed ${shortSha(sha)}`,
          disabled: !!unborn,
          reason: unborn,
          onSelect: () => void runOperation({ kind: 'reset', to: sha, mode: 'mixed' }),
        },
      ],
    ),
  };
  openMenu(
    anchor,
    grouped(
      nameEntries(names, (ref) => refMenuEntries(context, ref, anchor, extraOf(ref))),
      [
        ...(about
          ? [
              {
                id: 'open-followed',
                label: about.label,
                icon: 'diff',
                shortcut: 'Enter',
                hint: `git show ${shortSha(sha)} -- ${about.paths}`,
                onSelect: () => void openCommitChanges(context, sha, followed(model)),
              } satisfies MenuEntry,
            ]
          : []),
        {
          id: 'open',
          ...NAMES.openAllChanges,
          shortcut: about ? undefined : 'Enter',
          hint: `git show ${shortSha(sha)}`,
          onSelect: () => void openCommitChanges(context, sha),
        },
        {
          kind: 'submenu',
          id: 'compare',
          label: 'Compare',
          icon: 'git-compare',
          entries: [
            {
              id: 'compare-worktree',
              label: 'With the working tree',
              icon: 'diff',
              hint: `git diff ${shortSha(sha)}`,
              disabled: !!unborn,
              reason: unborn,
              onSelect: () =>
                void rpc
                  .call('diff.files', { repoId, base: sha, target: 'WORKTREE' })
                  .then((files) =>
                    files.length === 0
                      ? toast('The working tree matches this commit')
                      : openAllDiffs(
                          rpc,
                          repoId,
                          diffTitle(shortSha(sha), 'Working Tree'),
                          files,
                          sha,
                          'WORKTREE',
                        ),
                  )
                  .catch((error: unknown) =>
                    toast('Could not compare', { kind: 'error', detail: errorText(error) }),
                  ),
            },
            // With itself, for the commit checked out: nothing to compare.
            ...(isHead
              ? []
              : ([
                  {
                    id: 'compare-head',
                    label: `With ${headName(model)}`,
                    icon: 'git-compare',
                    hint: `git diff ${headName(model)}...${shortSha(sha)}`,
                    disabled: !!unborn,
                    reason: unborn,
                    onSelect: () => openCompareTab(headName(model), sha, 'three-dot'),
                  },
                ] satisfies MenuEntry[])),
            {
              id: 'compare-with',
              label: 'With…',
              icon: 'git-compare',
              onSelect: () =>
                pickCompareTarget(anchor, model, (rev) => openCompareTab(rev, sha, 'three-dot')),
            },
          ],
        },
        copyMenu(sha, links && { ...links.copy, icon: undefined }),
      ],
      [
        named ? checkoutEntry(named, `Check out ${named.short}`) : checkout,
        {
          id: 'new-branch',
          label: 'New branch here…',
          icon: 'git-branch-create',
          hint: `git switch -c <name> ${shortSha(sha)}`,
          onSelect: () => void runOperation({ kind: 'createBranch', name: '', at: sha, checkout: true }),
        },
        {
          id: 'new-tag',
          label: 'New tag here…',
          icon: 'tag-add',
          hint: `git tag <name> ${shortSha(sha)}`,
          onSelect: () => void runOperation({ kind: 'createTag', name: '', at: sha }),
        },
      ].filter(usable),
      [
        ...pick,
        ...pushUpTo,
        editing,
        ...(isHead || contained
          ? []
          : ([
              {
                kind: 'submenu',
                id: 'merge-rebase',
                label: 'Merge or rebase',
                icon: 'git-merge',
                disabled: !onto.some(usable),
                entries: onto,
              },
            ] satisfies MenuEntry[])),
        {
          id: 'revert',
          label: 'Revert this commit',
          icon: NAMES.revert.icon,
          hint: `git revert ${shortSha(sha)}`,
          disabled: !!unborn,
          onSelect: () => void runOperation({ kind: 'revert', commits: [sha] }),
        },
        more,
      ].filter(usable),
    ),
  );
}

/** The comparison of two commits on the code host, when the repository is on one. */
function compareLinks(context: MenuContext, older: string, newer: string): MenuEntry[] {
  const links = commitLinkEntries(context, { kind: 'compare', from: older, to: newer }, [older, newer], {
    open: (host) => `Open the comparison on ${host.name}`,
    copy: 'Copy link',
  });
  return links ? [links.open] : [];
}

const KIND_LABEL: Record<RefInfo['kind'], string> = { branch: 'Branch', remote: 'Remote branch', tag: 'Tag' };

/**
 * Moving a branch that is not checked out up to its upstream (`live`, as last fetched), when that
 * only adds commits to it: what a pull would do, without checking it out.
 */
function fastForwardEntries(ref: RefInfo, live: RefInfo | undefined): MenuEntry[] {
  if (ref.isHead || !live || !ref.behind) return [];
  const own = ref.ahead ?? 0;
  return [
    {
      id: 'fast-forward',
      label: `Fast-forward to ${live.short}`,
      icon: 'arrow-down',
      hint: `git branch --force ${ref.short} ${live.short}`,
      disabled: own > 0,
      reason: `${ref.short} has ${own} commit${own === 1 ? '' : 's'} of its own: check it out and pull`,
      onSelect: () => void runOperation({ kind: 'moveBranch', name: ref.short, to: live.short }),
    },
  ];
}

/** Choosing (or changing) the remote branch a branch tracks, and no longer tracking one. */
function upstreamEntries(model: LogModel, ref: RefInfo, anchor: MenuAnchor): MenuEntry[] {
  // Remote branches of the same name first: the usual choice.
  const name = (r: RefInfo) => r.short.slice(r.short.indexOf('/') + 1);
  const candidates = model.refs.refs
    .filter((r) => r.kind === 'remote' && !r.short.endsWith('/HEAD') && r.short !== ref.upstream)
    .sort(
      (a, b) =>
        Number(name(b) === ref.short) - Number(name(a) === ref.short) || a.short.localeCompare(b.short),
    );
  const choose: MenuEntry = {
    id: 'set-upstream',
    label: ref.upstream ? 'Change upstream…' : 'Set upstream…',
    icon: 'cloud',
    hint: `git branch --set-upstream-to=<remote branch> ${ref.short}`,
    disabled: candidates.length === 0,
    reason: ref.upstream
      ? 'There is no other remote branch to track'
      : 'There is no remote branch to track: publishing the branch sets its upstream',
    onSelect: () =>
      openPicker(anchor, {
        title: `Upstream of ${ref.short}`,
        name: ref.short,
        placeholder: 'The remote branch to pull from and push to',
        items: candidates.map((r) => ({
          value: r.short,
          label: r.short,
          icon: 'cloud',
          group: name(r) === ref.short ? 'Same name' : 'Remote branches',
        })),
        onPick: ([upstream]) =>
          upstream && void runOperation({ kind: 'setUpstream', branch: ref.short, upstream }),
      }),
  };
  if (!ref.upstream) return [choose];
  return [
    choose,
    {
      id: 'unset-upstream',
      label: `Stop tracking ${ref.upstream}`,
      icon: 'debug-disconnect',
      hint: `git branch --unset-upstream ${ref.short}`,
      onSelect: () => void runOperation({ kind: 'setUpstream', branch: ref.short }),
    },
  ];
}

/** Merge and rebase entries for a branch's commit: none for the one checked out (itself). */
function intoHeadEntries(model: LogModel, ref: RefInfo): MenuEntry[] {
  if (ref.isHead) return [];
  const into = model.refs.head.branch ?? 'HEAD';
  // Merging or rebasing onto what HEAD already has does nothing.
  const reason =
    unbornReason(model) ??
    (headContains(model, ref.target) ? `${into} already contains ${ref.short}` : undefined);
  // A rebase has something to do when a merge lies after the branch: a straight line.
  const settled = reason && mergeSince(model, ref.target) === true ? unbornReason(model) : reason;
  return [
    {
      id: 'merge',
      label: `Merge ${ref.short} into ${into}`,
      icon: 'git-merge',
      hint: `git merge ${distinctRefName(ref, model.refs.refs)}`,
      disabled: !!reason,
      reason,
      onSelect: () => void runOperation({ kind: 'merge', source: ref.name, strategy: 'auto' }),
    },
    {
      id: 'rebase',
      label: `Rebase ${into} onto ${ref.short}`,
      icon: NAMES.rebase.icon,
      hint: `git rebase ${ref.name}`,
      disabled: !!settled,
      reason: settled,
      onSelect: () => void runOperation({ kind: 'rebase', onto: ref.name }),
    },
  ];
}

/**
 * The rebase with its commits arranged first: the history editor on the commits `onto` lacks,
 * to drop, squash or reorder before they are replayed.
 */
function interactiveRebaseEntry(onto: string, label: string, reason?: string): MenuEntry {
  return {
    id: 'rebase-interactive',
    label: 'Rebase interactively…',
    icon: 'list-ordered',
    hint: `git rebase -i ${label}`,
    disabled: !!reason,
    reason,
    onSelect: () => void rebaseInteractively(onto),
  };
}

/** Switches to a local branch. */
function checkoutEntry(branch: RefInfo, label: string): MenuEntry {
  return {
    id: 'checkout',
    label,
    icon: NAMES.checkOut.icon,
    hint: `git switch ${branch.short}`,
    onSelect: () => void runOperation({ kind: 'checkout', target: branch.short }),
  };
}

/** Away from a graph, going to a branch's upstream opens one. */
type RefMenuContext = Omit<MenuContext, 'graph'> & { readonly graph?: GraphView };

/** The menu of a branch or tag, where its pill or row was clicked. */
export function showRefMenu(
  context: RefMenuContext,
  ref: RefInfo,
  event: PillEvent,
  extra: readonly MenuEntry[] = [],
  /** For a local branch, before what changes it. */
  more: readonly MenuEntry[] = [],
): void {
  const anchor = pillAnchor(event);
  openMenu(anchor, refMenuEntries(context, ref, anchor, extra, more));
}

/** What the menu of a branch or tag offers; what it opens itself (a picker) goes to `anchor`. */
export function refMenuEntries(
  context: RefMenuContext,
  ref: RefInfo,
  anchor: MenuAnchor,
  extra: readonly MenuEntry[] = [],
  more: readonly MenuEntry[] = [],
): MenuEntry[] {
  const { model, graph } = context;
  const links = refLinkEntries(context, ref);
  const revision = distinctRefName(ref, model.refs.refs);
  const head = model.refs.refs.find((r) => r.isHead);
  const currentRev = head ? distinctRefName(head, model.refs.refs) : 'HEAD';
  const current = model.refs.head.branch;
  const upstream = ref.upstream
    ? model.refs.refs.find((r) => r.kind === 'remote' && r.short === ref.upstream)
    : undefined;
  const remotes = context.remotes?.map((remote) => remote.name) ?? [];

  const title: MenuEntry = { kind: 'title', label: `${KIND_LABEL[ref.kind]} ${ref.short}` };
  const history: MenuEntry = {
    id: 'only',
    label: ref.kind === 'tag' ? 'Show history of this tag' : 'Show only this branch',
    icon: 'filter',
    hint: `git log ${revision}`,
    onSelect: () => openHistoryTab(revision),
  };
  const reflog: MenuEntry = {
    id: 'reflog',
    label: 'Reflog of this branch',
    icon: 'history',
    hint: `git reflog ${revision}`,
    onSelect: () => showReflog(ref.name),
  };
  const compare: MenuEntry[] = [
    // With itself, for the branch checked out: nothing to compare.
    ...(ref.isHead
      ? []
      : ([
          {
            id: 'compare-current',
            label: current ? `Compare with ${current}` : 'Compare with HEAD',
            icon: 'git-compare',
            hint: `git diff ${currentRev}...${revision}`,
            disabled: model.refs.head.unborn,
            reason: unbornReason(model),
            onSelect: () => openCompareTab(currentRev, revision, 'three-dot'),
          },
        ] satisfies MenuEntry[])),
    {
      id: 'compare-with',
      label: 'Compare with…',
      icon: 'git-compare',
      onSelect: () => pickCompareTarget(anchor, model, (rev) => openCompareTab(rev, revision, 'three-dot')),
    },
    // Ahead and behind its upstream: one of the two was rewritten (rebased, amended, pushed
    // over). The upstream is taken for the branch as it was before.
    ...(upstream && !ref.gone && ref.ahead && ref.behind
      ? ([
          {
            id: 'compare-rewrite',
            label: `Compare with ${upstream.short} as a rewrite`,
            icon: 'git-compare',
            hint: `git range-diff <base>..${distinctRefName(upstream, model.refs.refs)} <base>..${revision}`,
            onSelect: () => compareAsRewrite(distinctRefName(upstream, model.refs.refs), revision),
          },
        ] satisfies MenuEntry[])
      : []),
  ];
  const goToUpstream: MenuEntry[] = upstream
    ? [
        {
          id: 'upstream',
          label: `Go to ${upstream.short}`,
          icon: 'cloud',
          onSelect: () =>
            graph
              ? graph.goToOnceLoaded(upstream.target, () => toast(`${upstream.short} is not in this view`))
              : showInLog(context.repoId, upstream.target),
        },
      ]
    : [];
  const copy: MenuEntry = {
    id: 'copy',
    label: 'Copy name',
    icon: 'copy',
    onSelect: () => void copyWithToast(ref.short, 'name'),
  };
  const navigation = [...compare, copy, ...(links ? [links.open, links.copy] : [])];
  // What only looks at a branch, apart from what changes it ("Edit branch").
  const viewing: MenuEntry = {
    kind: 'submenu',
    id: 'view',
    label: 'View',
    icon: 'eye',
    entries: [
      history,
      reflog,
      ...goToUpstream,
      ...(extra.length ? [{ kind: 'separator' } as const, ...extra] : []),
    ],
  };
  const branchFrom: MenuEntry = {
    id: 'new-branch',
    label: 'New branch from here…',
    icon: 'git-branch-create',
    hint: `git switch -c <name> ${revision}`,
    onSelect: () => void runOperation({ kind: 'createBranch', name: '', at: revision, checkout: true }),
  };
  // Interactive rebase can still edit commits when a plain rebase would do nothing.
  const interactive = interactiveRebaseEntry(ref.name, ref.name, unbornReason(model));

  if (ref.kind === 'branch') {
    const live = upstream && !ref.gone ? upstream : undefined;
    const target = ref.upstreamTarget;
    const pushedTo = target?.remote ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
    // One or two, never more: listed as they are (a group would only add a step).
    const deletion: MenuEntry[] = [
      {
        id: 'delete',
        label: 'Delete branch',
        icon: 'trash',
        hint: `git branch -d ${ref.short}`,
        danger: true,
        disabled: ref.isHead,
        reason: 'Check out another branch first',
        onSelect: () => void runOperation({ kind: 'deleteBranch', name: ref.short }),
      },
      // With its branch on the remote, reviewed: that part cannot be undone. (Not for the branch
      // checked out: Delete branch says why.)
      ...(live && !ref.isHead
        ? ([
            {
              id: 'delete-both',
              label: `Delete branch and ${live.short}…`,
              icon: 'trash',
              hint: target
                ? `git branch -d ${ref.short}, git push ${target.remote} --delete ${target.branch}`
                : 'Review both branches before deleting.',
              danger: true,
              onSelect: () =>
                void runOperation({ kind: 'deleteBranch', name: ref.short, remote: true }, { review: true }),
            },
          ] satisfies MenuEntry[])
        : []),
      // Its upstream is gone, and others' too: all of them at once.
      ...(ref.gone && goneBranches(model.refs.refs, []).length > 1
        ? deleteGoneEntries(model.refs.refs, [])
        : []),
    ];
    return [
      title,
      // The branch checked out is not checked out, merged or rebased onto again.
      ...(ref.isHead ? [] : [checkoutEntry(ref, 'Check out')]),
      branchFrom,
      ...navigation,
      { kind: 'separator' },
      ...intoHeadEntries(model, ref),
      ...(ref.isHead && ref.upstream
        ? ([
            {
              id: 'pull',
              label: `Pull from ${upstreamLabel(ref)}`,
              icon: 'arrow-down',
              hint: target
                ? `git pull ${target.remote} refs/heads/${target.branch}`
                : 'Pull from the upstream branch.',
              onSelect: () => void runOperation({ kind: 'pull' }),
            },
          ] satisfies MenuEntry[])
        : []),
      {
        id: 'push',
        label: ref.upstream ? `Push to ${upstreamLabel(ref)}` : 'Publish branch',
        icon: ref.upstream ? 'arrow-up' : 'cloud-upload',
        hint: target
          ? `git push ${target.remote} ${ref.name}:refs/heads/${target.branch}`
          : 'Push the local branch to its remote.',
        // Also to a remote never fetched (the first push), and without one: the plan offers to add it.
        onSelect: () => void runOperation({ kind: 'push', branch: ref.short }),
      },
      // To another remote than its upstream's (a fork, say). One it has stays its upstream.
      ...remotes
        .filter((remote) => remote !== pushedTo)
        .map((remote): MenuEntry => ({
          id: `push-${remote}`,
          label: `Push to ${remote}`,
          icon: 'cloud-upload',
          hint: `git push ${remote} ${ref.name}:refs/heads/${ref.short}`,
          onSelect: () => void runOperation({ kind: 'push', branch: ref.short, remote }),
        })),
      // Under another name there: a branch created on the remote, or another one moved.
      {
        id: 'push-to',
        label: 'Push to another branch…',
        icon: 'cloud-upload',
        hint: `git push ${pushedTo ?? '<remote>'} ${ref.name}:refs/heads/<name>`,
        onSelect: () =>
          void runOperation({ kind: 'push', branch: ref.short, remote: target?.remote, to: '' }),
      },
      ...fastForwardEntries(ref, live),
      { kind: 'separator' },
      ...more,
      {
        kind: 'submenu',
        id: 'edit-branch',
        label: 'Edit branch',
        icon: 'git-branch',
        entries: [
          {
            id: 'rename',
            label: 'Rename…',
            icon: 'edit',
            hint: `git branch -m ${ref.short} <new>`,
            onSelect: () => void runOperation({ kind: 'renameBranch', from: ref.short, to: ref.short }),
          },
          ...(ref.isHead ? [] : [interactive]),
          {
            id: 'worktree',
            label: 'Open in a new worktree…',
            icon: 'multiple-windows',
            hint: `git worktree add <folder> ${ref.short}`,
            disabled: ref.isHead,
            reason: 'Checked out here (one worktree per branch)',
            onSelect: () => openInNewWorktree(context.repoId, ref.short),
          },
          { kind: 'separator' },
          ...upstreamEntries(model, ref, anchor),
        ],
      },
      viewing,
      ...deletion,
    ];
  }

  if (ref.kind === 'remote') {
    const owner =
      model.refs.refs.find((r) => r.upstream === ref.short && r.upstreamTarget)?.upstreamTarget?.remote ??
      remoteOfName(ref.short, remotes);
    return [
      title,
      {
        id: 'checkout',
        label: 'Check out as local branch',
        icon: NAMES.checkOut.icon,
        hint: `git switch -c … --track ${ref.name}`,
        onSelect: () => void runOperation({ kind: 'checkout', target: ref.short }),
      },
      branchFrom,
      ...navigation,
      { kind: 'separator' },
      {
        id: 'fetch',
        label: `Fetch ${owner ?? 'remote'}`,
        icon: 'repo-fetch',
        hint: `git fetch ${owner ?? ''}`.trim(),
        onSelect: () => void runOperation({ kind: 'fetch', remote: owner }),
        disabled: !owner,
        reason: 'Choose a remote from the Fetch menu.',
      },
      // Fetched first, then merged or rebased as the review has it (the branch's own pull, when
      // this is its upstream).
      {
        id: 'pull-from',
        label: `Pull ${ref.short} into ${current ?? 'HEAD'}…`,
        icon: 'arrow-down',
        hint: 'Review the remote branch and how to bring in its commits.',
        disabled: !current || !!unbornReason(model),
        reason: unbornReason(model) ?? 'Check out a branch to pull into',
        onSelect: () => void runOperation({ kind: 'pull', from: ref.short }, { review: true }),
      },
      ...intoHeadEntries(model, ref),
      interactive,
      { kind: 'separator' },
      viewing,
      { kind: 'separator' },
      ...(owner && remotes.includes(owner)
        ? [
            {
              id: 'stop-fetching',
              label: 'Stop fetching…',
              icon: 'circle-slash',
              hint: `This repository no longer keeps a copy. Nothing changes on ${owner}.`,
              onSelect: () => stopFetching(context.repoId, owner, [ref.short.slice(owner.length + 1)]),
            },
          ]
        : []),
      {
        id: 'delete-remote',
        label: `Delete from ${owner ?? 'the remote'}…`,
        icon: 'trash',
        hint: 'Review the remote branch before deleting it.',
        danger: true,
        // Always reviewed: Undo cannot bring it back.
        onSelect: () => void runOperation({ kind: 'deleteRemoteBranch', name: ref.short }, { review: true }),
      },
    ];
  }

  const deletion: MenuEntry[] = [
    {
      id: 'delete',
      label: 'Delete local tag',
      icon: 'trash',
      hint: `git tag -d ${ref.short}`,
      danger: true,
      onSelect: () => void runOperation({ kind: 'deleteTag', name: ref.short }),
    },
    ...remotes.map((remote): MenuEntry => ({
      id: `delete-remote-${remote}`,
      label: `Delete from ${remote}…`,
      icon: 'cloud',
      hint: `git push ${remote} --delete refs/tags/${ref.short}`,
      danger: true,
      disabled: ref.remotes?.[remote] === 'none',
      reason: `${remote} does not have ${ref.short}`,
      onSelect: () => void runOperation({ kind: 'deleteRemoteTag', name: ref.short, remote }),
    })),
  ];
  return [
    title,
    history,
    ...navigation,
    ...(extra.length ? [{ kind: 'separator' } as const, ...extra] : []),
    { kind: 'separator' },
    {
      id: 'checkout',
      label: 'Check out (detached)',
      icon: NAMES.checkOut.icon,
      hint: `git switch --detach ${ref.name}`,
      onSelect: () => void runOperation({ kind: 'checkout', target: ref.name, detach: true }),
    },
    branchFrom,
    // What each remote has of the tag (as its tags were last read; unknown: both are offered).
    ...remotes.map((remote): MenuEntry =>
      ref.remotes?.[remote] === 'other'
        ? {
            id: `replace-${remote}`,
            label: `Replace on ${remote}…`,
            icon: 'cloud-upload',
            hint: `git push ${remote} --force-with-lease refs/tags/${ref.short}`,
            danger: true,
            // Always reviewed: those who fetched the old one keep it.
            onSelect: () =>
              void runOperation(
                { kind: 'pushTag', name: ref.short, remote, replace: true },
                { review: true },
              ),
          }
        : {
            id: `push-${remote}`,
            label: `Push to ${remote}`,
            icon: 'cloud-upload',
            hint: `git push ${remote} refs/tags/${ref.short}`,
            disabled: ref.remotes?.[remote] === 'same',
            reason: `${remote} has ${ref.short} already`,
            onSelect: () => void runOperation({ kind: 'pushTag', name: ref.short, remote }),
          },
    ),
    { kind: 'separator' },
    {
      id: 'move',
      label: 'Move to…',
      icon: 'arrow-right',
      hint: `git tag -f ${ref.short} <commit>`,
      // The commit is chosen first, then the move is reviewed (a tag others have does not follow).
      onSelect: () =>
        openPicker(anchor, {
          title: `Move ${ref.short} to`,
          name: ref.short,
          placeholder: 'Branch, tag or commit hash',
          items: refPickerItems(model.refs, { includeHead: true }).filter(
            (item) => !(item.group === 'Tags' && item.value === revision),
          ),
          custom: customRevision,
          onPick: ([to]) =>
            to && void runOperation({ kind: 'moveTag', name: ref.short, to }, { review: true }),
        }),
    },
    // Here and on one remote: listed. With more remotes, a group for them.
    ...(remotes.length > 1
      ? ([
          { kind: 'submenu', id: 'delete-tag', label: 'Delete tag', icon: 'trash', entries: deletion },
        ] satisfies MenuEntry[])
      : deletion),
  ];
}

/** What a dropped branch or commits can do at the row they were dropped on. */
export function showDropMenu(
  context: MenuContext,
  item: DragItem,
  targetRow: number,
  anchor: MenuPoint,
): void {
  const { model } = context;
  const head = model.refs.head;
  const current = head.branch ?? 'HEAD';
  const targetIsWorkingTree = targetRow === 0 && model.hasWorkingTreeRow;
  const targetSha = targetIsWorkingTree ? head.sha : model.sha(targetRow);
  if (!targetSha) return;
  const onHead = targetSha === head.sha;
  // Name the target by its branch when it has exactly one (reads better in commands).
  const branches = (model.refsAt(model.rowOf(targetSha)) ?? []).filter((ref) => ref.kind === 'branch');
  const target = branches.length === 1 ? branches[0]!.name : targetSha;
  const targetLabel = branches.length === 1 ? branches[0]!.short : shortSha(targetSha);

  // A drop that can do nothing there says why in a toast (and offers what would work) rather
  // than opening a menu of greyed-out items.
  if (item.kind === 'changes') {
    const blocked = amendBlocker(model, targetSha, amendableHistory(model));
    if (blocked) {
      toast(blocked);
      return;
    }
    const name = commitName(model, targetSha);
    if ((model.workingTree?.staged ?? 0) === 0) {
      toast(`Nothing is staged to amend ${name} with`, {
        repoId: context.repoId,
        detail: 'Stage what goes into it, or all of it.',
        action: { label: 'Stage all and amend…', run: () => void stageAllAndAmend(context, targetSha) },
        durationMs: 8000,
      });
      return;
    }
    openMenu(anchor, [
      directionTitle('Uncommitted changes', targetLabel),
      {
        id: 'amend-into',
        label: `Amend ${name} with the staged changes…`,
        icon: 'diff-added',
        hint: onHead ? 'git commit --amend --no-edit' : 'Fold only the staged changes into this commit',
        onSelect: () => void runOperation({ kind: 'amendInto', commit: targetSha }, { review: true }),
      },
    ]);
    return;
  }

  if (item.kind === 'commits') {
    const n = item.shas.length;
    const them = n === 1 ? 'it' : 'them';
    const inBranch = editReach(model, item.shas) !== undefined;
    const dragged =
      n === 1 ? (model.metaOf(item.shas[0]!)?.subject ?? shortSha(item.shas[0]!)) : `${n} commits`;
    const entries: MenuEntry[] = [directionTitle(dragged, targetLabel)];
    const pick = () => {
      if (useApp.getState().activeRepoId !== context.repoId) return;
      void runOperation(
        { kind: 'cherryPick', commits: item.shas },
        { repoId: context.repoId, review: n > 1 },
      );
    };
    // Commits of the current branch are already there: they can be folded together instead.
    const contained = !inBranch && headContains(model, item.shas) === true;
    const missedHead = !inBranch && !contained && !onHead && !head.unborn;
    const blocked =
      unbornReason(model) ??
      (contained
        ? `${current} already contains ${them}`
        : missedHead
          ? `Drop ${them} on ${current} to cherry-pick ${them} there`
          : undefined);
    if (!inBranch) {
      entries.push({
        id: 'cherry-pick',
        label: `Cherry-pick onto ${current}`,
        icon: 'git-commit',
        hint: `git cherry-pick ${n === 1 ? shortSha(item.shas[0]!) : '<oldest> … <newest>'}`,
        disabled: !!blocked,
        reason: blocked,
        onSelect: pick,
      });
    }
    const rewrite =
      n === 1 ? namedFolds(model, dropRewriteEntries(model, item.shas[0]!, targetSha), targetSha) : [];
    entries.push(...(entries.length === 1 ? rewrite.slice(1) : rewrite));
    if (!actionable(entries)) {
      if (inBranch && n > 1)
        toast(`${current} already has these commits`, { detail: 'Their menu squashes them together.' });
      else if (inBranch) toast(`Drop it on another commit of ${current} to fold it in`);
      // Dropped short of HEAD: picking it is still one click away.
      else if (missedHead && blocked)
        toast(blocked, {
          repoId: context.repoId,
          action: { label: `Cherry-pick onto ${current}`, run: pick },
          durationMs: 6000,
        });
      else toast(blocked ?? 'Nothing to do there');
      return;
    }
    openMenu(anchor, entries);
    return;
  }

  const ref = item.ref;
  if (ref.target === targetSha && ref.kind !== 'remote') {
    toast(`${ref.short} is already there`);
    return;
  }
  const entries: MenuEntry[] = [directionTitle(ref.short, targetLabel)];
  if (ref.kind === 'branch' && ref.isHead) {
    // Onto a commit the branch already has: rebasing or merging does nothing.
    const has = headContains(model, targetSha) ? `${ref.short} already contains ${targetLabel}` : undefined;
    // With a merge after it, the rebase lays the commits after it out in a straight line.
    const settled = has && mergeSince(model, targetSha) !== true ? has : undefined;
    entries.push(
      {
        id: 'rebase',
        label: `Rebase ${ref.short} onto ${targetLabel}`,
        icon: NAMES.rebase.icon,
        hint: `git rebase ${target === targetSha ? shortSha(targetSha) : target}`,
        disabled: !!settled,
        reason: settled,
        onSelect: () => void runOperation({ kind: 'rebase', onto: target }),
      },
      interactiveRebaseEntry(target, target === targetSha ? shortSha(targetSha) : target, settled),
      {
        id: 'merge',
        label: `Merge ${targetLabel} into ${ref.short}`,
        icon: 'git-merge',
        hint: `git merge ${target === targetSha ? shortSha(targetSha) : target}`,
        disabled: !!has,
        reason: has,
        onSelect: () => void runOperation({ kind: 'merge', source: target, strategy: 'auto' }),
      },
      {
        id: 'reset',
        label: `Reset ${ref.short} to ${targetLabel}…`,
        icon: NAMES.reset.icon,
        hint: `git reset --mixed ${shortSha(targetSha)}`,
        onSelect: () => void runOperation({ kind: 'reset', to: targetSha, mode: 'mixed' }),
      },
    );
  } else {
    if (onHead && !head.unborn) {
      const has = headContains(model, ref.target) ? `${current} already contains ${ref.short}` : undefined;
      entries.push(
        {
          id: 'merge',
          label: `Merge ${ref.short} into ${current}`,
          icon: 'git-merge',
          hint: `git merge ${distinctRefName(ref, model.refs.refs)}`,
          disabled: !!has,
          reason: has,
          onSelect: () => void runOperation({ kind: 'merge', source: ref.name, strategy: 'auto' }),
        },
        {
          id: 'rebase',
          label: `Rebase ${current} onto ${ref.short}`,
          icon: NAMES.rebase.icon,
          hint: `git rebase ${ref.name}`,
          disabled: !!has && mergeSince(model, ref.target) !== true,
          reason: has && mergeSince(model, ref.target) !== true ? has : undefined,
          onSelect: () => void runOperation({ kind: 'rebase', onto: ref.name }),
        },
        interactiveRebaseEntry(ref.name, ref.name),
      );
    }
    if (ref.kind === 'branch') {
      entries.push({
        id: 'move',
        label: `Move ${ref.short} here`,
        icon: 'arrow-right',
        hint: `git branch --force ${ref.short} ${shortSha(targetSha)}`,
        onSelect: () => void runOperation({ kind: 'moveBranch', name: ref.short, to: targetSha }),
      });
    } else if (ref.kind === 'tag') {
      // Always reviewed: a tag that was pushed does not move for anyone else.
      entries.push({
        id: 'move',
        label: `Move ${ref.short} here…`,
        icon: 'arrow-right',
        hint: `git tag -f ${ref.short} ${shortSha(targetSha)}`,
        onSelect: () =>
          void runOperation({ kind: 'moveTag', name: ref.short, to: targetSha }, { review: true }),
      });
    }
  }
  entries.push(
    { kind: 'separator' },
    {
      id: 'compare',
      label: `Compare ${ref.short} with ${targetLabel}`,
      icon: 'git-compare',
      onSelect: () => openCompareTab(target, distinctRefName(ref, model.refs.refs), 'three-dot'),
    },
  );
  openMenu(anchor, entries);
}
