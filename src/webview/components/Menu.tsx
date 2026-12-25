import { computePosition, flip, offset, shift, type Placement, type VirtualElement } from '@floating-ui/dom';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { create } from 'zustand';
import { chooseAction } from '../state/reviewFirst';
import { ArrowKey, type ArrowShortcut } from './ArrowKey';
import { AsWritten } from './AsWritten';
import { DirectionArrow, Icon } from './Icon';
import { hintKind } from './menuHint';
import { closeByPress, useOpener } from './opener';
import { inlinePath, pathLabel } from './PathText';
import { entryStartingWith, typeLetter, type Typed } from './typeAhead';
import styles from './Menu.module.css';

interface HintEndpoint {
  readonly label: string;
  readonly value: string;
}

interface ComparisonHint {
  readonly from: HintEndpoint;
  readonly to: HintEndpoint;
}

export type MenuEntry =
  | {
      readonly kind?: 'item';
      readonly id: string;
      readonly label: string;
      readonly icon?: string;
      /**
       * A secondary line, shown in the footer while the item is active: the git command the
       * action runs (after a `$` prompt when it starts with `git`), a value it uses, or a note.
       */
      readonly hint?: string | ComparisonHint;
      readonly shortcut?: string | ArrowShortcut;
      readonly disabled?: boolean;
      /** Why the item is disabled: the footer says it when the item is pointed at. */
      readonly reason?: string;
      readonly danger?: boolean;
      readonly checked?: boolean;
      /** Choosing it leaves the menu open, to choose more (see `openMenu`'s entries). */
      readonly stays?: boolean;
      /** How many there are of what it stands for, at the end of the row. */
      readonly count?: number;
      /** What it is set to now, at the end of the row. */
      readonly value?: string;
      /** A second action, in place of the count while the item is active (Ctrl+Enter). */
      readonly aside?: { readonly label: string; readonly title: string; readonly onSelect: () => void };
      /** A color the label starts with (what the item stands for, e.g. a repository's). */
      readonly swatch?: string;
      readonly onSelect: () => void;
    }
  | {
      readonly kind: 'submenu';
      readonly id: string;
      readonly label: string;
      readonly icon?: string;
      /** A note for the footer (see an item's). */
      readonly hint?: string;
      readonly disabled?: boolean;
      /** Why the submenu is disabled (see an item's). */
      readonly reason?: string;
      /** What is chosen in it now, before its arrow. */
      readonly value?: string;
      readonly entries: readonly MenuEntry[];
    }
  | { readonly kind: 'separator' }
  /** A section label ("Order", "Bisect"), in capitals but for a `name` in it. */
  | { readonly kind: 'header'; readonly label: string; readonly name?: string }
  /** What the menu acts on (a branch, a commit), named as written: case and all. */
  | {
      readonly kind: 'title';
      readonly label: string;
      readonly direction?: { readonly from: string; readonly to: string };
    };

/** Keep the accessible name and tooltip readable even when either label is truncated. */
export function directionTitle(from: string, to: string): MenuEntry {
  return { kind: 'title', label: `${from} to ${to}`, direction: { from, to } };
}

/** A point to open a menu at (a right click's: see `pointOf`), and what the menu is about. */
export interface MenuPoint {
  readonly x: number;
  readonly y: number;
  /**
   * What the menu acts on, which stays clear of the tint (see `useOpener`): an element (a row among
   * those chosen stands for all of them), or what finds the elements each time it is asked.
   */
  readonly about: Element | (() => readonly Element[]) | undefined;
}

export type MenuAnchor = Element | MenuPoint;

/** For a menu from the keyboard whose row is not on screen. */
export const NOWHERE: MenuPoint = { x: 0, y: 0, about: undefined };

/** The point of a right click, for the menu of the element that handles it. */
export function pointOf(event: {
  readonly currentTarget: EventTarget | null;
  readonly clientX: number;
  readonly clientY: number;
}): MenuPoint {
  const { currentTarget, clientX, clientY } = event;
  return { x: clientX, y: clientY, about: currentTarget instanceof Element ? currentTarget : undefined };
}

