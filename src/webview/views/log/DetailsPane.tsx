import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
} from 'react';
import type { Autolink, CodeHost } from '../../../shared/codeHosts';
import type { ChangedFile, CommitMeta, CompareSummary, WorktreeChanges } from '../../../shared/models';
import type { ConflictsLeft } from '../../../shared/operations';
import { errorText } from '../../bridge/errorText';
import { ArrowKey } from '../../components/ArrowKey';
import { EmptyState } from '../../components/EmptyState';
import { FoldedMessage } from '../../components/FoldedMessage';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { Marked } from '../../components/Marked';
import { usePanelSize } from '../../components/usePanelSize';
import { toast } from '../../components/Toast';
import {
  absoluteTime,
  committedByOther,
  isWorkingTreeSha,
  relativeLong,
  shortSha,
  workingTreeCounts,
} from '../../graph/format';
import type { GraphView } from '../../graph/GraphView';
import type { LogModel } from '../../graph/logModel';
import type { FoundCommits, SearchMarks } from '../../graph/searchMarks';
import { useHost } from '../../hostContext';
import { useCodeHosts } from '../../state/codeHosts';
import { changeIndex } from '../../state/indexChanges';
import { runOperation } from '../../state/operations';
import { useCommitDetails, useQuery, useRepoVersion } from '../../state/queries';
import { showStashes, useApp } from '../../state/store';
import { ConflictsLeftQuestion } from '../ops/ConflictsLeft';
import { openStats, STATS_ICON } from '../stats/statsTab';
import { fileLinkEntries } from './codeLinks';
import { CommitBox } from './CommitBox';
import { ContainedIn, useContainedIn } from './ContainedIn';
import { openAllDiffs, openFileDiff } from './diffActions';
import { FileAction, FileList, totals, TreeToggle, type FileMatches } from './FileList';
import { commitFileEntries, fileMenu, type FileMenuScope } from './fileMenus';
import { HashCard } from './HashCard';
import { useInlineDiffs } from './InlineDiff';
import {
  ActionButton,
  Avatar,
  ErrorLine,
  LoadingLine,
  MessageText,
  Notice,
  RefPills,
  Section,
  ShaChip,
  useModelVersion,
} from './parts';
import { SelectionDetails } from './SelectionDetails';
import { SignatureLine } from './Signature';
import { SubmoduleFileActions } from './submodules';
import { TagNotes } from './TagCard';
import { FilesSwitch, TreeBrowser, TreeFilter, useFilesChoice } from './TreeBrowser';
import { worktreeFileMenu, type ChangeGroup } from './worktreeFileMenu';
import styles from './DetailsPane.module.css';

export interface DetailsPaneProps {
  readonly repoId: string;
  readonly model: LogModel;
  /** Selected commits in row order (newest first). */
  readonly selection: readonly string[];
  /** What the log's search found: a commit it found shows where. */
  readonly search?: FoundCommits;
  /** The row menu explicitly requested the selected changes, even for a gapped pair. */
  readonly reviewSelection?: boolean;
  /** Selects a commit in the graph and scrolls to it. */
  readonly onReveal: (sha: string) => void;
  /** Highlights commits in the graph (undefined clears). */
  readonly onHighlight: (shas: readonly string[] | undefined) => void;
  readonly onOpenCompare: (a: string, b: string, mode: CompareSummary['mode']) => void;
  readonly graphRef: { readonly current: GraphView | undefined };
  /** The log of several repositories: offer nothing that changes `repoId` (see FileMenuScope). */
  readonly scope?: FileMenuScope;
  /** The pane is a single line (stacked under the graph with nothing selected). */
  readonly compact?: boolean;
}

/** The right-hand pane: adapts to what is selected (one commit, two, several, uncommitted). */
export function DetailsPane(props: DetailsPaneProps) {
  useModelVersion(props.model);
  const { selection } = props;
  // The chosen mode and endpoints belong to this selection, including across metadata loads.
  const selectionKey = useMemo(() => selection.join(','), [selection]);
  if (selection.length === 1 && isWorkingTreeSha(selection[0]!)) return <WorkingTreeDetails {...props} />;
  let content;
  if (selection.length === 0) content = <SelectionHint model={props.model} compact={props.compact} />;
  else if (selection.length === 1) content = <CommitDetailsView {...props} sha={selection[0]!} />;
  else content = <SelectionDetails key={`${props.repoId}:${selectionKey}`} {...props} />;
  return <div className={styles.root}>{content}</div>;
}

