import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { create } from 'zustand';
import type { OperationChange } from '../../shared/operations';
import { DirectionArrow, Icon } from './Icon';
import { inlinePath, pathLabel } from './PathText';
import styles from './Toast.module.css';

export type ToastKind = 'info' | 'success' | 'error';

interface ToastEntry {
  readonly id: number;
  readonly kind: ToastKind;
  readonly message: string;
  readonly detail?: string;
  readonly changes?: readonly OperationChange[];
  readonly action?: { readonly label: string; readonly run: () => void };
  /** A second, quieter action before the main one (Undo, next to a suggested next step). */
  readonly secondary?: { readonly label: string; readonly run: () => void };
  /** A newer toast of the same group replaces this one (operation results: only the latest offers Undo). */
  readonly group?: string;
  /** A suggestion that only makes sense while this repository stays active. */
  readonly repoId?: string;
  /** Its time left (ms) when its clock last started or stopped, and the most it has had. */
  readonly left: number;
  readonly full: number;
  /** When its line last began to fill up (0: not yet), and the part of the line that was missing. */
  readonly filledAt: number;
  readonly gained: number;
}

interface ToastState {
  readonly toasts: readonly ToastEntry[];
  /** The pointer or focus is on a toast: all of them wait. */
  readonly paused: boolean;
}

const useToasts = create<ToastState>(() => ({ toasts: [], paused: false }));
let nextId = 1;

/** The least time to return to an action after hover or focus ends. */
const KEEP_MS = 5000;

/** How many show at a time. */
const MOST = 3;

/** How long a line takes to fill up (`--lf-dur-4`, in the styles). */
const FILL_MS = 360;

/** The running clocks of the toasts. */
const timers = new Map<number, { handle: ReturnType<typeof setTimeout>; started: number }>();

function start({ id, left }: ToastEntry): void {
  timers.set(id, { handle: setTimeout(() => dismiss(id), left), started: Date.now() });
}

function pause(): void {
  const { toasts, paused } = useToasts.getState();
  if (paused) return;
  const now = Date.now();
  useToasts.setState({
    paused: true,
    toasts: toasts.map((entry) => {
      const timer = timers.get(entry.id);
      clearTimeout(timer?.handle);
      const had = entry.left - (timer ? now - timer.started : 0);
      // What it will have when it goes on: its line fills up to that right away.
      const left = Math.max(had, KEEP_MS);
      const full = Math.max(entry.full, left);
      // The pointer only slipped off and came back: the line is still filling up, and goes on.
      if (now - entry.filledAt < FILL_MS) return { ...entry, left, full };
      return { ...entry, left, full, filledAt: now, gained: left / full - had / entry.full };
    }),
  });
}

function resume(): void {
  const { toasts, paused } = useToasts.getState();
  if (!paused) return;
  useToasts.setState({ paused: false });
  toasts.forEach(start);
}

/** Toasts out of sight while a review is open. */
let aside: readonly ToastEntry[] = [];

/**
 * A review opens (`true`) or closes. The toasts of what came before get out of its way: in a short
 * panel they would lie on what it warns about. Those that offer something, or tell of a failure,
 * are back when it closes, with the time they had left (and at least the time to reach them).
 */
export function setToastsAside(away: boolean): void {
  if (away) {
    pause();
    const { toasts } = useToasts.getState();
    aside = toasts.filter((entry) => entry.action || entry.secondary || entry.kind === 'error');
    for (const { id } of toasts) timers.delete(id);
    useToasts.setState({ toasts: [], paused: false });
  } else if (aside.length > 0) {
    const { toasts, paused } = useToasts.getState();
    // Their lines start where they stopped: there is nothing to fill up.
    const back = aside.map((entry) => ({ ...entry, filledAt: 0, gained: 0 }));
    aside = [];
    useToasts.setState({ toasts: [...back, ...toasts].slice(-MOST) });
    if (!paused) back.slice(-MOST).forEach(start);
  }
}

