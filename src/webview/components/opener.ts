import { autoUpdate } from '@floating-ui/dom';
import { useLayoutEffect } from 'react';
import type { MenuAnchor } from './Menu';

/**
 * Marks what opens a menu when clicked but is no button (a branch's pill in the graph, an action's
 * chip): `data-lf-opener`.
 */
const OPENERS = 'button, [data-lf-opener]';

/**
 * What a menu or picker was opened from, when it is something to press: a button, or what acts as
 * one. A row, a heading or a list only says where a menu opened from the keyboard goes: a click on
 * it keeps its own meaning.
 */
function openerOf(anchor: MenuAnchor | undefined): HTMLElement | undefined {
  return anchor instanceof HTMLElement && anchor.matches(OPENERS) ? anchor : undefined;
}

/**
 * Closes a menu or picker for a press outside it. The press goes on to what is under the pointer,
 * except on the opener: there it only closes, or its click would open the same thing again (or run
 * the action of a button whose menu a right click opened).
 */
export function closeByPress(event: PointerEvent, anchor: MenuAnchor | undefined, close: () => void): void {
  const opener = openerOf(anchor);
  close();
  if (event.button !== 0 || !opener?.contains(event.target as Node)) return;
  const done = new AbortController();
  const once = { capture: true, signal: done.signal };
  window.addEventListener(
    'click',
    (click) => {
      done.abort();
      // Keys and assistive technology click without a press (`detail` is 0): those are new clicks.
      if (click.detail === 0 || !opener.contains(click.target as Node)) return;
      click.preventDefault();
      click.stopImmediatePropagation();
    },
    once,
  );
  // Released elsewhere, the press had no click: the next one is another press's.
  window.addEventListener('pointerdown', () => done.abort(), once);
}

/** The window without the opener's box, for the tint's clip-path: rounded as the opener is. */
function around(opener: HTMLElement): string {
  const box = opener.getBoundingClientRect();
  if (!box.width || !box.height) return 'none';
  // A button springs back from its press as its menu opens: its size at rest, about the same middle.
  const width = Math.max(box.width, opener.offsetWidth);
  const height = Math.max(box.height, opener.offsetHeight);
  const left = box.left + (box.width - width) / 2;
  const top = box.top + (box.height - height) / 2;
  const r = Math.min(parseFloat(getComputedStyle(opener).borderTopLeftRadius) || 0, width / 2, height / 2);
  const corner = (x: number, y: number) => `a${r} ${r} 0 0 1 ${x} ${y}`;
  return `path(evenodd, "M0 0H${window.innerWidth}V${window.innerHeight}H0Z M${left + r} ${top}h${width - 2 * r}${corner(r, r)}v${height - 2 * r}${corner(-r, r)}h${2 * r - width}${corner(-r, -r)}v${2 * r - height}${corner(r, -r)}Z")`;
}

/**
 * Shows which button the open menu or picker belongs to: it looks pressed (`data-lf-open`, see
 * base.css), says so to assistive technology, and stays clear of the tint (`--lf-popup-clip`, see
 * App.module.css).
 */
export function useOpener(anchor: MenuAnchor | undefined): void {
  const opener = openerOf(anchor);
  useLayoutEffect(() => {
    const app = opener?.closest<HTMLElement>('[data-host]');
    if (!opener || !app) return;
    opener.setAttribute('data-lf-open', '');
    const expands = opener instanceof HTMLButtonElement && !opener.hasAttribute('aria-expanded');
    if (expands) opener.setAttribute('aria-expanded', 'true');
    const stop = autoUpdate(opener, app, () => app.style.setProperty('--lf-popup-clip', around(opener)));
    return () => {
      stop();
      app.style.removeProperty('--lf-popup-clip');
      if (expands) opener.removeAttribute('aria-expanded');
      opener.removeAttribute('data-lf-open');
    };
  }, [opener]);
}
