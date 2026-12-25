import type { HeadInfo, RefsSnapshot } from '../../shared/models';
import { errorText } from '../bridge/errorText';
import { goneText } from '../graph/format';
import { useHost } from '../hostContext';
import { useFetching, useFetchProgress } from '../state/fetching';
import { fetchDescription, fetchTitle } from '../state/fetchText';
import { redo, runOperation, undo, useOperations } from '../state/operations';
import { useQuery, useRepoVersion } from '../state/queries';
import { addRemote, useRemotes } from '../state/remotes';
import { useEditorShowing } from '../state/rewrite';
import { refreshView, showStashes, useApp } from '../state/store';
import { upstreamLabel } from '../views/log/upstreams';
import { remotesMenuEntries } from '../views/log/remoteMenu';
import { showSubmodulesList } from '../views/log/submodules';
import { openBranchSwitcher } from './branchSwitcher';
import { Count } from './Count';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import { openMenu, type MenuEntry } from './Menu';
import { NAMES } from './names';
import { fetchMenu, pullMenu, pushMenu } from './syncMenus';
import { TabStrip } from './TabStrip';
import { toast } from './Toast';
import styles from './TopBar.module.css';

/** The refs of a repository, for what the bar says and offers of its branches. */
interface RepoRefs {
  readonly repoId: string;
  readonly snapshot: RefsSnapshot;
}

/** Those of the active repository; right after another one is chosen, still the previous one's. */
function useActiveRefs(): RepoRefs | undefined {
  const host = useHost();
  const repoId = useApp((state) => state.activeRepoId);
  // The settings say what the branch tracks.
  const version = useRepoVersion(host.rpc, repoId ?? '', ['refs', 'head', 'config']);
  return useQuery(repoId ? `${repoId}:${version}` : undefined, async () => ({
    repoId: repoId!,
    snapshot: await host.rpc.call('repo.refs', { repoId: repoId! }),
  })).data;
}

/** The branch a repository is on, or the commit. */
const headLabel = (head: HeadInfo | undefined) =>
  head?.detached ? (head.sha?.slice(0, 7) ?? 'detached') : head?.branch;

/**
 * Where the view is: the repository, which opens the menu of repositories and remotes, and its
 * branch, which opens the list of branches to switch to.
 */
function RepoChip({ refs }: { refs: RepoRefs | undefined }) {
  const host = useHost();
  const repos = useApp((state) => state.repos);
  const activeRepoId = useApp((state) => state.activeRepoId);
  const head = useApp((state) => (state.activeRepoId ? state.heads[state.activeRepoId] : undefined));
  const remotes = useRemotes(activeRepoId);
  const repo = repos.find((r) => r.id === activeRepoId);
  if (!repo) return null;

  const branch = headLabel(head);
  // Reading the refs takes seconds with thousands of branches: those at hand will do.
  const readRefs = async () =>
    refs?.repoId === repo.id ? refs.snapshot : host.rpc.call('repo.refs', { repoId: repo.id });

  const showMenu = async (anchor: Element) => {
    const [known, submodules, snapshot, heads] = await Promise.all([
      // Opened as the view loads, before the remotes are known: they are asked for first.
      remotes ?? host.rpc.call('repo.remotes', { repoId: repo.id }).catch(() => []),
      // The submodules, with their actions: also where the branches pane does not fit.
      host.rpc.call('submodule.list', { repoId: repo.id }).catch(() => []),
      // For the branches whose upstream on a remote is gone.
      readRefs().catch(() => undefined),
      // The branch each repository is on.
      Promise.all(
        repos.map((r) =>
          host.rpc.call('repo.state', { repoId: r.id }).then(
            (state) => headLabel(state.head),
            () => undefined,
          ),
        ),
      ),
    ]);
    const entries: MenuEntry[] = [
      { kind: 'header', label: 'Repositories' },
      ...repos.map((r, index): MenuEntry => ({
        id: r.id,
        label: r.name,
        hint: r.root,
        checked: r.id === activeRepoId,
        value: heads[index],
        onSelect: () => useApp.getState().selectRepo(r.id),
      })),
    ];
    entries.push(
      { kind: 'separator' },
      {
        id: 'apply-patch',
        label: 'Apply a patch file…',
        icon: 'diff',
        hint: 'git apply / git am',
        onSelect: () =>
          void host.rpc
            .call('host.pickFile', { repoId: repo.id, title: 'Apply a patch file' })
            .then((file) => file && void runOperation({ kind: 'applyPatch', file })),
      },
      submodules.length > 0
        ? {
            id: 'submodules',
            label: `Submodules (${submodules.length})…`,
            icon: 'file-submodule',
            onSelect: () => showSubmodulesList(repo.id, submodules, anchor),
          }
        : {
            id: 'add-submodule',
            label: 'Add a submodule…',
            icon: 'file-submodule',
            hint: 'git submodule add',
            onSelect: () => void runOperation({ kind: 'addSubmodule', url: '', path: '' }),
          },
      // Here too, for narrow views (where the branches pane steps aside).
      { kind: 'separator' },
      { kind: 'header', label: 'Remotes' },
      ...remotesMenuEntries(repo.id, known, snapshot?.refs ?? []),
    );
    if (host.kind !== 'harness') {
      entries.push(
        { kind: 'separator' },
        {
          id: 'settings',
          label: 'Lanefold Settings',
          icon: 'settings-gear',
          onSelect: () => void host.rpc.call('host.command', { command: 'openSettings' }),
        },
      );
    }
    openMenu(anchor, entries);
  };

  const showBranches = async (anchor: Element) => {
    try {
      const [snapshot, recent, worktrees] = await Promise.all([
        readRefs(),
        host.rpc.call('branches.recent', { repoId: repo.id }).catch(() => []),
        host.rpc.call('worktree.list', { repoId: repo.id }).catch(() => []),
      ]);
      if (useApp.getState().activeRepoId === repo.id) openBranchSwitcher(anchor, snapshot, recent, worktrees);
    } catch (error) {
      toast('Could not list the branches', { kind: 'error', detail: errorText(error) });
    }
  };

  const where = head?.detached
    ? `Detached at ${branch}`
    : `On ${branch}${head?.unborn ? ', with no commits yet' : ''}`;
  return (
    <div className={styles.chip} role="group" aria-label="Repository and branch">
      <button
        type="button"
        className={styles.half}
        onClick={(event) => void showMenu(event.currentTarget)}
        title={repo.root}
        aria-label={`${repo.name}: repositories and remotes`}
        aria-haspopup="menu"
      >
        <Icon name="repo" />
        <span className={styles.repoName}>{repo.name}</span>
        <Icon name="chevron-down" className={styles.chevron} />
      </button>
      {branch ? (
        <button
          type="button"
          className={styles.half}
          onClick={(event) => void showBranches(event.currentTarget)}
          title={`${where}: switch branch`}
          aria-label={`${where}: switch branch`}
          aria-haspopup="dialog"
        >
          <Icon name={head?.detached ? 'git-commit' : 'git-branch'} />
          <span className={styles.branchName}>{branch}</span>
          <Icon name="chevron-down" className={styles.chevron} />
        </button>
      ) : null}
    </div>
  );
}

