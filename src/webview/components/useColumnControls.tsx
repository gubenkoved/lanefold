/** Header gestures shared by lists with one flexible column and a set of fixed-width fields. */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { followPointer } from './followPointer';
import { openMenu, pointOf, type MenuAnchor, type MenuEntry } from './Menu';
import { moveInOrder, shiftInOrder } from '../graph/columnOrder';
import { steppedWidth } from '../graph/columns';
import styles from '../graph/Column.module.css';

export interface ColumnPull<C> {
  after: C;
  column: C;
  width: number;
}
interface Drop<C> {
  order: readonly C[];
  x: number;
}

export function useColumnControls<C extends string>({
  columns,
  order,
  widths,
  starts,
  width,
  height,
  list,
  pull,
  setPull,
  setWidth,
  setOrder,
  widthWithin,
  edgeAfter,
  canResize,
  fitToText,
  menu,
  names,
}: {
  columns: readonly C[];
  order: readonly C[];
  widths: Readonly<Partial<Record<C, number>>>;
  starts: Readonly<Partial<Record<C, number>>>;
  width: number;
  height: number;
  list: RefObject<HTMLElement | null>;
  pull: ColumnPull<C> | undefined;
  setPull: (next: ColumnPull<C> | undefined) => void;
  setWidth: (column: C, width: number) => void;
  setOrder: (order: readonly C[]) => void;
  widthWithin: (column: C, width: number) => number;
  edgeAfter: (column: C) => { column: C; sign: 1 | -1 } | undefined;
  canResize: (column: C) => boolean;
  fitToText: (column: C) => void;
  menu: (column: C | undefined) => MenuEntry[];
  names: Readonly<Record<C, string>>;
}) {
  const [held, setHeld] = useState<{ column: C; dx: number; drop?: Drop<C> }>();
  const head = useRef<HTMLDivElement>(null);
  const stopDrag = useRef<() => void>(undefined);
  useEffect(() => () => stopDrag.current?.(), []);
  /** A heading was dragged: the click that ends it does not sort. */
  const dragged = useRef(false);

  const resize = (after: C, event: PointerEvent) => {
    const edge = edgeAfter(after);
    if (event.button !== 0 || !edge) return;
    event.preventDefault();
    stopDrag.current?.();
    const { column, sign } = edge;
    const from = widths[column]!;
    let to = from;
    setPull({ after, column, width: from });
    stopDrag.current = followPointer(event, {
      onMove: (dx) => {
        const next = widthWithin(column, from + sign * dx);
        if (next === to) return;
        to = next;
        setPull({ after, column, width: to });
      },
      onEnd: (done) => {
        setPull(undefined);
        if (done && to !== from) setWidth(column, to);
      },
    });
  };
  /** Where a heading dropped at `x` (px from the list's left) takes its column; undefined: nowhere new. */
  const dropAt = (column: C, x: number): Drop<C> | undefined => {
    const others = columns.filter((other) => other !== column);
    const last = others.at(-1);
    if (!last) return undefined;
    const before = others.find((other) => x < starts[other]! + widths[other]! / 2);
    const next = moveInOrder(order, column, before);
    if (next.filter((other) => columns.includes(other)).join() === columns.join()) return undefined;
    return { order: next, x: before ? starts[before]! : starts[last]! + widths[last]! };
  };
  const drag = (column: C, event: PointerEvent) => {
    if (event.button !== 0) return;
    stopDrag.current?.();
    dragged.current = false;
    const left = head.current!.getBoundingClientRect().left;
    const start = starts[column]!;
    let drop: Drop<C> | undefined;
    stopDrag.current = followPointer(event, {
      onMove: (dx, clientX) => {
        if (!dragged.current && Math.abs(dx) < 4) return;
        dragged.current = true;
        drop = dropAt(column, clientX - left);
        // It follows the pointer as far as the headings go.
        const inside = Math.max(-start, Math.min(width - start - widths[column]!, dx));
        setHeld({ column, dx: inside, drop });
      },
      onEnd: (done) => {
        setHeld(undefined);
        if (done && drop) setOrder(drop.order);
      },
    });
  };

  const [tabStop, setTabStop] = useState<C>();
  const stop = tabStop && columns.includes(tabStop) ? tabStop : columns[0];
  const headingOf = (column: C) =>
    head.current?.querySelector<HTMLElement>(`[data-column='${column}'] > button`);
  /** Moved with the keyboard, a heading keeps the focus: its element was taken out and put back. */
  const refocus = useRef<C>(undefined);
  useLayoutEffect(() => {
    if (refocus.current) headingOf(refocus.current)?.focus();
    refocus.current = undefined;
  });
  // The menu stays open from tick to tick: each time it says how the columns fit the list then.
  const columnMenu = useRef<(column: C | undefined) => MenuEntry[]>(() => []);
  useLayoutEffect(() => {
    columnMenu.current = menu;
  });
  const openColumnMenu = (column: C | undefined, at: MenuAnchor) =>
    openMenu(
      at,
      () => columnMenu.current(column),
      () => {
        // Its own column taken out of the list, a heading cannot have the focus back.
        if (at instanceof Element && !at.isConnected)
          head.current?.querySelector<HTMLElement>('[data-column] > button')?.focus();
      },
    );
  const onHeadingKey = (column: C, event: KeyboardEvent<HTMLElement>) => {
    const index = columns.indexOf(column);
    const focusAt = (at: number) => {
      const next = columns[Math.max(0, Math.min(columns.length - 1, at))]!;
      setTabStop(next);
      headingOf(next)?.focus();
    };
    const way = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : undefined;
    if (way && event.altKey) {
      const next = shiftInOrder(order, column, way, columns);
      if (next) {
        refocus.current = column;
        setOrder(next);
      }
    } else if (way && event.shiftKey) {
      if (canResize(column))
        setWidth(column, widthWithin(column, steppedWidth(column, widths[column]!, way)));
    } else if (way) focusAt(index + way);
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(columns.length - 1);
    // Down to the rows.
    else if (event.key === 'ArrowDown') list.current?.focus({ preventScroll: true });
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
      openColumnMenu(column, event.currentTarget);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const line = held?.drop?.x ?? (pull && starts[pull.after]! + widths[pull.after]!);
  return {
    dragging: held ? 'heading' : pull ? 'edge' : undefined,
    toolbar: {
      ref: head,
      role: 'toolbar',
      'aria-label': 'Columns',
      onContextMenu: (event: MouseEvent) => {
        event.preventDefault();
        const cell = (event.target as Element).closest<HTMLElement>('[data-column]');
        const column = columns.find((one) => one === cell?.dataset.column);
        const at = pointOf(event);
        openColumnMenu(column, { ...at, about: cell ?? at.about });
      },
    },
    cell: (column: C) => ({
      className: styles.headCell,
      'data-column': column,
      'data-held': held?.column === column || undefined,
      style: held?.column === column ? { transform: `translateX(${held.dx}px)` } : undefined,
    }),
    heading: (column: C) => ({
      tabIndex: column === stop ? 0 : -1,
      onFocus: () => setTabStop(column),
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => onHeadingKey(column, event),
      onPointerDown: (event: PointerEvent) => drag(column, event),
      onClick: (event: MouseEvent) => {
        if (!event.detail || !dragged.current) openColumnMenu(column, event.currentTarget);
      },
    }),
    dragged,
    openColumnMenu,
    edge: (column: C) => {
      const edge = edgeAfter(column);
      return edge ? (
        <span
          className={styles.edge}
          role="separator"
          aria-orientation="vertical"
          aria-label={`Width of ${names[edge.column]}`}
          title="Drag to resize, double-click to fit the text"
          onPointerDown={(event) => resize(column, event)}
          onDoubleClick={() => fitToText(edge.column)}
        />
      ) : null;
    },
    guide:
      line === undefined ? null : (
        <span className={styles.line} style={{ left: Math.round(line) - 1, height }} aria-hidden="true">
          {pull && <span className={styles.widthHint}>{pull.width} px</span>}
        </span>
      ),
  };
}
