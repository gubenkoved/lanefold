/** The plan has the graph's commit fields, flanked by the fixed editing and simulation controls. */
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { Icon } from '../../components/Icon';
import { useColumnControls, type ColumnPull } from '../../components/useColumnControls';
import { columnMenuEntries, columnStore } from '../../graph/columnMenus';
import {
  COLUMN_HEADINGS,
  COLUMN_NAMES,
  COLUMN_WIDTHS,
  DEFAULT_COLUMNS,
  MIN_MESSAGE,
  NAME_WIDTH,
  clampWidth,
  fitColumns,
  gridTemplate,
  headingTitle,
  parseColumns,
  resizable,
  resizeColumn,
  visibleColumns,
  type ColumnId,
  type GraphColumns,
} from '../../graph/columns';
import { ColumnText } from '../../graph/columnText';
import shared from '../../graph/Column.module.css';
import { absoluteTime } from '../../graph/format';
import { shownSha, type PlanRow } from '../../state/rewrite';
import { useApp } from '../../state/store';
import { Avatar } from '../log/parts';
import styles from './HistoryEditor.module.css';

const defaults: GraphColumns = { ...DEFAULT_COLUMNS, order: ['message', 'author', 'date', 'sha'] };
const plan = columnStore('lanefold.rewrite.columns', defaults, (value) => {
  const saved = parseColumns(value);
  return {
    ...defaults,
    order: saved.order.filter((id) => defaults.order.includes(id)),
    hidden: [...defaults.hidden, ...saved.hidden.filter((id) => defaults.order.includes(id))],
    widths: saved.widths,
  };
});
// Grip, lane, action chip. The simulation status stays at the far end of every row.
const LEFT = 18 + 40 + 86;
const RIGHT = 24;
const META_SIZE = 12;

function usePlanLayout(width: number, compact: boolean, pull?: ColumnPull<ColumnId>) {
  const [labels] = useState(() => new ColumnText(document.body));
  const columns = plan.useColumns((state) => state.columns);
  const dates = useApp((state) => state.settings.dateFormat);
  return useMemo(() => {
    const room = Math.max(0, width - LEFT - RIGHT);
    const fit = fitColumns(columns, room, dates);
    // On the smallest panels protect the message even after the date reaches its minimum.
    const dropped = new Set(fit.dropped);
    if (room < MIN_MESSAGE + clampWidth('date', 0)) dropped.add('date');
    const shown = compact ? ['message' as const] : visibleColumns(columns, dropped);
    const widths = { ...fit.widths, message: room };
    if (pull && resizable(pull.column)) widths[pull.column] = pull.width;
    for (const id of shown) if (id !== 'message') widths.message -= widths[id];
    const starts: Partial<Record<ColumnId, number>> = {};
    let x = LEFT;
    for (const id of shown) {
      starts[id] = x;
      x += widths[id];
    }
    return { labels, dates, columns, shown, widths, starts, dropped, compact: fit.compact };
  }, [columns, dates, width, compact, pull, labels]);
}
const Layout = createContext<ReturnType<typeof usePlanLayout> | null>(null);