function UndoButtons() {
  const info = useOperations((state) => state.undo);
  // The history editor has an Undo of its own (for the arrangement): while it shows, git's
  // waits, so that no operation is undone underneath an edit by mistake.
  const editing = useEditorShowing();
  const paused = editing ? ' (paused while you edit history)' : '';
  return (
    <>
      <IconButton
        icon={NAMES.undo.icon}
        label={info.undo ? `Undo: ${info.undo}${paused}` : 'Nothing to undo'}
        off={!info.undo || editing}
        onClick={() => void undo()}
      />
      <IconButton
        icon={NAMES.redo.icon}
        mirrored
        label={info.redo ? `Redo: ${info.redo}${paused}` : 'Nothing to redo'}
        off={!info.redo || editing}
        onClick={() => void redo()}
      />
    </>
  );
}

/** The primary action keeps its normal confirmation policy. The menu always reviews. */
function SyncButton({
  kind,
  label,
  title,
  icon,
  count,
  running,
  disabled,
  menu,
  needsSource,
  doing,
}: {
  kind: 'fetch' | 'pull' | 'push';
  label: string;
  title: string;
  icon: string;
  count?: number;
  running?: string;
  disabled?: boolean;
  menu: (anchor: HTMLButtonElement) => void;
  needsSource?: boolean;
  /** What it is at, when another control or operation started it: it then shows as running. */
  doing?: string;
}) {
  const spins = running === kind || doing !== undefined;
  const showMenu = (anchor: HTMLButtonElement) => {
    if (anchor.disabled) return;
    anchor.focus({ preventScroll: true });
    menu(anchor);
  };
  return (
    <button
      type="button"
      className={styles.syncButton}
      title={
        doing !== undefined
          ? doing
          : disabled
            ? title
            : title +
              (needsSource
                ? ' · Choose a remote branch'
                : ' · Right-click for options · Shift+click to review')
      }
      aria-label={label}
      aria-haspopup="menu"
      aria-keyshortcuts="Shift+F10"
      aria-busy={spins || undefined}
      disabled={disabled || !!running || doing !== undefined}
      onClick={(event) => {
        if (needsSource) showMenu(event.currentTarget);
        else void runOperation({ kind }, { review: event.shiftKey });
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        showMenu(event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault();
          showMenu(event.currentTarget);
        }
      }}
    >
      <Icon name={spins ? 'loading' : icon} spin={spins} />
      {count ? <Count>{count}</Count> : null}
    </button>
  );
}