/** What the pane says with nothing selected: how to select, and what dragging does. */
function SelectionHint({ model, compact }: { model: LogModel; compact?: boolean }) {
  // A repository without commits: its first commit is what there is to make.
  const fresh = model.refs.head.unborn && model.refs.refs.length === 0;
  if (compact)
    return (
      <div className={styles.hintLine}>
        <Icon name={fresh ? 'git-commit' : 'info'} />
        <span>
          {fresh
            ? 'No commits yet — stage files and make the first commit.'
            : 'Select a commit to see its changes.'}
        </span>
      </div>
    );
  if (fresh)
    return (
      <div className={styles.hint}>
        <EmptyState
          compact
          title="No commits yet"
          description={
            model.hasWorkingTreeRow ? (
              <>
                Select <strong>Uncommitted changes</strong>, stage files and make the first commit.
              </>
            ) : (
              'Add files, stage them and make the first commit.'
            )
          }
        />
      </div>
    );
  return (
    <div className={styles.hint}>
      <EmptyState
        compact
        title="Nothing selected"
        description={
          <>
            Select a commit to see its changes.
            <br />
            Select two or more to review their changes together or individually, or compare snapshots.
          </>
        }
      />
      <dl className={styles.keys}>
        <dt>
          Click or <ArrowKey arrow="up" /> <span className="visually-hidden">or </span>
          <ArrowKey arrow="down" />
        </dt>
        <dd>Select a commit</dd>
        <dt>Ctrl+Click</dt>
        <dd>Add to the selection</dd>
        <dt>Shift+Click or drag</dt>
        <dd>Select a range</dd>
        <dt>
          <ArrowKey arrow="left" />
        </dt>
        <dd>Go to a child</dd>
        <dt>
          <ArrowKey arrow="right" />
        </dt>
        <dd>Go to the first parent</dd>
        <dt>Enter</dt>
        <dd>Open all changes</dd>
        <dt>Drag a branch pill</dt>
        <dd>Move, merge or rebase it</dd>
        <dt>Drag selected commits</dt>
        <dd>Squash them or cherry-pick them</dd>
        <dt>Drag Uncommitted changes</dt>
        <dd>Amend a commit with them</dd>
      </dl>
    </div>
  );
}

// ---- one commit -----------------------------------------------------------------------------

/**
 * In a file, folder or line history view: whether a changed file is (in) what the view follows.
 * A file followed across renames is the one under the name it had in the commit.
 */
function followed(model: LogModel): ((file: ChangedFile) => boolean) | undefined {
  const view = model.view;
  const paths = view.lines ? [view.lines.path] : [...(view.paths ?? []), ...(model.earlierNames ?? [])];
  if (paths.length === 0) return undefined;
  return (file) =>
    paths.some(
      (path) =>
        file.path === path || file.oldPath === path || file.path.startsWith(`${path.replace(/\/$/, '')}/`),
    );
}

/** What a search found a commit by, where it did: its marks, and what git knows of them. */
function useFoundIn(search: FoundCommits | undefined, repoId: string, sha: string) {
  const marks = search?.shas.has(sha) ? search.marks : undefined;
  useEffect(() => {
    marks?.wantDetail({ repoId, sha });
    return () => marks?.wantDetail(undefined);
  }, [marks, repoId, sha]);
  const match = useSyncExternalStore(marks?.subscribe ?? never, () => marks?.of(sha));
  const files = useMemo<FileMatches | undefined>(
    () =>
      marks && {
        path: marks.matcher.path,
        lines: new Map(match?.changed?.map((line) => [line.path, line])),
      },
    [marks, match],
  );
  return { marks, files };
}

const never = () => () => undefined;

