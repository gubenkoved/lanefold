import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { OpState } from '../../../shared/operations';
import type { ConflictSides } from './SubmoduleConflict';

/** The gap between the parts of a row, and its empty sides (`.file` in `OpBanner.module.css`). */
const GAP = 6;
const SIDES = 8;
/** A longer account of what is left gives way to the buttons: its tooltip has it whole. */
const ACCOUNT = 180;
/** The rows with the most text are the widest: there may be hundreds, and each one measured is laid out. */
const MEASURED = 8;

/** What an element's text takes, also where the element cuts it or has room to spare. */
function textWidth(element: Element): number {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().width;
}

/** What a file takes with its name, what is left to do in it and its buttons on one line. */
function widthOf(row: Element): number {
  const [icon, path, account, actions] = row.children;
  // While a row asks something, that stands in the place of its buttons.
  if (!icon || !path || !account || !actions) return 0;
  const parts = [
    icon.getBoundingClientRect().width,
    textWidth(path),
    // A short one still asks for the width it starts from.
    Math.max(parseFloat(getComputedStyle(account).flexBasis) || 0, Math.min(ACCOUNT, textWidth(account))),
    ...[...actions.children].map((button) => button.getBoundingClientRect().width),
  ];
  return Math.ceil(SIDES + parts.reduce((sum, width) => sum + width, 0) + GAP * (parts.length - 1));
}

/**
 * Tells the list of files what its widest row takes (`--row`): only as many files stand side by
 * side as have room for that. A settled file takes less, but the list stays as it is: the next
 * button must not move away from under the pointer.
 */
export function useRowRoom(
  list: RefObject<HTMLElement | null>,
  files: OpState['files'],
  sides: ConflictSides,
): void {
  const widest = useRef({ of: '', width: 0 });
  const of = [sides.current, sides.incoming, ...(files ?? []).map((file) => file.path)].join('\n');
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth === 0) return; // not on screen
      const rows = [...element.children]
        .map((row) => ({ row, length: row.textContent.length }))
        .sort((a, b) => b.length - a.length)
        .slice(0, MEASURED);
      const before = widest.current.of === of ? widest.current.width : 0;
      const width = Math.max(before, ...rows.map(({ row }) => widthOf(row)));
      widest.current = { of, width };
      element.style.setProperty('--row', `${width}px`);
    };
    measure();
    // Also once it comes on screen, and with another font size.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [list, files, of]);
}
