import type { RefInfo, RefsSnapshot, WorktreeInfo } from '../../shared/models';
import { relativeTime } from '../graph/format';
import { runOperation } from '../state/operations';
import { refTitle } from '../views/log/upstreams';
import { Icon } from './Icon';
import { openPicker, type PickerAction, type PickerItem } from './Picker';
import { SyncCount } from './SyncCount';

/*
 * The list that the branch in the top bar opens. It has the order of the command Switch Branch…
 * (`pickBranchToSwitch`), and an entry does what a double-click on the branch does in the
 * branches pane.
 */

/** Branches used lately that are listed first. */
const RECENT = 6;

export interface SwitchChoices {
  /** Checked out lately, the latest first, without the one checked out now. */
  readonly recent: readonly RefInfo[];
  /** The other local branches, the latest commit first. */
  readonly others: readonly RefInfo[];
  /** Remote branches without a local one, the latest commit first. */
  readonly remotes: readonly RefInfo[];
  /** Remote branches with a local one, which is the usual way to them. */
  readonly tracked: readonly RefInfo[];
}

/** Sorts a repository's branches for the list. `recent`: names, some perhaps deleted since. */
export function switchChoices(refs: readonly RefInfo[], recent: readonly string[]): SwitchChoices {
  const byDate = (a: RefInfo, b: RefInfo) => (b.date ?? 0) - (a.date ?? 0);
  const locals = refs.filter((ref) => ref.kind === 'branch').sort(byDate);
  const named = new Map(locals.map((ref) => [ref.short, ref]));
  const lately = recent
    .flatMap((name) => named.get(name) ?? [])
    .filter((ref) => !ref.isHead)
    .slice(0, RECENT);
  const upstreams = new Set(locals.map((ref) => ref.upstream));
  const hasLocal = (ref: RefInfo) =>
    upstreams.has(ref.short) || named.has(ref.short.slice(ref.short.indexOf('/') + 1));
  const remotes = refs.filter((ref) => ref.kind === 'remote').sort(byDate);
  return {
    recent: lately,
    others: locals.filter((ref) => !lately.includes(ref)),
    remotes: remotes.filter((ref) => !hasLocal(ref)),
    tracked: remotes.filter(hasLocal),
  };
}

/** What is said of a branch after its name: what is left to push and pull, and where else it is. */
function After({ branch, worktree }: { branch: RefInfo; worktree: string | undefined }) {
  return (
    <>
      {branch.isHead ? <span className="visually-hidden">(current branch)</span> : null}
      {branch.ahead ? (
        <SyncCount direction="up" count={branch.ahead} title={`${branch.ahead} to push`} />
      ) : null}
      {branch.behind ? (
        <SyncCount direction="down" count={branch.behind} title={`${branch.behind} to pull`} />
      ) : null}
      {worktree ? <Icon name="multiple-windows" title={`Checked out in ${worktree}`} /> : null}
    </>
  );
}

/** Lists the branches of the active repository to switch to, and offers a new one. */
export function openBranchSwitcher(
  anchor: Element,
  { refs, head }: RefsSnapshot,
  recent: readonly string[],
  worktrees: readonly WorktreeInfo[],
): void {
  const choices = switchChoices(refs, recent);
  const elsewhere = new Map(
    worktrees.flatMap((tree) => (tree.branch && !tree.current ? [[tree.branch, tree.path]] : [])),
  );
  const listed = (branches: readonly RefInfo[], group: string, searched = false) =>
    branches.map((ref): PickerItem => ({
      value: ref.name,
      label: ref.short,
      title: refTitle(ref),
      icon: ref.isHead ? 'check' : ref.kind === 'remote' ? 'cloud' : 'git-branch',
      group,
      after: <After branch={ref} worktree={ref.kind === 'branch' ? elsewhere.get(ref.short) : undefined} />,
      end: ref.date ? relativeTime(ref.date) : undefined,
      searched,
    }));
  const items = [
    ...listed(choices.recent, 'Recent'),
    ...listed(choices.others, 'Branches'),
    ...listed(choices.remotes, 'Remote branches'),
    ...listed(choices.tracked, 'Remote branches', true),
  ];

  const newBranch = (text: string): PickerAction => {
    // The words of a search become a name as they do in the form.
    const typed = text.replace(/\s+/g, '-');
    const name = refs.some((ref) => ref.kind !== 'tag' && ref.short === typed) ? '' : typed;
    return {
      icon: 'add',
      label: name ? `New branch ${name}…` : 'New branch…',
      run: () => void runOperation({ kind: 'createBranch', name, at: 'HEAD', checkout: true }),
    };
  };
  openPicker(anchor, {
    title: 'Switch branch',
    placeholder: head.unborn ? 'Find a branch' : 'Find a branch, or type a new name',
    items,
    empty:
      items.length === 0
        ? `No branches yet: the first commit creates ${head.branch ?? 'one'}`
        : 'No branch matches',
    // Before the first commit there is nothing to start one from.
    action: head.unborn ? undefined : newBranch,
    onPick: ([name]) => {
      const branch = refs.find((ref) => ref.name === name);
      if (branch && !branch.isHead) void runOperation({ kind: 'checkout', target: branch.short });
    },
  });
}
