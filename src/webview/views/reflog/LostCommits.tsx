import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type {
  ChangedFile,
  CommitDetails,
  LostCommit,
  LostCommits,
  StashDetails,
} from '../../../shared/models';
import { absoluteTime, relativeLong, relativeTime } from '../../../shared/time';
import { errorText } from '../../bridge/errorText';
import { EmptyState } from '../../components/EmptyState';
import { FoldedMessage } from '../../components/FoldedMessage';
import { Icon } from '../../components/Icon';
import { openMenu, type MenuEntry } from '../../components/Menu';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { toast } from '../../components/Toast';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { runOperation } from '../../state/operations';
import { fetchCommitDetails, useQuery } from '../../state/queries';
import { openAllDiffs, openFileDiff } from '../log/diffActions';
import { FileList, totals, TreeToggle } from '../log/FileList';
import { ActionButton, copyWithToast, ErrorLine, LoadingLine, Section, ShaChip } from '../log/parts';
import { lostTitle } from './lostText';
import styles from './ReflogView.module.css';

/** A search for lost commits: not started, under way, done, or failed. */
type Search =
  | { readonly phase: 'idle'; readonly cancelled?: boolean }
  | { readonly phase: 'running' }
  | { readonly phase: 'done'; readonly found: LostCommits }
  | { readonly phase: 'failed'; readonly error: string };

export interface LostSearch {
  readonly search: Search;
  /** Starts reading the object store (a search under way is left to finish). */
  start(): void;
  /** Stops the search under way. */
  cancel(): void;
  /** Takes a commit off the results: it was given a branch, or put back on the stash list. */
  recovered(sha: string): void;
}

/**
 * The search for a repository's lost commits. It runs only when asked to (it reads the whole
 * object store), stops when cancelled or when its view goes away, and keeps what it found.
 */
export function useLostCommits(repoId: string): LostSearch {
  const host = useHost();
  const [search, setSearch] = useState<Search>({ phase: 'idle' });
  const running = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => running.current?.abort(), []);
  return {
    search,
    start() {
      if (running.current) return;
      const controller = new AbortController();
      running.current = controller;
      setSearch({ phase: 'running' });
      host.rpc
        .call('reflog.lost', { repoId }, { signal: controller.signal })
        .then(
          (found): Search => ({ phase: 'done', found }),
          (error: unknown): Search =>
            controller.signal.aborted
              ? { phase: 'idle', cancelled: true }
              : { phase: 'failed', error: errorText(error) },
        )
        .then((next) => {
          if (running.current !== controller) return;
          running.current = undefined;
          setSearch(next);
        });
    },
    cancel() {
      running.current?.abort();
    },
    recovered(sha) {
      setSearch((current) =>
        current.phase === 'done'
          ? {
              phase: 'done',
              found: {
                commits: current.found.commits.filter((commit) => commit.sha !== sha),
                total: Math.max(0, current.found.total - 1),
              },
            }
          : current,
      );
    },
  };
}

/** What can be done with a lost commit: the ways to make something point at it again. */
function recover(commit: LostCommit, recovered: (sha: string) => void) {
  const done = { onDone: (result: { status: string }) => result.status === 'done' && recovered(commit.sha) };
  return {
    store: () => void runOperation({ kind: 'stashStore', commit: commit.sha }, done),
    branch: () =>
      void runOperation({ kind: 'createBranch', name: '', at: commit.sha, checkout: !commit.stash }, done),
  };
}

function lostMenu(commit: LostCommit, recovered: (sha: string) => void, open: () => void): MenuEntry[] {
  const { store, branch } = recover(commit, recovered);
  return [
    { id: 'open', label: 'Open changes', icon: 'diff-multiple', shortcut: 'Enter', onSelect: open },
    ...(commit.stash
      ? ([
          {
            id: 'store',
            label: 'Put back on the stash list',
            icon: 'git-stash',
            hint: `git stash store ${shortSha(commit.sha)}`,
            onSelect: store,
          },
        ] satisfies MenuEntry[])
      : []),
    {
      id: 'branch',
      label: 'New branch here…',
      icon: 'git-branch-create',
      hint: `git ${commit.stash ? 'branch' : 'switch -c'} <name> ${shortSha(commit.sha)}`,
      onSelect: branch,
    },
    { kind: 'separator' },
    {
      id: 'copy',
      label: 'Copy commit hash',
      icon: 'copy',
      onSelect: () => void copyWithToast(commit.sha, 'hash'),
    },
  ];
}

