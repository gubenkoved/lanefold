import { useCallback, useRef, useState, type KeyboardEvent } from 'react';
import type { ChangedFile, StashDetails, StashEntry } from '../../../shared/models';
import { absoluteTime, relativeLong, relativeTime } from '../../../shared/time';
import { errorText } from '../../bridge/errorText';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { pointOf, type MenuPoint } from '../../components/Menu';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { toast } from '../../components/Toast';
import { useHost } from '../../hostContext';
import { compareSavedFiles, runOperation, useOperations } from '../../state/operations';
import { filesFirst } from '../../state/filesFirst';
import { useQuery, useRepoVersion } from '../../state/queries';
import { selectStash, useStashSelection } from '../../state/stashes';
import { showInLog, useApp } from '../../state/store';
import { useFocusWhenShown } from '../../state/viewFocus';
import { openAllDiffs } from '../log/diffActions';
import { FileList, totals, TreeToggle } from '../log/FileList';
import { commitFileEntries, fileMenu } from '../log/fileMenus';
import { usePanelSize } from '../../components/usePanelSize';
import { fitPane, useStacked } from '../../state/detailsPlacement';
import { useElementWidth } from '../log/LogView';
import { ActionButton, ErrorLine, LoadingLine, Section } from '../log/parts';
import { applyStash as apply, branchFromStash, dropStash as drop, openStashMenu } from './stashMenus';
import { restoresIndex, stashRef, stashTitle } from './stashText';
import styles from './StashesView.module.css';

// Beside the pane the list keeps its width; above it, two rows and more.
const LIST_WIDTH = 220;
const LIST_HEIGHT = 100;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 160;

/** For git's own messages, the subject of the commit it was made on ("Fix the thing"). */
function baseSubject(entry: StashEntry): string | undefined {
  return entry.generated ? entry.message.replace(/^[0-9a-f]+ /, '') : undefined;
}

/** For git's own messages, the commit it was made on ("1a2b3c4d Fix the thing"). */
function stashSubtitle(entry: StashEntry): string | undefined {
  return entry.generated ? `${entry.base.slice(0, 8)} ${baseSubject(entry)}` : undefined;
}

function stashMenu(entry: StashEntry, at: MenuPoint, index: boolean): void {
  openStashMenu(at, entry, { index, where: 'stashes' });
}

function StashRow({
  entry,
  selected,
  onSelect,
  onMenu,
  onApply,
}: {
  entry: StashEntry;
  selected: boolean;
  onSelect: () => void;
  onMenu: (at: MenuPoint) => void;
  onApply: () => void;
}) {
  const subtitle = stashSubtitle(entry);
  return (
    <div
      role="option"
      id={`stash-${entry.sha}`}
      aria-selected={selected}
      className={styles.row}
      onClick={onSelect}
      onDoubleClick={onApply}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect();
        onMenu(pointOf(event));
      }}
      title={`${stashRef(entry)}: ${entry.subject}`}
    >
      <span className={styles.rowIcon}>
        <Icon name="git-stash" />
      </span>
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>
          {stashTitle(entry)}
          {subtitle ? <span className={styles.rowSubtitle}>{subtitle}</span> : null}
        </span>
        <span className={styles.rowMeta}>
          <code>{stashRef(entry)}</code>
          {entry.branch && !entry.generated ? (
            <span className={styles.branch}>
              <Icon name="git-branch" />
              {entry.branch}
            </span>
          ) : null}
          <span title={absoluteTime(entry.time)}>{relativeTime(entry.time)}</span>
          {entry.untracked ? <span className={styles.badge}>+ untracked</span> : null}
        </span>
      </span>
    </div>
  );
}

