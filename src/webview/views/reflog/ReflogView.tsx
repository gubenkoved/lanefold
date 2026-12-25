import { useMemo, useRef, useState } from 'react';
import type { HeadInfo, ReflogEntry } from '../../../shared/models';
import { absoluteTime, relativeLong } from '../../../shared/time';
import { errorText } from '../../bridge/errorText';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { openMenu, type MenuEntry } from '../../components/Menu';
import { openPicker, type PickerItem } from '../../components/Picker';
import { toast } from '../../components/Toast';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { runOperation } from '../../state/operations';
import { useCommitDetails, useQuery, useRepoVersion } from '../../state/queries';
import { compareAsRewrite } from '../../state/rewriteCompare';
import { showInLog, useApp } from '../../state/store';
import type { TabModel } from '../../state/tabs';
import { useFocusWhenShown } from '../../state/viewFocus';
import { openCommitChanges } from '../log/logMenus';
import { ActionButton, copyWithToast, ErrorLine, LoadingLine, ShaChip } from '../log/parts';
import rows from '../recovery/Recovery.module.css';
import { RecoveryLayout } from '../recovery/RecoveryLayout';
import { RecoveryList, RecoveryToolbar } from '../recovery/RecoveryList';
import { EntryFiles, NotedName, RecoveryPane, type EntryButton } from '../recovery/RecoveryPane';
import { LostCommitsView, useLostCommits } from './LostCommits';
import styles from './ReflogView.module.css';
import {
  describeBranchReflog,
  describeReflog,
  reflogBranches,
  reflogMessage,
  reflogSource,
  type HeadBranch,
} from './reflogText';

const PAGE = 200;
const MAX = 5000;

/** An icon for what moved HEAD (or the branch). */
function actionIcon(action: string): string {
  if (action.startsWith('commit')) return 'git-commit';
  if (action.startsWith('checkout') || action.startsWith('switch')) return 'arrow-swap';
  if (action.startsWith('reset')) return 'history';
  if (action.startsWith('rebase')) return 'git-pull-request';
  if (action.startsWith('merge')) return 'git-merge';
  if (action.startsWith('pull') || action.startsWith('fetch')) return 'arrow-down';
  if (action === 'update by push') return 'arrow-up';
  if (action === 'branch') return 'git-branch';
  if (action.startsWith('cherry-pick') || action.startsWith('revert'))
    return 'git-pull-request-go-to-changes';
  if (action.startsWith('lanefold')) return 'sparkle';
  return 'circle-small-filled';
}

/**
 * What identifies an entry across reloads: its `HEAD@{n}` number shifts by one each time HEAD
 * moves, the commit, time and action do not.
 */
const entryKey = (entry: ReflogEntry) => `${entry.sha}:${entry.time}:${entry.action}:${entry.detail}`;

/**
 * The selected entry: where it was, if that is still it; else, after HEAD moved, the same entry
 * further down (two alike, the same move twice within a second, are told apart by where they
 * are); else what took its place.
 */
function findSelected(
  entries: readonly ReflogEntry[],
  selection: { key?: string; index: number },
): ReflogEntry | undefined {
  const there = entries.find((entry) => entry.index === selection.index);
  if (!selection.key || (there && entryKey(there) === selection.key)) return there ?? entries[0];
  const moved = entries.filter((entry) => entryKey(entry) === selection.key);
  return moved.find((entry) => entry.index > selection.index) ?? moved[0] ?? there ?? entries[0];
}

/**
 * `on`: the branch the entry is about (in HEAD's reflog, the one HEAD was on then). That branch
 * as it is now can be compared with what it was there; where HEAD was on none (or it is not
 * known), what is checked out now (`head`) is.
 */
