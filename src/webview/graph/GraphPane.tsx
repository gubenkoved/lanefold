import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { RefInfo } from '../../shared/models';
import { openMenu, type MenuPoint } from '../components/Menu';
import { useHost } from '../hostContext';
import { watchSignatures } from '../state/signatures';
import { useApp } from '../state/store';
import { useAnimationLevel, usePalette } from '../state/theme';
import { columnMenuEntries, setGraphColumns, useGraphColumns } from './columnMenus';
import {
  GraphView,
  type DragItem,
  type EmptyNote,
  type Highlight,
  type PillTarget,
  type RowMark,
  type StashMark,
} from './GraphView';
import type { LogModel } from './logModel';
import type { FoundCommits } from './searchMarks';

export interface GraphPaneCallbacks {
  onSelectionChange?(shas: readonly string[], focused: string | undefined): void;
  onContextMenu?(row: number, at: MenuPoint): void;
  onOpen?(row: number): void;
  onHover?(row: number | undefined, rect: DOMRect | undefined): void;
  onRefClick?(refs: readonly RefInfo[], event: MouseEvent): void;
  onStashClick?(sha: string, event: MouseEvent): void;
  onPillHover?(pill: PillTarget, row: number, rect: DOMRect): void;
  onDrop?(item: DragItem, targetRow: number, at: MenuPoint): void;
}

export interface GraphPaneProps extends GraphPaneCallbacks {
  readonly model: LogModel | undefined;
  /** Animate the switch to a new model (refresh, view change, filter). */
  readonly animate?: boolean;
  readonly highlight?: Highlight;
  /** What a search found: where it matched is marked in the rows. */
  readonly search?: FoundCommits;
  /** Status chips on commits (an operation's progress). */
  readonly marks?: ReadonlyMap<string, RowMark>;
  /** The commits stashes were made on: each carries a stash pill. */
  readonly stashes?: ReadonlyMap<string, StashMark>;
  /** What to say when there are no rows, in place of the graph's own words. */
  readonly emptyNote?: EmptyNote;
  readonly className?: string;
  /** Receives the imperative graph (for keyboard shortcuts, reveal, selection). */
  readonly graphRef?: { current: GraphView | undefined };
  readonly label?: string;
}

/** Mounts the imperative {@link GraphView} and keeps it in sync with React state. */
export function GraphPane({
  model,
  animate,
  highlight,
  search,
  marks,
  stashes,
  emptyNote,
  className,
  graphRef,
  label,
  ...callbacks
}: GraphPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<GraphView | undefined>(undefined);
  const callbacksRef = useRef(callbacks);
  useLayoutEffect(() => {
    callbacksRef.current = callbacks;
  });

  const settings = useApp((state) => state.settings);
  const { rpc } = useHost();
  useEffect(() => watchSignatures(rpc), [rpc]);
  const palette = usePalette();
  const animations = useAnimationLevel();
  // One choice of columns for every graph: changed in one, they all follow.
  const columns = useGraphColumns((state) => state.columns);
  const options = useMemo(
    () => ({
      density: settings.density,
      curved: settings.graphStyle === 'curved',
      palette,
      animations,
      columns,
      dateFormat: settings.dateFormat,
    }),
    [settings.density, settings.graphStyle, palette, animations, columns, settings.dateFormat],
  );

  useLayoutEffect(() => {
    const view = new GraphView(
      containerRef.current!,
      {
        onSelectionChange: (shas, focused) => callbacksRef.current.onSelectionChange?.(shas, focused),
        onContextMenu: (row, at) => callbacksRef.current.onContextMenu?.(row, at),
        onOpen: (row) => callbacksRef.current.onOpen?.(row),
        onHover: (row, rect) => callbacksRef.current.onHover?.(row, rect),
        onRefClick: (refs, event) => callbacksRef.current.onRefClick?.(refs, event),
        onStashClick: (sha, event) => callbacksRef.current.onStashClick?.(sha, event),
        // Only views that show cards by pills take their hover (others leave pills their tooltips).
        onPillHover: callbacksRef.current.onPillHover
          ? (pill, row, rect) => callbacksRef.current.onPillHover?.(pill, row, rect)
          : undefined,
        // Only views where a drop does something let pills and commits be dragged.
        onDrop: callbacksRef.current.onDrop
          ? (item, row, at) => callbacksRef.current.onDrop?.(item, row, at)
          : undefined,
        onColumnsMenu: (column, anchor) =>
          openMenu(
            anchor,
            () =>
              columnMenuEntries(useGraphColumns.getState().columns, {
                column,
                ...view.columnFit,
                fit: (id) => view.fitToText(id),
              }),
            () => {
              // Its own column taken out of the graph, a heading cannot have the focus back.
              if (anchor instanceof Element && anchor.getClientRects().length === 0) view.focusHeadings();
            },
          ),
        onColumnsChange: setGraphColumns,
      },
      options,
    );
    if (label) view.root.setAttribute('aria-label', label);
    viewRef.current = view;
    if (graphRef) graphRef.current = view;
    return () => {
      view.dispose();
      viewRef.current = undefined;
      if (graphRef) graphRef.current = undefined;
    };
    // The graph lives as long as the pane; everything else is pushed through effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => viewRef.current?.setOptions(options), [options]);

  useLayoutEffect(() => {
    viewRef.current?.setModel(model, { animate });
    // `animate` describes this particular model switch only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  useEffect(() => viewRef.current?.setHighlight(highlight), [highlight, model]);
  useEffect(() => viewRef.current?.setSearch(search), [search]);
  useEffect(() => viewRef.current?.setMarks(marks), [marks, model]);
  useEffect(() => viewRef.current?.setStashes(stashes), [stashes, model]);
  useEffect(() => viewRef.current?.setEmptyNote(emptyNote), [emptyNote]);

  return <div ref={containerRef} className={className} />;
}