function stashDiffTitle(file: ChangedFile, entry: StashEntry): string {
  return `${file.path.slice(file.path.lastIndexOf('/') + 1)} (${stashRef(entry)})`;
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
  const review = useOperations((state) => state.undo.checkoutReview);
  const running = useOperations((state) => state.running);
  const details = useQuery<StashDetails>(`${repoId}:${entry.sha}`, (signal, show) =>
    filesFirst(
      (lines) => host.rpc.call('stash.details', { repoId, sha: entry.sha, lines }, { signal }),
      show,
    ),
  );
  const data = details.data?.sha === entry.sha ? details.data : undefined;
  const staged = new Set(data?.staged.map((file) => file.path));
  const index = staged.size > 0 && restoresIndex(entry, head?.sha, restoreIndex);
  const openFile = (file: ChangedFile, base: string | undefined, target: string) => {
    const left =
      file.status === 'A' || base === undefined ? undefined : { path: file.oldPath ?? file.path, rev: base };
    const right = file.status === 'D' ? undefined : { path: file.path, rev: target };
    void host.rpc
      .call('diff.open', { repoId, title: stashDiffTitle(file, entry), left, right })
      .catch((error: unknown) =>
        toast('Could not open the diff', { kind: 'error', detail: errorText(error) }),
      );
  };
  const title = `${stashRef(entry)} ${stashTitle(entry)}`;

  return (
    <div className={styles.details}>
      <header className={styles.header}>
        <h2 className={styles.subject}>{stashTitle(entry)}</h2>
        <div className={styles.when}>
          <code>{stashRef(entry)}</code> · stashed {relativeLong(entry.time)}
          {entry.branch ? ` on ${entry.branch}` : ''} at{' '}
          <button
            type="button"
            className={styles.link}
            title="Show this commit in the graph"
            onClick={() => showInLog(repoId, entry.base)}
          >
            {entry.base.slice(0, 8)}
          </button>
          {baseSubject(entry) ? ` “${baseSubject(entry)}”` : ''}
        </div>
        <div className={styles.actions}>
          {review?.stash === entry.sha && (
            <ActionButton
              icon="diff"
              primary
              label="Compare saved files"
              disabled={!!running}
              title="Compare the original local copies with the checkout"
              onClick={() => void compareSavedFiles(repoId, review.entryId)}
            />
          )}
          <ActionButton
            icon="git-stash-apply"
            label="Apply"
            primary={review?.stash !== entry.sha}
            disabled={!!running}
            title="Bring these changes back; the stash stays on the list"
            onClick={() => apply(entry, { index })}
          />
          <ActionButton
            icon="git-stash-pop"
            label="Pop"
            disabled={!!running}
            title="Bring these changes back and remove the stash from the list"
            onClick={() => apply(entry, { pop: true, index })}
          />
          <ActionButton
            icon="git-branch-create"
            label="Branch…"
            collapsible
            disabled={!!running}
            title="Start a branch at the commit it was made on, with these changes there"
            onClick={() => branchFromStash(entry)}
          />
          <ActionButton
            icon="trash"
            label="Drop…"
            disabled={!!running}
            title="Remove the stash from the list (Undo puts it back)"
            onClick={() => drop(entry)}
          />
          {staged.size > 0 ? (
            <label
              className={styles.option}
              title="Also restore which changes were staged (git stash apply --index)"
            >
              <input
                type="checkbox"
                checked={index}
                onChange={(event) => onRestoreIndex(event.target.checked)}
              />
              Restore staged state
            </label>
          ) : null}
        </div>
      </header>
      <div className={styles.files}>
        {!data ? (
          details.error ? (
            <ErrorLine error={details.error} />
          ) : (
            <LoadingLine text="Loading the stash…" />
          )
        ) : (
          <>
            <Section
              title="Changes"
              count={data.files.length}
              stats={totals(data.files)}
              actions={
                <>
                  <TreeToggle />
                  <ActionButton
                    icon="diff-multiple"
                    label="Open all"
                    title="Open every change in this stash in a multi-file diff"
                    collapsible
                    disabled={data.files.length === 0}
                    onClick={() => openAllDiffs(host.rpc, repoId, title, data.files, data.base, data.sha)}
                  />
                </>
              }
            >
              <FileList
                files={data.files}
                emptyText="No changes to tracked files."
                onOpen={(file) => openFile(file, data.base, data.sha)}
                // A stash is a commit: its files can be restored, applied or reverted one by one.
                onContextMenu={(file, event) =>
                  fileMenu(
                    file,
                    event,
                    () => openFile(file, data.base, data.sha),
                    commitFileEntries(repoId, file, data.sha, data.base),
                  )
                }
                badge={(file) =>
                  staged.has(file.path) ? (
                    <span className={styles.staged} title="This change was staged">
                      staged
                    </span>
                  ) : null
                }
              />
            </Section>
            {data.untracked.length > 0 && data.untrackedCommit ? (
              <Section title="Untracked files" count={data.untracked.length}>
                <FileList
                  files={data.untracked}
                  untracked
                  onOpen={(file) => openFile(file, undefined, data.untrackedCommit!)}
                />
              </Section>
            ) : null}
          </>
        )}
      </div>
    </div>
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
  /** Every way of applying a stash (button, Enter, double-click, menu) restores the index alike. */
  const withIndex = (entry: StashEntry) => restoresIndex(entry, head, restoreIndex[entry.sha]);
  const [width, setWidth] = usePersistentSize('stashes.details', 460);
  const [height, setHeight] = usePersistentSize('stashes.details.height', 280);
  const listRef = useRef<HTMLDivElement>(null);
  const rootElement = useRef<HTMLDivElement | null>(null);
  const [rootRef, rootWidth] = useElementWidth<HTMLDivElement>();
  const setRoot = useCallback(
    (element: HTMLDivElement | null) => {
      rootElement.current = element;
      rootRef(element);
    },
    [rootRef],
  );
  const [bodyRef, body] = usePanelSize();
  // Narrow panels put the details under the list, as the log does, unless they are short too.
  const stacked = useStacked(
    rootWidth,
    LIST_WIDTH + MIN_WIDTH + 1,
    body.height,
    LIST_HEIGHT + MIN_HEIGHT + 1,
  );
  // The list keeps a few rows above the pane, or its width beside it.
  const pane = stacked
    ? fitPane(height, MIN_HEIGHT, 900, body.height, LIST_HEIGHT)
    : fitPane(width, MIN_WIDTH, 900, body.width, LIST_WIDTH);

  // Opened from a menu or a button: the list takes focus, so the arrow keys work right away
  // (with no stashes, the button that makes one, when there is something to stash).
  useFocusWhenShown('stashes', active && !!list.data, () => {
    (listRef.current ?? rootElement.current?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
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

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!selected) return;
    const move = (delta: number) => {
      const next = entries[Math.max(0, Math.min(entries.length - 1, selected.index + delta))];
      if (next) {
        select(next);
        document.getElementById(`stash-${next.sha}`)?.scrollIntoView({ block: 'nearest' });
      }
    };
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'Home') move(-entries.length);
    else if (event.key === 'End') move(entries.length);
    // Enter opens what a stash holds, as it does for commits elsewhere; applying changes the
    // working tree, so it stays an explicit choice (the button, or the menu).
    else if (event.key === 'Enter') {
      const entry = selected;
      void host.rpc
        .call('stash.details', { repoId, sha: entry.sha })
        .then((details) =>
          openAllDiffs(
            host.rpc,
            repoId,
            `${stashRef(entry)} ${stashTitle(entry)}`,
            details.files,
            details.base,
            details.sha,
          ),
        )
        .catch((error: unknown) =>
          toast('Could not open the stash', { kind: 'error', detail: errorText(error) }),
        );
    } else if (event.key === 'Delete') drop(selected);
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const about = document.getElementById(`stash-${selected.sha}`);
      const rect = about?.getBoundingClientRect();
      if (about && rect)
        stashMenu(selected, { x: rect.left + 24, y: rect.bottom, about }, withIndex(selected));
    } else return;
    event.preventDefault();
  };

  if (list.error) return <ErrorLine error={list.error} />;
  if (!list.data) return <LoadingLine text="Reading the stash list…" />;

  const toolbar = (
    <div className={styles.toolbar}>
      <Icon name="git-stash" className={styles.toolbarIcon} />
      <span className={styles.toolbarTitle}>
        {entries.length === 0 ? 'Stashes' : `${entries.length} stash${entries.length === 1 ? '' : 'es'}`}
      </span>
      <span className={styles.spacer} />
      {/* Without stashes, the empty view offers it. */}
      {entries.length > 0 ? (
        <ActionButton
          icon="git-stash"
          label="Stash changes…"
          primary
          disabled={!dirty}
          title={dirty ? 'Set your uncommitted changes aside' : 'There are no uncommitted changes to stash'}
          onClick={stashChanges}
        />
      ) : null}
    </div>
  );

  if (entries.length === 0) {
    return (
      <div ref={setRoot} className={styles.root}>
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
    <div ref={setRoot} className={styles.root}>
      {toolbar}
      <div ref={bodyRef} className={styles.body} data-stacked={stacked}>
        <div
          ref={listRef}
          className={styles.list}
          role="listbox"
          aria-label="Stashes"
          tabIndex={0}
          aria-activedescendant={selected ? `stash-${selected.sha}` : undefined}
          onKeyDown={onKeyDown}
        >
          {entries.map((entry) => (
            <StashRow
              key={entry.sha}
              entry={entry}
              selected={entry.sha === selected?.sha}
              onSelect={() => {
                select(entry);
                listRef.current?.focus();
              }}
              onMenu={(at) => stashMenu(entry, at, withIndex(entry))}
              onApply={() => apply(entry, { index: withIndex(entry) })}
            />
          ))}
        </div>
        <Splitter
          orientation={stacked ? 'horizontal' : 'vertical'}
          size={pane.size}
          min={pane.min}
          max={pane.max}
          defaultSize={stacked ? 280 : 460}
          onResize={stacked ? setHeight : setWidth}
          label="Resize stash details"
        />
        <aside
          className={styles.side}
          style={stacked ? { height: pane.size } : { width: pane.size }}
          aria-label="Stash details"
        >
          {selected ? (
            <StashDetailsPane
              key={selected.sha}
              repoId={repoId}
              entry={selected}
              restoreIndex={restoreIndex[selected.sha]}
              onRestoreIndex={(value) => setRestoreIndex((state) => ({ ...state, [selected.sha]: value }))}
            />
          ) : null}
        </aside>
      </div>
    </div>
  );
}
