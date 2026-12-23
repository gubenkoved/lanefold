import { useCallback, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { openMenu, type MenuEntry } from '../../components/Menu';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { shortSha } from '../../graph/format';
import { useStacked } from '../../state/detailsPlacement';
import { ActionButton } from '../log/parts';
import parts from '../log/parts.module.css';
import styles from './ReflogView.module.css';

interface RecoveryLayoutProps {
  readonly label: string;
  readonly resizeLabel: string;
  readonly listRef: { readonly current: HTMLDivElement | null };
  readonly children: ReactNode;
  readonly selection?: {
    readonly sha: string;
    readonly title: string;
    readonly actions: readonly MenuEntry[];
    readonly primary: 'branch' | 'store' | 'reveal';
    readonly details: ReactNode;
  };
}

const DEFAULT_HEIGHT = 280;
const DEFAULT_WIDTH = 460;
// Leave two entries visible above the divider, or the list's minimum width beside it.
const LIST_HEIGHT = 100;
const LIST_WIDTH = 220;
const MIN_WIDTH = 280;

/** The reflog and the search for lost commits share a divider and a compact recovery view. */
export function RecoveryLayout({ label, resizeLabel, listRef, children, selection }: RecoveryLayoutProps) {
  const [width, setWidth] = usePersistentSize('reflog.details', DEFAULT_WIDTH);
  const [height, setHeight] = usePersistentSize('reflog.details.height', DEFAULT_HEIGHT);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [opened, setOpened] = useState<string>();
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      if (width > 0) setBounds({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const stacked = useStacked(bounds.width, LIST_WIDTH + MIN_WIDTH + 1);
  const available = stacked ? bounds.height - LIST_HEIGHT : bounds.width - LIST_WIDTH;
  const compact = stacked && available - 1 < DEFAULT_HEIGHT;
  const expanded = compact && !!opened && opened === selection?.sha;
  if (opened && !expanded) setOpened(undefined);

  // Fit the saved preference without overwriting it as the panel shrinks.
  const min = stacked ? 160 : MIN_WIDTH;
  const max = Math.max(min, Math.min(900, Math.floor(available) - 1));
  const size = Math.min(max, Math.max(min, stacked ? height : width));
  const primary = selection?.actions.find(
    (action) => 'onSelect' in action && action.id === selection.primary,
  );
  const back = () => {
    setOpened(undefined);
    requestAnimationFrame(() => {
      const list = listRef.current;
      list?.focus({ preventScroll: true });
      list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    });
  };

  return (
    <div ref={measure} className={styles.body} data-stacked={stacked} data-expanded={expanded || undefined}>
      <div className={styles.list}>{children}</div>
      {!compact ? (
        <Splitter
          orientation={stacked ? 'horizontal' : 'vertical'}
          size={size}
          min={min}
          max={max}
          defaultSize={stacked ? DEFAULT_HEIGHT : DEFAULT_WIDTH}
          onResize={stacked ? setHeight : setWidth}
          label={resizeLabel}
        />
      ) : null}
      {selection || !compact ? (
        <aside
          className={styles.side}
          style={compact ? undefined : stacked ? { height: size } : { width: size }}
          aria-label={label}
        >
          {compact && selection ? (
            <div className={styles.bar} data-keep-clear={!expanded || undefined}>
              {!expanded ? (
                <>
                  <strong title={selection.title}>{selection.title}</strong>
                  <code>{shortSha(selection.sha)}</code>
                </>
              ) : null}
              <ActionButton
                icon={expanded ? 'arrow-left' : 'screen-full'}
                label={expanded ? 'Back to list' : 'View details'}
                onClick={expanded ? back : () => setOpened(selection.sha)}
              />
              {expanded && primary && 'onSelect' in primary ? (
                <>
                  <span className={styles.spacer} />
                  <ActionButton
                    icon={primary.icon}
                    label={primary.label}
                    primary
                    disabled={primary.disabled}
                    onClick={primary.onSelect}
                  />
                  <button
                    className={parts.action}
                    type="button"
                    aria-haspopup="menu"
                    aria-label="More actions"
                    title="More actions"
                    onClick={(event) =>
                      openMenu(
                        event.currentTarget,
                        selection.actions.filter((action) => action !== primary),
                      )
                    }
                  >
                    <Icon name="chevron-down" />
                    <span>More</span>
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
          {!compact || expanded ? selection?.details : null}
        </aside>
      ) : null}
    </div>
  );
}