function Identity({
  meta,
  verb,
  stats,
  compact,
  found,
}: {
  meta: CommitMeta;
  verb: 'authored' | 'committed';
  compact?: boolean;
  /** Offers the person's statistics (in the repository's own log). */
  stats?: boolean;
  /** Marks what a search matched in the author. */
  found?: SearchMarks;
}) {
  const name = verb === 'authored' ? meta.author : meta.committer;
  const email = verb === 'authored' ? meta.authorEmail : meta.committerEmail;
  const time = verb === 'authored' ? meta.authorTime : meta.committerTime;
  const marks = found?.matcher.author(name, email);
  // In short, the address stands in for the name where it is all that a search matched.
  const byEmail = compact && !!marks && marks.name.length === 0 && marks.email.length > 0;
  const shown = name && !byEmail ? name : email;
  return (
    <div className={styles.identity}>
      <Avatar name={name} email={email} size={compact ? 20 : verb === 'authored' ? 26 : 18} />
      <div className={styles.identityText}>
        <span className={styles.person} title={`${name} <${email}>`}>
          <strong>
            <Marked text={shown} marks={shown === email ? marks?.email : marks?.name} />
          </strong>
          {!compact && name ? (
            <span className={styles.email}>
              {' '}
              <Marked text={email} marks={marks?.email} />
            </span>
          ) : null}
        </span>
        <span className={styles.when} title={absoluteTime(time)}>
          {compact ? null : `${verb} `}
          {relativeLong(time)}
        </span>
      </div>
      {stats ? (
        <IconButton
          icon={STATS_ICON}
          label={`Statistics for ${name || email}`}
          small
          onClick={() => openStats({ author: name.trim() || `<${email}>` })}
        />
      ) : null}
    </div>
  );
}

function CommitHeader({
  repoId,
  meta,
  model,
  onReveal,
  stats,
  hosts,
  autolinks,
  found,
}: {
  repoId: string;
  meta: CommitMeta;
  model: LogModel;
  onReveal: (sha: string) => void;
  /** Offers the author's statistics. */
  stats?: boolean;
  /** The repository's code hosts (see useCodeHosts). */
  hosts: readonly CodeHost[] | undefined;
  autolinks: readonly Autolink[];
  /** Marks what a search matched. */
  found?: SearchMarks;
}) {
  const refs = model.refsAt(model.rowOf(meta.sha)) ?? [];
  const containment = useContainedIn(repoId, model, meta.sha);
  const committedSeparately = committedByOther(meta) || Math.abs(meta.committerTime - meta.authorTime) > 60;
  const [expanded, setExpanded] = useState(false);
  // In short, one shows: that which a search named, or a tag.
  const primary =
    refs.find((ref) => found?.matcher.ref(ref.short)) ?? refs.find((ref) => ref.kind === 'tag') ?? refs[0];
  const subjectMarks = useMemo(() => found?.matcher.message(meta.subject), [found, meta.subject]);
  const hashMarks = found?.matcher.hash(meta.sha);
  const hash = hosts?.length ? (
    <HashCard sha={meta.sha} hosts={hosts} containment={containment} marks={hashMarks} />
  ) : (
    <ShaChip sha={meta.sha} marks={hashMarks} />
  );
  return (
    <header className={styles.commitHeader} data-expanded={expanded || undefined}>
      <div className={styles.titleRow}>
        <h2 className={styles.subject} title={meta.subject}>
          {meta.subject ? (
            <MessageText text={meta.subject} host={hosts?.[0]} autolinks={autolinks} marks={subjectMarks} />
          ) : (
            <em>(no message)</em>
          )}
        </h2>
        <button
          type="button"
          className={styles.detailsToggle}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          Details <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
        </button>
      </div>
      <div className={styles.byline}>
        <Identity meta={meta} verb="authored" stats={stats} compact={!expanded} found={found} />
        {!expanded ? hash : null}
      </div>
      {expanded ? (
        <>
          {committedSeparately ? <Identity meta={meta} verb="committed" /> : null}
          <div className={styles.chips}>
            {hash}
            {meta.parents.map((parent, index) => (
              <span key={parent} className={styles.parent}>
                <span className={styles.parentLabel}>
                  {meta.parents.length > 1 ? `parent ${index + 1}` : 'parent'}
                </span>
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => onReveal(parent)}
                  title="Go to parent"
                >
                  {shortSha(parent)}
                </button>
              </span>
            ))}
          </div>
          <RefPills refs={refs} matches={found?.matcher.ref} />
          <TagNotes repoId={repoId} refs={refs} />
        </>
      ) : null}
      {meta.signed ? <SignatureLine repoId={repoId} kind="commit" object={meta.sha} /> : null}
      <ContainedIn model={model} containment={containment} onReveal={onReveal}>
        {!expanded && primary ? <RefPills refs={[primary]} matches={found?.matcher.ref} /> : null}
      </ContainedIn>
    </header>
  );
}