/**
 * Fetch, pull (with the incoming count) and push (with the outgoing count) for the current branch;
 * without a remote to sync with, the way to add one.
 */
function SyncButtons({ snapshot }: { snapshot: RefsSnapshot | undefined }) {
  const repoId = useApp((state) => state.activeRepoId);
  const remotes = useRemotes(repoId);
  const running = useOperations((state) => state.running);
  const fetching = useFetching(repoId);
  const progress = useFetchProgress(repoId);
  if (!repoId || !snapshot || !remotes) return null;
  if (remotes.length === 0)
    return (
      <button
        type="button"
        className={styles.addRemote}
        title="Add a remote: a repository to fetch from and push to"
        aria-label="Add remote…"
        disabled={!!running}
        onClick={() => addRemote(remotes)}
      >
        <Icon name="cloud" />
        <span className={styles.addRemoteLabel}>Add remote…</span>
      </button>
    );
  const name = snapshot.head.branch;
  const branch = name ? snapshot.refs.find((ref) => ref.kind === 'branch' && ref.short === name) : undefined;
  const ahead = branch?.ahead ?? 0;
  const behind = branch?.behind ?? 0;
  const upstream = branch && upstreamLabel(branch);
  return (
    <div className={styles.sync} role="group" aria-label="Sync">
      <SyncButton
        kind="fetch"
        label="Fetch"
        icon="repo-fetch"
        running={running}
        doing={fetching && (progress ? fetchDescription(progress) : fetchTitle(fetching.remote))}
        title="Fetch: download what is new on the remotes (your branches do not change)"
        menu={(anchor) => void fetchMenu(anchor, repoId, remotes)}
      />
      <SyncButton
        kind="pull"
        label="Pull"
        icon="arrow-down"
        count={behind}
        running={running}
        title={
          !branch
            ? 'Pull: check out a branch first'
            : branch.gone
              ? `Pull: ${upstream} ${goneText(branch)}`
              : !upstream
                ? 'Pull: this branch has no upstream yet'
                : behind > 0
                  ? `Pull ${behind} commit${behind === 1 ? '' : 's'} from ${upstream} (as of the last fetch)`
                  : `Pull from ${upstream}`
        }
        disabled={!branch}
        needsSource={!upstream || branch?.gone}
        menu={(anchor) => {
          if (branch) void pullMenu(anchor, repoId, branch, snapshot.refs);
        }}
      />
      <SyncButton
        kind="push"
        label={upstream || !branch ? 'Push' : 'Publish branch'}
        icon={upstream || !branch ? 'arrow-up' : 'cloud-upload'}
        count={ahead}
        running={running}
        title={
          !name
            ? 'Push: check out a branch first'
            : branch?.gone
              ? `Push: ${upstream} ${goneText(branch)}`
              : !upstream
                ? `Publish ${name} to the remote`
                : ahead > 0
                  ? `Push ${ahead} commit${ahead === 1 ? '' : 's'} to ${upstream}`
                  : `Push to ${upstream}`
        }
        disabled={!branch}
        menu={(anchor) => {
          if (branch) pushMenu(anchor, branch, remotes);
        }}
      />
    </div>
  );
}

/** The number of stashes, when there are any; opens the stash list. */
function StashButton() {
  const host = useHost();
  const repoId = useApp((state) => state.activeRepoId);
  const version = useRepoVersion(host.rpc, repoId ?? '', ['stash']);
  const list = useQuery(repoId ? `${repoId}:stashes:${version}` : undefined, () =>
    host.rpc.call('stash.list', { repoId: repoId! }),
  );
  const count = list.data?.length ?? 0;
  if (count === 0) return null;
  const label = `${count} ${count === 1 ? 'stash' : 'stashes'}: show the list`;
  return (
    <div className={`${styles.sync} ${styles.stashes}`}>
      <button
        type="button"
        className={styles.syncButton}
        title={label}
        aria-label={label}
        onClick={showStashes}
      >
        <Icon name="git-stash" />
        <Count>{count}</Count>
      </button>
    </div>
  );
}

export function TopBar() {
  const host = useHost();
  const refs = useActiveRefs();
  return (
    <header className={styles.bar}>
      <RepoChip refs={refs} />
      <div className={styles.divider} />
      <TabStrip className={styles.tabs} />
      <div className={styles.actions}>
        <StashButton />
        <SyncButtons snapshot={refs?.snapshot} />
        <UndoButtons />
        <IconButton icon="refresh" label="Refresh" onClick={refreshView} />
        {host.kind === 'panel' ? (
          <IconButton
            icon="link-external"
            label="Open in Editor Tab"
            onClick={() => void host.rpc.call('host.command', { command: 'openInEditor' })}
          />
        ) : null}
      </div>
    </header>
  );
}