interface MenuState {
  readonly open: boolean;
  readonly anchor?: MenuAnchor;
  readonly entries: readonly MenuEntry[];
  /** The entries as they are now, once one that `stays` was chosen. */
  readonly refresh?: () => readonly MenuEntry[];
  /** The item that was chosen last and left the menu open: screen readers hear what it is now. */
  readonly chosen?: string;
  readonly onClose?: () => void;
  /** Where focus goes back to when the menu closes (what had it before the menu opened). */
  readonly returnFocus?: HTMLElement;
  /** Increments per opened menu (a fresh panel each time). */
  readonly version: number;
}

const useMenuStore = create<MenuState>(() => ({ open: false, entries: [], version: 0 }));

/**
 * Opens a menu at an element or a point (e.g. a context-menu click). A menu with items that leave
 * it open gives its entries as a function, which is asked again after each of them.
 */
export function openMenu(
  anchor: MenuAnchor,
  entries: readonly MenuEntry[] | (() => readonly MenuEntry[]),
  onClose?: () => void,
): void {
  const previous = useMenuStore.getState();
  previous.onClose?.();
  const active = document.activeElement;
  const returnFocus = previous.open
    ? previous.returnFocus
    : active instanceof HTMLElement && !active.closest('[role="menu"]')
      ? active
      : undefined;
  useMenuStore.setState((state) => ({
    open: true,
    anchor,
    ...(typeof entries === 'function'
      ? { entries: entries(), refresh: entries }
      : { entries, refresh: undefined }),
    chosen: undefined,
    onClose,
    returnFocus,
    version: state.version + 1,
  }));
}

/** Asks an open menu's entries again: what they say of changed (see `openMenu`). */
export function refreshMenu(): void {
  useMenuStore.setState(({ entries, refresh }) => ({ entries: refresh?.() ?? entries }));
}

export function closeMenu(): void {
  const { onClose, returnFocus } = useMenuStore.getState();
  useMenuStore.setState({
    open: false,
    anchor: undefined,
    entries: [],
    refresh: undefined,
    chosen: undefined,
    onClose: undefined,
    returnFocus: undefined,
  });
  // Focus goes back where it was (the graph, the button that opened the menu), unless it already
  // moved on; whatever a chosen item opens next can still take it.
  const active = document.activeElement;
  if (returnFocus?.isConnected && (!active || active === document.body || active.closest('[role="menu"]')))
    returnFocus.focus({ preventScroll: true });
  onClose?.();
}

function toReference(anchor: MenuAnchor): Element | VirtualElement {
  if (anchor instanceof Element) return anchor;
  const { x, y } = anchor;
  return {
    getBoundingClientRect: () => ({ x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0 }),
  };
}

type ItemEntry = Extract<MenuEntry, { onSelect: () => void }>;
type SubmenuEntry = Extract<MenuEntry, { kind: 'submenu' }>;
type ActionEntry = ItemEntry | SubmenuEntry;
const isItem = (entry: MenuEntry): entry is ItemEntry => entry.kind === undefined || entry.kind === 'item';
const isSubmenu = (entry: MenuEntry): entry is SubmenuEntry => entry.kind === 'submenu';
/** Items and submenus can be active: disabled ones too, so they can say why they are. */
const focusable = (entry: MenuEntry): entry is ActionEntry => isItem(entry) || isSubmenu(entry);
const enabled = (entry: MenuEntry) => focusable(entry) && !entry.disabled;

const SUBMENU_DELAY_MS = 140;

