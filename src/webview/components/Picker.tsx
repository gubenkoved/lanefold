import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { wordMatcher } from '../../shared/searchMatch';
import { AsWritten } from './AsWritten';
import { Icon } from './Icon';
import { Marked, MarkedLine } from './Marked';
import { closeMenu, type MenuAnchor } from './Menu';
import { closeByPress, useOpener } from './opener';
import styles from './Picker.module.css';

export interface PickerItem {
  /** The value handed to `onPick` (a ref name, a commit hash…). */
  readonly value: string;
  readonly label: string;
  /** With alternatives (e.g. email addresses), show the first one matching the search. */
  readonly description?: string | readonly string[];
  readonly icon?: string;
  readonly group?: string;
  /** Said when the pointer rests on the row. */
  readonly title?: string;
  /** What else there is to say of it, right after the label (what a branch has to push and pull). */
  readonly after?: ReactNode;
  /** How many there are of what it stands for, at the end of the row. */
  readonly count?: number;
  /** At the end of the row in place of a count (how old it is). It is not searched. */
  readonly end?: string;
  /** The first of another part of the list: a line sets it apart. */
  readonly apart?: boolean;
  /** Where each check counts at once: it stands for none checked, and unchecks them all. */
  readonly none?: boolean;
  /** Listed only when what was typed finds it: another item is the usual way to it. */
  readonly searched?: boolean;
}

/** Something else to do than to choose an item. */
export interface PickerAction {
  readonly icon: string;
  readonly label: string;
  readonly run: () => void;
}

export interface PickerOptions {
  /** In capitals, but for a `name` in it. */
  readonly title?: string;
  readonly name?: string;
  readonly placeholder?: string;
  /** What the search box starts with (default: the magnifier). */
  readonly icon?: string;
  readonly items: readonly PickerItem[];
  /**
   * Several items can be checked, and applied together. `live`: each check counts at once
   * (`onPick` has all that are checked then), and the picker stays open for more.
   */
  readonly multi?: boolean | 'live';
  readonly selected?: readonly string[];
  /** With `live`: turns what is checked around, to everything but that. */
  readonly except?: { readonly label: string; readonly on: boolean };
  /** What the typed text can mean, listed before the items it matches. */
  readonly suggest?: (text: string) => readonly PickerItem[];
  /** Said when nothing fits what was typed. */
  readonly empty?: string;
  /** Offers the typed text itself as a choice (e.g. a commit hash or a glob). */
  readonly custom?: (text: string) => PickerItem | undefined;
  /**
   * What else can be done with what was typed, or with nothing typed: always in sight below the
   * list. Enter does it when nothing is found.
   */
  readonly action?: (text: string) => PickerAction | undefined;
  readonly applyLabel?: string;
  readonly onPick: (values: readonly string[], except: boolean) => void;
}

interface PickerState {
  readonly open: boolean;
  readonly anchor?: MenuAnchor;
  readonly options?: PickerOptions;
  /** Where focus goes back to when the picker closes. */
  readonly returnFocus?: HTMLElement;
  /** Increments per opened picker (a fresh panel each time). */
  readonly version: number;
}

const usePickerStore = create<PickerState>(() => ({ open: false, version: 0 }));

/** Opens a searchable list anchored at an element or a point. */
export function openPicker(anchor: MenuAnchor, options: PickerOptions): void {
  // A picker opened from a menu item returns focus where the menu would have.
  const active = document.activeElement;
  closeMenu();
  const after = document.activeElement;
  const previous = usePickerStore.getState();
  const returnFocus = previous.open
    ? previous.returnFocus
    : after instanceof HTMLElement && after !== document.body && !after.closest('[data-lf-picker]')
      ? after
      : active instanceof HTMLElement && active !== document.body
        ? active
        : undefined;
  usePickerStore.setState((state) => ({
    open: true,
    anchor,
    options,
    returnFocus,
    version: state.version + 1,
  }));
}

export function closePicker(): void {
  const { open, returnFocus } = usePickerStore.getState();
  if (!open) return;
  usePickerStore.setState({ open: false, anchor: undefined, options: undefined, returnFocus: undefined });
  // Focus goes back to what opened the picker (unless it already moved on); whatever a choice
  // opens next can still take it.
  const active = document.activeElement;
  if (returnFocus?.isConnected && (!active || active === document.body || active.closest('[data-lf-picker]')))
    returnFocus.focus({ preventScroll: true });
}

