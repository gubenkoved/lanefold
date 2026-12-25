import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import styles from './FoldedMessage.module.css';
import { Icon } from './Icon';
import { foldHeight, hiddenLines } from './messageFold';
import { useJoinedLines } from './useJoinedLines';

// Whether long messages show whole: one choice for every message, kept until changed, so someone
// who reads them all expands once rather than on every commit.
const KEY = 'lanefold.flag.messageExpanded';
const listeners = new Set<() => void>();
let expandedNow = (() => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
})();

function setExpanded(next: boolean): void {
  expandedNow = next;
  try {
    localStorage.setItem(KEY, next ? '1' : '0');
  } catch {
    // Not persisted; fine.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const expandedSnapshot = () => expandedNow;

/** The nearest ancestor that scrolls vertically: the pane the message is shown in. */
function scrollingPane(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return null;
}

export interface FoldedMessageProps {
  readonly text: string;
  /**
   * Shows the text (as it is, unless given). Where it is too wide for its place, breaks its author
   * made to wrap it are spaces: nothing else in it changes, so places in it stay the same.
   */
  readonly children?: (text: string) => ReactNode;
  /** Its look (padding, border, font, wrapping): the text inherits it. */
  readonly className?: string;
  /**
   * Selector of the ancestor that should stay in view with the message, such as the card it is
   * in. By default, all the pane holds: the message makes room for what follows it.
   */
  readonly frame?: string;
  /** The share of the pane's height that frame may fill. */
  readonly share?: number;
  /**
   * Opens the message at the first mark in it: the fold keeps the lines around it, and the pane
   * scrolls to it in a message shown whole. It names that mark (of which message, and where), so
   * that another one is gone to; undefined: there is none.
   */
  readonly openAt?: string;
}

/** Lines kept above the first mark in a folded message. */
const LINES_ABOVE = 2;

/**
 * A commit message body that folds where it would push what follows it out of view, with a fade
 * and “Show N more lines”. It shows whole when it fits, and once expanded every message does,
 * until “Show less”.
 */
export function FoldedMessage({
  text: written,
  children,
  className,
  frame,
  share = 1,
  openAt,
}: FoldedMessageProps) {
  const expanded = useSyncExternalStore(subscribe, expandedSnapshot);
  const wrapRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLPreElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [fold, setFold] = useState<{ readonly height: number; readonly hidden: number }>();
  const id = useId();
  const shown = useJoinedLines(written, textRef);

  // Measured from layout, not from the text: what wraps and what follows depend on the pane, and
  // both change as it is resized or as what follows loads.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const text = textRef.current;
    const pane = wrap && scrollingPane(wrap);
    if (!wrap || !text || !pane) return;
    const measure = () => {
      const paneStyle = getComputedStyle(pane);
      const padTop = parseFloat(paneStyle.paddingTop) || 0;
      const padBottom = parseFloat(paneStyle.paddingBottom) || 0;
      const box = frame ? wrap.closest(frame) : null;
      let top: number;
      let bottom: number;
      if (box) {
        ({ top, bottom } = box.getBoundingClientRect());
      } else {
        top = pane.getBoundingClientRect().top + pane.clientTop + padTop - pane.scrollTop;
        bottom = top;
        for (const child of pane.children) bottom = Math.max(bottom, child.getBoundingClientRect().bottom);
      }
      const style = getComputedStyle(text);
      const line = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 12) * 1.5;
      const textTop = text.getBoundingClientRect().top;
      const toggle = toggleRef.current?.offsetHeight;
      const full = text.scrollHeight;
      const height = foldHeight({
        view: (pane.clientHeight - padTop - padBottom) * share,
        before: textTop - top,
        after: bottom - (textTop + text.offsetHeight) - (toggle ?? 0),
        toggle: toggle ?? Math.round(line * 1.5),
        line,
        full,
      });
      const hidden = height === undefined ? 0 : hiddenLines(full, height, line);
      setFold((old) =>
        height === undefined
          ? undefined
          : old?.height === height && old.hidden === hidden
            ? old
            : { height, hidden },
      );
    };
    measure();
    const resize = new ResizeObserver(() => measure());
    const watch = () => {
      resize.disconnect();
      resize.observe(pane);
      resize.observe(text);
      for (const child of pane.children) resize.observe(child);
      const box = frame ? wrap.closest(frame) : null;
      if (box) resize.observe(box);
    };
    watch();
    // What follows may come later (the files, once loaded): watch that too.
    const added = new MutationObserver(watch);
    added.observe(pane, { childList: true });
    return () => {
      resize.disconnect();
      added.disconnect();
    };
  }, [frame, share]);

  const folded = fold !== undefined && !expanded;
  const height = folded ? fold.height : undefined;

  // Folded, the text shows the lines around its first mark; fading where it goes on.
  const [cut, setCut] = useState({ above: false, below: true });
  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text) return;
    const style = getComputedStyle(text);
    const line = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 12) * 1.5;
    const mark = height === undefined || !openAt ? null : text.querySelector('mark');
    let top = 0;
    if (mark && height !== undefined) {
      const at = Math.floor(
        (mark.getBoundingClientRect().top - text.getBoundingClientRect().top + text.scrollTop) / line,
      );
      // Within the first lines, before they fade out, it is seen from the start.
      if ((at + 1) * line > height - 2.5 * line) top = Math.max(0, at - LINES_ABOVE) * line;
    }
    text.scrollTop = top;
    const above = text.scrollTop > 0;
    const below = height !== undefined && text.scrollTop + height < text.scrollHeight - 1;
    setCut((old) => (old.above === above && old.below === below ? old : { above, below }));
  }, [height, openAt]);

  const whole = fold !== undefined && expanded;
  useLayoutEffect(() => {
    const text = textRef.current;
    const mark = whole && openAt ? text?.querySelector('mark') : undefined;
    const pane = mark && scrollingPane(mark);
    if (!mark || !pane) return;
    const { top, bottom } = mark.getBoundingClientRect();
    const view = pane.getBoundingClientRect();
    if (top < view.top || bottom > view.bottom) pane.scrollTop += top - view.top - view.height / 3;
  }, [whole, openAt]);
  return (
    <div ref={wrapRef} className={className}>
      <pre
        id={id}
        ref={textRef}
        className={styles.text}
        data-folded={folded || undefined}
        data-above={(folded && cut.above) || undefined}
        data-below={(folded && cut.below) || undefined}
        style={folded ? { maxHeight: fold.height } : undefined}
      >
        {children ? children(shown) : shown}
      </pre>
      {fold ? (
        <button
          ref={toggleRef}
          type="button"
          className={styles.toggle}
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => {
            setExpanded(!expanded);
            // Folded from the end of a long message: the line stays in view, not the files.
            if (expanded)
              requestAnimationFrame(() => toggleRef.current?.scrollIntoView({ block: 'nearest' }));
          }}
        >
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
          {expanded ? 'Show less' : `Show ${fold.hidden} more lines`}
        </button>
      ) : null}
    </div>
  );
}