/** What a lost commit changed: a commit against its parent, a stash with its untracked files. */
interface Changes {
  readonly sha: string;
  readonly base: string | undefined;
  readonly files: readonly ChangedFile[];
  readonly body?: string;
  readonly untracked?: { readonly commit: string; readonly files: readonly ChangedFile[] };
}

function fromStash(details: StashDetails): Changes {
  return {
    sha: details.sha,
    base: details.base,
    files: details.files,
    untracked:
      details.untrackedCommit && details.untracked.length > 0
        ? { commit: details.untrackedCommit, files: details.untracked }
        : undefined,
  };
}

function fromCommit(details: CommitDetails): Changes {
  return { sha: details.sha, base: details.diffBase, files: details.files, body: details.body };
}

function LostDetails({
  repoId,
  commit,
  recovered,
}: {
  repoId: string;
  commit: LostCommit;
  recovered: (sha: string) => void;
}) {
  const host = useHost();
  const query = useQuery<Changes>(`${repoId}:${commit.sha}`, async () =>
    commit.stash
      ? fromStash(await host.rpc.call('stash.details', { repoId, sha: commit.sha }))
      : fromCommit(await fetchCommitDetails(host.rpc, repoId, commit.sha)),
  );
  const data = query.data?.sha === commit.sha ? query.data : undefined;
  const files = data?.files ?? [];
  const title = `${shortSha(commit.sha)} ${lostTitle(commit)}`;
  const { store, branch } = recover(commit, recovered);
  return (
    <div className={styles.details}>
      <header className={styles.header}>
        <div className={styles.eyebrow}>
          {commit.stash ? 'A stash that left the stash list' : 'A commit nothing points at'} ·{' '}
          <span title={absoluteTime(commit.time)}>{relativeLong(commit.time)}</span>
        </div>
        <h2 className={styles.subject}>{lostTitle(commit) || <em>(no message)</em>}</h2>
        <div className={styles.when}>
          {commit.author}
          {commit.stash ? ` · stashed on ${commit.stash.branch ?? 'a detached HEAD'}` : ''}
        </div>
        <div className={styles.chips}>
          <ShaChip sha={commit.sha} />
        </div>
        <div className={styles.lost} role="note">
          <Icon name="warning" />
          <span>
            {commit.stash
              ? 'It was dropped or popped, and no reflog has it: git removes it for good in time. Back on the stash list, it stays.'
              : 'No branch, tag or reflog has it (the tip of a branch deleted long ago, say): git removes it for good in time. A branch here keeps it, and the commits under it.'}
          </span>
        </div>
        <div className={styles.actions}>
          {commit.stash ? (
            <ActionButton
              icon="git-stash"
              label="Put back on the stash list"
              primary
              title="Make it stash@{0} again, under the name it had (Undo takes it off again)"
              onClick={store}
            />
          ) : null}
          <ActionButton
            icon="git-branch-create"
            label="New branch here…"
            primary={!commit.stash}
            onClick={branch}
          />
        </div>
      </header>
      <div className={styles.files}>
        {data?.body ? <FoldedMessage className={styles.message}>{data.body}</FoldedMessage> : null}
        <Section
          title="Changes"
          count={data ? files.length : undefined}
          stats={data ? totals(files) : undefined}
          actions={
            <>
              <TreeToggle />
              <ActionButton
                icon="diff-multiple"
                label="Open all"
                collapsible
                disabled={files.length === 0}
                onClick={() => openAllDiffs(host.rpc, repoId, title, files, data?.base, commit.sha)}
              />
            </>
          }
        >
          {data ? (
            <FileList
              files={files}
              emptyText={commit.stash ? 'No changes to tracked files.' : 'This commit changes no files.'}
              onOpen={(file) => openFileDiff(host.rpc, repoId, file, data.base, commit.sha)}
            />
          ) : query.error ? (
            <ErrorLine error={query.error} />
          ) : (
            <LoadingLine text={commit.stash ? 'Loading the stash…' : 'Loading the commit…'} />
          )}
        </Section>
        {data?.untracked ? (
          <Section title="Untracked files" count={data.untracked.files.length}>
            <FileList
              files={data.untracked.files}
              untracked
              onOpen={(file) => openFileDiff(host.rpc, repoId, file, undefined, data.untracked!.commit)}
            />
          </Section>
        ) : null}
      </div>
    </div>
  );
}