/** Case-insensitive match of all space-separated words, scored so prefix matches come first. */
function score(item: PickerItem, words: readonly string[]): number {
  if (words.length === 0) return 1;
  const label = item.label.toLowerCase();
  const detail = typeof item.description === 'string' ? item.description : item.description?.join(' ');
  const haystack = `${label} ${detail?.toLowerCase() ?? ''}`;
  let total = 0;
  for (const word of words) {
    const index = haystack.indexOf(word);
    if (index < 0) return 0;
    total += index === 0 ? 4 : label.includes(`/${word}`) ? 3 : index < label.length ? 2 : 1;
  }
  return total;
}

/** Items a Page Up or Page Down moves by. */
const PAGE = 10;

/** Rows drawn at first, and added each time the list is scrolled close to the last of them. */
const DRAWN = 100;

function PickerPanel({ anchor, options }: { anchor: MenuAnchor; options: PickerOptions }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const live = options.multi === 'live';
  /** A check mark says what is chosen now; what is still to be applied has circles. */
  const marks = live || (!options.multi && options.selected !== undefined);
  const [active, setActive] = useState(() =>
    marks && !live
      ? Math.max(
          0,
          options.items.findIndex(({ value }) => options.selected!.includes(value)),
        )
      : 0,
  );
  // A repository can have tens of thousands of branches and tags: the list grows as it is scrolled.
  const [drawn, setDrawn] = useState(DRAWN);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(options.selected ?? []));
  const [except, setExcept] = useState(options.except?.on ?? false);
  const [position, setPosition] = useState<{ x: number; y: number } | undefined>();
  useOpener(anchor);

  const words = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  // What the words matched is marked in the items they found, not in what the text itself can mean.
  const matched = useMemo(() => wordMatcher(words), [words]);
  const listed = useMemo(() => new Set(options.items), [options.items]);
  const visible = useMemo(() => {
    const matches = options.items
      .filter((item) => (words.length === 0 ? !item.searched : !item.none))
      .map((item, index) => ({ item, index, score: score(item, words) }))
      .filter((entry) => entry.score > 0);
    // Keep the given order (groups) unless searching; then best matches first.
    if (words.length > 0) matches.sort((a, b) => b.score - a.score || a.index - b.index);
    const custom = query.trim() ? options.custom?.(query.trim()) : undefined;
    const meant = query.trim() ? (options.suggest?.(query.trim()) ?? []) : [];
    const items = [
      ...meant,
      ...matches.flatMap(({ item }) => (meant.some(({ value }) => value === item.value) ? [] : [item])),
    ];
    // A branch and a tag can have the same label but different qualified values.
    // Do not add a third, ambiguous revision for the exact text of that label.
    if (custom && !items.some((item) => item.value === custom.value || item.label === custom.value))
      items.push(custom);
    return items;
  }, [options, query, words]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const list = listRef.current;
    if (!panel || !list) return;
    const reference =
      anchor instanceof Element
        ? anchor
        : {
            getBoundingClientRect: () => new DOMRect(anchor.x, anchor.y),
          };
    // A compact layout may replace the whole form with a button that opens it.
    const scope = anchor instanceof Element ? anchor.closest('aside') : null;
    const padding = 8;
    const gap = 4;
    let revision = 0;
    const stop = autoUpdate(reference, panel, () => {
      const current = ++revision;
      if (anchor instanceof Element) {
        if (!anchor.getClientRects().length || getComputedStyle(anchor).visibility === 'hidden') {
          const restore = panel.contains(document.activeElement);
          closePicker();
          if (restore) scope?.querySelector<HTMLElement>('[data-picker-fallback] button')?.focus();
          return;
        }
        // A shorter window can push the opener below a scrolling commit form.
        const rect = anchor.getBoundingClientRect();
        if (rect.bottom > window.innerHeight || rect.top < 0)
          anchor.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }

      const rect = reference.getBoundingClientRect();
      const available = Math.max(rect.top, window.innerHeight - rect.bottom) - padding - gap;
      // Keep the search and action row, and enough room for up to three choices.
      const controls = panel.offsetHeight - list.offsetHeight;
      const third = list.children[2];
      const minimum =
        controls +
        (third
          ? third.getBoundingClientRect().bottom - list.getBoundingClientRect().top + list.scrollTop
          : list.scrollHeight);
      const center = available < minimum;
      const limit = window.innerHeight - 2 * padding;
      panel.style.maxHeight = `${center ? limit : Math.min(limit, available)}px`;
      if (center) {
        setPosition({
          x: (window.innerWidth - panel.offsetWidth) / 2,
          y: (window.innerHeight - panel.offsetHeight) / 2,
        });
        return;
      }
      void computePosition(reference, panel, {
        strategy: 'fixed',
        placement: 'bottom-start',
        middleware: [offset(gap), flip({ padding }), shift({ padding, crossAxis: true })],
      }).then(({ x, y }) => {
        if (current === revision) setPosition({ x, y });
      });
    });
    const observer = new ResizeObserver(() =>
      list.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }),
    );
    observer.observe(list);
    return () => {
      observer.disconnect();
      revision++;
      stop();
    };
  }, [anchor]);

  // Take focus once the panel is visible (a hidden element cannot have it), so typing filters.
  const placed = position !== undefined;
  useLayoutEffect(() => {
    if (placed) inputRef.current?.focus({ preventScroll: true });
  }, [placed]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node))
        closeByPress(event, anchor, closePicker);
    };
    // Escape closes the picker wherever focus is, before the focused view sees the key (the
    // graph would clear its selection).
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closePicker();
    };
    const onBlur = () => closePicker();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [anchor]);

  useLayoutEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  /** What is checked now counts at once. */
  const update = (next: ReadonlySet<string>, turned: boolean) => {
    // Everything but nothing is everything: then it is not turned around.
    const around = turned && next.size > 0;
    setChecked(next);
    setExcept(around);
    options.onPick([...next], around);
  };
  const only = (item: PickerItem) => update(new Set(item.none ? [] : [item.value]), false);
  const choose = (item: PickerItem) => {
    if (live) {
      const next = new Set(item.none ? [] : checked);
      if (!item.none && !next.delete(item.value)) next.add(item.value);
      update(next, except);
      return;
    }
    if (options.multi) {
      setChecked((current) => {
        const next = new Set(current);
        if (next.has(item.value)) next.delete(item.value);
        else next.add(item.value);
        return next;
      });
      return;
    }
    closePicker();
    options.onPick([item.value], false);
  };
  const apply = () => {
    closePicker();
    options.onPick([...checked], false);
  };
  const action = options.action?.(query.trim());
  const act = () => {
    closePicker();
    action?.run();
  };
  const isChecked = (item: PickerItem) => (item.none ? checked.size === 0 : checked.has(item.value));

  // A group header above the first item of each group (not while searching: results mix).
  const shown = visible.slice(0, Math.max(drawn, active + 1));
  const headers = shown.map((item, index) =>
    !query && (index === 0 || shown[index - 1]!.group !== item.group) ? item.group : undefined,
  );
  return (
    <div
      ref={panelRef}
      className={styles.panel}
      role="dialog"
      aria-label={options.title ?? 'Choose'}
      data-lf-picker=""
      style={{ left: position?.x ?? 0, top: position?.y ?? 0, visibility: position ? 'visible' : 'hidden' }}
      onKeyDown={(event) => {
        // Tab moves between the search box and the panel's buttons; focus stays in the picker.
        if (event.key !== 'Tab' || !panelRef.current) return;
        const stops = [
          ...panelRef.current.querySelectorAll<HTMLElement>(
            'input, button:not([tabindex="-1"]):not(:disabled)',
          ),
        ];
        const index = stops.indexOf(document.activeElement as HTMLElement);
        const next = stops[(index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length];
        event.preventDefault();
        next?.focus();
      }}
    >
      {options.title ? (
        <div className={styles.title}>
          <AsWritten text={options.title} name={options.name} />
        </div>
      ) : null}
      <label className={styles.search}>
        <Icon name={options.icon ?? 'search'} />
        <input
          ref={inputRef}
          value={query}
          placeholder={options.placeholder ?? 'Type to filter'}
          spellCheck={false}
          role="combobox"
          aria-label={options.title ?? options.placeholder ?? 'Filter'}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls="lf-picker-list"
          aria-activedescendant={visible[active] ? `lf-picker-option-${active}` : undefined}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setDrawn(DRAWN);
          }}
          onKeyDown={(event) => {
            // Enter that confirms an input method's word is not a choice.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const last = visible.length - 1;
            if (event.key === 'ArrowDown') setActive((i) => Math.min(last, i + 1));
            else if (event.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
            else if (event.key === 'PageDown') setActive((i) => Math.max(0, Math.min(last, i + PAGE)));
            else if (event.key === 'PageUp') setActive((i) => Math.max(0, i - PAGE));
            else if (event.key === 'Enter') {
              const item = visible[active];
              const second = event.ctrlKey || event.metaKey;
              if (second && options.multi && !live) apply();
              else if (item && second && live) only(item);
              else if (item) choose(item);
              else if (action) act();
            } else return;
            event.preventDefault();
            event.stopPropagation();
          }}
        />
      </label>
      <div
        ref={listRef}
        id="lf-picker-list"
        className={styles.list}
        role="listbox"
        aria-label={options.title ?? 'Choices'}
        aria-multiselectable={!!options.multi}
        onScroll={({ currentTarget: { scrollTop, clientHeight, scrollHeight } }) => {
          if (shown.length < visible.length && scrollHeight - scrollTop < 3 * clientHeight)
            setDrawn(shown.length + DRAWN);
        }}
      >
        {shown.map((item, index) => {
          const header = headers[index];
          const description =
            typeof item.description === 'string'
              ? item.description
              : (item.description?.find((text) => matched(text).length > 0) ?? item.description?.[0]);
          return (
            <div key={`${item.group ?? ''}:${item.value}`} role="presentation">
              {header ? <div className={styles.group}>{header}</div> : null}
              {item.apart && !query ? <div className={styles.line} /> : null}
              <button
                type="button"
                role="option"
                id={`lf-picker-option-${index}`}
                // The list is driven from the search box: its items are not Tab stops.
                tabIndex={-1}
                aria-selected={options.multi || marks ? isChecked(item) : index === active}
                aria-posinset={index + 1}
                aria-setsize={visible.length}
                aria-keyshortcuts={live && !item.none ? 'Control+Enter' : undefined}
                className={styles.item}
                title={item.title}
                data-active={index === active}
                onPointerMove={() => setActive(index)}
                // Keep focus in the search box: typing goes on filtering after a click.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(item)}
              >
                {marks ? (
                  <span className={styles.mark}>{isChecked(item) ? <Icon name="check" /> : null}</span>
                ) : options.multi ? (
                  <Icon
                    name={checked.has(item.value) ? 'pass-filled' : 'circle-large-outline'}
                    className={styles.check}
                  />
                ) : null}
                {item.icon ? <Icon name={item.icon} className={styles.icon} /> : null}
                <span className={styles.label}>
                  <MarkedLine text={item.label} marks={listed.has(item) ? matched(item.label) : undefined} />
                </span>
                {item.after}
                {description ? (
                  <span className={styles.description}>
                    <Marked text={description} marks={listed.has(item) ? matched(description) : undefined} />
                  </span>
                ) : null}
                {live && !item.none && index === active ? (
                  // Not a button: it is in one. From the keyboard, Ctrl+Enter does it.
                  <span
                    aria-hidden
                    className={styles.only}
                    title={`Only ${item.label} (Ctrl+Enter)`}
                    onClick={(event) => {
                      event.stopPropagation();
                      only(item);
                    }}
                  >
                    Only
                  </span>
                ) : item.count === undefined && !item.end ? null : (
                  <span className={styles.count}>{item.end ?? item.count?.toLocaleString()}</span>
                )}
              </button>
            </div>
          );
        })}
      </div>
      {/* Beside the list, which has nothing but choices, and read out as it comes. */}
      <div role="status">
        {visible.length === 0 ? <div className={styles.empty}>{options.empty ?? 'No matches'}</div> : null}
      </div>
      {action ? (
        <div className={styles.apart}>
          <button
            type="button"
            className={styles.item}
            data-active={visible.length === 0}
            onMouseDown={(event) => event.preventDefault()}
            onClick={act}
          >
            <Icon name={action.icon} className={styles.icon} />
            <span className={styles.label}>{action.label}</span>
          </button>
        </div>
      ) : null}
      {live && options.except ? (
        <div className={styles.apart}>
          <button
            type="button"
            role="checkbox"
            aria-checked={except}
            className={styles.item}
            disabled={checked.size === 0}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => update(checked, !except)}
          >
            <span className={styles.mark}>{except ? <Icon name="check" /> : null}</span>
            <span className={styles.label}>{options.except.label}</span>
          </button>
        </div>
      ) : options.multi && !live ? (
        <div className={styles.footer}>
          <span className={styles.selectedCount}>{checked.size} selected</span>
          <button
            type="button"
            className={styles.apply}
            disabled={checked.size === 0}
            title={`${options.applyLabel ?? 'Apply'} (Ctrl+Enter)`}
            onClick={apply}
          >
            {options.applyLabel ?? 'Apply'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Renders the open picker. Mount once at the app root. */
export function PickerHost() {
  const { open, anchor, options, version } = usePickerStore();
  if (!open || !anchor || !options) return null;
  return <PickerPanel key={version} anchor={anchor} options={options} />;
}
