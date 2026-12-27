import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type {
  PairedCommit,
  RewriteComparison,
  RewriteFile,
  RewritePair,
  RewritePairDetails,
} from '../../../shared/models';
import { errorText } from '../../bridge/errorText';
import type { HostRpc } from '../../bridge/host';
import { EmptyState } from '../../components/EmptyState';
import { FoldedMessage } from '../../components/FoldedMessage';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { LoadingState } from '../../components/LoadingState';
import { useColumnSplit } from '../../components/useColumnSplit';
import shared from '../../graph/Column.module.css';
import { usePanelSize } from '../../components/usePanelSize';
import { openMenu, pointOf, type MenuEntry } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { Splitter } from '../../components/Splitter';
import { toast } from '../../components/Toast';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { runOperation } from '../../state/operations';
import { fetchCommitDetails, useCommitDetails, useQuery, useRepoVersion } from '../../state/queries';
import { showInLog } from '../../state/store';
import { revLabel, type CompareConfig } from '../../state/tabs';
import { diffTitle, openAllDiffs, openFileDiff } from '../log/diffActions';
import { FileList, totals, TreeToggle } from '../log/FileList';
import { commitFileEntries, fileMenu } from '../log/fileMenus';
import { ActionButton, copyWithToast, ErrorLine, LoadingLine, Section, ShaChip } from '../log/parts';
import styles from './RewriteCompare.module.css';
import { inlinePath, pathLabel } from '../../components/PathText';
import {
  basisText,
  comparisonNotes,
  countsText,
  diffLines,
  pairLabel,
  STATUS_TEXT,
  statusSentence,
} from './rewriteText';

/** What tells a pair from the others: its two commits. */
const pairKey = (pair: RewritePair) => `${pair.old?.sha ?? ''}:${pair.new?.sha ?? ''}`;

/** The commit after to go to: the one it became, or the one it was folded into. */
const commitNow = (pair: RewritePair) => pair.new ?? pair.into;

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const folder = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);

/**
 * Opens what each commit of a pair changed in a file, the two patches side by side: how the
 * rewrite changed the commit's change. A file only one of them changes shows against nothing.
 */
function openPatches(rpc: HostRpc, repoId: string, file: RewriteFile, old: string, now: string): void {
  const path = (file.new ?? file.old)!.path;
  rpc
    .call('diff.open', {
      repoId,
      title: `${fileName(path)} (patches ${diffTitle(shortSha(old), shortSha(now))})`,
      left: file.old ? { path: file.old.path, rev: old, patch: true } : undefined,
      right: file.new ? { path: file.new.path, rev: now, patch: true } : undefined,
    })
    .catch((error: unknown) => toast('Could not open the diff', { kind: 'error', detail: errorText(error) }));
}

/** Opens one commit's own change to a file, as its details would. */
function openOwnChange(rpc: HostRpc, repoId: string, sha: string, path: string): void {
  fetchCommitDetails(rpc, repoId, sha).then(
    (details) => {
      const file = details.files.find((changed) => changed.path === path);
      if (file) openFileDiff(rpc, repoId, file, details.diffBase, sha);
    },
    (error: unknown) => toast('Could not open the diff', { kind: 'error', detail: errorText(error) }),
  );
}

function pairMenu(repoId: string, pair: RewritePair): MenuEntry[] {
  const { old, new: now } = pair;
  const target = commitNow(pair);
  return [
    {
      id: 'reveal',
      ...NAMES.showInGraph,
      disabled: !target,
      reason: 'It is not among the commits after',
      onSelect: () => target && showInLog(repoId, target.sha),
    },
    // The way back to a commit as it was: a branch on it.
    ...(old && old.sha !== now?.sha
      ? ([
          {
            id: 'branch',
            label: 'New branch at the commit before…',
            icon: 'git-branch-create',
            hint: `git switch -c <name> ${shortSha(old.sha)}`,
            onSelect: () =>
              void runOperation({ kind: 'createBranch', name: '', at: old.sha, checkout: true }),
          },
        ] satisfies MenuEntry[])
      : []),
    { kind: 'separator' },
    ...(old
      ? ([
          {
            id: 'copy-old',
            label: now ? 'Copy the hash before' : 'Copy commit hash',
            icon: 'copy',
            onSelect: () => void copyWithToast(old.sha, 'hash'),
          },
        ] satisfies MenuEntry[])
      : []),
    ...(now && now.sha !== old?.sha
      ? ([
          {
            id: 'copy-new',
            label: old ? 'Copy the hash after' : 'Copy commit hash',
            icon: 'copy',
            onSelect: () => void copyWithToast(now.sha, 'hash'),
          },
        ] satisfies MenuEntry[])
      : []),
  ];
}