/** Keep both values in view, dropping the labels together when the menu is too narrow. */
function ComparisonFooter({ from, to }: ComparisonHint) {
  const row = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = row.current!;
    const observer = new ResizeObserver(() => {
      element.removeAttribute('data-compact');
      element.toggleAttribute('data-compact', element.scrollWidth > element.clientWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [from, to]);

  const description = `${from.label} ${from.value} to ${to.label} ${to.value}`;
  return (
    <span title={description}>
      <span className="visually-hidden">{description}</span>
      <span className={styles.comparison} ref={row} aria-hidden="true">
        <span>{from.label}</span>
        <code>{from.value}</code>
        <DirectionArrow />
        <span>{to.label}</span>
        <code>{to.value}</code>
      </span>
    </span>
  );
}

/** The footer line for the active item: why it is disabled, or its hint. */
function FooterLine({ entry }: { entry: ActionEntry | undefined }) {
  if (!entry) return <span className={styles.footerIdle}>Point at an action for details</span>;
  const { hint } = entry;
  if (entry.disabled && (entry.reason || !hint)) {
    return (
      <span className={styles.reason}>
        <Icon name="circle-slash" className={styles.reasonIcon} />
        <span>{entry.reason ?? 'Not available here'}</span>
      </span>
    );
  }
  if (!hint) return null;
  if (typeof hint === 'object') return <ComparisonFooter {...hint} />;
  const kind = hintKind(hint);
  if (kind === 'note') return <span className={styles.footerNote}>{hint}</span>;
  return (
    <span className={styles.footerHint} title={pathLabel(hint)}>
      {kind === 'command' ? <span className={styles.prompt}>$ </span> : null}
      {inlinePath(hint)}
    </span>
  );
}

interface PanelProps {
  readonly entries: readonly MenuEntry[];
  readonly reference: Element | VirtualElement;
  readonly placement: Placement;
  /** What the entry that opened it is called, for a submenu. */
  readonly label?: string;
  /** Start with the first item active (opened from the keyboard or a button). */
  readonly keyboard: boolean;
  /** Close this (sub)menu and return focus to the parent panel. */
  readonly onBack?: () => void;
}

function MenuPanel({ entries, reference, placement, label, keyboard, onBack }: PanelProps) {
  /** The panel (placed on screen) and, inside it, the menu itself (focused, scrolls). */
  const panelRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const [active, setActive] = useState(() => {
    if (!keyboard) return -1;
    const first = entries.findIndex(enabled);
    return first >= 0 ? first : entries.findIndex(focusable);
  });
  const [child, setChild] = useState<
    { index: number; element: HTMLElement; keyboard: boolean } | undefined
  >();
  /** Where it is, and as wide as it was before a choice changed what it says: it does not narrow. */
  const [position, setPosition] = useState<
    { x: number; y: number; origin: string; width: number } | undefined
  >();
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // A menu that takes its own column out of the graph is left without its heading: it stays put.
    const gone = () => reference instanceof Element && reference.getClientRects().length === 0;
    if (gone()) return;
    void computePosition(reference, panel, {
      strategy: 'fixed',
      placement,
      middleware: [
        offset(placement.startsWith('right') ? -2 : reference instanceof Element ? 4 : 2),
        flip(),
        // Also slide along the other axis: in a short panel a long menu moves up rather than
        // running past the window (it never grows beyond it, see max-height).
        shift({ padding: 6, crossAxis: true }),
      ],
    }).then(({ x, y, placement: final }) => {
      if (gone()) return;
      const vertical = final.startsWith('top') ? 'bottom' : 'top';
      const horizontal = final.endsWith('end') || final.startsWith('left') ? 'right' : 'left';
      setPosition({ x, y, origin: `${vertical} ${horizontal}`, width: panel.offsetWidth });
    });
    // (Entries that say something else after a choice can make this menu, or the one it opened
    // from, wider.)
  }, [reference, placement, entries]);

  // Take focus once the panel is visible (a hidden element cannot have it), so its keys work.
  const placed = position !== undefined;
  useLayoutEffect(() => {
    if (placed) ref.current?.focus({ preventScroll: true });
  }, [placed]);

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const cancelHover = () => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  };

  const indices = entries.map((entry, index) => (focusable(entry) ? index : -1)).filter((i) => i >= 0);
  const activate = (index: number | undefined) => {
    if (index === undefined) return;
    cancelHover();
    setActive(index);
    ref.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const move = (delta: number) => {
    if (indices.length === 0) return;
    const current = indices.indexOf(active);
    const next =
      current < 0
        ? delta > 0
          ? 0
          : indices.length - 1
        : (current + delta + indices.length) % indices.length;
    activate(indices[next]);
  };

  /** The word being typed: it goes to the next entry that starts with it. */
  const typed = useRef<Typed | undefined>(undefined);
  /** Whether the key types (any other key ends the word: but Shift can be on the way to a letter). */
  const type = (event: ReactKeyboardEvent): boolean => {
    if (event.key === 'Shift') return false;
    const command = event.ctrlKey || event.metaKey || event.altKey;
    typed.current = command ? undefined : typeLetter(typed.current, event.key, event.timeStamp);
    if (!typed.current) return false;
    const labels = entries.map((entry) => (focusable(entry) ? entry.label : undefined));
    activate(entryStartingWith(labels, typed.current.letters, active));
    return true;
  };

  const openChild = (index: number, viaKeyboard: boolean) => {
    // Opened by key or click: the pointer's delay must not open it again once it is closed.
    clearTimeout(hoverTimer.current);
    const element = ref.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    if (element) setChild({ index, element, keyboard: viaKeyboard });
  };

  /** `review`: chosen with Shift held, which asks to review the operation it starts first. */
  const choose = (entry: ItemEntry, review: boolean) => act(entry, entry.onSelect, review);
  const act = (entry: ItemEntry, onSelect: () => void, review: boolean) => {
    if (entry.stays) {
      onSelect();
      useMenuStore.setState({ chosen: entry.id });
      refreshMenu();
      // What it changed is laid out by then (which columns the graph has no room for, say).
      requestAnimationFrame(refreshMenu);
      return;
    }
    closeMenu();
    chooseAction(onSelect, review);
  };

  const childEntry = child ? entries[child.index] : undefined;
  // What the active item runs (or why it cannot) shows in a footer line: compact menus that
  // still say exactly what happens. Menus with nothing to say there have none.
  const hasFooter = entries.some(
    (entry) => focusable(entry) && ((entry.disabled && entry.reason) || entry.hint),
  );
  const activeEntry = entries[active];
  const title = entries.find((entry) => entry.kind === 'title' || entry.kind === 'header');
  const name = label ?? (title && 'label' in title ? title.label : undefined);

  return (
    <>
      <div
        ref={panelRef}
        className={styles.menu}
        style={{
          left: position?.x ?? 0,
          top: position?.y ?? 0,
          minWidth: position?.width,
          visibility: position ? 'visible' : 'hidden',
          ['--lf-menu-origin' as string]: position?.origin,
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div
          ref={ref}
          role="menu"
          aria-label={name === undefined ? undefined : pathLabel(name)}
          // Focus stays on the menu (it scrolls; Tab closes it); screen readers follow the active item.
          tabIndex={0}
          aria-activedescendant={
            active >= 0 && activeEntry && focusable(activeEntry) ? `${id}-${active}` : undefined
          }
          className={styles.list}
          onKeyDown={(event) => {
            if (event.target !== ref.current) return; // a child panel handles its own keys
            const entry = entries[active];
            if (type(event)) {
              // A space too, within a word: it presses the entry otherwise.
            } else if (event.key === 'ArrowDown') move(1);
            else if (event.key === 'ArrowUp') move(-1);
            else if (event.key === 'Home') activate(indices[0]);
            else if (event.key === 'End') activate(indices[indices.length - 1]);
            else if (event.key === 'ArrowRight' && entry && isSubmenu(entry) && !entry.disabled)
              openChild(active, true);
            else if (event.key === 'ArrowLeft' && onBack) onBack();
            // Escape leaves a submenu as it leaves the menu: one at a time.
            else if (event.key === 'Escape' && onBack) onBack();
            else if (event.key === 'Escape' || event.key === 'Tab') closeMenu();
            else if (event.key === 'Enter' || event.key === ' ') {
              // Held down since it opened the menu, the key does not choose as well.
              if (event.repeat) return event.preventDefault();
              // A disabled item stays put: the footer says why it is.
              if (entry && isItem(entry) && entry.aside && (event.ctrlKey || event.metaKey))
                act(entry, entry.aside.onSelect, false);
              else if (entry && isItem(entry) && !entry.disabled) choose(entry, event.shiftKey);
              else if (entry && isSubmenu(entry) && !entry.disabled) openChild(active, true);
            } else return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {entries.map((entry, index) => {
            if (entry.kind === 'separator')
              return <div key={`sep-${index}`} className={styles.separator} role="separator" />;
            if (entry.kind === 'header')
              return (
                <div key={`hdr-${index}`} className={styles.header}>
                  <AsWritten text={entry.label} name={entry.name} />
                </div>
              );
            if (entry.kind === 'title')
              return (
                <div key={`title-${index}`} className={styles.title} title={pathLabel(entry.label)}>
                  {entry.direction ? (
                    <span className={styles.direction} aria-hidden="true">
                      <span className={styles.labelText}>{entry.direction.from}</span>
                      <DirectionArrow />
                      <span className={styles.labelText}>{entry.direction.to}</span>
                    </span>
                  ) : (
                    inlinePath(entry.label)
                  )}
                </div>
              );
            const submenu = isSubmenu(entry);
            return (
              <button
                key={entry.id}
                id={`${id}-${index}`}
                type="button"
                tabIndex={-1}
                data-index={index}
                role={submenu ? 'menuitem' : entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                aria-checked={submenu ? undefined : entry.checked}
                aria-keyshortcuts={!submenu && entry.aside ? 'Control+Enter' : undefined}
                aria-haspopup={submenu ? 'menu' : undefined}
                aria-expanded={submenu ? child?.index === index : undefined}
                // Disabled items can still be pointed at (and reached with the arrows) to say why.
                aria-disabled={entry.disabled || undefined}
                className={[styles.item, !submenu && entry.danger ? styles.danger : ''].join(' ')}
                data-active={index === active || child?.index === index}
                // Focus stays on the menu wherever it is clicked: its keys keep working.
                onMouseDown={(event) => event.preventDefault()}
                // Scrolling or positioning the panel can move a submenu under a stationary
                // pointer. Start its delay only on the first actual movement over the item.
                onPointerMove={() => {
                  if (hoverTimer.current !== undefined) return;
                  setActive(index);
                  hoverTimer.current = setTimeout(() => {
                    if (submenu && !entry.disabled) openChild(index, false);
                    else if (child) {
                      // Closing the submenu the pointer left hands focus back to this panel.
                      setChild(undefined);
                      ref.current?.focus({ preventScroll: true });
                    }
                  }, SUBMENU_DELAY_MS);
                }}
                onPointerLeave={() => {
                  if (hoverTimer.current === undefined) return;
                  cancelHover();
                  // A row only crossed on the way into the open submenu gives way to the one
                  // that opened it.
                  setActive(child ? child.index : -1);
                }}
                onClick={(event) => {
                  if (entry.disabled) return;
                  if (submenu) openChild(index, false);
                  else choose(entry, event.shiftKey);
                }}
              >
                <span className={styles.icon}>
                  {!submenu && entry.checked ? (
                    <Icon name="check" />
                  ) : entry.icon ? (
                    <Icon name={entry.icon} />
                  ) : null}
                </span>
                <span className={styles.label}>
                  <span className={styles.labelText}>
                    {!submenu && entry.swatch ? (
                      <span
                        className={styles.swatch}
                        style={{ background: entry.swatch }}
                        aria-hidden="true"
                      />
                    ) : null}
                    {inlinePath(entry.label)}
                  </span>
                </span>
                <span className={styles.shortcut}>
                  {submenu ? (
                    <span className={styles.submenuEnd}>
                      {entry.value !== undefined ? <span className={styles.value}>{entry.value}</span> : null}
                      <Icon name="chevron-right" />
                    </span>
                  ) : entry.aside && index === active ? (
                    // Not a button: it is in one. From the keyboard, Ctrl+Enter does it, and the
                    // item's hint is the place to say so.
                    <span
                      aria-hidden
                      className={styles.aside}
                      title={`${entry.aside.title} (Ctrl+Enter)`}
                      onClick={(event) => {
                        event.stopPropagation();
                        act(entry, entry.aside!.onSelect, false);
                      }}
                    >
                      {entry.aside.label}
                    </span>
                  ) : entry.count !== undefined ? (
                    entry.count.toLocaleString()
                  ) : entry.value !== undefined ? (
                    <span className={styles.value}>{entry.value}</span>
                  ) : typeof entry.shortcut === 'object' ? (
                    <ArrowKey {...entry.shortcut} />
                  ) : (
                    entry.shortcut
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {/* Beside the menu, not in it: a menu holds menu items only. */}
        {hasFooter ? (
          <div className={styles.footer} aria-live="polite">
            <FooterLine entry={activeEntry && focusable(activeEntry) ? activeEntry : undefined} />
          </div>
        ) : null}
      </div>
      {child && childEntry && isSubmenu(childEntry) ? (
        <MenuPanel
          key={child.index}
          entries={childEntry.entries}
          reference={child.element}
          placement="right-start"
          label={childEntry.label}
          keyboard={child.keyboard}
          onBack={() => {
            setChild(undefined);
            ref.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}

/** An item among the entries and those of their submenus. */
function itemWithId(entries: readonly MenuEntry[], id: string): ItemEntry | undefined {
  for (const entry of entries) {
    const found = isSubmenu(entry)
      ? itemWithId(entry.entries, id)
      : isItem(entry) && entry.id === id
        ? entry
        : undefined;
    if (found) return found;
  }
  return undefined;
}

/** What screen readers hear of an item chosen in a menu that stays open ("Author: checked"). */
function stateOf({ label, checked, value }: ItemEntry): string {
  if (checked === undefined) return '';
  return [`${label}: ${checked ? 'checked' : 'not checked'}`, ...(value ? [value] : [])].join(', ');
}

/** Renders the single active menu (and its open submenus). Mount once at the app root. */
export function MenuHost() {
  const { open, anchor, entries, chosen, version } = useMenuStore();
  const rootRef = useRef<HTMLDivElement>(null);
  const reference = useMemo(() => (anchor ? toReference(anchor) : undefined), [anchor]);
  useOpener(anchor);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => !rootRef.current?.contains(event.target as Node);
    const onPointerDown = (event: PointerEvent) => {
      if (outside(event)) closeByPress(event, useMenuStore.getState().anchor, closeMenu);
    };
    // Escape closes the menu even while focus is elsewhere, before the focused view sees the key
    // (the graph would clear its selection).
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !outside(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    };
    const onBlur = () => closeMenu();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [open]);

  if (!open || !anchor || !reference) return null;
  const last = chosen === undefined ? undefined : itemWithId(entries, chosen);
  // Menus opened from a button (keyboard-friendly) start with the first item active.
  return (
    <div ref={rootRef} className={styles.root} data-lf-menu>
      <MenuPanel
        key={version}
        entries={entries}
        reference={reference}
        placement={anchor instanceof Element ? 'bottom-start' : 'right-start'}
        keyboard={anchor instanceof Element}
      />
      <span className="visually-hidden" role="status">
        {last ? stateOf(last) : ''}
      </span>
    </div>
  );
}
