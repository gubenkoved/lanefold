import { AnimatePresence, motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { displayRev } from '../../../shared/oid';
import { groupRewrite, type RewriteStep } from '../../../shared/rewrite';
import { Icon } from '../../components/Icon';
import { NAMES } from '../../components/names';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { shortSha } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';
import {
  applyProblem,
  applyRewrite,
  cancelRewrite,
  editMessage,
  foldCommits,
  holdApply,
  includeLeftOut,
  includeOlder,
  isArranged,
  isDirty,
  moveFocus,
  moveSelection,
  planRows,
  redoArrangement,
  reorder,
  resetGroupMessage,
  resultCommits,
  select,
  setAction,
  undoArrangement,
  useRewrite,
  type Arranged,
  type PlanRow,
  type RewriteSession,
} from '../../state/rewrite';
import { ACTIONS, ACTION_ORDER, openActionMenu, openChanges } from './actions';
import { shownCommits } from './changes';
import { ActionBar, Footer, Summary, ToolButton, type Problem } from './EditorBars';
import { olderBase } from './entryPoints';
import { ANIMATED_ROWS, BaseRow, DragHint, DragLabel, PlanRowItem, ROW_H } from './PlanList';
import { ResultPane, type ReviewPane } from './ResultPane';
import { moveInOrder, useRowDrag } from './useRowDrag';
import styles from './HistoryEditor.module.css';

export interface HistoryEditorProps {
  readonly session: RewriteSession;
  /** The log model (for branch pills at each commit). */
  readonly model?: LogModel;
  /** Lane color of the edited branch. */
  readonly color: string;
}

/**
 * Visual interactive rebase: arrange commits, see what they changed, the result and the exact git
 * commands.
 */
export function HistoryEditor({ session, model, color }: HistoryEditorProps) {
  // Worked out again only when the arrangement changes (not for each selection or focus move).
  const { entries, range } = session;
  const rows = useMemo(() => planRows({ entries, range }), [entries, range]);
  const results = useMemo(() => resultCommits({ entries, range }), [entries, range]);
  const steps = useMemo(() => {
    const map = new Map<string, RewriteStep>();
    for (const step of session.simulation?.steps ?? []) map.set(step.sha, step);
    return map;
  }, [session.simulation]);
  const { exec, replay } = session;
  const dirty = useMemo(() => isDirty({ entries, range, exec, replay }), [entries, range, exec, replay]);
  // A rebase can be applied as it opens, and so can an edit that lays merges out in a straight
  // line: only an arrangement made since is asked about on Cancel.
  const arranged = useMemo(
    () => (range.onto || range.merges > 0 ? isArranged({ entries, range }) : dirty),
    [entries, range, dirty],
  );
  const branch = range.branch ?? 'HEAD';
  const target = range.onto ? displayRev(range.onto.rev) : undefined;
  const alreadyThere = useMemo(() => new Set(range.alreadyThere), [range.alreadyThere]);
  const [picked, setPicked] = usePickedPane();
  const [review, setReview] = useState<ReviewPane>();
  const [details, setDetails] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // The result pane's size comes from CSS until the divider is dragged (see .resultPane): a
  // dragged one is remembered, within limits that leave the list usable however wide it opens.
  const [paneWidth, setPaneWidth] = usePersistentSize('rewrite.result.width', 0);
  const [paneHeight, setPaneHeight] = usePersistentSize('rewrite.result.height', 0);
  const mainRef = useRef<HTMLDivElement>(null);
  const sizes = useSizes(mainRef);
  const stacked = sizes.width > 0 && sizes.width <= STACK_AT;
  // Measure the whole editor: changing views changes the space left below the toolbar.
  const compact = stacked && sizes.editorHeight <= COMPACT_HEIGHT;
  // Beside the list there is room for all but the notes.
  const short = !compact && sizes.editorHeight > 0 && sizes.editorHeight <= COMPACT_HEIGHT;
  const editing = !!session.editing && results.some((result) => result.head.sha === session.editing);
  // A message is written in the result, which comes for that whatever tab was picked.
  const writing = editing ? session.editing : undefined;
  const [wrote, setWrote] = useState(writing);
  const [lent, setLent] = useState(editing);
  if (writing !== wrote) {
    setWrote(writing);
    if (writing) setLent(true);
  }
  const pane = lent ? 'result' : picked;
  // A wide preview never counts as entering Review. Finish a message back on the plan.
  if (review && (!compact || editing)) setReview(undefined);
  if (!compact && details) setDetails(false);
  const showPlan = !compact || (!details && !review && !editing);
  const needsReview = compact && (!review || details);
  const selectPane = useCallback(
    (next: ReviewPane) => {
      if (compact) setReview(next);
      else if (next !== 'compare') {
        // Leaving a message is being done with it: it is kept as it was typed.
        if (next !== 'result') editMessage(undefined);
        setPicked(next);
        setLent(false);
      }
    },
    [compact, setPicked],
  );
  // Written, the tab picked before comes back, but never under the pointer (on Done, say): then
  // once the pointer is elsewhere.
  useLayoutEffect(() => {
    if (!writing && !mainRef.current?.querySelector(':scope > aside:hover')) setLent(false);
  }, [writing]);
  const leavePane = useCallback(() => {
    if (!useRewrite.getState().session?.editing) setLent(false);
  }, []);

  // Where the divider is, worked out as the CSS does (not waiting for the pane to be measured
  // again): keys pressed in quick succession, or right after a reset, each step from the last.
  // Under the list, an automatic height follows the cards: that one is measured.
  const widthNow =
    paneWidth > 0 ? within(paneWidth, MIN_WIDTH, maxWidth(sizes.width)) : autoWidth(sizes.width);
  const heightNow =
    paneHeight > 0 ? within(paneHeight, MIN_HEIGHT, maxHeight(sizes.height)) : sizes.paneHeight;

  const focusedRow = rows.find((row) => row.entry.sha === session.focus);
  const focusedGroup = focusedRow?.group;
  const conflictStep = session.simulation?.steps.find((step) => step.status === 'conflict');
  const { planning, plan } = session;
  const problem = useMemo(
    () => (dirty ? withFixes({ entries, range, planning, plan }, model) : undefined),
    [entries, range, planning, plan, model, dirty],
  );
  // Wide Apply can queue while planning. Compact Review needs the current warnings
  // before accepting confirmation (including Ctrl+Enter).
  const canApply = dirty && !problem && !session.applying && !(compact && (planning || session.error));
  // Git is running the edit: nothing can be changed or cancelled any more.
  const running = session.applying && !session.planning;

  const backToPlan = () => {
    setDetails(false);
    setReview(undefined);
    if (session.editing) editMessage(undefined);
  };
  const showDetails = () => {
    if (session.editing) editMessage(undefined);
    setConfirmCancel(false);
    setDetails(true);
  };

  const submit = () => {
    if (!needsReview) {
      if (!compact || canApply) void applyRewrite();
      return;
    }
    if (problem || session.error) return showDetails();
    setConfirmCancel(false);
    if (session.editing) editMessage(undefined);
    setDetails(false);
    setReview('compare');
  };

  // A compact tab such as Compare can disappear when the editor grows. Return
  // focus to the list on that transition, just as when the wide editor opens.
  useLayoutEffect(() => {
    if (!compact && !session.editing) listRef.current?.focus({ preventScroll: true });
    // Opening and resizing only. Editing a message manages its own focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, compact]);

  // What the editor covers (the log of its tab, still mounted) is out of reach meanwhile: Tab
  // must not wander into controls nobody can see. Closed (applied or cancelled) with focus in
  // it, the editor hands focus back to the graph rather than to the page.
  useLayoutEffect(() => {
    const section = sectionRef.current;
    const covered = [...(section?.parentElement?.children ?? [])].filter(
      (element) => element !== section && (!element.hasAttribute('inert') || covers.has(element)),
    );
    for (const element of covered) cover(element, 1);
    const graph = section?.parentElement?.querySelector<HTMLElement>('[role="grid"]');
    return () => {
      for (const element of covered) cover(element, -1);
      if (section?.contains(document.activeElement)) graph?.focus({ preventScroll: true });
    };
  }, []);

  // In a short editor the plan and the review share the same space. Move keyboard
  // focus with the view, including when Done closes a message opened from the plan.
  useLayoutEffect(() => {
    if (!compact) return;
    if (details) sectionRef.current?.querySelector('footer')?.focus();
    else if (showPlan) listRef.current?.focus({ preventScroll: true });
    else if (!editing)
      mainRef.current?.querySelector<HTMLElement>('[aria-selected="true"][role="tab"]')?.focus();
  }, [compact, details, showPlan, editing, review]);

  // Bring the destination into view first. If the pair is too far apart the selected
  // row takes priority. Recheck on resize even if focus hasn't moved.
  const destination = compact ? focusedRow?.into : undefined;
  useEffect(() => {
    if (!session.focus || !showPlan) return;
    const reveal = (sha: string) =>
      listRef.current
        ?.querySelector<HTMLElement>(`[data-sha="${sha}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    if (destination) reveal(destination);
    reveal(session.focus);
  }, [session.focus, destination, showPlan, sizes.height]);

  const cancel = () => {
    if (running) return;
    if (arranged && !confirmCancel) {
      // Discarding wins over an Apply still waiting for its plan.
      holdApply();
      setConfirmCancel(true);
      return;
    }
    cancelRewrite();
  };

  /** Selects a commit the header or a notice talks about, with the list focused. */
  const show = (sha: string) => {
    if (compact) backToPlan();
    select(sha);
    listRef.current?.focus({ preventScroll: true });
  };

  /** Shortcuts that work anywhere in the editor (outside the message box for undo/redo). */
  const onEditorKey = (event: KeyboardEvent<HTMLElement>) => {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const inText = (event.target as HTMLElement).closest('textarea, input') !== null;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (mod && key === 'enter') {
      handled();
      if (!event.repeat) submit();
    } else if (!inText && mod && key === 'z' && !event.shiftKey) {
      handled();
      undoArrangement();
    } else if (!inText && mod && (key === 'y' || (key === 'z' && event.shiftKey))) {
      handled();
      redoArrangement();
    } else if (!inText && event.key === 'Escape') {
      handled();
      if (confirmCancel) setConfirmCancel(false);
      else if (details) setDetails(false);
      else if (!showPlan) backToPlan();
      else cancel();
    }
  };

  /** Navigation and actions on the commit list. */
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    // The selection as it is now, not as last rendered: a click just before may not have
    // rendered yet, and the key must act on what was clicked.
    const live = useRewrite.getState().session ?? session;
    const selection = live.selection;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (mod && key === 'a') {
      handled();
      const all = planRows(live);
      for (const row of all) select(row.entry.sha, row === all[0] ? 'single' : 'toggle');
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      // The action menu of the focused commit, as its chip opens it.
      handled();
      const sha = live.focus ?? selection[0];
      const chip = sha ? listRef.current?.querySelector(`[data-sha="${sha}"] [data-chip]`) : null;
      if (sha) openActionMenu(chip ?? listRef.current!, sha);
    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      handled();
      moveSelection(event.key === 'ArrowUp' ? 'up' : 'down');
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      handled();
      moveFocus(event.key === 'ArrowUp' ? -1 : 1, event.shiftKey);
    } else if (event.key === 'Home' || event.key === 'End') {
      handled();
      moveFocus(event.key === 'Home' ? -rows.length : rows.length, event.shiftKey);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      handled();
      setAction(selection, 'drop');
    } else if (event.key === 'Enter' && !mod) {
      handled();
      const row = planRows(live).find((r) => r.entry.sha === live.focus);
      const head = row?.role === 'member' ? row.into : row?.role === 'head' ? row.entry.sha : undefined;
      if (head) editMessage(head);
    } else if (key === 'o' && !mod && !event.altKey) {
      handled();
      const commit = live.range.commits.find((candidate) => candidate.sha === live.focus);
      if (commit) openChanges(live.repoId, commit);
    } else if (!mod && !event.altKey) {
      const action = ACTION_ORDER.find((a) => ACTIONS[a].key === key);
      if (action) {
        handled();
        setAction(selection, action);
      }
    }
  };

  const order = useMemo(() => rows.map((row) => row.entry.sha), [rows]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { drag, press } = useRowDrag({
    scrollRef,
    order,
    canFold: (sha) => session.entries.find((entry) => entry.sha === sha)?.action !== 'drop',
    onDrop: (shas, target) => {
      if (target.kind === 'move') reorder(moveInOrder(order, shas, target.index));
      else foldCommits(shas, target.sha, target.action);
    },
  });
  const orderRef = useRef(order);
  useLayoutEffect(() => {
    orderRef.current = order;
  });
  /** Starts a possible drag of a row: the selection when the row is in it, else the row. */
  const onPress = useCallback(
    (event: ReactPointerEvent, sha: string, click?: () => void) =>
      press(
        event,
        () => {
          const selection = useRewrite.getState().session?.selection ?? [];
          if (!selection.includes(sha)) return [sha];
          const selected = new Set(selection);
          return orderRef.current.filter((candidate) => selected.has(candidate));
        },
        click,
      ),
    [press],
  );
  // What each row shows, worked out once for all of them (rows re-render only when theirs changes).
  const selected = useMemo(() => new Set(session.selection), [session.selection]);
  const subjects = useMemo(
    () => new Map(session.range.commits.map((commit) => [commit.sha, commit.subject])),
    [session.range.commits],
  );
  const combined = useMemo(
    () =>
      new Set(
        groupRewrite(session.entries)
          .filter((group) => group.members.some((member) => member.action === 'squash'))
          .map((group) => group.head.sha),
      ),
    [session.entries],
  );
  const changes = useMemo(
    () => shownCommits(rows, selected, (row) => firstLine(newMessage(row, combined) ?? row.commit.subject)),
    [rows, selected, combined],
  );

  return (
    <motion.section
      ref={sectionRef}
      className={styles.root}
      aria-label={target ? `Rebase ${branch} onto ${target}` : `Edit history of ${branch}`}
      data-compact={compact || undefined}
      data-details={details || undefined}
      data-editing={editing || undefined}
      data-plan={showPlan || undefined}
      data-rebase={target ? '' : undefined}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 6 }}
      transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
      onKeyDown={onEditorKey}
      // A click anywhere in the editor keeps focus in it (not on the page), so its keys still work.
      tabIndex={-1}
      // Ctrl+Z here undoes arrangement steps, not git operations.
      data-own-undo=""
    >
      <header className={styles.header}>
        <Icon name="git-pull-request-draft" className={styles.titleIcon} />
        <h2 className={styles.title}>
          <span className={styles.titleText}>{target ? 'Rebase' : 'Edit history of'}</span>{' '}
          <span
            className={styles.branch}
            style={{ ['--c' as string]: color }}
            // Its name, whole, where a narrow header shortens it.
            title={branch}
          >
            <Icon name="git-branch" />
            <span className={styles.branchName}>{branch}</span>
          </span>
          {target ? (
            <>
              {' '}
              <span className={styles.titleText}>onto</span>{' '}
              <span
                className={[styles.branch, styles.target].join(' ')}
                title={`${target} (${shortSha(range.onto!.sha)})`}
              >
                <Icon name="target" />
                <span className={styles.branchName}>{target}</span>
              </span>
            </>
          ) : null}
        </h2>
        <Summary session={session} conflict={conflictStep} problem={problem} dirty={dirty} onShow={show} />
        <span className={styles.spacer} />
        <div className={styles.headerTools}>
          <ToolButton
            {...NAMES.undo}
            shortcut="Ctrl+Z"
            disabled={session.past.length === 0 || session.applying}
            onClick={undoArrangement}
          />
          <ToolButton
            {...NAMES.redo}
            shortcut="Ctrl+Shift+Z"
            disabled={session.future.length === 0 || session.applying}
            onClick={redoArrangement}
          />
        </div>
        <button
          type="button"
          className={styles.cancel}
          disabled={running}
          title={running ? 'Git is applying the edit' : undefined}
          onClick={details ? () => setDetails(false) : showPlan ? cancel : backToPlan}
        >
          {showPlan ? 'Cancel' : 'Back'}
        </button>
        <button
          type="button"
          className={[styles.apply, conflictStep && !problem ? styles.applyWarning : ''].join(' ')}
          disabled={needsReview ? session.applying || (details && !!(problem || session.error)) : !canApply}
          aria-busy={session.applying || undefined}
          title={
            needsReview
              ? 'Review the proposed history (Ctrl+Enter)'
              : session.applying
                ? 'Applying…'
                : !dirty
                  ? 'Nothing changes yet'
                  : (problem?.message ??
                    (conflictStep
                      ? 'Git will stop at the predicted conflict so you can resolve it (Ctrl+Enter)'
                      : 'Ctrl+Enter'))
          }
          onClick={(event) => {
            // A double-click on Review must not also confirm the edit.
            if (!compact || event.detail < 2) submit();
          }}
        >
          {session.applying ? <Icon name="loading" spin /> : !compact ? <Icon name="check" /> : null}
          {needsReview ? 'Review' : target ? 'Rebase' : 'Apply'}
        </button>
      </header>

      {showPlan ? <ActionBar session={session} /> : null}

      <AnimatePresence>
        {confirmCancel ? (
          <motion.div
            className={styles.confirm}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
          >
            <Icon name="warning" />
            <span>Discard this arrangement? Nothing has been changed in the repository.</span>
            <button
              type="button"
              className={styles.confirmDanger}
              disabled={session.applying}
              onClick={cancelRewrite}
            >
              Discard
            </button>
            <button type="button" className={styles.confirmKeep} onClick={() => setConfirmCancel(false)}>
              Keep editing
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div
        ref={mainRef}
        className={styles.main}
        style={{
          ['--result-w' as string]:
            paneWidth > 0 ? `clamp(${MIN_WIDTH}px, ${paneWidth}px, min(${MAX_WIDTH}px, 60%))` : undefined,
          ['--result-h' as string]:
            paneHeight > 0 ? `clamp(${MIN_HEIGHT}px, ${paneHeight}px, 75%)` : undefined,
        }}
      >
        <div className={styles.planPane}>
          <div className={styles.columns} aria-hidden="true">
            <span />
            <span />
            <span>Action</span>
            <span>Commit message (newest first)</span>
            <span className={styles.colAuthor}>Author</span>
            <span className={styles.colDate}>Date</span>
            <span className={styles.colSha}>Commit</span>
            <span />
          </div>
          <div
            ref={scrollRef}
            className={styles.list}
            data-dragging={drag ? '' : undefined}
            onMouseDown={(event) => {
              // A click in the free space below the rows keeps the keys on the list (instead of
              // the browser moving focus to the editor as a whole).
              if ((event.target as HTMLElement).closest('button, a, [role="option"]')) return;
              event.preventDefault();
              listRef.current?.focus({ preventScroll: true });
            }}
          >
            <div
              ref={listRef}
              className={styles.rows}
              tabIndex={0}
              role="listbox"
              aria-multiselectable="true"
              aria-label="Commits, newest first"
              aria-activedescendant={session.focus ? `rewrite-${session.focus}` : undefined}
              onKeyDown={onListKey}
            >
              {rows.map((row, index) => {
                const { entry, commit } = row;
                const message = newMessage(row, combined);
                return (
                  <PlanRowItem
                    key={entry.sha}
                    row={row}
                    index={index}
                    model={model}
                    color={color}
                    step={steps.get(entry.sha)}
                    problem={problem?.sha === entry.sha ? problem.message : undefined}
                    selected={selected.has(entry.sha)}
                    focused={session.focus === entry.sha}
                    inFocusedGroup={row.group !== undefined && row.group === focusedGroup}
                    subject={message === undefined ? commit.subject : firstLine(message)}
                    reworded={message !== undefined}
                    intoSubject={row.into ? subjects.get(row.into) : undefined}
                    alreadyIn={alreadyThere.has(entry.sha) ? target : undefined}
                    dragged={!!drag?.shas.includes(entry.sha)}
                    dropTarget={drag?.target?.kind === 'fold' && drag.target.sha === entry.sha}
                    animate={rows.length <= ANIMATED_ROWS}
                    onPress={onPress}
                  />
                );
              })}
              {drag?.target?.kind === 'move' ? (
                <div
                  className={styles.insertion}
                  data-insertion=""
                  // Above the first row it stays inside the list, clear of the column headers.
                  style={{ top: Math.max(drag.target.index * ROW_H, 4) }}
                  aria-hidden="true"
                />
              ) : null}
            </div>
            <BaseRow
              session={session}
              color={color}
              model={model}
              onInclude={(base) =>
                void includeOlder(base).then(() => listRef.current?.focus({ preventScroll: true }))
              }
              onIncludeLeftOut={() =>
                void includeLeftOut().then(() => listRef.current?.focus({ preventScroll: true }))
              }
            />
            <DragHint />
          </div>
          {drag ? <DragLabel drag={drag} session={session} /> : null}
        </div>
        {!compact ? (
          <Splitter
            orientation={stacked ? 'horizontal' : 'vertical'}
            size={stacked ? heightNow : widthNow}
            min={stacked ? MIN_HEIGHT : MIN_WIDTH}
            max={stacked ? maxHeight(sizes.height) : maxWidth(sizes.width)}
            defaultSize={stacked ? Math.round(sizes.height * 0.38) : autoWidth(sizes.width)}
            onResize={stacked ? setPaneHeight : setPaneWidth}
            // Back to the size that follows the editor's.
            onReset={() => (stacked ? setPaneHeight(0) : setPaneWidth(0))}
            label="Resize result"
          />
        ) : null}
        <ResultPane
          session={session}
          changes={changes}
          results={results}
          steps={steps}
          color={color}
          focusedGroup={focusedGroup}
          problem={problem}
          compact={compact}
          pane={compact ? (review ?? 'result') : pane}
          onPane={selectPane}
          onLeave={leavePane}
        />
      </div>

      <Footer
        compact={compact}
        short={short}
        details={details}
        onDetails={showDetails}
        session={session}
        model={model}
        problem={problem}
        conflict={dirty ? conflictStep : undefined}
        onShow={show}
        // The keys go back to the list.
        onFixed={() => (compact ? backToPlan() : listRef.current?.focus({ preventScroll: true }))}
      />
      {/* Why it cannot be applied, said once as it happens and again for each refused Apply. */}
      <div className={styles.announce} aria-live="polite">
        {problem ? <span key={session.refusals}>Can’t apply: {problem.message}</span> : null}
      </div>
    </motion.section>
  );
}

const firstLine = (message: string) => message.split('\n', 1)[0] ?? '';

/** The new message of a row, in place of its subject (reworded, or combined in a squash: `combined`). */
function newMessage({ role, entry }: PlanRow, combined: ReadonlySet<string>): string | undefined {
  return role === 'head' && (entry.action === 'reword' || combined.has(entry.sha))
    ? entry.message
    : undefined;
}

type PickedPane = Exclude<ReviewPane, 'compare'>;
const PICKED_KEY = 'lanefold.rewrite.pane';

/** The tab picked for the pane, which stays picked for the next time. */
function usePickedPane(): [PickedPane, (pane: PickedPane) => void] {
  const [picked, setPicked] = useState<PickedPane>(() => {
    try {
      const stored = localStorage.getItem(PICKED_KEY);
      return stored === 'result' || stored === 'git' ? stored : 'changes';
    } catch {
      return 'changes';
    }
  });
  const pick = useCallback((pane: PickedPane) => {
    setPicked(pane);
    try {
      localStorage.setItem(PICKED_KEY, pane);
    } catch {
      // Not persisted; fine.
    }
  }, []);
  return [picked, pick];
}

/** The editor's width at which the result pane goes under the list (its CSS container query). */
const STACK_AT = 700;
/** Below this height stacked panes lose most of the plan to controls and notices. */
const COMPACT_HEIGHT = 420;
/** The result pane's limits: it stays usable, and leaves the list 40% of the editor's width. */
const MIN_WIDTH = 260;
const MAX_WIDTH = 900;
const maxWidth = (main: number) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(main * 0.6)));
/** Its width as CSS gives it before any drag (see .resultPane). */
const autoWidth = (main: number) => Math.min(500, Math.max(MIN_WIDTH, Math.round(main * 0.4)));
/** Under the list: a few cards at least, and a quarter of the height left to the list. */
const MIN_HEIGHT = 120;
const maxHeight = (main: number) => Math.max(MIN_HEIGHT, Math.round(main * 0.75));
/** CSS clamp(): the minimum wins over a smaller maximum. */
const within = (size: number, min: number, max: number) => Math.max(min, Math.min(size, max));

/** The editor's main area, and the height of its result pane: how far the divider goes, and where. */
function useSizes(main: { readonly current: HTMLElement | null }) {
  const [sizes, setSizes] = useState({ width: 0, height: 0, paneHeight: 0, editorHeight: 0 });
  useLayoutEffect(() => {
    const element = main.current;
    const pane = element?.querySelector<HTMLElement>(':scope > aside');
    const editor = element?.parentElement;
    if (!element || !pane || !editor) return;
    const measure = () => {
      // A hidden tab (no width) keeps its last sizes.
      if (editor.clientWidth === 0) return;
      const next = {
        width: editor.clientWidth,
        editorHeight: editor.clientHeight,
        height: element.clientHeight,
        paneHeight: pane.offsetHeight,
      };
      setSizes((last) =>
        (['width', 'height', 'paneHeight', 'editorHeight'] as const).every((key) => last[key] === next[key])
          ? last
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(editor);
    observer.observe(element);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [main]);
  return sizes;
}

/** How many editors cover an element (one closing while the next opens: both do for a moment). */
const covers = new WeakMap<Element, number>();

/** Takes an element out of reach (`inert`) while at least one editor covers it. */
function cover(element: Element, delta: 1 | -1): void {
  const count = (covers.get(element) ?? 0) + delta;
  covers.set(element, count);
  if (count > 0) element.setAttribute('inert', '');
  else element.removeAttribute('inert');
}

/**
 * Why the arrangement cannot be applied, with the ways out the editor can offer: the commit an
 * oldest squash needs to fold into, or a message for a commit left without one.
 */
function withFixes(
  session: Arranged & Pick<RewriteSession, 'planning' | 'plan'>,
  model: LogModel | undefined,
): Problem | undefined {
  const problem = applyProblem(session);
  if (!problem) return undefined;
  const sha = problem.sha;
  const fixes: Problem['fixes'][number][] = [];
  if (sha && problem.kind === 'squash-first') {
    const base = session.range.base;
    const older = model && base ? olderBase(model, base, 1) : undefined;
    if (base && older && !older.merge) {
      fixes.push({
        label: `Include ${shortSha(base)}`,
        title: `Add ${shortSha(base)}, the commit below it, to the edit: it folds into that one`,
        run: () => includeOlder(older.base),
      });
    }
    fixes.push({
      label: 'Pick it instead',
      title: 'Keep it as a commit of its own',
      run: () => setAction([sha], 'pick'),
    });
  } else if (sha && problem.kind === 'no-message') {
    const group = groupRewrite(session.entries).find((candidate) => candidate.head.sha === sha);
    const combines = !!group?.members.some((member) => member.action === 'squash');
    fixes.push({
      label: combines ? 'Combine the messages again' : 'Use the original message',
      run: () => resetGroupMessage(sha),
    });
  }
  return { ...problem, fixes };
}