/**
 * A commit of one side in a row: its hash and subject, or a dash where the side has none.
 * `holds`: it is not what became of the commit before, but what that was folded into.
 */
function Side({
  commit,
  side,
  holds,
}: {
  commit: PairedCommit | undefined;
  side: 'before' | 'after';
  holds?: boolean;
}) {
  return (
    <span className={styles.commit} data-holds={holds || undefined}>
      <span className={styles.sideTag}>{side}</span>
      {commit ? (
        <>
          <code className={styles.hash}>{shortSha(commit.sha)}</code>
          <span className={styles.subject}>{commit.subject || <em>(no message)</em>}</span>
        </>
      ) : (
        <span className={styles.absent}>—</span>
      )}
    </span>
  );
}

/** Two messages as one text: the lines that went and those that came. */
function MessageDiff({ old, now }: { old: string; now: string }) {
  const lines = useMemo(() => diffLines(old, now), [old, now]);
  return (
    <div className={styles.message} role="group" aria-label="The message before and after">
      {lines.map((line, index) => (
        <div key={index} className={styles.messageLine} data-kind={line.kind}>
          <span className={styles.sign} aria-hidden="true">
            {line.kind === 'removed' ? '−' : line.kind === 'added' ? '+' : ''}
          </span>
          <span className="visually-hidden">
            {line.kind === 'removed' ? 'Before: ' : line.kind === 'added' ? 'After: ' : ''}
          </span>
          <span className={styles.messageText}>{line.text || ' '}</span>
        </div>
      ))}
    </div>
  );
}