/** Shows a transient message at the bottom of the view. */
export function toast(
  message: string,
  options: {
    kind?: ToastKind;
    detail?: string;
    changes?: readonly OperationChange[];
    action?: ToastEntry['action'];
    secondary?: ToastEntry['secondary'];
    durationMs?: number;
    group?: string;
    repoId?: string;
  } = {},
): void {
  const { paused } = useToasts.getState();
  const kind = options.kind ?? 'info';
  const duration = options.durationMs ?? (kind === 'error' ? 7000 : 2600);
  const left = paused ? Math.max(duration, KEEP_MS) : duration;
  const entry: ToastEntry = {
    id: nextId++,
    kind,
    message,
    detail: options.detail,
    changes: options.changes,
    action: options.action,
    secondary: options.secondary,
    group: options.group,
    repoId: options.repoId,
    left,
    full: left,
    filledAt: 0,
    gained: 0,
  };
  // The newest replaces the oldest (and any older one of its group).
  const other = (t: ToastEntry) => !entry.group || t.group !== entry.group;
  aside = aside.filter(other);
  useToasts.setState(({ toasts }) => ({
    toasts: [...toasts.filter(other).slice(1 - MOST), entry],
  }));
  if (!paused) start(entry);
}

export function dismissInactiveRepoToasts(activeRepoId: string | undefined): void {
  const inactive = ({ repoId }: ToastEntry) => repoId !== undefined && repoId !== activeRepoId;
  aside = aside.filter((entry) => !inactive(entry));
  for (const entry of useToasts.getState().toasts) if (inactive(entry)) dismiss(entry.id);
}

function dismiss(id: number): void {
  clearTimeout(timers.get(id)?.handle);
  timers.delete(id);
  useToasts.setState(({ toasts, paused }) => {
    const rest = toasts.filter((t) => t.id !== id);
    // The toast under the pointer may be the one going away (its action was clicked).
    return { toasts: rest, paused: paused && rest.length > 0 };
  });
}

const ICONS: Record<ToastKind, string> = { info: 'info', success: 'pass', error: 'error' };

/**
 * Bars at the bottom of a view that toasts stay above, so their actions and notices stay in
 * reach: the commit box (repeated commits), the history editor's and the review sheet's footers.
 * Not the footer of one that is closing (`data-leaving`): the notice of what it ran would show
 * above it, then drop into its place just as someone reaches for Undo.
 */
const KEEP_CLEAR = 'form[aria-label="Commit"], footer:not([data-leaving]), [data-keep-clear]';
/** Toasts' distance from the window's bottom edge, and from a bar they stay above (px). */
const MARGIN = 12;
const GAP = 8;

/**
 * How far above the window's bottom edge the toasts go: clear of the bars below them, unless a
 * bar reaches so high (most of the window) that the toasts would hide the view instead.
 */
function bottomOffset(host: HTMLElement): number {
  const { left, right } = host.getBoundingClientRect();
  const height = window.innerHeight;
  let offset = MARGIN;
  for (const bar of document.querySelectorAll(KEEP_CLEAR)) {
    const rect = bar.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue; // hidden (a tab in the background)
    if (rect.right <= left || rect.left >= right) continue; // beside the toasts
    if (rect.bottom < height - 2 * MARGIN || rect.top < height * 0.45) continue;
    offset = Math.max(offset, height - rect.top + GAP);
  }
  return offset;
}

/** How often the toasts' place is checked while some show (a bar may appear under them). */
const PLACE_EVERY_MS = 400;

function Change({ change }: { change: OperationChange }) {
  if (typeof change === 'string') return <span>{change}</span>;
  return (
    <span className={styles.move}>
      <bdi>{change.from}</bdi>
      <DirectionArrow />
      <bdi>{change.to}</bdi>
    </span>
  );
}

/**
 * The line along a toast's bottom edge: how much of its time is left. It runs out toward the left
 * as the toast goes. While the toasts wait, it fills up to the time the toast will have, and
 * waits too. Only with full motion (see the styles).
 */
function TimeLeft({ entry, paused }: { entry: ToastEntry; paused: boolean }) {
  return (
    <span className={styles.edge} aria-hidden="true">
      <span
        // A new one each time, so that it fills up again.
        key={entry.filledAt}
        data-time-left={paused ? 'waiting' : 'running'}
        className={styles.timeLeft}
        style={
          {
            '--left': entry.left / entry.full,
            '--ms': `${entry.left}ms`,
            '--gained': entry.gained,
          } as CSSProperties
        }
      />
    </span>
  );
}

