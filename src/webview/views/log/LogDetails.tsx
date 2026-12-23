import { useCallback, useState, type ReactNode } from 'react';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { isWorkingTreeSha, shortSha, workingTreeCounts } from '../../graph/format';
import type { LogModel, RowSource } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { STACK_BELOW, useDetailsPlacement, isStacked } from '../../state/detailsPlacement';
import { fetchCommitDetails, useQuery } from '../../state/queries';
import { ActionButton, useModelVersion } from './parts';
import { selectionLabel } from './selectionRange';
import styles from './LogView.module.css';

export { STACK_BELOW };
const DEFAULT_HEIGHT = 240;
const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 260;
// The graph keeps this much beside the pane: its message column and a few lanes.
const GRAPH_WIDTH = 240;
// Column headings, three rows at the largest density and the splitter.
const GRAPH_SPACE = 24 + 3 * 30 + 1;

export function useDetailsLayout(open: boolean, selection: readonly string[]) {
  const [{ width, height }, setBounds] = useState({ width: 0, height: 0 });
  const [savedWidth, setWidth] = usePersistentSize('details.width', DEFAULT_WIDTH);
  const [savedHeight, setHeight] = usePersistentSize('details.height', DEFAULT_HEIGHT);
  const [showFull, setShowFull] = useState(false);

  // The toolbars can wrap. Measure what remains, keeping a hidden tab's last size.
  const bodyRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      if (width > 0) setBounds({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const placement = useDetailsPlacement();
  const stacked = isStacked(placement, width, MIN_WIDTH + GRAPH_WIDTH + 1);
  const hint = stacked && selection.length === 0;
  const compact = open && stacked && !hint && height < GRAPH_SPACE + DEFAULT_HEIGHT;
  const expanded = compact && showFull;
  // Returning to a short panel after a resize starts with the graph again.
  if (width > 0 && !compact && showFull) setShowFull(false);

  // Only an explicit resize should change the preferred size for larger panels.
  // Below by choice, the pane may take all but the graph's few rows; beside, all but its width.
  const min = stacked ? 120 : MIN_WIDTH;
  const max = stacked
    ? Math.max(min, Math.min(placement === 'below' ? Infinity : 640, Math.floor(height) - GRAPH_SPACE))
    : Math.max(min, Math.min(Math.max(320, Math.round(width * 0.6)), Math.floor(width) - GRAPH_WIDTH - 1));
  const size = Math.min(max, Math.max(min, stacked ? savedHeight : savedWidth));
  return {
    bodyRef,
    width,
    stacked,
    hint,
    tight: stacked && height < 24 + 30 + 32,
    compact,
    expanded,
    setShowFull,
    min,
    max,
    size,
    onResize: stacked ? setHeight : setWidth,
  };
}

function Summary({
  model,
  selection,
  repository,
}: {
  model: LogModel;
  selection: readonly string[];
  repository?: RowSource;
}) {
  useModelVersion(model);
  const { rpc } = useHost();
  const sha = selection[0]!;
  const commit = selection.length === 1 && !isWorkingTreeSha(sha);
  // The full pane reuses this cached result. In a combined log the repository
  // name takes the place of the file count.
  const { data } = useQuery(commit && !repository ? `${model.repoId}:${sha}` : undefined, () =>
    fetchCommitDetails(rpc, model.repoId, sha),
  );
  let subject: string;
  let note: string | undefined;
  if (selection.length > 1) {
    subject = selectionLabel(selection, 'summary');
  } else if (isWorkingTreeSha(sha)) {
    subject = 'Uncommitted changes';
    if (model.workingTree) note = workingTreeCounts(model.workingTree).join(', ');
  } else {
    const current = data?.sha === sha ? data : undefined;
    const meta = current ?? model.metaOf(sha);
    subject = meta ? meta.subject || '(no message)' : shortSha(sha);
    if (current) {
      const count = current.files.length;
      note = `${count} ${count === 1 ? 'file' : 'files'} changed`;
    }
  }
  if (repository) note = repository.name;
  return (
    <>
      <strong title={subject}>{subject}</strong>
      {note ? (
        <span className={repository ? undefined : styles.counts} title={note}>
          {note}
        </span>
      ) : null}
    </>
  );
}

export function LogDetails({
  layout,
  model,
  selection,
  repository,
  onBack,
  children,
}: {
  layout: ReturnType<typeof useDetailsLayout>;
  model: LogModel;
  selection: readonly string[];
  repository?: RowSource;
  onBack: () => void;
  children: ReactNode;
}) {
  const { stacked, hint, compact, expanded, setShowFull, size, min, max, onResize } = layout;
  const split = !hint && !compact;
  // An empty hint must not take the last visible row below a conflict banner.
  if (hint && layout.tight) return null;
  return (
    <>
      {split ? (
        <Splitter
          orientation={stacked ? 'horizontal' : 'vertical'}
          size={size}
          min={min}
          max={max}
          defaultSize={stacked ? DEFAULT_HEIGHT : DEFAULT_WIDTH}
          onResize={onResize}
          label="Resize details"
        />
      ) : null}
      <aside
        className={styles.details}
        style={!split ? undefined : stacked ? { height: size } : { width: size }}
        aria-label="Commit details"
      >
        {compact ? (
          <div
            className={styles.summary}
            data-tight={(layout.tight && !expanded) || undefined}
            data-picker-fallback={!expanded || undefined}
          >
            {!expanded ? <Summary model={model} selection={selection} repository={repository} /> : null}
            <ActionButton
              icon={expanded ? 'arrow-left' : 'screen-full'}
              label={expanded ? 'Back to graph' : 'View changes'}
              onClick={() => {
                setShowFull(!expanded);
                if (expanded) requestAnimationFrame(onBack);
              }}
            />
          </div>
        ) : null}
        {!compact || expanded ? children : null}
      </aside>
    </>
  );
}
