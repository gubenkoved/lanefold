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
import { LoadingState } from '../../components/LoadingState';
import { Marked } from '../../components/Marked';
import { NAMES } from '../../components/names';
import { usePanelSize } from '../../components/usePanelSize';
import { toast } from '../../components/Toast';
import { absoluteTime, committedByOther, isWorkingTreeSha, relativeLong, shortSha } from '../../graph/format';
import type { GraphView } from '../../graph/GraphView';
import type { LogModel } from '../../graph/logModel';
import type { FoundCommits, SearchMarks } from '../../graph/searchMarks';
import { useHost } from '../../hostContext';
import { useCodeHosts } from '../../state/codeHosts';
import { changeIndex } from '../../state/indexChanges';
import { useNoteChangesShown } from '../../state/changesShown';
import { runOperation, useOperations } from '../../state/operations';
import { useCommitDetails, useQuery, useRepoVersion } from '../../state/queries';
import { useApp } from '../../state/store';
import { ConflictFiles } from '../ops/ConflictFiles';
import { ConflictsLeftQuestion } from '../ops/ConflictsLeft';
import { openStats, STATS_ICON } from '../stats/statsTab';
import { fileLinkEntries } from './codeLinks';
import { CommitBox } from './CommitBox';
import { ContainedIn, useContainedIn } from './ContainedIn';
import { openAllDiffs, openFileDiff } from './diffActions';
import { FileAction, FileList, totals, TreeToggle, type FileMatches } from './FileList';
import {
  commitFileEntries,
  fileHistoryEntries,
  fileMenu,
  openChangesEntry,
  type FileMenuScope,
} from './fileMenus';
import { followed } from './followed';
import { HashCard } from './HashCard';
import { useInlineDiffs } from './InlineDiff';
import { historyFrom } from './logMenus';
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
import { usePreviews } from './usePreviews';
import {
  discardable,
  stageable,
  worktreeFileMenu,
  worktreeGroupMenu,
  type ChangeGroup,
  type WorktreeGroup,
} from './worktreeFileMenu';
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
  const previews = usePreviews(repoId, current?.diffBase, sha);
  if (!meta)
    return details.error ? <ErrorLine error={details.error} /> : <LoadingState text="Loading the commit…" />;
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
                {...NAMES.openAll}
                collapsible="narrow"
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
            expansion={previews}
            onOpen={(file) => openFileDiff(host.rpc, repoId, file, base, sha)}
            onContextMenu={(file, event) =>
              fileMenu(
                file,
                event,
                () => openFileDiff(host.rpc, repoId, file, base, sha),
                commitFileEntries(repoId, file, sha, base, scope),
                {
                  scope,
                  links: fileLinkEntries({ rpc: host.rpc, repoId, model }, file, sha, base),
                  from: historyFrom(model, repoId, sha, scope?.refs),
                },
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
  // Measure the whole pane: folding the form changes the room for the files.
  const [workRef, { height }] = usePanelSize();
  const { expansion, isExpanded } = useInlineDiffs(repoId);
  const data = changes.data;
  const head = model.refs.head;
  const headRev = head.unborn ? undefined : 'HEAD';

  const { listsRef, ...focusProps } = useFocusInLists(data);

  // While git is stopped on files they have a list of their own, with those resolved since.
  const noteShown = useNoteChangesShown(repoId);
  const active = useApp((state) => state.activeRepoId === repoId);
  const stopped = useOperations(({ opState }) =>
    active && !opState?.running && opState?.files?.length ? opState : undefined,
  );
  /** What the menu of one of those files has besides the ways to settle it. */
  const conflictFileEntries = (path: string) => {
    const file = [...(data?.conflicted ?? []), ...(data?.staged ?? [])].find((one) => one.path === path);
    return [
      ...(file ? [openChangesEntry(() => openFileDiff(host.rpc, repoId, file, headRev, 'WORKTREE'))] : []),
      ...fileHistoryEntries(file ?? { path, status: 'M', additions: 0, deletions: 0, binary: false }),
    ];
  };

  const call = (method: 'index.stage' | 'index.unstage', paths: string[]) =>
    void changeIndex(repoId, host.rpc.call(method, { repoId, paths })).catch((error: unknown) =>
      toast(method === 'index.unstage' ? 'Could not unstage' : 'Could not stage', {
        kind: 'error',
        detail: errorText(error),
      }),
    );
  // Conflicts of no stop Lanefold knows (left while bisecting, say) are files like the others.
  // One to mark as resolved that still has conflicts marked: asked above the list, until the file
  // is off it.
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

  const groups: (WorktreeGroup & {
    readonly base: string | undefined;
    readonly target: string;
  })[] = data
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

  // Why nothing can be stashed now, if so.
  const stashable = data ? all.length + data.untracked.length : (tree?.files ?? 0);
  const unstashable =
    (data?.conflicted.length ?? tree?.conflicted ?? 0) > 0
      ? 'Resolve the conflicts first'
      : stashable === 0
        ? 'There are no changes to stash'
        : head.unborn
          ? 'There is nothing to stash on yet: make a first commit'
          : undefined;
  const openGroup = ({ allTitle, files, base, target }: (typeof groups)[number]) =>
    openAllDiffs(host.rpc, repoId, allTitle, files, base, target);

  // What is done most has a box around it. The rest stands beside it, always in sight.
  const groupActions = (group: (typeof groups)[number]) => {
    const { kind, files } = group;
    return (
      <>
        {kind === 'changes' ? (
          <ActionButton
            icon={NAMES.discard.icon}
            label="Discard all…"
            title="Discard all unstaged changes (Undo brings them back)"
            quiet
            collapsible
            disabled={discardable(files).length === 0}
            onClick={() => discard(discardable(files))}
          />
        ) : kind === 'untracked' ? (
          <ActionButton
            icon="trash"
            label="Clean…"
            title="Delete the files git does not track, after listing them (git clean)"
            quiet
            collapsible
            onClick={() => void runOperation({ kind: 'clean' })}
          />
        ) : null}
        <ActionButton
          {...NAMES.openAll}
          title={`Open the ${group.allTitle.toLowerCase()} in a multi-file diff`}
          quiet
          collapsible
          onClick={() => openGroup(group)}
        />
        {kind === 'staged' ? (
          <ActionButton
            icon="remove"
            label="Unstage all"
            onClick={() => unstage(files.map((file) => file.path))}
          />
        ) : kind === 'conflicts' ? null : (
          <ActionButton icon="add" label="Stage all" onClick={() => stage(stageable(files))} />
        )}
      </>
    );
  };

  return (
    <div ref={workRef} className={styles.root} data-worktree>
      <h2 className="visually-hidden">Uncommitted changes</h2>
      <div ref={noteShown} className={styles.workingTree} data-inspecting={inspecting || undefined}>
        <div className={styles.changes} ref={listsRef} {...focusProps}>
          {!data ? (
            changes.error ? (
              <ErrorLine error={changes.error} />
            ) : (
              <LoadingState text="Loading changes…" />
            )
          ) : (
            <>
              {stopped ? (
                <Section
                  group="conflicts"
                  title="Conflicts"
                  count={stopped.files!.length}
                  onMenu={(at) => {
                    const group = groups.find(({ kind }) => kind === 'conflicts');
                    if (group?.files.length)
                      worktreeGroupMenu(group, at, () => openGroup(group), unstashable, {
                        stage,
                        unstage,
                        discard,
                      });
                  }}
                >
                  <ConflictFiles repoId={repoId} state={stopped} more={conflictFileEntries} />
                </Section>
              ) : null}
              {groups
                .filter((group) => group.files.length > 0 && !(stopped && group.kind === 'conflicts'))
                .map((group) => (
                  <Section
                    key={group.title}
                    group={group.kind}
                    title={group.title}
                    count={group.files.length}
                    stats={group.kind === 'untracked' ? undefined : totals(group.files)}
                    actions={groupActions(group)}
                    onMenu={(at) =>
                      worktreeGroupMenu(group, at, () => openGroup(group), unstashable, {
                        stage,
                        unstage,
                        discard,
                      })
                    }
                  >
                    {group.kind === 'conflicts' && asked ? (
                      <ConflictsLeftQuestion
                        file={asked.file}
                        onOpen={() => {
                          setAsked(undefined);
                          void host.rpc.call('file.open', { repoId, path: asked.file.path });
                        }}
                        onMark={() => {
                          // The question goes with the file: its list goes on with the next one.
                          if (asked.from instanceof HTMLElement) asked.from.focus();
                          markResolved(asked.file.path, true);
                        }}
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
                ))}
            </>
          )}
          {data && !stopped && all.length === 0 && data.untracked.length === 0 ? (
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
          stash={{
            blocked: unstashable,
            run: () =>
              void runOperation({
                kind: 'stashPush',
                includeUntracked: (data?.untracked.length ?? tree?.untracked ?? 0) > 0,
              }),
          }}
        />
      </div>
    </div>
  );
}