function ToastItem({ entry, paused }: { entry: ToastEntry; paused: boolean }) {
  // A toast on its way out is neither clickable nor announced.
  const present = useIsPresent();
  return (
    <motion.div
      layout
      inert={!present}
      aria-hidden={!present || undefined}
      // Errors are announced right away; the others when the screen reader is idle (the host).
      role={entry.kind === 'error' ? 'alert' : undefined}
      className={[styles.toast, styles[entry.kind]].join(' ')}
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 520, damping: 38 }}
    >
      <Icon name={ICONS[entry.kind]} className={styles.icon} />
      <div className={styles.text}>
        {/* Two lines at most; all of it in the tooltip. */}
        <span
          className={styles.message}
          title={entry.message.length > 60 ? pathLabel(entry.message) : undefined}
        >
          {inlinePath(entry.message)}
        </span>
        {entry.detail ? (
          <span
            className={styles.detail}
            title={entry.changes || entry.detail.length > 140 ? entry.detail : undefined}
          >
            {entry.changes ? (
              <>
                <span className="visually-hidden">{entry.detail}</span>
                <span className={styles.changes} aria-hidden="true">
                  {entry.changes.map((change, i) => (
                    <Change key={i} change={change} />
                  ))}
                </span>
              </>
            ) : (
              entry.detail
            )}
          </span>
        ) : null}
      </div>
      {entry.secondary ? (
        <button
          type="button"
          className={styles.secondary}
          onClick={() => {
            dismiss(entry.id);
            entry.secondary!.run();
          }}
        >
          {entry.secondary.label}
        </button>
      ) : null}
      {entry.action ? (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            dismiss(entry.id);
            entry.action!.run();
          }}
        >
          {entry.action.label}
        </button>
      ) : null}
      <button type="button" className={styles.close} aria-label="Dismiss" onClick={() => dismiss(entry.id)}>
        <Icon name="close" />
      </button>
      <TimeLeft entry={entry} paused={paused} />
    </motion.div>
  );
}

/** Renders active toasts. Mount once at the app root. */
export function ToastHost() {
  const { toasts, paused } = useToasts();
  const hostRef = useRef<HTMLDivElement>(null);
  const [bottom, setBottom] = useState(MARGIN);
  const showing = toasts.length > 0;
  const shown = toasts.map((entry) => entry.id).join();

  // Placed when one appears, and kept in place while they show. Not when they only start or stop
  // waiting: the pointer is on one then (see below).
  useLayoutEffect(() => {
    if (shown && hostRef.current) setBottom(bottomOffset(hostRef.current));
  }, [shown]);
  useEffect(() => {
    if (!showing) return;
    const place = () => {
      const host = hostRef.current;
      // A toast never moves from under the pointer: a click on its action would miss.
      if (host && !host.matches(':hover')) setBottom(bottomOffset(host));
    };
    const timer = setInterval(place, PLACE_EVERY_MS);
    window.addEventListener('resize', place);
    return () => {
      clearInterval(timer);
      window.removeEventListener('resize', place);
    };
  }, [showing]);

  const settle = (host: HTMLElement) => {
    if (!host.matches(':hover') && !host.contains(document.activeElement)) resume();
  };
  return (
    <div
      ref={hostRef}
      className={styles.host}
      style={{ bottom }}
      role="status"
      aria-live="polite"
      onPointerEnter={pause}
      onPointerLeave={(event) => settle(event.currentTarget)}
      onFocus={pause}
      onBlur={(event) => {
        const host = event.currentTarget;
        // Focus moving between a toast's buttons stays inside.
        if (!host.contains(event.relatedTarget as Node | null)) setTimeout(() => settle(host));
      }}
    >
      <AnimatePresence initial={false}>
        {toasts.map((entry) => (
          <ToastItem key={entry.id} entry={entry} paused={paused} />
        ))}
      </AnimatePresence>
    </div>
  );
}