function entryActions(
  repoId: string,
  entry: ReflogEntry,
  head: HeadInfo | undefined,
  on: HeadBranch,
  onOpen: () => void,
): MenuEntry[] {
  const was = typeof on === 'string' ? on : undefined;
  const now = was ?? head?.branch ?? 'HEAD';
  // Where it is now: known for what is checked out, which most entries are about.
  const at = was && was !== head?.branch ? undefined : head?.sha;
  const sha = shortSha(entry.sha);
  const open: MenuEntry = {
    id: 'open',
    label: 'Open changes',
    icon: 'diff-multiple',
    shortcut: 'Enter',
    hint: `git show ${sha}`,
    onSelect: onOpen,
  };
  const branch: MenuEntry = {
    id: 'branch',
    label: 'New branch here…',
    icon: 'git-branch-create',
    hint: `git switch -c <name> ${sha}`,
    onSelect: () => void runOperation({ kind: 'createBranch', name: '', at: entry.sha, checkout: true }),
  };
  const copy: MenuEntry = {
    id: 'copy',
    label: 'Copy commit hash',
    icon: 'copy',
    onSelect: () => void copyWithToast(entry.sha, 'hash'),
  };
  // After a rebase, an edit or an amend: what became of each commit it had here.
  const compare: MenuEntry = {
    id: 'compare-rewrite',
    label: `Compare ${was ?? 'HEAD'} with what it was here`,
    icon: 'git-compare',
    hint: `git range-diff <base>..${sha} <base>..${now}`,
    disabled: at === entry.sha,
    reason: `${was ?? 'HEAD'} is at this commit now`,
    onSelect: () => compareAsRewrite(entry.sha, now),
  };
  const checkout: MenuEntry = {
    id: 'checkout',
    label: 'Check out (detached)',
    icon: 'target',
    hint: `git switch --detach ${sha}`,
    onSelect: () => void runOperation({ kind: 'checkout', target: entry.sha, detach: true }),
  };
  const reset: MenuEntry = {
    id: 'reset',
    label: entry.lost ? `Reset ${head?.branch ?? 'HEAD'} to ${sha}…` : 'Reset the current branch here…',
    icon: 'history',
    hint: `git reset <mode> ${sha}`,
    onSelect: () => void runOperation({ kind: 'reset', to: entry.sha, mode: 'keep' }, { review: true }),
  };
  const separator: MenuEntry = { kind: 'separator' };
  if (entry.lost) {
    return [
      { kind: 'title', label: `Lost commit ${sha}` },
      open,
      branch,
      copy,
      compare,
      separator,
      checkout,
      separator,
      reset,
    ];
  }
  return [
    open,
    {
      id: 'reveal',
      label: 'Show in the graph',
      icon: 'go-to-file',
      onSelect: () => showInLog(repoId, entry.sha),
    },
    branch,
    checkout,
    reset,
    separator,
    compare,
    separator,
    copy,
  ];
}

/** What the pane offers for an entry. A lost one is in no graph. */
function entryButtons(repoId: string, entry: ReflogEntry): EntryButton[] {
  return [
    ...(entry.lost
      ? []
      : [
          {
            id: 'reveal',
            icon: 'go-to-file',
            label: 'Show in the graph',
            title: 'Show this commit in the graph',
            primary: true,
            onClick: () => showInLog(repoId, entry.sha),
          },
        ]),
    {
      id: 'branch',
      icon: 'git-branch-create',
      label: 'New branch…',
      title: `Start a branch at ${shortSha(entry.sha)}`,
      primary: entry.lost,
      onClick: () => void runOperation({ kind: 'createBranch', name: '', at: entry.sha, checkout: true }),
    },
    {
      id: 'checkout',
      icon: 'target',
      label: 'Check out',
      title: `Check out ${shortSha(entry.sha)} (detached HEAD)`,
      onClick: () => void runOperation({ kind: 'checkout', target: entry.sha, detach: true }),
    },
    {
      id: 'reset',
      icon: 'history',
      label: 'Reset…',
      title: `Move the current branch to ${shortSha(entry.sha)} (reviewed first)`,
      onClick: () => void runOperation({ kind: 'reset', to: entry.sha, mode: 'keep' }, { review: true }),
    },
  ];
}

function EntryDetails({ repoId, entry, name }: { repoId: string; entry: ReflogEntry; name: string }) {
  const host = useHost();
  const details = useCommitDetails(host.rpc, repoId, entry.sha);
  const data = details.data?.sha === entry.sha ? details.data : undefined;
  return (
    <RecoveryPane
      title={entry.subject}
      facts={
        <>
          <NotedName name={name} note={reflogMessage(entry)} />
          <span title={absoluteTime(entry.time)}>{relativeLong(entry.time)}</span>
          <ShaChip sha={entry.sha} />
          {data ? <span title={`Authored ${absoluteTime(data.authorTime)}`}>{data.author}</span> : null}
        </>
      }
      warning={entry.lost ? 'No branch or tag holds this commit. A new branch keeps it.' : undefined}
      buttons={entryButtons(repoId, entry)}
      message={data?.body}
    >
      <EntryFiles
        repoId={repoId}
        files={data?.files}
        error={details.error}
        loading="Loading the commit…"
        base={data?.diffBase}
        target={entry.sha}
        openAs={`${shortSha(entry.sha)} ${entry.subject}`}
        emptyText="This commit changes no files."
        from={{ sha: entry.sha }}
      />
    </RecoveryPane>
  );
}