function CommitDetailsView({
  repoId,
  model,
  sha,
  onReveal,
  scope,
  search,
}: DetailsPaneProps & { sha: string }) {
  const host = useHost();
  const hosts = useCodeHosts(repoId);
  const autolinks = useApp((state) => state.settings.links.autolinks);
  const details = useCommitDetails(host.rpc, repoId, sha);
  const current = details.data?.sha === sha ? details.data : undefined;
  const meta = current ?? model.metaOf(sha);
  const shown = useFilesChoice();
  const [fileFilter, setFileFilter] = useState('');
  const { marks: found, files: fileMatches } = useFoundIn(search, repoId, sha);
  const body = current?.body ?? '';
  const bodyMarks = useMemo(() => found?.matcher.message(body), [found, body]);
  if (!meta) return details.error ? <ErrorLine error={details.error} /> : <LoadingLine />;
  const base = current?.diffBase;
  const files = current?.files ?? [];
  const stats = totals(files);
  const isMerge = meta.parents.length > 1;
  // Every file as of the commit, in place of those it changed.
  const allFiles = shown === 'all';
  return (
    <div className={styles.scroll}>
      <CommitHeader
        key={`${repoId}:${sha}`}
        repoId={repoId}
        meta={meta}
        model={model}
        onReveal={onReveal}
        stats={!scope}
        hosts={hosts}
        autolinks={autolinks}
        found={found}
      />
      {body ? (
        <FoldedMessage
          text={body}
          className={styles.body}
          openAt={bodyMarks?.length ? `${sha}:${bodyMarks[0]![0]}` : undefined}
        >
          {(text) => <MessageText text={text} host={hosts?.[0]} autolinks={autolinks} marks={bodyMarks} />}
        </FoldedMessage>
      ) : null}
      {isMerge ? (
        <Notice icon="git-merge">
          Merge commit — changes are shown against the first parent ({shortSha(meta.parents[0]!)}).
        </Notice>
      ) : null}
      <Section
        title={<FilesSwitch />}
        count={current && !allFiles ? files.length : undefined}
        stats={current && !allFiles ? stats : undefined}
        actions={
          allFiles ? (
            <TreeFilter value={fileFilter} onChange={setFileFilter} />
          ) : (
            <>
              <TreeToggle />
              <ActionButton
                icon="diff-multiple"
                label="Open all"
                collapsible="narrow"
                title="Open all changes in a multi-file diff"
                disabled={files.length === 0}
                onClick={() =>
                  openAllDiffs(host.rpc, repoId, `${shortSha(sha)} ${meta.subject}`, files, base, sha)
                }
              />
            </>
          )
        }
      >
        {allFiles ? (
          <TreeBrowser
            repoId={repoId}
            sha={sha}
            base={base}
            changed={files}
            query={fileFilter}
            model={model}
            scope={scope}
          />
        ) : current ? (
          <FileList
            files={files}
            emptyText="This commit changes no files."
            emphasize={followed(model)}
            matches={fileMatches}
            onOpen={(file) => openFileDiff(host.rpc, repoId, file, base, sha)}
            onContextMenu={(file, event) =>
              fileMenu(
                file,
                event,
                () => openFileDiff(host.rpc, repoId, file, base, sha),
                commitFileEntries(repoId, file, sha, base, scope),
                scope,
                fileLinkEntries({ rpc: host.rpc, repoId, model }, file, sha, base),
              )
            }
          />
        ) : details.error ? (
          <ErrorLine error={details.error} />
        ) : (
          <LoadingLine text="Loading changes…" />
        )}
      </Section>
    </div>
  );
}

// ---- uncommitted changes --------------------------------------------------------------------

