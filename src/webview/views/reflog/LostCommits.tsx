import { useEffect, useRef, useState } from 'react';
import type {
  ChangedFile,
  CommitDetails,
  LostCommit,
  LostCommits,
  StashDetails,
} from '../../../shared/models';
import { absoluteTime, relativeLong } from '../../../shared/time';
import { errorText } from '../../bridge/errorText';
import type { HostRpc } from '../../bridge/host';
import { EmptyState } from '../../components/EmptyState';
import { openMenu, type MenuEntry } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { runOperation } from '../../state/operations';
import { filesFirst } from '../../state/filesFirst';
import { readCommitDetails, useQuery } from '../../state/queries';
import { openCommitChanges } from '../log/logMenus';
import { ActionButton, copyWithToast, ShaChip } from '../log/parts';
import rows from '../recovery/Recovery.module.css';
import { RecoveryLayout } from '../recovery/RecoveryLayout';
import { RecoveryList, RecoveryToolbar } from '../recovery/RecoveryList';
import { EntryFiles, RecoveryPane, type EntryButton } from '../recovery/RecoveryPane';
import { openStashChanges } from '../stash/stashMenus';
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
    { id: 'open', ...NAMES.openAllChanges, shortcut: 'Enter', onSelect: open },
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

/** What the pane offers for it: the likeliest way back first. */
function lostButtons(commit: LostCommit, recovered: (sha: string) => void): EntryButton[] {
  const { store, branch } = recover(commit, recovered);
  return [
    ...(commit.stash
      ? [
          {
            id: 'store',
            icon: 'git-stash',
            label: 'Put back on the stash list',
            title: 'Make it stash@{0} again, under the name it had (Undo takes it off again)',
            primary: true,
            onClick: store,
          },
        ]
      : []),
    {
      id: 'branch',
      icon: 'git-branch-create',
      label: 'New branch…',
      title: `Start a branch at ${shortSha(commit.sha)}`,
      primary: !commit.stash,
      onClick: branch,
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
  const { sha } = commit;
  const query = useQuery<Changes>(`${repoId}:${sha}`, async (signal, show) =>
    commit.stash
      ? filesFirst(
          async (lines) =>
            fromStash(await host.rpc.call('stash.details', { repoId, sha, lines }, { signal })),
          show,
        )
      : fromCommit(
          await readCommitDetails(host.rpc, repoId, sha, signal, (details) => show(fromCommit(details))),
        ),
  );
  const data = query.data?.sha === commit.sha ? query.data : undefined;
  const { stash } = commit;
  return (
    <RecoveryPane
      title={lostTitle(commit)}
      facts={
        <>
          <span>{stash ? 'Dropped stash' : 'Lost commit'}</span>
          <span title={absoluteTime(commit.time)}>
            {stash ? `stashed ${relativeLong(commit.time)}` : relativeLong(commit.time)}
            {stash ? ` on ${stash.branch ?? 'a detached HEAD'}` : ''}
          </span>
          <ShaChip sha={sha} />
          <span>{commit.author}</span>
        </>
      }
      warning={
        stash
          ? 'This stash was dropped or popped. Put back on the list, it stays.'
          : 'No branch, tag or reflog has this commit. A new branch keeps it.'
      }
      buttons={lostButtons(commit, recovered)}
      message={data?.body}
    >
      <EntryFiles
        repoId={repoId}
        files={data?.files}
        error={query.error}
        loading={stash ? 'Loading the stash…' : 'Loading the commit…'}
        base={data?.base}
        target={sha}
        openAs={`${shortSha(sha)} ${lostTitle(commit)}`}
        emptyText={stash ? 'No changes to tracked files.' : 'This commit changes no files.'}
        from={stash ? undefined : { sha }}
      />
      {data?.untracked ? (
        <EntryFiles
          repoId={repoId}
          title="Untracked files"
          files={data.untracked.files}
          base={undefined}
          target={data.untracked.commit}
          of={`${shortSha(sha)}, untracked`}
          untracked
        />
      ) : null}
    </RecoveryPane>
  );
}

/** Opens what a lost commit changed in the multi-file diff (as Enter does for a commit). */
function openChanges(rpc: HostRpc, repoId: string, commit: LostCommit): void {
  void (commit.stash
    ? openStashChanges(rpc, repoId, commit.sha, `${shortSha(commit.sha)} ${lostTitle(commit)}`)
    : openCommitChanges({ rpc, repoId }, commit.sha));
}

export interface LostCommitsViewProps {
  readonly repoId: string;
  readonly lost: LostSearch;
  /** Back to the reflog. */
  readonly onBack: () => void;
}

/**
 * The commits no reflog remembers: found on demand (the search reads the whole object store),
 * newest first, each with the ways to make something point at it again.
 */
export function LostCommitsView({ repoId, lost, onBack }: LostCommitsViewProps) {
  const host = useHost();
  const { search } = lost;
  const [chosen, setChosen] = useState<string>();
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

  const open = (commit: LostCommit) => openChanges(host.rpc, repoId, commit);
  const menu = (commit: LostCommit) => lostMenu(commit, lost.recovered, () => open(commit));

  const total = search.phase === 'done' ? search.found.total : 0;
  const toolbar = (
    <RecoveryToolbar
      icon="search"
      title="Lost commits"
      count={total || undefined}
      note={
        total > commits.length
          ? `the newest ${commits.length.toLocaleString()} are listed`
          : `that no branch, tag, stash or reflog points at${search.phase === 'done' ? ', newest first' : ''}`
      }
      actions={
        <>
          {search.phase === 'done' ? (
            <ActionButton
              icon="refresh"
              label="Search again"
              title="Read the object store again"
              onClick={lost.start}
            />
          ) : null}
          <ActionButton icon="arrow-left" label="Back to the reflog" onClick={onBack} />
        </>
      }
    />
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
      <RecoveryLayout
        sizes="reflog"
        label="Lost commit"
        resizeLabel="Resize lost commit details"
        listRef={listRef}
        selection={
          selected && {
            id: selected.sha,
            title: lostTitle(selected) || '(no message)',
            name: shortSha(selected.sha),
            buttons: lostButtons(selected, lost.recovered),
            menu: menu(selected),
            details: (
              <LostDetails key={selected.sha} repoId={repoId} commit={selected} recovered={lost.recovered} />
            ),
          }
        }
      >
        <RecoveryList
          label="Lost commits"
          listRef={listRef}
          items={commits}
          rowOf={(commit) => ({
            id: `lost-${commit.sha}`,
            icon: commit.stash ? 'git-stash' : 'git-commit',
            title: lostTitle(commit) || '(no message)',
            meta: (
              <>
                <code>{shortSha(commit.sha)}</code>
                {commit.stash ? <span className={rows.stashBadge}>dropped stash</span> : null}
                <span>{commit.author}</span>
              </>
            ),
            time: commit.time,
            tooltip: commit.subject,
          })}
          selected={selected}
          onSelect={(commit) => setChosen(commit.sha)}
          onOpen={open}
          onMenu={(commit, at) => openMenu(at, menu(commit))}
        />
      </RecoveryLayout>
    </>
  );
}
