import { useLayoutEffect, useState, type RefObject } from 'react';

/** What the row's two buttons take at most, with the gap before them (see `TabStrip.module.css`). */
const NEW_VIEW = 26;
/** The empty side of a tab. The fade of a cut end is no wider: names in sight stay clear of it. */
const SIDE = 9;
/** What a close button in the gap after a tab takes. */
const GAP = 9;
/** What the tab in front leaves to its close button and the list of open tabs; ten hidden take a second digit. */
const beside = (tabs: number) => GAP + (tabs > 10 ? 47 : 40);
/** Not even the tab in front gets narrower than this. */
const LEAST = 44;

/**
 * What the tabs show, from the most room to the least: all of it with a place for each close
 * button, their icons and names, or their names alone.
 */
const FITS = ['roomy', 'icons', 'names'] as const;

const tabsIn = (strip: Element) => [...strip.querySelectorAll<HTMLElement>('[role="tab"]')];

/**
 * Scrolls the strip as little as brings `tab` whole into sight, with the close button in the gap
 * after it, and clear of the fade where it can be.
 */
export function bringIntoSight(strip: HTMLElement, tab: HTMLElement): void {
  // Places as laid out: on the screen the tabs may still be on their way there.
  const whole = Math.min(strip.clientWidth, tab.offsetWidth + GAP);
  const spare = Math.min(SIDE, (strip.clientWidth - whole) / 2);
  const start = tab.offsetLeft - spare;
  const end = tab.offsetLeft + whole + spare;
  if (start < strip.scrollLeft) strip.scrollLeft = start;
  else if (end > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = end - strip.clientWidth;
}

/** How many tabs are not whole in sight, 0 while all of them fit; marks the ends that are cut. */
function countHidden(strip: HTMLElement): number {
  const from = strip.scrollLeft;
  const to = from + strip.clientWidth;
  strip.toggleAttribute('data-cut-start', from > 1);
  strip.toggleAttribute('data-cut-end', to < strip.scrollWidth - 1);
  if (!strip.hasAttribute('data-crowded')) return 0;
  // A tab short of a few pixels of its empty side is in sight.
  const slack = SIDE / 2;
  const hidden = tabsIn(strip).filter(
    (tab) => tab.offsetLeft < from - slack || tab.offsetLeft + tab.offsetWidth > to + slack,
  );
  return Math.max(1, hidden.length);
}

/** Where the last tab ends: the list goes on for the close button in the gap after it. */
function widthOf(tabs: readonly HTMLElement[]): number {
  const last = tabs.at(-1);
  return last ? last.offsetLeft + last.offsetWidth : 0;
}

/**
 * Fits the tabs into their row (`data-fit`). Where they do not all fit with a place for their close
 * buttons, that place goes first, then all icons go, and where the names alone do not fit, the strip
 * scrolls (`data-crowded`). What fits is measured, not read off what shows now: it is the same
 * whichever way the width changes.
 *
 * The tab in front is always whole: the row asks for its width (`--tabs-need`), and the names
 * beside the row give way. Returned is how many tabs are out of sight.
 */
function fitTabs(row: HTMLElement, strip: HTMLElement): number {
  const tabs = tabsIn(strip);
  const front = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
  // Tabs closed one after the other stay under the pointer: what gave way comes back once it is gone.
  const shown = FITS.findIndex((fit) => fit === strip.dataset.fit);
  const held = row.matches(':hover') ? Math.max(0, shown) : 0;

  strip.dataset.fit = 'names';
  row.style.removeProperty('--tab-max');
  const need = Math.min(widthOf(tabs), (front?.offsetWidth ?? 0) + beside(tabs.length)) + NEW_VIEW;
  row.style.setProperty('--tabs-need', `${need}px`);
  const room = row.clientWidth - NEW_VIEW;
  if (widthOf(tabs) > room) {
    const most = Math.max(LEAST, tabs.length > 1 ? room - beside(tabs.length) : room);
    row.style.setProperty('--tab-max', `${most}px`);
  }
  strip.toggleAttribute('data-crowded', tabs.length > 1 && widthOf(tabs) > room);
  for (const fit of FITS.slice(held)) {
    strip.dataset.fit = fit;
    if (widthOf(tabs) <= room) break;
  }
  return countHidden(strip);
}

/**
 * Keeps the tabs in `strip` fitted into `row`, as either and `tabs` (their order, the one in front)
 * change. Returned is how many of them are out of sight.
 */
export function useTabRoom(
  row: RefObject<HTMLElement | null>,
  strip: RefObject<HTMLElement | null>,
  tabs: unknown,
): number {
  const [hidden, setHidden] = useState(0);
  // With each change of what the tabs show, so that they are painted fitted.
  useLayoutEffect(() => {
    if (row.current && strip.current) fitTabs(row.current, strip.current);
  });
  // As the room changes; the observer also reports the sizes it starts with.
  useLayoutEffect(() => {
    const [box, element] = [row.current, strip.current];
    if (!box || !element) return;
    const fit = () => setHidden(fitTabs(box, element));
    const count = () => setHidden(countHidden(element));
    const observer = new ResizeObserver(fit);
    for (const target of [box, element, element.firstElementChild!]) observer.observe(target);
    element.addEventListener('scroll', count, { passive: true });
    box.addEventListener('pointerleave', fit);
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', count);
      box.removeEventListener('pointerleave', fit);
    };
  }, [row, strip, tabs]);
  return hidden;
}