export function PlanTable({
  rows,
  scroll,
  list,
  compact,
  children,
}: {
  rows: readonly PlanRow[];
  scroll: RefObject<HTMLDivElement | null>;
  list: RefObject<HTMLDivElement | null>;
  compact: boolean;
  children: ReactNode;
}) {
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const measure = () => {
      if (node.clientWidth) setSize({ width: node.clientWidth, height: node.parentElement!.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [scroll]);
  const [pull, setPull] = useState<ColumnPull<ColumnId>>();
  const layout = usePlanLayout(width, compact, pull);
  const { columns, shown, widths, starts, labels, dropped } = layout;
  const setWidth = (id: ColumnId, to: number) => {
    if (resizable(id)) plan.set(resizeColumn(columns, id, to));
  };
  const widthWithin = (id: ColumnId, to: number) =>
    resizable(id)
      ? clampWidth(id, Math.min(to, widths[id] + Math.max(0, widths.message - MIN_MESSAGE)))
      : widths[id];
  const fitToText = (id: ColumnId) => {
    if (!resizable(id) || !shown.includes(id)) return;
    let widest = id === 'author' ? NAME_WIDTH : COLUMN_WIDTHS[id];
    for (const { commit } of rows) {
      if (id === 'author') widest = Math.max(widest, labels.personWidth(commit.authorName, META_SIZE));
      if (id === 'date') widest = Math.max(widest, labels.dateWidth(commit.authorTime, META_SIZE));
      if (id === 'sha') widest = Math.max(widest, labels.hashWidth(shownSha(commit)));
    }
    setWidth(id, widthWithin(id, Math.ceil(widest)));
  };
  const controls = useColumnControls<ColumnId>({
    columns: shown,
    order: columns.order,
    widths,
    starts,
    width: width - RIGHT,
    height,
    list,
    pull,
    setPull,
    setWidth,
    setOrder: (order) => plan.set({ ...columns, order }),
    widthWithin,
    edgeAfter: (id) => {
      const at = shown.indexOf(id);
      const next = shown[at + 1];
      if (!next) return;
      return at < shown.indexOf('message') ? { column: id, sign: 1 } : { column: next, sign: -1 };
    },
    canResize: resizable,
    fitToText,
    names: COLUMN_NAMES,
    menu: (column) =>
      columnMenuEntries(
        columns,
        { column, visible: shown, fit: fitToText, dropped, compact: layout.compact },
        plan,
      ),
  });
  return (
    <div
      className={`${styles.planPane} ${shared.surface}`}
      data-dragging={controls.dragging}
      style={{ '--lf-columns': gridTemplate(shown, widths) } as CSSProperties}
    >
      <div {...controls.toolbar} className={`${styles.columns} ${shared.head}`} style={{ width }}>
        <span />
        <span />
        <span className={styles.actionHeading}>Action</span>
        {shown.map((id) => {
          const text = id === 'message' ? 'Commit message (newest first)' : COLUMN_HEADINGS[id];
          const caption =
            id === 'message' && widths.message < labels.measure(text.toUpperCase(), 600) + 28
              ? COLUMN_HEADINGS.message
              : text;
          const icon = labels.headingIcon(id, text, widths[id]);
          return (
            <div key={id} {...controls.cell(id)}>
              <button
                type="button"
                className={shared.heading}
                {...controls.heading(id)}
                aria-haspopup="menu"
                aria-label={COLUMN_NAMES[id]}
                data-icon={icon}
                title={headingTitle(text, resizable(id))}
                aria-description={
                  resizable(id) ? `${widths[id]} pixels. Shift+Left or Shift+Right to resize.` : undefined
                }
                aria-keyshortcuts={
                  resizable(id)
                    ? 'Alt+ArrowLeft Alt+ArrowRight Shift+ArrowLeft Shift+ArrowRight'
                    : 'Alt+ArrowLeft Alt+ArrowRight'
                }
              >
                {icon ? (
                  <Icon name={icon} className={shared.headingIcon} />
                ) : (
                  <span className={shared.headingText}>{caption}</span>
                )}
              </button>
              {controls.edge(id)}
            </div>
          );
        })}
        <button
          type="button"
          className={styles.configure}
          aria-label="Choose columns"
          aria-haspopup="menu"
          title="Choose columns"
          onClick={(e) => controls.openColumnMenu(undefined, e.currentTarget)}
        >
          <Icon name="settings" />
        </button>
        {controls.guide}
      </div>
      <Layout.Provider value={layout}>{children}</Layout.Provider>
    </div>
  );
}

/** Only these cells change during a resize. The row, lane and action retain their identity. */
export function PlanCells({ commit, children }: { commit: PlanRow['commit']; children: ReactNode }) {
  const { labels, shown, widths, dates } = useContext(Layout)!;
  return shown.map((id) => {
    switch (id) {
      case 'message':
        return children;
      case 'author': {
        const { authorName: name, authorEmail: email } = commit;
        const person = labels.person(name, widths.author, META_SIZE);
        return (
          <span key={id} className={styles.author} title={`${name} <${email}>`}>
            <Avatar name={name} email={email} size={18} />
            {person ? (
              <span className={styles.authorName}>
                {person}
                {email && labels.fitsEmail(name, email, widths.author, META_SIZE) ? (
                  <span className={styles.email}>{email}</span>
                ) : null}
              </span>
            ) : null}
          </span>
        );
      }
      case 'date':
        return (
          <span key={id} className={styles.date} title={absoluteTime(commit.authorTime)}>
            {labels.date(commit.authorTime, widths.date, META_SIZE, dates)}
          </span>
        );
      case 'sha': {
        const sha = shownSha(commit);
        return (
          <span key={id} className={styles.sha} title={sha}>
            {labels.hash(sha, widths.sha)}
          </span>
        );
      }
    }
    return null;
  });
}
