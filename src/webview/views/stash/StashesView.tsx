import { useRef, useState } from 'react';
import type { StashDetails, StashEntry } from '../../../shared/models';
import { absoluteTime, relativeLong } from '../../../shared/time';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { LoadingState } from '../../components/LoadingState';
import { openMenu } from '../../components/Menu';
import { useHost } from '../../hostContext';
import { filesFirst } from '../../state/filesFirst';
import { compareSavedFiles, runOperation, useOperations } from '../../state/operations';
import { useQuery, useRepoVersion } from '../../state/queries';
import { selectStash, useStashSelection } from '../../state/stashes';
import { showInLog, useApp } from '../../state/store';
import { useFocusWhenShown } from '../../state/viewFocus';
import { ActionButton, ErrorLine } from '../log/parts';
import rows from '../recovery/Recovery.module.css';
import { RecoveryLayout } from '../recovery/RecoveryLayout';
import { RecoveryList, RecoveryToolbar, type RecoveryRow } from '../recovery/RecoveryList';
import { EntryFiles, RecoveryPane, type EntryButton } from '../recovery/RecoveryPane';
import { applyStash, branchFromStash, dropStash, openStashChanges, stashMenu } from './stashMenus';
import { restoresIndex, stashRef, stashTitle } from './stashText';

/** For git's own messages, the subject of the commit it was made on ("Fix the thing"). */
function baseSubject(entry: StashEntry): string | undefined {
  return entry.generated ? entry.message.replace(/^[0-9a-f]+ /, '') : undefined;
}

function stashRow(entry: StashEntry): RecoveryRow {
  const subject = baseSubject(entry);
  return {
    id: `stash-${entry.sha}`,
    icon: 'git-stash',
    title: stashTitle(entry),
    meta: (
      <>
        <code>{stashRef(entry)}</code>
        {subject === undefined ? null : (
          <span>
            {entry.base.slice(0, 8)} {subject}
          </span>
        )}
        {entry.branch && !entry.generated ? (
          <span className={rows.branch}>
            <Icon name="git-branch" />
            <span>{entry.branch}</span>
          </span>
        ) : null}
        {entry.untracked ? <span className={rows.badge}>+ untracked</span> : null}
      </>
    ),
    time: entry.time,
    tooltip: `${stashRef(entry)}: ${entry.subject}`,
  };
}

/** What the pane offers for a stash. After a checkout that set it aside, comparing comes first. */
function useStashButtons(repoId: string): (entry: StashEntry, index: boolean) => EntryButton[] {
  const review = useOperations((state) => state.undo.checkoutReview);
  const disabled = useOperations((state) => !!state.running);
  return (entry, index) => {
    const compare = review?.stash === entry.sha ? review : undefined;
    return [
      ...(compare
        ? [
            {
              id: 'compare-saved',
              icon: 'diff',
              label: 'Compare saved files',
              title: 'Compare the original local copies with the checkout',
              primary: true,
              disabled,
              onClick: () => void compareSavedFiles(repoId, compare.entryId),
            },
          ]
        : []),
      {
        id: 'apply',
        icon: 'git-stash-apply',
        label: 'Apply',
        title: 'Bring these changes back; the stash stays on the list',
        primary: !compare,
        disabled,
        onClick: () => applyStash(entry, { index }),
      },
      {
        id: 'pop',
        icon: 'git-stash-pop',
        label: 'Pop',
        title: 'Bring these changes back and remove the stash from the list',
        disabled,
        onClick: () => applyStash(entry, { pop: true, index }),
      },
      {
        id: 'branch',
        icon: 'git-branch-create',
        label: 'New branch…',
        title: 'Start a branch at the commit it was made on, with these changes there',
        disabled,
        onClick: () => branchFromStash(entry),
      },
      {
        id: 'drop',
        icon: 'trash',
        label: 'Drop…',
        title: 'Remove the stash from the list (Undo puts it back)',
        disabled,
        onClick: () => dropStash(entry),
      },
    ];
  };
}

function StashDetailsPane({
  repoId,
  entry,
  restoreIndex,
  onRestoreIndex,
}: {
  repoId: string;
  entry: StashEntry;
  restoreIndex: boolean | undefined;
  onRestoreIndex: (value: boolean) => void;
}) {
  const host = useHost();
  const head = useApp((state) => state.heads[repoId]);
  const buttonsOf = useStashButtons(repoId);
  const details = useQuery<StashDetails>(`${repoId}:${entry.sha}`, (signal, show) =>
    filesFirst(
      (lines) => host.rpc.call('stash.details', { repoId, sha: entry.sha, lines }, { signal }),
      show,
    ),
  );
  const data = details.data?.sha === entry.sha ? details.data : undefined;
  const staged = new Set(data?.staged.map((file) => file.path));
  const index = staged.size > 0 && restoresIndex(entry, head?.sha, restoreIndex);
  const name = stashRef(entry);
  const subject = baseSubject(entry);
  return (
    <RecoveryPane
      title={stashTitle(entry)}
      facts={
        <>
          <code>{name}</code>
          <span>
            <span title={absoluteTime(entry.time)}>stashed {relativeLong(entry.time)}</span>
            {entry.branch ? ` on ${entry.branch}` : ''} at{' '}
            <button
              type="button"
              className={rows.link}
              title="Show this commit in the graph"
              onClick={() => showInLog(repoId, entry.base)}
            >
              {entry.base.slice(0, 8)}
            </button>
            {subject ? ` “${subject}”` : ''}
          </span>
        </>
      }
      buttons={buttonsOf(entry, index)}
      option={
        staged.size > 0 ? (
          <label
            className={rows.option}
            title="Also restore which changes were staged (git stash apply --index)"
          >
            <input
              type="checkbox"
              checked={index}
              onChange={(event) => onRestoreIndex(event.target.checked)}
            />
            Restore staged state
          </label>
        ) : null
      }
    >
      <EntryFiles
        repoId={repoId}
        files={data?.files}
        error={details.error}
        loading="Loading the stash…"
        base={data?.base}
        target={entry.sha}
        of={name}
        openAs={`${name} ${stashTitle(entry)}`}
        emptyText="No changes to tracked files."
        badge={(file) =>
          staged.has(file.path) ? (
            <span className={rows.staged} title="This change was staged">
              staged
            </span>
          ) : null
        }
      />
      {data?.untrackedCommit && data.untracked.length > 0 ? (
        <EntryFiles
          repoId={repoId}
          title="Untracked files"
          files={data.untracked}
          base={undefined}
          target={data.untrackedCommit}
          of={name}
          untracked
        />
      ) : null}
    </RecoveryPane>
  );
}