export interface ReflogViewProps {
  readonly tab: TabModel;
  readonly repoId: string;
  readonly active: boolean;
}

/**
 * Everywhere HEAD has been, newest first: the way back to work a reset or rebase left behind. A
 * branch's own reflog shows the same for that branch, and what no reflog remembers is searched
 * for on demand (see LostCommitsView).
 */
export function ReflogView({ tab, repoId, active }: ReflogViewProps) {
  const host = useHost();
  const version = useRepoVersion(host.rpc, repoId);
  const [limit, setLimit] = useState(PAGE);
  // HEAD's reflog, or the reflog of the branch the tab was opened on (or switched to).
  const ref = tab.reflog;
  const source = useMemo(() => reflogSource(ref), [ref]);
  const read = useQuery(
    active ? `${repoId}:${ref ?? 'HEAD'}:${version}:${limit}` : undefined,
    async (signal) => ({
      ref,
      entries: await host.rpc.call('reflog.list', { repoId, limit, ref }, { signal }),
    }),
  );
  // Another reflog's entries are not shown under this one's name while its own are read.
  const list = {
    error: read.error,
    data: read.data && read.data.ref === ref ? read.data.entries : undefined,
  };
  const lost = useLostCommits(repoId);
  const [finding, setFinding] = useState(false);
  // The selected entry, and where it was (for when it is gone from the list).
  const [selection, setSelection] = useState<{ key?: string; index: number }>({ index: 0 });
  const [lostOnly, setLostOnly] = useState(false);
  // Another reflog (chosen here, or asked for from a branch's menu) starts at its top.
  const [shown, setShown] = useState(ref);
  if (shown !== ref) {
    setShown(ref);
    setLimit(PAGE);
    setSelection({ index: 0 });
    setLostOnly(false);
  }
  const listRef = useRef<HTMLDivElement>(null);

  // The entries in words, which take where HEAD is now into account.
  const head = useApp((state) => state.heads[repoId]);
  const branch: HeadBranch = head ? (head.detached ? null : head.branch) : undefined;
  const sourceBranch = source.branch;
  const titles = useMemo(() => {
    const data = list.data ?? [];
    const words = sourceBranch ? describeBranchReflog(data, sourceBranch) : describeReflog(data, branch);
    return new Map(data.map((entry, index) => [entry.index, words[index]!]));
  }, [list.data, branch, sourceBranch]);
  // The branch each entry is about, which a comparison with the entry is about too: in a branch's
  // own reflog that branch, in HEAD's the one HEAD was on then.
  const branches = useMemo(() => {
    const data = list.data ?? [];
    const on = sourceBranch ? data.map((): HeadBranch => sourceBranch.name) : reflogBranches(data, branch);
    return new Map(data.map((entry, index) => [entry.index, on[index]]));
  }, [list.data, branch, sourceBranch]);

  const all = list.data ?? [];
  const entries = lostOnly ? all.filter((entry) => entry.lost) : all;
  const selected = findSelected(entries, selection);
  const lostCount = all.filter((entry) => entry.lost).length;

  // Opened from a menu: the list takes focus, so the arrow keys work right away. A reflog was
  // asked for: the search for lost commits steps aside first (what it found is kept).
  useFocusWhenShown('reflog', active && !!list.data, () => {
    if (finding) {
      setFinding(false);
      return false;
    }
    listRef.current?.focus({ preventScroll: true });
    return true;
  });

  const open = (entry: ReflogEntry) => void openCommitChanges({ rpc: host.rpc, repoId }, entry.sha);
  const actionsOf = (entry: ReflogEntry) =>
    entryActions(repoId, entry, head, branches.get(entry.index), () => open(entry));

  const nameOf = (entry: ReflogEntry) => `${source.name}@{${entry.index}}`;

  /** Shows another reflog in this tab: HEAD's (no name), or a branch's. */
  const show = (next: string | undefined) => useApp.getState().updateTab(tab.id, { reflog: next });
  /** Offers HEAD and the branches that have a reflog (read as the list opens). */
  const pick = async (anchor: HTMLElement) => {
    let refs: readonly string[];
    try {
      refs = await host.rpc.call('reflog.refs', { repoId });
    } catch (error) {
      toast('Could not list the reflogs', { kind: 'error', detail: errorText(error) });
      return;
    }
    const items: PickerItem[] = [
      { value: 'HEAD', label: 'HEAD', description: 'whatever was checked out', icon: 'target' },
      ...refs.map((name): PickerItem => {
        const { name: label, branch: listed } = reflogSource(name);
        return {
          value: name,
          label,
          description: label === head?.branch && !listed?.remote ? 'checked out' : undefined,
          icon: listed?.remote ? 'cloud' : 'git-branch',
          group: listed?.remote ? 'Remote branches' : 'Branches',
        };
      }),
    ];
    openPicker(anchor, {
      title: 'Reflog of',
      placeholder: 'HEAD, or a branch that has a reflog',
      items,
      onPick: ([value]) => value && show(value === 'HEAD' ? undefined : value),
    });
  };

  if (finding) {
    return (
      <div className={rows.root}>
        <LostCommitsView repoId={repoId} lost={lost} onBack={() => setFinding(false)} />
      </div>
    );
  }
  if (list.error) return <ErrorLine error={list.error} />;
  if (!list.data) return <LoadingLine text="Reading the reflog…" />;

  const toolbar = (
    <RecoveryToolbar
      icon="history"
      title="Reflog"
      picker={
        <button
          type="button"
          className={styles.source}
          title="Show the reflog of HEAD, or of a branch"
          aria-label={`Reflog of ${source.name}`}
          aria-haspopup="dialog"
          onClick={(event) => void pick(event.currentTarget)}
        >
          <Icon name={sourceBranch ? (sourceBranch.remote ? 'cloud' : 'git-branch') : 'target'} />
          <span className={styles.sourceName}>{source.name}</span>
          <Icon name="chevron-down" />
        </button>
      }
      note={
        sourceBranch
          ? sourceBranch.remote
            ? 'where it was after each fetch and push, newest first'
            : 'where the branch has pointed, newest first'
          : 'where HEAD has been, newest first'
      }
      actions={
        <>
          {lostCount > 0 || lostOnly ? (
            <label className={styles.option} title="Only commits no branch or tag holds any more">
              <input
                type="checkbox"
                checked={lostOnly}
                onChange={(event) => setLostOnly(event.target.checked)}
              />
              Lost commits only ({lostCount})
            </label>
          ) : null}
          <ActionButton
            icon="search"
            label="Find lost commits…"
            title="Commits no reflog remembers: dropped stashes, branches deleted long ago"
            onClick={() => setFinding(true)}
          />
        </>
      }
    />
  );

  if (all.length === 0) {
    return (
      <div className={rows.root}>
        {toolbar}
        {sourceBranch ? (
          <EmptyState
            icon="history"
            title={`${source.name} has no reflog`}
            description="Git keeps a reflog for a branch from when it is created or first fetched here, and forgets entries after a few months."
            actions={
              <ActionButton
                icon="target"
                label="Show HEAD’s reflog"
                primary
                onClick={() => show(undefined)}
              />
            }
          />
        ) : (
          <EmptyState
            icon="history"
            title="The reflog is empty"
            description="Git records here every commit HEAD points to: after commits, checkouts, resets and rebases you can always find your way back."
          />
        )}
      </div>
    );
  }

  return (
    <div className={rows.root}>
      {toolbar}
      <RecoveryLayout
        sizes="reflog"
        label="Reflog entry"
        resizeLabel="Resize reflog details"
        listRef={listRef}
        selection={
          selected && {
            id: entryKey(selected),
            title: selected.subject || '(no message)',
            name: shortSha(selected.sha),
            buttons: entryButtons(repoId, selected),
            menu: actionsOf(selected),
            details: (
              <EntryDetails
                key={entryKey(selected)}
                repoId={repoId}
                entry={selected}
                name={nameOf(selected)}
              />
            ),
          }
        }
      >
        <RecoveryList
          label="Reflog"
          listRef={listRef}
          items={entries}
          rowOf={(entry) => ({
            id: `reflog-${entry.index}`,
            icon: actionIcon(entry.action),
            title: titles.get(entry.index) ?? reflogMessage(entry),
            meta: (
              <>
                <code>{nameOf(entry)}</code>
                <code>{shortSha(entry.sha)}</code>
                {entry.lost ? <span className={rows.lostBadge}>lost</span> : null}
              </>
            ),
            time: entry.time,
            tooltip: `${nameOf(entry)}: ${reflogMessage(entry)}`,
            lost: entry.lost,
          })}
          selected={selected}
          onSelect={(entry) => setSelection({ key: entryKey(entry), index: entry.index })}
          onOpen={open}
          onMenu={(entry, at) => openMenu(at, actionsOf(entry))}
        />
        {entries.length === 0 ? <p className={styles.none}>No lost commits among these entries.</p> : null}
        {all.length >= limit && limit < MAX ? (
          <button type="button" className={styles.more} onClick={() => setLimit(Math.min(MAX, limit + 500))}>
            Show older entries
          </button>
        ) : null}
      </RecoveryLayout>
    </div>
  );
}
