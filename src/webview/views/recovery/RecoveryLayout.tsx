import { useState, type ReactNode } from 'react';
import { openMenu, type MenuEntry } from '../../components/Menu';
import { Icon } from '../../components/Icon';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { usePanelSize } from '../../components/usePanelSize';
import { fitPane, useStacked } from '../../state/detailsPlacement';
import { ActionButton } from '../log/parts';
import parts from '../log/parts.module.css';
import type { EntryButton } from './RecoveryPane';
import styles from './Recovery.module.css';

interface RecoveryLayoutProps {
  /** Whose saved sizes the pane has. */
  readonly sizes: 'stashes' | 'reflog';
  readonly label: string;
  readonly resizeLabel: string;
  readonly listRef: { readonly current: HTMLDivElement | null };
  readonly children: ReactNode;
  readonly selection?: {
    /** Another entry has another one. */
    readonly id: string;
    readonly title: string;
    /** What git calls it ("stash@{0}", a short hash). */
    readonly name: string;
    readonly buttons: readonly EntryButton[];
    readonly menu: readonly MenuEntry[];
    readonly details: ReactNode;
  };
}

const DEFAULT_HEIGHT = 280;
const DEFAULT_WIDTH = 460;
// Leave two entries visible above the divider, or the list's minimum width beside it.
const LIST_HEIGHT = 100;
const LIST_WIDTH = 220;
// The buttons of a lost entry on one line.
const MIN_WIDTH = 320;
const MIN_HEIGHT = 160;

/**
 * A list with the selected entry's pane beside it, or under it in a narrow view. Where the pane has
 * no room for the files either way, it is a line that opens over the list.
 */
export function RecoveryLayout({
  sizes,
  label,
  resizeLabel,
  listRef,
  children,
  selection,
}: RecoveryLayoutProps) {
  const [width, setWidth] = usePersistentSize(`${sizes}.details`, DEFAULT_WIDTH);
  const [height, setHeight] = usePersistentSize(`${sizes}.details.height`, DEFAULT_HEIGHT);
  const [bodyRef, body] = usePanelSize();
  const [opened, setOpened] = useState<string>();
  const below = LIST_HEIGHT + DEFAULT_HEIGHT + 1;
  const stacked = useStacked(body.width, LIST_WIDTH + MIN_WIDTH + 1, body.height, below);
  const compact = stacked && body.height > 0 && body.height < below;
  const expanded = compact && !!opened && opened === selection?.id;
  if (opened && !expanded) setOpened(undefined);

  const pane = stacked
    ? fitPane(height, MIN_HEIGHT, 900, body.height, LIST_HEIGHT)
    : fitPane(width, MIN_WIDTH, 900, body.width, LIST_WIDTH);
  const primary = selection?.buttons.find((button) => button.primary);
  const back = () => {
    setOpened(undefined);
    requestAnimationFrame(() => {
      const list = listRef.current;
      list?.focus({ preventScroll: true });
      list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    });
  };

  return (
    <div ref={bodyRef} className={styles.body} data-stacked={stacked} data-expanded={expanded || undefined}>
      <div className={styles.list}>{children}</div>
      {!compact ? (
        <Splitter
          orientation={stacked ? 'horizontal' : 'vertical'}
          size={pane.size}
          min={pane.min}
          max={pane.max}
          defaultSize={stacked ? DEFAULT_HEIGHT : DEFAULT_WIDTH}
          onResize={stacked ? setHeight : setWidth}
          label={resizeLabel}
        />
      ) : null}
      {selection || !compact ? (
        <aside
          className={styles.side}
          style={compact ? undefined : stacked ? { height: pane.size } : { width: pane.size }}
          aria-label={label}
        >
          {compact && selection ? (
            <div className={styles.bar} data-keep-clear={!expanded || undefined}>
              {!expanded ? (
                <>
                  <strong title={selection.title}>{selection.title}</strong>
                  <code>{selection.name}</code>
                </>
              ) : null}
              <ActionButton
                icon={expanded ? 'arrow-left' : 'screen-full'}
                label={expanded ? 'Back to list' : 'View details'}
                onClick={expanded ? back : () => setOpened(selection.id)}
              />
              {expanded ? (
                <>
                  <span className={styles.spacer} />
                  {primary ? <ActionButton {...primary} /> : null}
                  <button
                    className={parts.action}
                    type="button"
                    aria-haspopup="menu"
                    aria-label="More actions"
                    title="More actions"
                    onClick={(event) =>
                      openMenu(
                        event.currentTarget,
                        selection.menu.filter((entry) => !('id' in entry) || entry.id !== primary?.id),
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
