import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { absoluteTime, relativeTime } from '../../../shared/time';
import { Count } from '../../components/Count';
import { Icon } from '../../components/Icon';
import { pointOf, type MenuPoint } from '../../components/Menu';
import { scrollParent, useViewWindow } from '../log/viewWindow';
import styles from './Recovery.module.css';

/*
 * What Stashes, Reflog and Lost commits have in common: these are the places to get work back
 * from, so one learnt is all three. The bar over the list and the list are here, what shows of the
 * selected entry is in RecoveryPane, and RecoveryLayout places the two.
 */

export function RecoveryToolbar({
  icon,
  title,
  count,
  picker,
  note,
  actions,
}: {
  icon: string;
  title: string;
  /** How many there are, when that is known. */
  count?: number;
  /** Chooses what is listed; it says so itself where there is no room for the title. */
  picker?: ReactNode;
  /** What is listed, in a few words. */
  note?: string;
  actions?: ReactNode;
}) {
  return (
    <div className={styles.toolbar} data-picker={!!picker || undefined}>
      <span className={styles.toolbarTitle}>
        <Icon name={icon} />
        <span>{title}</span>
        {count === undefined ? null : <Count>{count}</Count>}
      </span>
      {picker}
      {note ? <span className={styles.toolbarNote}>{note}</span> : null}
      <span className={styles.toolbarEnd}>{actions}</span>
    </div>
  );
}

/** Every row is this high (px; see `.row`): which ones are in sight follows from the scrolling. */
const ROW_HEIGHT = 46;
/** Lists up to this long draw every row; longer ones those near the view, and the selected one. */
const DRAW_ALL = 100;
/** How far beyond the view rows are drawn (px). */
const OVERSCAN = 480;

export interface RecoveryRow {
  /** The row's id in the document. */
  readonly id: string;
  readonly icon: string;
  readonly title: string;
  /** The second line: what it is called in git first. */
  readonly meta: ReactNode;
  /** Seconds since the epoch. */
  readonly time: number;
  readonly tooltip: string;
  /** Nothing holds it any more. */
  readonly lost?: boolean;
}

export interface RecoveryListProps<T> {
  readonly label: string;
  readonly listRef: { readonly current: HTMLDivElement | null };
  readonly items: readonly T[];
  readonly rowOf: (item: T) => RecoveryRow;
  /** One of `items`. */
  readonly selected: T | undefined;
  readonly onSelect: (item: T) => void;
  /** Enter and a double-click: it shows what is in the entry, and never changes anything. */
  readonly onOpen: (item: T) => void;
  readonly onMenu: (item: T, at: MenuPoint) => void;
  /** The Delete key, where entries can be removed. */
  readonly onDelete?: (item: T) => void;
}

/** The entries, newest first. One is selected at a time, and the arrow keys move the selection. */
export function RecoveryList<T>({
  label,
  listRef,
  items,
  rowOf,
  selected,
  onSelect,
  onOpen,
  onMenu,
  onDelete,
}: RecoveryListProps<T>) {
  const windowed = items.length > DRAW_ALL;
  const view = useViewWindow(listRef, windowed);
  const current = selected === undefined ? -1 : items.indexOf(selected);

  const shown: number[] = [];
  const first = windowed ? Math.max(0, Math.floor((view.top - OVERSCAN) / ROW_HEIGHT)) : 0;
  const last = windowed ? Math.ceil((view.bottom + OVERSCAN) / ROW_HEIGHT) : items.length;
  if (current >= 0 && current < first) shown.push(current);
  for (let index = first; index < Math.min(last, items.length); index++) shown.push(index);
  if (current >= last) shown.push(current);

  // The selected row is always drawn: once a key has moved the selection, it scrolls into view.
  const reveal = () =>
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  const moved = useRef(false);
  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    reveal();
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (selected === undefined || event.target !== event.currentTarget) return;
    const go = (index: number) => {
      const next = Math.max(0, Math.min(items.length - 1, index));
      if (next === current) return reveal();
      moved.current = true;
      onSelect(items[next]!);
    };
    const height = scrollParent(event.currentTarget)?.clientHeight ?? 0;
    const page = Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
    if (event.key === 'ArrowDown') go(current + 1);
    else if (event.key === 'ArrowUp') go(current - 1);
    else if (event.key === 'PageDown') go(current + page);
    else if (event.key === 'PageUp') go(current - page);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(items.length - 1);
    else if (event.key === 'Enter') onOpen(selected);
    else if (event.key === 'Delete' && onDelete) onDelete(selected);
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      reveal();
      const about = event.currentTarget.querySelector('[aria-selected="true"]');
      if (!about) return;
      const { left, bottom } = about.getBoundingClientRect();
      onMenu(selected, { x: left + 24, y: bottom, about });
    } else return;
    event.preventDefault();
  };

  return (
    <div
      ref={listRef}
      className={styles.options}
      style={{ height: items.length * ROW_HEIGHT }}
      role="listbox"
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={selected === undefined ? undefined : rowOf(selected).id}
      onKeyDown={onKeyDown}
    >
      {shown.map((index, position) => {
        const item = items[index]!;
        const row = rowOf(item);
        // The room of the rows before it that are not drawn.
        const gap = index - (position === 0 ? 0 : shown[position - 1]! + 1);
        return (
          <div
            key={row.id}
            id={row.id}
            role="option"
            aria-selected={index === current}
            aria-posinset={index + 1}
            aria-setsize={items.length}
            className={styles.row}
            data-lost={row.lost || undefined}
            style={gap > 0 ? { marginTop: gap * ROW_HEIGHT } : undefined}
            title={row.tooltip}
            onClick={() => {
              onSelect(item);
              listRef.current?.focus({ preventScroll: true });
            }}
            onDoubleClick={() => onOpen(item)}
            onContextMenu={(event) => {
              event.preventDefault();
              onSelect(item);
              onMenu(item, pointOf(event));
            }}
          >
            <Icon name={row.icon} className={styles.rowIcon} />
            <span className={styles.rowText}>
              <span className={styles.rowTitle}>{row.title}</span>
              <span className={styles.rowMeta}>{row.meta}</span>
            </span>
            <span className={styles.rowTime} title={absoluteTime(row.time)}>
              {relativeTime(row.time)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