export interface StashesViewProps {
  readonly repoId: string;
  readonly active: boolean;
}

/** The stash list, with what each stash holds and the actions to bring it back. */
export function StashesView({ repoId, active }: StashesViewProps) {
  const host = useHost();
  const version = useRepoVersion(host.rpc, repoId, ['stash', 'refs', 'head']);
  const list = useQuery(active ? `${repoId}:${version}` : undefined, () =>
    host.rpc.call('stash.list', { repoId }),
  );
  const workingTree = useQuery(active ? `${repoId}:wt:${version}` : undefined, () =>
    host.rpc.call('repo.workingTree', { repoId }),
  );
  // The selected stash, and where it was: when it leaves the list, its neighbour takes its place.
  // (Kept outside the view: the branches pane and the graph open it on a stash.)
  const selection = useStashSelection((state) => state.byRepo[repoId]);
  const [restoreIndex, setRestoreIndex] = useState<Record<string, boolean>>({});
  const head = useApp((state) => state.heads[repoId]?.sha);
  /** Every way of applying a stash (button, menu) restores the index alike. */
  const withIndex = (entry: StashEntry) => restoresIndex(entry, head, restoreIndex[entry.sha]);
  const buttonsOf = useStashButtons(repoId);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Opened from a menu or a button: the list takes focus, so the arrow keys work right away
  // (with no stashes, the button that makes one, when there is something to stash).
  useFocusWhenShown('stashes', active && !!list.data, () => {
    (listRef.current ?? rootRef.current?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    // Opened on a stash further down the list: it is in sight.
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    return true;
  });

  const entries = list.data ?? [];
  const selected =
    entries.find((entry) => entry.sha === selection?.sha) ??
    entries[Math.min(selection?.index ?? 0, entries.length - 1)];
  const select = (entry: StashEntry) => selectStash(repoId, entry);
  const tree = workingTree.data;
  const dirty = !!tree && tree.staged + tree.unstaged + tree.untracked > 0;
  const stashChanges = () =>
    void runOperation({ kind: 'stashPush', includeUntracked: !!tree && tree.untracked > 0 });

  // Enter and a double-click open what a stash holds, as they do for commits elsewhere; applying
  // changes the working tree, so it stays an explicit choice (the button, or the menu).
  const open = (entry: StashEntry) =>
    void openStashChanges(host.rpc, repoId, entry.sha, `${stashRef(entry)} ${stashTitle(entry)}`);
  const menu = (entry: StashEntry) =>
    stashMenu(entry, { index: withIndex(entry), where: 'stashes', open: () => open(entry) });

  if (list.error) return <ErrorLine error={list.error} />;
  if (!list.data) return <LoadingState text="Reading the stash list…" />;

  const toolbar = (
    <RecoveryToolbar
      icon="git-stash"
      title="Stashes"
      count={entries.length || undefined}
      actions={
        // Without stashes, the empty view offers it.
        entries.length > 0 ? (
          <ActionButton
            icon="git-stash"
            label="Stash changes…"
            primary
            disabled={!dirty}
            title={dirty ? 'Set your uncommitted changes aside' : 'There are no uncommitted changes to stash'}
            onClick={stashChanges}
          />
        ) : null
      }
    />
  );

  if (entries.length === 0) {
    return (
      <div ref={rootRef} className={rows.root}>
        {toolbar}
        <EmptyState
          icon="git-stash"
          title="No stashes"
          description="Stashing sets uncommitted changes aside — to switch branches, pull, or try something else — so you can bring them back later."
          actions={
            dirty ? (
              <ActionButton icon="git-stash" label="Stash changes…" primary onClick={stashChanges} />
            ) : null
          }
        />
      </div>
    );
  }

  return (
    <div ref={rootRef} className={rows.root}>
      {toolbar}
      <RecoveryLayout
        sizes="stashes"
        label="Stash details"
        resizeLabel="Resize stash details"
        listRef={listRef}
        selection={
          selected && {
            id: selected.sha,
            title: stashTitle(selected),
            name: stashRef(selected),
            buttons: buttonsOf(selected, withIndex(selected)),
            menu: menu(selected),
            details: (
              <StashDetailsPane
                key={selected.sha}
                repoId={repoId}
                entry={selected}
                restoreIndex={restoreIndex[selected.sha]}
                onRestoreIndex={(value) => setRestoreIndex((state) => ({ ...state, [selected.sha]: value }))}
              />
            ),
          }
        }
      >
        <RecoveryList
          label="Stashes"
          listRef={listRef}
          items={entries}
          rowOf={stashRow}
          selected={selected}
          onSelect={select}
          onOpen={open}
          onMenu={(entry, at) => openMenu(at, menu(entry))}
          onDelete={dropStash}
        />
      </RecoveryLayout>
    </div>
  );
}