/** What differs between the two commits of a pair: the message, the author, files' changes. */
function Differences({ repoId, old, now }: { repoId: string; old: PairedCommit; now: PairedCommit }) {
  const host = useHost();
  const query = useQuery<RewritePairDetails>(`${repoId}:${old.sha}:${now.sha}`, (signal) =>
    host.rpc.call('compare.rewritePair', { repoId, old: old.sha, new: now.sha }, { signal }),
  );
  if (query.error) return <ErrorLine error={query.error} />;
  if (!query.data || query.loading) return <LoadingLine text="Reading the two commits…" />;
  const { message, author, files } = query.data;
  const note = (file: RewriteFile) =>
    file.old && file.new ? 'changed differently' : file.old ? 'only before' : 'only after';
  const menu = (file: RewriteFile, event: MouseEvent) => {
    event.preventDefault();
    openMenu(pointOf(event), [
      {
        id: 'open',
        label: 'Open its change before and after',
        icon: 'diff',
        onSelect: () => openPatches(host.rpc, repoId, file, old.sha, now.sha),
      },
      { kind: 'separator' },
      {
        id: 'open-old',
        label: `Open its changes in ${shortSha(old.sha)}`,
        icon: 'git-commit',
        disabled: !file.old,
        reason: `${shortSha(old.sha)} does not change it`,
        onSelect: () => file.old && openOwnChange(host.rpc, repoId, old.sha, file.old.path),
      },
      {
        id: 'open-new',
        label: `Open its changes in ${shortSha(now.sha)}`,
        icon: 'git-commit',
        disabled: !file.new,
        reason: `${shortSha(now.sha)} does not change it`,
        onSelect: () => file.new && openOwnChange(host.rpc, repoId, now.sha, file.new.path),
      },
      { kind: 'separator' },
      {
        id: 'copy-path',
        label: 'Copy path',
        icon: 'copy',
        onSelect: () => void copyWithToast((file.new ?? file.old)!.path, 'path'),
      },
    ]);
  };
  return (
    <>
      {message ? (
        <Section title="Message">
          <MessageDiff old={message.old} now={message.new} />
        </Section>
      ) : null}
      {author ? (
        <Section title="Author">
          <p className={styles.author}>
            <span className="visually-hidden">Before: </span>
            <span className={styles.was}>{author.old}</span>
            <Icon name="arrow-right" />
            <span className="visually-hidden">After: </span>
            <span>{author.new}</span>
          </p>
        </Section>
      ) : null}
      <Section title="Files whose changes differ" count={files.length}>
        {files.length === 0 ? (
          <p className={styles.same}>
            {message || author
              ? 'Both commits change the same files in the same way.'
              : 'git finds the two different, in something other than their message, author and files’ changes.'}
          </p>
        ) : (
          <ul className={styles.fileList} aria-label="Files whose changes differ">
            {files.map((file) => {
              const path = (file.new ?? file.old)!.path;
              return (
                <li key={path}>
                  <button
                    type="button"
                    className={styles.file}
                    title={`${pathLabel(path)}: open its change in ${shortSha(old.sha)} and in ${shortSha(now.sha)}, side by side`}
                    onClick={() => openPatches(host.rpc, repoId, file, old.sha, now.sha)}
                    onContextMenu={(event) => menu(file, event)}
                  >
                    <Icon
                      name={file.old && file.new ? 'diff-modified' : file.old ? 'diff-removed' : 'diff-added'}
                      className={styles.fileIcon}
                    />
                    <span className={styles.fileName}>{inlinePath(fileName(path))}</span>
                    <span className={styles.fileFolder}>{inlinePath(folder(path))}</span>
                    <span className={styles.fileNote}>{note(file)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}

/** A commit only one side has: its message and its own changes. */
function OwnChanges({ repoId, sha }: { repoId: string; sha: string }) {
  const host = useHost();
  const details = useCommitDetails(host.rpc, repoId, sha);
  const data = details.data?.sha === sha ? details.data : undefined;
  if (details.error) return <ErrorLine error={details.error} />;
  if (!data) return <LoadingLine text="Loading the commit…" />;
  return (
    <>
      {data.body ? <FoldedMessage className={styles.body} text={data.body} /> : null}
      <Section
        title="Changes"
        count={data.files.length}
        stats={totals(data.files)}
        actions={
          <>
            <TreeToggle />
            <ActionButton
              {...NAMES.openAll}
              collapsible
              disabled={data.files.length === 0}
              onClick={() =>
                openAllDiffs(
                  host.rpc,
                  repoId,
                  `${shortSha(sha)} ${data.subject}`,
                  data.files,
                  data.diffBase,
                  sha,
                )
              }
            />
          </>
        }
      >
        <FileList
          files={data.files}
          emptyText="This commit changes no files."
          onOpen={(file) => openFileDiff(host.rpc, repoId, file, data.diffBase, sha)}
          onContextMenu={(file, event) =>
            fileMenu(
              file,
              event,
              () => openFileDiff(host.rpc, repoId, file, data.diffBase, sha),
              commitFileEntries(repoId, file, sha, data.diffBase),
              { from: { sha } },
            )
          }
        />
      </Section>
    </>
  );
}

function PairDetails({ repoId, pair, tookIn }: { repoId: string; pair: RewritePair; tookIn: number }) {
  const { old, new: now, status } = pair;
  const target = commitNow(pair);
  const text = STATUS_TEXT[status];
  const same = old && now && old.sha === now.sha;
  return (
    <div className={styles.details}>
      <header className={styles.header}>
        <div className={styles.verdict} data-status={status}>
          <Icon name={text.icon} />
          <span>{text.label}</span>
        </div>
        <p className={styles.sentence}>{statusSentence(pair, tookIn)}</p>
        <dl className={styles.sides}>
          {old && !same ? (
            <>
              <dt>Before</dt>
              <dd>
                <ShaChip sha={old.sha} />
                <span className={styles.sideSubject}>{old.subject || <em>(no message)</em>}</span>
              </dd>
            </>
          ) : null}
          {target ? (
            <>
              <dt>{same ? 'Commit' : now ? 'After' : 'Now in'}</dt>
              <dd>
                <ShaChip sha={target.sha} />
                <span className={styles.sideSubject}>{target.subject || <em>(no message)</em>}</span>
              </dd>
            </>
          ) : null}
        </dl>
        <div className={styles.actions}>
          {target ? (
            <ActionButton
              {...NAMES.showInGraph}
              title={`Show ${shortSha(target.sha)} in the graph`}
              onClick={() => showInLog(repoId, target.sha)}
            />
          ) : null}
          {old && !same ? (
            <ActionButton
              icon="git-branch-create"
              label={now ? 'New branch at the commit before…' : 'New branch here…'}
              collapsible={!!now}
              title={`Put a branch on ${shortSha(old.sha)}, the commit as it was before`}
              onClick={() =>
                void runOperation({ kind: 'createBranch', name: '', at: old.sha, checkout: true })
              }
            />
          ) : null}
        </div>
      </header>
      <div className={styles.differences}>
        {old && now ? (
          status === 'unchanged' ? null : (
            <Differences repoId={repoId} old={old} now={now} />
          )
        ) : (
          <OwnChanges repoId={repoId} sha={(old ?? now)!.sha} />
        )}
      </div>
    </div>
  );
}

export interface RewriteCompareProps {
  readonly repoId: string;
  readonly compare: CompareConfig;
  readonly active: boolean;
  /** The view is narrow: what differs goes under the commits, not beside them. */
  readonly stacked: boolean;
  /** Short panels use separate list and detail screens. */
  readonly compact?: { readonly modeButton: ReactNode; readonly revisions: ReactNode };
  /** The size of the pane of what differs (its width, or its height when stacked): the tab's own. */
  readonly paneSize: number;
  readonly onResizePane: (size: number) => void;
}

/**
 * A branch (`compare.b`) against what it was before it was rewritten (`compare.a`), commit by
 * commit: the pairs git finds, what became of each, and what differs in the one selected.
 */
export function RewriteCompare({
  repoId,
  compare,
  active,
  stacked,
  compact: controls,
  paneSize,
  onResizePane,
}: RewriteCompareProps) {
  const host = useHost();
  const { a, b, onto } = compare;
  const version = useRepoVersion(host.rpc, repoId);
  // git reads every commit's changes for it: not before the tab is looked at, and not again
  // behind another tab each time the repository changes (it is, once the tab shows again).
  const [seen, setSeen] = useState(active ? version : undefined);
  if (active && seen !== version) setSeen(version);
  const query = useQuery<RewriteComparison>(
    seen === undefined ? undefined : `${repoId}:${a}:${b}:${onto?.sha ?? ''}:${onto?.tip ?? ''}:${seen}`,
    (signal) => host.rpc.call('compare.rewrite', { repoId, a, b, onto }, { signal }),
  );
  const data = query.data && query.data.a === a && query.data.b === b ? query.data : undefined;
  const pairs = useMemo(() => data?.pairs ?? [], [data]);
  const [selectedKey, setSelectedKey] = useState<string>();
  const listRef = useRef<HTMLDivElement>(null);

  // The pair selected, else the newest one something happened to, else the newest.
  const selected =
    pairs.find((pair) => pairKey(pair) === selectedKey) ??
    pairs.find((pair) => pair.status !== 'unchanged') ??
    pairs[0];
  const position = selected ? pairs.indexOf(selected) : -1;
  // Several comparisons can be open at once, each in its tab: their rows' ids are their own.
  const split = useColumnSplit('rewriteCompare', 'Before', 50, 1);
  const listId = useId();
  const rowId = (index: number) => `${listId}pair-${index}`;
  const selectedId = rowId(position);

  const [splitRef, bounds] = usePanelSize();
  const min = stacked ? 140 : 280;
  // Leave the list its minimum size and the splitter its hairline. A resize of
  // the window must not overwrite the user's preferred size.
  const max = Math.max(min, Math.min(900, Math.floor(stacked ? bounds.height - 81 : bounds.width - 221)));
  const size = Math.min(max, Math.max(min, paneSize));

  const compact = !!controls;
  const [details, setDetails] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const inspecting = compact && details && !!selected && !query.error;
  const sideRef = useRef<HTMLElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const previous = useRef(false);
  if (!compact && summaryOpen) setSummaryOpen(false);
  if (!inspecting && details) setDetails(false);

  useLayoutEffect(() => {
    if (inspecting) backRef.current?.focus();
    else if (previous.current) listRef.current?.focus({ preventScroll: true });
    previous.current = inspecting;
  }, [inspecting]);

  useLayoutEffect(() => {
    if (!active) return;
    if (sideRef.current) sideRef.current.scrollTop = 0;
    if (!inspecting) document.getElementById(selectedId)?.scrollIntoView({ block: 'nearest' });
  }, [active, inspecting, compact, selectedId, summaryOpen, selectedKey]);

  const move = (delta: number) => {
    const index = Math.max(0, Math.min(pairs.length - 1, position + delta));
    setSelectedKey(pairKey(pairs[index]!));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!selected) return;
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'PageDown') move(10);
    else if (event.key === 'PageUp') move(-10);
    else if (event.key === 'Home') move(-pairs.length);
    else if (event.key === 'End') move(pairs.length);
    else if (event.key === 'Enter' && compact) setDetails(true);
    else if (event.key === 'Enter' && commitNow(selected)) showInLog(repoId, commitNow(selected)!.sha);
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const element = document.getElementById(rowId(position));
      if (element) openMenu(element, pairMenu(repoId, selected));
    } else return;
    event.preventDefault();
  };

  const notes = data ? comparisonNotes(data) : [];
  const toolbar = controls && !inspecting && (
    <>
      <div className={styles.bar}>
        {controls.modeButton}
        {data && (
          <>
            <strong>
              {pairs.length.toLocaleString()} {pairs.length === 1 ? 'commit' : 'commits'}
            </strong>
            <button
              type="button"
              className={styles.end}
              aria-expanded={summaryOpen}
              onClick={() => setSummaryOpen(!summaryOpen)}
            >
              {notes.length > 0 && <Icon name="info" title="Comparison notes" />}
              Summary <Icon name={summaryOpen ? 'chevron-up' : 'chevron-down'} />
            </button>
          </>
        )}
      </div>
      {controls.revisions}
    </>
  );
  if (query.error)
    return (
      <>
        {toolbar}
        <ErrorLine error={query.error} />
      </>
    );
  if (!data)
    return (
      <>
        {toolbar}
        <LoadingState text="Comparing commit by commit…" />
      </>
    );

  const summary = (
    <div className={styles.summary}>
      <strong className={styles.counts}>{countsText(pairs)}</strong>
      <span
        className={styles.basis}
        title={`Before: ${data.old.commits.toLocaleString()} of its own, up to ${shortSha(data.old.tip)}. After: ${data.new.commits.toLocaleString()}, up to ${shortSha(data.new.tip)}.`}
      >
        {basisText(data)}
      </span>
      {query.loading ? <Icon name="loading" spin className={styles.busy} title="Comparing again…" /> : null}
    </div>
  );
  const overview = (
    <div className={styles.overview}>
      {summary}
      {notes.map((note) => (
        <p key={note} className={styles.note} role="note">
          <Icon name="info" />
          <span>{note}</span>
        </p>
      ))}
    </div>
  );

  if (compact && summaryOpen && pairs.length > 0)
    return (
      <>
        {toolbar}
        <div className={styles.empty} tabIndex={0} role="region" aria-label="Comparison summary">
          {overview}
        </div>
      </>
    );

  if (!selected) {
    return (
      <>
        {toolbar}
        <div className={styles.empty}>
          {(!compact || summaryOpen) && overview}
          <EmptyState
            icon="git-compare"
            title="No commits to compare"
            description={
              data.old.tip === data.new.tip
                ? `${revLabel(a)} and ${revLabel(b)} are the same commit.`
                : `Lanefold compared ${basisText(data)}: neither ${revLabel(a)} nor ${revLabel(b)} has any.`
            }
          />
        </div>
      </>
    );
  }

  const subject = (selected.new ?? selected.old)?.subject || '(no message)';
  return (
    <>
      {toolbar}
      <div
        className={styles.root}
        data-compact={compact || undefined}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && inspecting) {
            event.preventDefault();
            setDetails(false);
          }
        }}
      >
        {inspecting && (
          <div className={styles.bar}>
            <button ref={backRef} type="button" onClick={() => setDetails(false)}>
              <Icon name="arrow-left" /> Back to commits
            </button>
            <span className={styles.end}>
              {position + 1} of {pairs.length}
            </span>
            <IconButton
              icon="chevron-up"
              label="Previous commit"
              disabled={position === 0}
              onClick={() => move(-1)}
            />
            <IconButton
              icon="chevron-down"
              label="Next commit"
              disabled={position === pairs.length - 1}
              onClick={() => move(1)}
            />
          </div>
        )}
        {!compact && overview}
        <div ref={splitRef} className={styles.split} data-stacked={stacked}>
          {!inspecting && (
            <div className={`${styles.list} ${shared.surface}`} style={split.style}>
              <div data-split-grid className={`${styles.columns} ${shared.head}`}>
                <span>What became of it</span>
                <div className={styles.before}>
                  <span title={revLabel(a)}>
                    Before · <bdi>{revLabel(a)}</bdi>
                  </span>
                  {split.edge}
                </div>
                <span title={revLabel(b)}>
                  After · <bdi>{revLabel(b)}</bdi>
                </span>
              </div>
              <div
                ref={listRef}
                className={styles.options}
                role="listbox"
                aria-label={`Commits of ${revLabel(a)} and what became of them in ${revLabel(b)}`}
                tabIndex={0}
                aria-activedescendant={position >= 0 ? rowId(position) : undefined}
                onKeyDown={onKeyDown}
              >
                {pairs.map((pair, index) => (
                  <div
                    key={pairKey(pair)}
                    id={rowId(index)}
                    role="option"
                    aria-selected={pair === selected}
                    aria-label={pairLabel(pair)}
                    className={styles.row}
                    data-status={pair.status}
                    onClick={() => {
                      setSelectedKey(pairKey(pair));
                      listRef.current?.focus({ preventScroll: true });
                    }}
                    onDoubleClick={() => {
                      const target = commitNow(pair);
                      if (compact) setDetails(true);
                      else if (target) showInLog(repoId, target.sha);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setSelectedKey(pairKey(pair));
                      openMenu(pointOf(event), pairMenu(repoId, pair));
                    }}
                  >
                    <span className={styles.status}>
                      <Icon name={STATUS_TEXT[pair.status].icon} />
                      {STATUS_TEXT[pair.status].label}
                    </span>
                    <Side commit={pair.old} side="before" />
                    <Side commit={commitNow(pair)} side="after" holds={!!pair.into} />
                  </div>
                ))}
              </div>
            </div>
          )}
          {!compact && (
            <Splitter
              orientation={stacked ? 'horizontal' : 'vertical'}
              size={size}
              min={min}
              max={max}
              defaultSize={stacked ? 260 : 420}
              onResize={onResizePane}
              label="Resize what differs"
            />
          )}
          {(!compact || inspecting) && (
            <aside
              ref={sideRef}
              className={styles.side}
              style={compact ? undefined : stacked ? { height: size } : { width: size }}
              aria-label="What differs"
            >
              <PairDetails
                key={pairKey(selected)}
                repoId={repoId}
                pair={selected}
                tookIn={pairs.filter((pair) => pair.into && pair.into.sha === selected.new?.sha).length}
              />
            </aside>
          )}
        </div>
        {compact && !inspecting && (
          <div className={styles.bar}>
            <Icon name={STATUS_TEXT[selected.status].icon} />
            <strong title={subject}>{subject}</strong>
            <button className={styles.end} type="button" onClick={() => setDetails(true)}>
              View details <Icon name="chevron-right" />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