/** The lists files go to from each one, the likeliest first. */
const OTHER_LISTS: Record<ChangeGroup, readonly ChangeGroup[]> = {
  conflicts: ['staged', 'changes', 'untracked'],
  staged: ['changes', 'untracked', 'conflicts'],
  changes: ['staged', 'untracked', 'conflicts'],
  untracked: ['staged', 'changes', 'conflicts'],
};

/**
 * Keeps the keyboard's place when a whole list goes with focus in it (Stage all, or its last file
 * staged): the title of the list its files went to gets it. Within a list, FileList sees to it.
 */
function useFocusInLists(data: WorktreeChanges | undefined) {
  const listsRef = useRef<HTMLDivElement>(null);
  const focused = useRef<ChangeGroup | undefined>(undefined);
  useLayoutEffect(() => {
    if (!focused.current || document.activeElement !== document.body) return;
    const title = (kind: ChangeGroup) =>
      listsRef.current?.querySelector<HTMLElement>(`[data-group="${kind}"] [data-title]`);
    if (title(focused.current)) return;
    for (const kind of OTHER_LISTS[focused.current]) {
      const heading = title(kind);
      if (heading) return heading.focus();
    }
  }, [data]);
  return {
    listsRef,
    onFocus: ({ target }: FocusEvent<HTMLElement>) => {
      const group = target.closest<HTMLElement>('[data-group]')?.dataset.group;
      focused.current = target.matches(':focus-visible') ? (group as ChangeGroup | undefined) : undefined;
    },
    onBlur: () => (focused.current = undefined),
  };
}