/** Opens what a lost commit changed in the multi-file diff (as Enter does for a commit). */
function openChanges(rpc: ReturnType<typeof useHost>['rpc'], repoId: string, commit: LostCommit): void {
  const title = `${shortSha(commit.sha)} ${lostTitle(commit)}`;
  const read: Promise<Changes> = commit.stash
    ? rpc.call('stash.details', { repoId, sha: commit.sha }).then(fromStash)
    : fetchCommitDetails(rpc, repoId, commit.sha).then(fromCommit);
  read
    .then((changes) =>
      changes.files.length === 0
        ? toast('It changes no tracked files')
        : openAllDiffs(rpc, repoId, title, changes.files, changes.base, commit.sha),
    )
    .catch((error: unknown) =>
      toast('Could not open the changes', { kind: 'error', detail: errorText(error) }),
    );
}

export interface LostCommitsViewProps {
  readonly repoId: string;
  readonly lost: LostSearch;
  /** Narrow: the details go under the list. */
  readonly stacked: boolean;
  /** Back to the reflog. */
  readonly onBack: () => void;
}

/**
 * The commits no reflog remembers: found on demand (the search reads the whole object store),
 * newest first, each with the ways to make something point at it again.
 */
export function LostCommitsView({ repoId, lost, stacked, onBack }: LostCommitsViewProps) {
  const host = useHost();
  const { search } = lost;
  const [chosen, setChosen] = useState<string>();
  const [width, setWidth] = usePersistentSize('reflog.details', 460);
  const [height, setHeight] = usePersistentSize('reflog.details.height', 280);
  const listRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLDivElement>(null);
  const commits = search.phase === 'done' ? search.found.commits : [];
  const selected = commits.find((commit) => commit.sha === chosen) ?? commits[0];

  // The panel takes focus as it opens and as it changes: the button that starts the search, the
  // one that stops it, then what it found. Focus that went elsewhere meanwhile stays there.
  const phase = search.phase;
  const found = commits.length > 0;
  useEffect(() => {
    const target =
      phase === 'done' && found
        ? listRef.current
        : startRef.current?.querySelector<HTMLElement>('button:not(:disabled)');
    const active = document.activeElement;
    const here = target?.closest('[role="tabpanel"]')?.contains(active);
    if (target && (!active || active === document.body || here)) target.focus();
  }, [phase, found]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!selected) return;
    const position = commits.indexOf(selected);
    const move = (delta: number) => {
      const next = commits[Math.max(0, Math.min(commits.length - 1, position + delta))];
      if (!next) return;
      setChosen(next.sha);
      document.getElementById(`lost-${next.sha}`)?.scrollIntoView({ block: 'nearest' });
    };
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'PageDown') move(10);
    else if (event.key === 'PageUp') move(-10);
    else if (event.key === 'Home') move(-commits.length);
    else if (event.key === 'End') move(commits.length);
    else if (event.key === 'Enter') openChanges(host.rpc, repoId, selected);
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const element = document.getElementById(`lost-${selected.sha}`);
      if (element)
        openMenu(
          element,
          lostMenu(selected, lost.recovered, () => openChanges(host.rpc, repoId, selected)),
        );
    } else return;
    event.preventDefault();
  };

  const toolbar = (
    <div className={styles.toolbar}>
      <Icon name="search" className={styles.toolbarIcon} />
      <span className={styles.toolbarTitle}>Lost commits</span>
      <span className={styles.toolbarNote}>
        {search.phase === 'done'
          ? search.found.total > commits.length
            ? `the newest ${commits.length.toLocaleString()} of ${search.found.total.toLocaleString()}`
            : 'that no branch, tag, stash or reflog points at, newest first'
          : 'that no branch, tag, stash or reflog points at'}
      </span>
      <span className={styles.spacer} />
      {search.phase === 'done' ? (
        <ActionButton
          icon="refresh"
          label="Search again"
          title="Read the object store again"
          onClick={lost.start}
        />
      ) : null}
      <ActionButton icon="arrow-left" label="Back to the reflog" onClick={onBack} />
    </div>
  );

  if (search.phase !== 'done' || commits.length === 0) {
    return (
      <>
        {toolbar}
        <div ref={startRef} className={styles.finder}>
          {search.phase === 'running' ? (
            <EmptyState
              icon="search"
              title="Looking for lost commits…"
              description="git is reading the whole object store (git fsck). On a large repository this takes a while."
              actions={<ActionButton icon="close" label="Cancel" onClick={lost.cancel} />}
            />
          ) : search.phase === 'done' ? (
            <EmptyState
              icon="pass"
              title="No lost commits"
              description="Every commit in this repository is held by a branch, a tag, the stash list or a reflog. (What a reset, an amend or a rebase left behind is in the reflog.)"
              actions={<ActionButton icon="arrow-left" label="Back to the reflog" primary onClick={onBack} />}
            />
          ) : (
            <EmptyState
              icon="search"
              title="Find lost commits"
              description="Dropped stashes and the commits of branches deleted long ago are in no reflog, but stay in the repository for a while. Finding them reads the whole object store (git fsck): on a large repository this takes a while, and can be cancelled."
              detail={
                search.phase === 'failed'
                  ? search.error
                  : search.cancelled
                    ? 'The search was cancelled.'
                    : undefined
              }
              actions={<ActionButton icon="search" label="Search" primary onClick={lost.start} />}
            />
          )}
        </div>
      </>
    );
  }

  return (
    <>
      {toolbar}
      <div className={styles.body} data-stacked={stacked}>
        <div className={styles.list}>
          <div
            ref={listRef}
            className={styles.options}
            role="listbox"
            aria-label="Lost commits"
            tabIndex={0}
            aria-activedescendant={selected ? `lost-${selected.sha}` : undefined}
            onKeyDown={onKeyDown}
          >
            {commits.map((commit) => (
              <div
                key={commit.sha}
                id={`lost-${commit.sha}`}
                role="option"
                aria-selected={commit === selected}
                className={styles.row}
                onClick={() => {
                  setChosen(commit.sha);
                  listRef.current?.focus();
                }}
                onDoubleClick={() => openChanges(host.rpc, repoId, commit)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setChosen(commit.sha);
                  openMenu(
                    { x: event.clientX, y: event.clientY },
                    lostMenu(commit, lost.recovered, () => openChanges(host.rpc, repoId, commit)),
                  );
                }}
                title={commit.subject}
              >
                <Icon name={commit.stash ? 'git-stash' : 'git-commit'} className={styles.rowIcon} />
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>{lostTitle(commit) || '(no message)'}</span>
                  <span className={styles.rowMeta}>
                    {commit.stash ? <span className={styles.stashBadge}>dropped stash</span> : null}
                    <code>{shortSha(commit.sha)}</code>
                    <span>{commit.author}</span>
                  </span>
                </span>
                <span className={styles.rowTime} title={absoluteTime(commit.time)}>
                  {relativeTime(commit.time)}
                </span>
              </div>
            ))}
          </div>
        </div>
        <Splitter
          orientation={stacked ? 'horizontal' : 'vertical'}
          size={stacked ? height : width}
          min={stacked ? 160 : 280}
          max={900}
          defaultSize={stacked ? 280 : 460}
          onResize={stacked ? setHeight : setWidth}
          label="Resize lost commit details"
        />
        <aside className={styles.side} style={stacked ? { height } : { width }} aria-label="Lost commit">
          {selected ? (
            <LostDetails key={selected.sha} repoId={repoId} commit={selected} recovered={lost.recovered} />
          ) : null}
        </aside>
      </div>
    </>
  );
}
