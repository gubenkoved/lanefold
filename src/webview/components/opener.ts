import { useLayoutEffect } from 'react';
import type { MenuAnchor } from './Menu';

/**
 * Marks what opens a menu when clicked but is no button (a branch's pill in the graph, an action's
 * chip): `data-lf-opener`. With the value `row`, its menu acts on the row it is in. A button whose
 * menu acts on things elsewhere names them, as a selector: `data-lf-about`.
 */
const OPENERS = 'button, [data-lf-opener]';

/** Lists whose rows can be chosen, several at a time in some. */
const LISTS = '[role="listbox"], [role="tree"], [role="grid"]';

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

/**
 * What the menu acts on, as it is on screen whenever it is asked: the element it is about, or, when
 * that is a row of those chosen in its list, all of them. Lists draw their rows anew as they scroll
 * and change, but what is chosen stays chosen, and what is drawn anew in a row (a pill) is known by
 * its name there (`data-lf-key`).
 */
function targetsOf(anchor: MenuAnchor): (() => readonly Element[]) | undefined {
  const elsewhere = anchor instanceof Element && anchor.getAttribute('data-lf-about');
  if (elsewhere) return () => [anchor, ...document.querySelectorAll(elsewhere)];
  const about = !(anchor instanceof Element)
    ? anchor.about
    : anchor.matches('[data-lf-opener="row"]')
      ? (anchor.closest('[role="option"], li') ?? anchor)
      : anchor;
  if (!(about instanceof Element)) return about;
  const list = about.closest(LISTS);
  const key = about.getAttribute('data-lf-key');
  let chosen = false;
  return () => {
    chosen ||= about.getAttribute('aria-selected') === 'true';
    if (list && chosen) return [...list.querySelectorAll('[aria-selected="true"]')];
    if (list && key !== null && !about.isConnected)
      return [...list.querySelectorAll(`[data-lf-key="${CSS.escape(key)}"]`)];
    return [about];
  };
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** What hides part of an element: the boxes it scrolls in, and the headings that stay above it. */
interface Frame {
  readonly clips: readonly Element[];
  readonly headings: readonly Element[];
}

function frameOf(element: Element): Frame {
  const clips: Element[] = [];
  const headings: Element[] = [];
  for (let at = element; at.parentElement && !at.matches('[data-host]'); at = at.parentElement) {
    // A heading lies over those before it.
    if (clips.length === 0 && getComputedStyle(at).position !== 'sticky')
      for (let before = at.previousElementSibling; before; before = before.previousElementSibling)
        if (getComputedStyle(before).position === 'sticky') headings.push(before);
    if (/auto|scroll|hidden|clip/.test(getComputedStyle(at.parentElement).overflow))
      clips.push(at.parentElement);
  }
  return { clips, headings };
}

/** Where a frame shows what is in it: without its scrollbar, its own or one drawn over the rows. */
function insideOf(clip: Element): Box {
  const { left, top, right, bottom } = clip.getBoundingClientRect();
  const drawn = clip.querySelector(':scope > [data-lf-scrollbar]')?.getBoundingClientRect();
  const bar = clip instanceof HTMLElement ? clip.offsetWidth - clip.clientLeft - clip.clientWidth : 0;
  return { left, top, right: drawn?.width ? drawn.left : right - bar, bottom };
}

/** An element's box. A button springs back from its press as its menu opens: its size at rest. */
function boxOf(element: Element): Box {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
  if (!(element instanceof HTMLElement) || !element.matches(OPENERS)) return { left, top, right, bottom };
  const x = Math.max(0, element.offsetWidth - width) / 2;
  const y = Math.max(0, element.offsetHeight - height) / 2;
  return { left: left - x, top: top - y, right: right + x, bottom: bottom + y };
}

/** The outline of a box in a clip-path, with the corners an element has (a half of a pill has two). */
function outlineOf(element: Element, { left, top, right, bottom }: Box): string {
  const [width, height] = [right - left, bottom - top];
  const style = getComputedStyle(element);
  const radii = [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ].map((radius) => parseFloat(radius) || 0) as [number, number, number, number];
  // Corners that do not fit beside each other are all made smaller by as much, as CSS does it.
  const [a, b, c, d] = radii;
  const fits = Math.min(1, width / (a + b), width / (c + d), height / (a + d), height / (b + c));
  const [tl, tr, br, bl] = radii.map((radius) => radius * fits) as typeof radii;
  const corner = (r: number, x: number, y: number) => `a${r} ${r} 0 0 1 ${x * r} ${y * r}`;
  return `M${left + tl} ${top}h${width - tl - tr}${corner(tr, 1, 1)}v${height - tr - br}${corner(br, -1, 1)}h${br + bl - width}${corner(bl, -1, -1)}v${bl + tl - height}${corner(tl, 1, -1)}Z`;
}

/** The window without what shows of these elements, for the tint's clip-path: rounded as they are. */
function around(elements: readonly Element[], frameAt: (element: Element) => Frame): string {
  const insides = new Map<Frame, Box>();
  const insideAt = (frame: Frame): Box => {
    let inside = insides.get(frame);
    if (!inside) {
      const clips = frame.clips.map(insideOf);
      const start = frame.headings.map((heading) => heading.getBoundingClientRect().bottom);
      inside = {
        left: Math.max(...clips.map((clip) => clip.left)),
        top: Math.max(0, ...start, ...clips.map((clip) => clip.top)),
        right: Math.min(...clips.map((clip) => clip.right)),
        bottom: Math.min(...clips.map((clip) => clip.bottom)),
      };
      insides.set(frame, inside);
    }
    return inside;
  };
  const shown = elements.flatMap((element) => {
    const box = boxOf(element);
    if (box.right <= box.left || box.bottom <= box.top) return [];
    const inside = insideAt(frameAt(element));
    const left = Math.max(box.left, inside.left);
    const top = Math.max(box.top, inside.top);
    const right = Math.min(box.right, inside.right);
    const bottom = Math.min(box.bottom, inside.bottom);
    return right > left && bottom > top ? [{ element, left, top, right, bottom }] : [];
  });
  shown.sort((a, b) => a.top - b.top);
  const openings: ((typeof shown)[number] & Box)[] = [];
  for (const box of shown) {
    const last = openings.at(-1);
    // Rows that touch are one opening: no line of the tint between them.
    if (last && last.left === box.left && last.right === box.right && box.top - last.bottom <= 1)
      openings[openings.length - 1] = { ...last, bottom: Math.max(last.bottom, box.bottom) };
    else openings.push(box);
  }
  if (openings.length === 0) return 'none';
  const holes = openings.map(({ element, ...box }) => outlineOf(element, box));
  return `path(evenodd, "M0 0H${window.innerWidth}V${window.innerHeight}H0Z ${holes.join(' ')}")`;
}

/**
 * Shows what the open menu or picker belongs to. A button looks pressed (`data-lf-open`, see
 * base.css) and says so to assistive technology. What the menu acts on stays clear of the tint
 * (`--lf-popup-clip`, see App.module.css): the button, or the rows, wherever they scroll meanwhile.
 */
export function useOpener(anchor: MenuAnchor | undefined): void {
  const opener = openerOf(anchor);
  useLayoutEffect(() => {
    if (!opener) return;
    opener.setAttribute('data-lf-open', '');
    const expands = opener instanceof HTMLButtonElement && !opener.hasAttribute('aria-expanded');
    if (expands) opener.setAttribute('aria-expanded', 'true');
    return () => {
      if (expands) opener.removeAttribute('aria-expanded');
      opener.removeAttribute('data-lf-open');
    };
  }, [opener]);

  useLayoutEffect(() => {
    const targets = anchor && targetsOf(anchor);
    const app = document.querySelector<HTMLElement>('[data-host]');
    if (!targets || !app) return;
    // Rows of one list are in one frame: found once for each.
    const frames = new WeakMap<Element, Frame>();
    const frameAt = (element: Element): Frame => {
      const parent = element.parentElement ?? element;
      let frame = frames.get(parent);
      if (!frame) frames.set(parent, (frame = frameOf(element)));
      return frame;
    };
    let drawn = '';
    let next = 0;
    const draw = () => {
      const elements = targets().filter((element) => element.isConnected);
      const clip = around(elements, frameAt);
      if (clip !== drawn) app.style.setProperty('--lf-popup-clip', (drawn = clip));
      next = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(next);
      app.style.removeProperty('--lf-popup-clip');
    };
  }, [anchor]);
}