function WorkingTreeDetails({ repoId, model }: DetailsPaneProps) {
  const host = useHost();
  const tree = model.workingTree;
  // Re-query whenever the counts change (the log refreshes them on every edit), and when lines
  // are staged (the counts may stay the same).
  const filesVersion = useRepoVersion(host.rpc, repoId, ['index', 'worktree']);
  const key = `${repoId}:${model.id}:${JSON.stringify(tree)}:${filesVersion}`;
  const changes = useQuery(key, (signal) => host.rpc.call('repo.worktreeChanges', { repoId }, { signal }));
  // Measure the whole pane. Folding the form also shortens the header, changing the file area.
  const [workRef, { height }] = usePanelSize();
  const { expansion, isExpanded } = useInlineDiffs(repoId);
  const stashVersion = useRepoVersion(host.rpc, repoId, ['stash']);
  const stashes = useQuery(`${repoId}:stashes:${stashVersion}`, () =>
    host.rpc.call('stash.list', { repoId }),
  );
  const stashCount = stashes.data?.length ?? 0;
  const data = changes.data;
  const head = model.refs.head;
  const headRev = head.unborn ? undefined : 'HEAD';

  const { listsRef, ...focusProps } = useFocusInLists(data);

  const call = (method: 'index.stage' | 'index.unstage', paths: string[]) =>
    void changeIndex(repoId, host.rpc.call(method, { repoId, paths })).catch((error: unknown) =>
      toast(method === 'index.unstage' ? 'Could not unstage' : 'Could not stage', {
        kind: 'error',
        detail: errorText(error),
      }),
    );
  // A file to mark as resolved that still has conflicts marked: asked above the list, until the
  // file is off it.
  const [asked, setAsked] = useState<{ file: ConflictsLeft; from: Element | null }>();
  if (asked && data && !data.conflicted.some((file) => file.path === asked.file.path)) setAsked(undefined);
  const markResolved = (path: string, anyway = false) => {
    void changeIndex(repoId, host.rpc.call('conflict.markResolved', { repoId, paths: [path], anyway })).then(
      ({ left }) => {
        if (left[0]) setAsked({ file: left[0], from: document.activeElement });
      },
      (error: unknown) => toast('Could not mark it resolved', { kind: 'error', detail: errorText(error) }),
    );
  };
  const stage = (paths: string[]) => call('index.stage', paths);
  const unstage = (paths: string[]) => call('index.unstage', paths);
  const discard = (paths: string[]) => void runOperation({ kind: 'discard', paths });

  const groups: {
    kind: ChangeGroup;
    title: string;
    files: readonly ChangedFile[];
    base: string | undefined;
    target: string;
    allTitle: string;
  }[] = data
    ? [
        {
          kind: 'conflicts',
          title: 'Conflicts',
          files: data.conflicted,
          base: headRev,
          target: 'WORKTREE',
          allTitle: 'Conflicts',
        },
        {
          kind: 'staged',
          title: 'Staged',
          files: data.staged,
          base: headRev,
          target: 'INDEX',
          allTitle: 'Staged changes',
        },
        {
          kind: 'changes',
          title: 'Changes',
          files: data.unstaged,
          base: 'INDEX',
          target: 'WORKTREE',
          allTitle: 'Unstaged changes',
        },
        {
          kind: 'untracked',
          title: 'Untracked',
          files: data.untracked,
          base: undefined,
          target: 'WORKTREE',
          allTitle: 'Untracked files',
        },
      ]
    : [];
  // Check the files themselves: expanded rows can be outside a windowed list,
  // and a staged file can disappear from its group without being collapsed.
  const inspecting =
    height > 0 &&
    height <= 300 &&
    groups.some(
      ({ kind, files }) =>
        kind !== 'conflicts' && files.some((file) => !file.submodule && isExpanded(kind, file)),
    );
  const all = data ? [...data.conflicted, ...data.staged, ...data.unstaged] : [];

  const fileActions = (kind: ChangeGroup) => (file: ChangedFile) => {
    // Each button names its file for screen readers (every row has the same buttons).
    const path = file.path;
    switch (kind) {
      case 'staged':
        return (
          <FileAction
            icon="remove"
            label="Unstage"
            name={`Unstage ${path}`}
            onClick={() => unstage([path])}
          />
        );
      case 'changes':
      case 'untracked':
        if (kind === 'changes' && file.submodule)
          return <SubmoduleFileActions repoId={repoId} file={file} onStage={() => stage([path])} />;
        return <FileAction icon="add" label="Stage" name={`Stage ${path}`} onClick={() => stage([path])} />;
      case 'conflicts':
        return (
          <FileAction
            icon="check"
            label="Mark resolved (stage)"
            name={`Mark ${path} resolved (stage)`}
            onClick={() => markResolved(path)}
          />
        );
    }
  };

  const groupActions = (kind: ChangeGroup, files: readonly ChangedFile[]) => {
    const paths = files.map((file) => file.path);
    switch (kind) {
      case 'staged':
        return <ActionButton icon="remove" label="Unstage all" onClick={() => unstage(paths)} />;
      case 'changes':
        return (
          <>
            <ActionButton
              icon="discard"
              label="Discard all…"
              title="Discard all unstaged changes (Undo brings them back)"
              collapsible
              // Submodules are not discarded like files (updating one puts it back).
              disabled={files.every((file) => file.submodule)}
              onClick={() => discard(files.filter((file) => !file.submodule).map((file) => file.path))}
            />
            {/* A submodule whose folder is gone is checked out again, not staged as removed. */}
            <ActionButton
              icon="add"
              label="Stage all"
              onClick={() =>
                stage(
                  files.filter((file) => !(file.submodule && file.status === 'D')).map((file) => file.path),
                )
              }
            />
          </>
        );
      case 'untracked':
        return (
          <>
            <ActionButton
              icon="trash"
              label="Clean…"
              title="Delete the files git does not track, after listing them (git clean)"
              collapsible
              onClick={() => void runOperation({ kind: 'clean' })}
            />
            <ActionButton icon="add" label="Stage all" onClick={() => stage(paths)} />
          </>
        );
      default:
        return null;
    }
  };

  const repo = useApp((state) => state.repos.find((item) => item.id === repoId)?.name);
  const branch = head.detached
    ? 'Detached HEAD'
    : head.branch && head.unborn
      ? `No commits yet on ${head.branch}`
      : head.branch
        ? `on ${head.branch}`
        : '';
  const counts = tree ? workingTreeCounts(tree).join(', ') : '';

  return (
    <div ref={workRef} className={styles.root} data-worktree>
      <header className={styles.workHeader}>
        <div className={styles.workTitle}>
          <h2 aria-label="Uncommitted changes">Changes</h2>
          <span title={repo}>{repo}</span>
          <span title={branch}>{branch}</span>
        </div>
        <div className={styles.workCounts} title={counts}>
          {counts}
        </div>
        <div className={styles.workActions}>
          <ActionButton
            icon="diff-multiple"
            label="Open diff"
            collapsible="narrow"
            disabled={all.length === 0}
            title="Every change since HEAD (staged and unstaged) in a multi-file diff"
            onClick={() =>
              openAllDiffs(
                host.rpc,
                repoId,
                'Uncommitted changes',
                // One entry per path: staged and unstaged edits of a file collapse into HEAD ↔ disk.
                [...new Map(all.map((file) => [file.path, file])).values()],
                headRev,
                'WORKTREE',
              )
            }
          />
          <ActionButton
            icon="git-stash"
            label="Stash…"
            collapsible="narrow"
            title="Set these changes aside on the stash list (git stash push)"
            disabled={
              !data || (all.length === 0 && data.untracked.length === 0) || data.conflicted.length > 0
            }
            onClick={() =>
              void runOperation({ kind: 'stashPush', includeUntracked: (data?.untracked.length ?? 0) > 0 })
            }
          />
          {stashCount > 0 ? (
            <ActionButton
              icon="list-unordered"
              label={`${stashCount} stash${stashCount === 1 ? '' : 'es'}`}
              collapsible
              title="Show the stash list"
              onClick={showStashes}
            />
          ) : null}
        </div>
      </header>
      <div className={styles.workingTree} data-inspecting={inspecting || undefined}>
        <div className={styles.changes} ref={listsRef} {...focusProps}>
          {!data ? (
            changes.error ? (
              <ErrorLine error={changes.error} />
            ) : (
              <LoadingLine />
            )
          ) : (
            groups
              .filter((group) => group.files.length > 0)
              .map((group) => (
                <Section
                  key={group.title}
                  group={group.kind}
                  title={group.title}
                  count={group.files.length}
                  stats={group.kind === 'untracked' ? undefined : totals(group.files)}
                  actions={
                    <>
                      {groupActions(group.kind, group.files)}
                      <ActionButton
                        icon="diff-multiple"
                        label="Open all"
                        title={`Open the ${group.allTitle.toLowerCase()} in a multi-file diff`}
                        collapsible
                        onClick={() =>
                          openAllDiffs(
                            host.rpc,
                            repoId,
                            group.allTitle,
                            group.files,
                            group.base,
                            group.target,
                          )
                        }
                      />
                    </>
                  }
                >
                  {group.kind === 'conflicts' && asked ? (
                    <ConflictsLeftQuestion
                      file={asked.file}
                      onOpen={() => {
                        setAsked(undefined);
                        void host.rpc.call('file.open', { repoId, path: asked.file.path });
                      }}
                      onMark={() => markResolved(asked.file.path, true)}
                      onCancel={() => {
                        setAsked(undefined);
                        if (asked.from instanceof HTMLElement) asked.from.focus();
                      }}
                    />
                  ) : null}
                  <FileList
                    files={group.files}
                    untracked={group.kind === 'untracked'}
                    onOpen={(file) => openFileDiff(host.rpc, repoId, file, group.base, group.target)}
                    onContextMenu={(file, event) =>
                      worktreeFileMenu(
                        repoId,
                        file,
                        group.kind,
                        event,
                        () => openFileDiff(host.rpc, repoId, file, group.base, group.target),
                        {
                          stage,
                          unstage,
                          discard,
                          markResolved,
                        },
                      )
                    }
                    actions={fileActions(group.kind)}
                    expansion={
                      group.kind === 'conflicts'
                        ? undefined
                        : expansion(group.kind, (file) =>
                            openFileDiff(host.rpc, repoId, file, group.base, group.target),
                          )
                    }
                  />
                </Section>
              ))
          )}
          {data && all.length === 0 && data.untracked.length === 0 ? (
            <Notice>The working tree is clean.</Notice>
          ) : null}
        </div>
        <CommitBox
          inspecting={inspecting}
          repoId={repoId}
          branch={head.branch}
          head={head.sha}
          staged={data?.staged.length ?? tree?.staged ?? 0}
          conflicted={data?.conflicted.length ?? tree?.conflicted ?? 0}
          refreshing={changes.loading}
        />
      </div>
    </div>
  );
}
