import { useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import type { CompareSummary, RefInfo, RefsSnapshot, ViewConfig } from '../../../shared/models';
import { errorText } from '../../bridge/errorText';
import { AsWritten } from '../../components/AsWritten';
import { Count } from '../../components/Count';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { LoadingState } from '../../components/LoadingState';
import { openMenu } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { openPicker } from '../../components/Picker';
import { segmentedClass } from '../../components/Segmented';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { toast } from '../../components/Toast';
import { GraphPane } from '../../graph/GraphPane';
import type { GraphView } from '../../graph/GraphView';
import type { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { useFavoriteRefs } from '../../state/favorites';
import { useRemotes } from '../../state/remotes';
import { filesFirst } from '../../state/filesFirst';
import { useQuery, useRepoVersion } from '../../state/queries';
import { useApp } from '../../state/store';
import {
  compareTitle,
  revLabel,
  type CompareConfig,
  type CompareMode,
  type TabModel,
} from '../../state/tabs';
import { useFocusWhenShown } from '../../state/viewFocus';
import { DetailsPane } from '../log/DetailsPane';
import { diffTitle, openAllDiffs, openFileDiff } from '../log/diffActions';
import { FileList, totals, TreeToggle } from '../log/FileList';
import { fileMenu, openFileEntry } from '../log/fileMenus';
import { openCompareTab, refMenuEntries, showRowMenu } from '../log/logMenus';
import { fitPane, useStacked } from '../../state/detailsPlacement';
import { favoriteEntry } from '../log/refDisplay';
import { showPillMenu } from '../log/refLines';
import { usePanelSize } from '../../components/usePanelSize';
import { ActionButton, ErrorLine, Section } from '../log/parts';
import { useLogModel } from '../log/useLogModel';
import { usePreviews } from '../log/usePreviews';
import { customRevision, refPickerItems } from '../refItems';
import styles from './CompareView.module.css';
import { RewriteCompare } from './RewriteCompare';

/** Changes what a compare tab compares; it is retitled unless the user named it. */
function setCompare(tab: TabModel, patch: Partial<CompareConfig>): void {
  const compare = { ...tab.compare!, ...patch };
  const automatic = tab.title === compareTitle(tab.compare!);
  useApp.getState().updateTab(tab.id, { compare, ...(automatic ? { title: compareTitle(compare) } : {}) });
}

// The two lists of commits keep this much beside the changes, or above them.
const SIDES_WIDTH = 280;
const SIDES_HEIGHT = 160;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 140;

const MODES: readonly CompareMode[] = ['three-dot', 'two-dot', 'rewrite'];

const MODE_LABELS: Record<CompareMode, string> = {
  'three-dot': 'Since common ancestor',
  'two-dot': 'Direct difference',
  rewrite: 'As a rewrite',
};

function RevButton({
  label,
  rev,
  refs,
  loadRefs,
  onPick,
  buttonRef,
}: {
  label: string;
  rev: string;
  refs: RefsSnapshot | undefined;
  /** The branches and tags to choose from, read now if they are not yet. */
  loadRefs: () => Promise<RefsSnapshot>;
  onPick: (rev: string) => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const ref = refs?.refs.find((r) => r.short === rev);
  const icon = !rev
    ? 'add'
    : ref?.kind === 'tag'
      ? 'tag'
      : ref?.kind === 'remote'
        ? 'cloud'
        : ref
          ? 'git-branch'
          : 'git-commit';
  return (
    <button
      ref={buttonRef}
      type="button"
      className={styles.rev}
      data-empty={!rev}
      aria-haspopup="dialog"
      onClick={(event) => {
        const anchor = event.currentTarget;
        void loadRefs().then(
          (snapshot) =>
            openPicker(anchor, {
              title: `Compare ${label}`,
              placeholder: 'Branch, tag or commit hash',
              items: refPickerItems(snapshot, { includeHead: true }),
              custom: customRevision,
              onPick: ([value]) => value && onPick(value),
            }),
          (error: unknown) =>
            toast('Could not read the branches and tags', { kind: 'error', detail: errorText(error) }),
        );
      }}
      title={rev ? `${label}: ${rev}` : `Choose ${label}`}
      aria-label={`Compare ${label}: ${rev ? revLabel(rev) : 'Choose…'}`}
    >
      <span className={styles.revSide}>{label}</span>
      <Icon name={icon} />
      <span className={styles.revName}>{rev ? revLabel(rev) : 'Choose…'}</span>
      <Icon name="chevron-down" className={styles.chevron} />
    </button>
  );
}

/** One side's exclusive commits as a graph, or a one-line note when there are none. */
function SidePane({
  title,
  name,
  count,
  model,
  repoId,
  graphRef,
  onSelect,
}: {
  title: string;
  /** The branch or commit in the title. */
  name: string;
  count: number | undefined;
  model: LogModel | undefined;
  repoId: string;
  graphRef: { current: GraphView | undefined };
  onSelect: (shas: readonly string[], review?: boolean) => void;
}) {
  const host = useHost();
  const remotes = useRemotes(repoId);
  const favorites = useFavoriteRefs(repoId);
  const empty = count === 0;
  const menuContext = () =>
    model && graphRef.current
      ? { rpc: host.rpc, repoId, model, graph: graphRef.current, remotes }
      : undefined;
  const extraOf = (ref: RefInfo) => (ref.kind === 'tag' ? [] : [favoriteEntry(repoId, ref, favorites)]);
  return (
    <section className={styles.side} data-empty={empty}>
      <header className={styles.sideHeader}>
        <span className={styles.sideTitle}>
          <AsWritten text={title} name={name} />
        </span>
        {count !== undefined ? <Count>{count}</Count> : null}
      </header>
      {empty ? (
        <div className={styles.none}>None — everything here is also on the other side.</div>
      ) : (
        <GraphPane
          className={styles.graph}
          model={model}
          animate
          graphRef={graphRef}
          label={title}
          onSelectionChange={(shas) => onSelect(shas)}
          onContextMenu={(row, at) => {
            const context = menuContext();
            if (context) showRowMenu(context, row, at, (shas) => onSelect(shas, true), extraOf);
          }}
          onRefClick={(refs, event) => {
            const context = menuContext();
            if (context)
              showPillMenu(refs, event, (ref, anchor) => refMenuEntries(context, ref, anchor, extraOf(ref)));
          }}
        />
      )}
    </section>
  );
}

export interface CompareViewProps {
  readonly tab: TabModel;
  readonly repoId: string;
  readonly active: boolean;
}

/**
 * A comparison of two revisions: what each has that the other lacks, and the file changes — or,
 * as a rewrite, what became of each commit of the first in the second.
 */
export function CompareView({ tab, repoId, active }: CompareViewProps) {
  const host = useHost();
  const config = tab.compare!;
  const { a, b, mode } = config;
  const version = useRepoVersion(host.rpc, repoId);
  const refs = useQuery(`${repoId}:${version}`, () => host.rpc.call('repo.refs', { repoId }));
  const ready = a !== '' && b !== '';
  // As a rewrite, the commits are paired instead (see RewriteCompare): no summary, no graphs.
  const rewrite = mode === 'rewrite';
  /** The comparison that shows, if it is the one asked for. */
  const showing = useRef<CompareSummary>(undefined);
  const summary = useQuery<CompareSummary>(
    ready && !rewrite ? `${repoId}:${a}:${b}:${mode}:${version}` : undefined,
    (signal, show) =>
      filesFirst(
        (lines) =>
          host.rpc.call(
            'compare.summary',
            { repoId, a, b, mode: rewrite ? undefined : mode, lines },
            { signal },
          ),
        // Read again after a change of the repository: what shows stays, with its counts.
        showing.current ? undefined : show,
      ),
  );
  const data =
    summary.data && summary.data.a === a && summary.data.b === b && summary.data.mode === mode
      ? summary.data
      : undefined;
  useLayoutEffect(() => {
    showing.current = data;
  });

  const graphA = useRef<GraphView | undefined>(undefined);
  const graphB = useRef<GraphView | undefined>(undefined);
  const [selected, setSelected] = useState<{ side: 'a' | 'b'; shas: readonly string[]; review?: boolean }>();
  const [paneWidth, setPaneWidth] = usePersistentSize('compare.width', 420);
  const [paneHeight, setPaneHeight] = usePersistentSize('compare.height', 260);
  const [rootRef, { width: rootWidth, height }] = usePanelSize();
  const [bodyRef, body] = usePanelSize();
  // Narrow panels put the changed files under the commits, as the log does, unless they are short
  // too. (A rewrite has a compact form for those.)
  const stacked = useStacked(
    rootWidth,
    SIDES_WIDTH + MIN_WIDTH + 1,
    rewrite ? 0 : body.height,
    SIDES_HEIGHT + MIN_HEIGHT + 1,
  );
  // The two lists of commits keep their rows above the pane, or their width beside it.
  const pane = stacked
    ? fitPane(paneHeight, MIN_HEIGHT, 900, body.height, SIDES_HEIGHT)
    : fitPane(paneWidth, MIN_WIDTH, 900, body.width, SIDES_WIDTH);
  // Two toolbar rows, the summary, three pairs and the default details pane.
  const compact = rewrite && stacked && height < 460;
  const fromButton = useRef<HTMLButtonElement>(null);
  const toButton = useRef<HTMLButtonElement>(null);
  // Opened from the New view menu: the side still to choose takes focus (Enter opens its list).
  useFocusWhenShown('compare', active, () => {
    (a ? toButton : fromButton).current?.focus();
    return true;
  });

  // Each side's exclusive commits: "b ^a" and "a ^b" (empty sides load nothing visible).
  const viewB = useMemo<ViewConfig>(
    () => ({ scope: { type: 'refs', refs: [b || 'HEAD', `^${a || 'HEAD'}`] } }),
    [a, b],
  );
  const viewA = useMemo<ViewConfig>(
    () => ({ scope: { type: 'refs', refs: [a || 'HEAD', `^${b || 'HEAD'}`] } }),
    [a, b],
  );
  const graphs = active && ready && !rewrite;
  const modelB = useLogModel(repoId, viewB, graphs, () => graphB.current?.topRow ?? 0)?.model;
  const modelA = useLogModel(repoId, viewA, graphs, () => graphA.current?.topRow ?? 0)?.model;
  const base = mode === 'three-dot' ? (data?.mergeBase ?? a) : a;
  const previews = usePreviews(repoId, base, b, version);
  const selectedModel = selected ? (selected.side === 'a' ? modelA : modelB) : undefined;

  // A side can be chosen as soon as the view shows: its list is read then if need be.
  const loadRefs = () => (refs.data ? Promise.resolve(refs.data) : host.rpc.call('repo.refs', { repoId }));
  const fromSide = (
    <RevButton
      label="from"
      rev={a}
      refs={refs.data}
      loadRefs={loadRefs}
      buttonRef={fromButton}
      onPick={(rev) => setCompare(tab, { a: rev, onto: undefined })}
    />
  );
  const toSide = (
    <RevButton
      label="to"
      rev={b}
      refs={refs.data}
      loadRefs={loadRefs}
      buttonRef={toButton}
      onPick={(rev) => setCompare(tab, { b: rev, onto: undefined })}
    />
  );

  if (!ready) {
    return (
      <div ref={rootRef} className={styles.root}>
        <div className={styles.toolbar}>
          {fromSide}
          <Icon name="arrow-right" className={styles.arrow} />
          {toSide}
        </div>
        <EmptyState
          icon="git-compare"
          title="Compare two branches or commits"
          description="Choose what to compare. You will see the commits each side has that the other doesn’t, and every file that changed."
        />
      </div>
    );
  }

  const files = data?.files ?? [];
  const stats = totals(files);
  // Keep the revision buttons at the same positions in the toolbar as the empty view.
  // Replacing them when both sides are chosen would lose the focus restored by the picker.
  const swapButton = (
    <button
      type="button"
      className={styles.swap}
      title="Swap sides"
      aria-label="Swap sides"
      onClick={() => setCompare(tab, { a: b, b: a })}
    >
      <Icon name="arrow-swap" />
    </button>
  );
  const modeButton = (
    <button
      type="button"
      aria-haspopup="menu"
      className={styles.mode}
      onClick={(event) =>
        openMenu(
          event.currentTarget,
          MODES.map((value) => ({
            id: value,
            label: MODE_LABELS[value],
            checked: mode === value,
            onSelect: () => setCompare(tab, { mode: value }),
          })),
        )
      }
    >
      <Icon name="git-compare" /> {MODE_LABELS[mode]} <Icon name="chevron-down" />
    </button>
  );

  return (
    <div ref={rootRef} className={styles.root}>
      {!compact && (
        <div className={styles.toolbar}>
          {fromSide}
          {swapButton}
          {toSide}
          {rootWidth > 0 && rootWidth < 400 ? (
            modeButton
          ) : (
            <div
              className={segmentedClass()}
              role="radiogroup"
              aria-label="Comparison"
              onKeyDown={(event) => {
                // One Tab stop; the arrow keys move the choice, as in any radio group.
                if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
                event.preventDefault();
                const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? MODES.length - 1 : 1;
                const next = MODES[(MODES.indexOf(mode) + step) % MODES.length]!;
                setCompare(tab, { mode: next });
                event.currentTarget.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus();
              }}
            >
              <button
                type="button"
                role="radio"
                data-mode="three-dot"
                aria-checked={mode === 'three-dot'}
                tabIndex={mode === 'three-dot' ? 0 : -1}
                title={`What “to” changed since it diverged from “from” (git diff ${revLabel(a)}...${revLabel(b)})`}
                onClick={() => setCompare(tab, { mode: 'three-dot' })}
              >
                {MODE_LABELS['three-dot']}
              </button>
              <button
                type="button"
                role="radio"
                data-mode="two-dot"
                aria-checked={mode === 'two-dot'}
                tabIndex={mode === 'two-dot' ? 0 : -1}
                title={`The direct difference between the two (git diff ${revLabel(a)} ${revLabel(b)})`}
                onClick={() => setCompare(tab, { mode: 'two-dot' })}
              >
                {MODE_LABELS['two-dot']}
              </button>
              <button
                type="button"
                role="radio"
                data-mode="rewrite"
                aria-checked={rewrite}
                tabIndex={rewrite ? 0 : -1}
                title={`Commit by commit: what a rebase, an edit or a force push made of the commits of “from” (git range-diff <base>..${revLabel(a)} <base>..${revLabel(b)})`}
                onClick={() => setCompare(tab, { mode: 'rewrite' })}
              >
                {MODE_LABELS['rewrite']}
              </button>
            </div>
          )}
          {data ? (
            <span className={styles.baseInfo}>
              {data.mergeBase ? (
                <>
                  common ancestor <code>{revLabel(data.mergeBase)}</code>
                </>
              ) : (
                'no common ancestor'
              )}
            </span>
          ) : null}
          {/* At the end of its line, also when a narrow toolbar wraps it onto one of its own. */}
          {rewrite ? null : (
            <span className={styles.end}>
              <ActionButton
                {...NAMES.openAll}
                primary
                disabled={files.length === 0}
                onClick={() =>
                  openAllDiffs(host.rpc, repoId, diffTitle(revLabel(base), revLabel(b)), files, base, b)
                }
              />
            </span>
          )}
        </div>
      )}
      {rewrite ? (
        <RewriteCompare
          repoId={repoId}
          compare={config}
          compact={
            compact
              ? {
                  modeButton,
                  revisions: (
                    <div className={styles.toolbar} data-compact>
                      {fromSide}
                      {swapButton}
                      {toSide}
                    </div>
                  ),
                }
              : undefined
          }
          active={active}
          stacked={stacked}
          paneSize={stacked ? paneHeight : paneWidth}
          onResizePane={stacked ? setPaneHeight : setPaneWidth}
        />
      ) : summary.error ? (
        <ErrorLine error={summary.error} />
      ) : (
        <div ref={bodyRef} className={styles.body} data-stacked={stacked}>
          <div className={styles.sides}>
            <SidePane
              title={`Only in ${revLabel(b)}`}
              name={revLabel(b)}
              count={data?.onlyInB}
              model={modelB}
              repoId={repoId}
              graphRef={graphB}
              onSelect={(shas, review) =>
                setSelected(shas.length > 0 ? { review, side: 'b', shas } : undefined)
              }
            />
            <SidePane
              title={`Only in ${revLabel(a)}`}
              name={revLabel(a)}
              count={data?.onlyInA}
              model={modelA}
              repoId={repoId}
              graphRef={graphA}
              onSelect={(shas, review) =>
                setSelected(shas.length > 0 ? { review, side: 'a', shas } : undefined)
              }
            />
          </div>
          <Splitter
            orientation={stacked ? 'horizontal' : 'vertical'}
            size={pane.size}
            min={pane.min}
            max={pane.max}
            defaultSize={stacked ? 260 : 420}
            onResize={stacked ? setPaneHeight : setPaneWidth}
            label="Resize changes"
          />
          <aside
            className={styles.files}
            style={stacked ? { height: pane.size } : { width: pane.size }}
            aria-label="Changes"
          >
            {selected && selectedModel ? (
              <div className={styles.selectedPane}>
                <button type="button" className={styles.back} onClick={() => setSelected(undefined)}>
                  <Icon name="arrow-left" /> Back to the comparison
                </button>
                <DetailsPane
                  graphRef={selected.side === 'a' ? graphA : graphB}
                  repoId={repoId}
                  model={selectedModel}
                  selection={selected.shas}
                  reviewSelection={selected.review}
                  onReveal={(sha) => void (selected.side === 'a' ? graphA : graphB).current?.goTo(sha)}
                  onHighlight={() => undefined}
                  onOpenCompare={(x, y, mode) => openCompareTab(x, y, mode)}
                />
              </div>
            ) : (
              <Section
                title="Files changed"
                count={data ? files.length : undefined}
                stats={data ? stats : undefined}
                actions={<TreeToggle />}
              >
                {data ? (
                  <FileList
                    files={files}
                    emptyText={
                      mode === 'three-dot' ? `${revLabel(b)} has no changes of its own.` : 'No differences.'
                    }
                    expansion={previews}
                    onOpen={(file) => openFileDiff(host.rpc, repoId, file, base, b)}
                    onContextMenu={(file, event) =>
                      fileMenu(file, event, () => openFileDiff(host.rpc, repoId, file, base, b), [
                        openFileEntry(repoId, file.path),
                        {
                          id: 'open-at',
                          label: `Open it as in ${revLabel(b)}`,
                          icon: 'go-to-file',
                          disabled: file.status === 'D',
                          reason: `It is deleted in ${revLabel(b)}`,
                          onSelect: () =>
                            void host.rpc
                              .call('file.open', { repoId, path: file.path, rev: b })
                              .catch(() => undefined),
                        },
                      ])
                    }
                  />
                ) : (
                  <LoadingState text="Comparing…" />
                )}
              </Section>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
