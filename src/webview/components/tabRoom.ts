import { useLayoutEffect, useState, type RefObject } from 'react';

/** What the row's two buttons take, with the gap before them (see `TabStrip.module.css`). */
const NEW_VIEW = 24;
/** Hiding ten of them or more takes a second digit. */
const openTabs = (tabs: number) => (tabs > 10 ? 47 : 40);
/** The empty side of a tab. The fade of a cut end is no wider: names in sight stay clear of it. */
const SIDE = 9;
/** A close button would cover half of a tab narrower than this. */
const SHORT = 44;

const tabsIn = (strip: Element) => [...strip.querySelectorAll<HTMLElement>('[role="tab"]')];

/** Scrolls the strip as little as brings `tab` whole into sight, clear of the fade where it can be. */
export function bringIntoSight(strip: HTMLElement, tab: HTMLElement): void {
  // Places as laid out: on the screen the tabs may still be on their way there.
  const spare = Math.max(0, Math.min(SIDE, (strip.clientWidth - tab.offsetWidth) / 2));
  const start = tab.offsetLeft - spare;
  const end = tab.offsetLeft + tab.offsetWidth + spare;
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

/**
 * Fits the tabs into their row. Where they do not all fit with their icons, all icons go
 * (`data-names`), and where the names alone do not, the strip scrolls (`data-crowded`). What fits
 * is measured, not read off what shows now: it is the same whichever way the width changes.
 *
 * The tab in front is always whole: the row asks for its width (`--tabs-need`), and the names
 * beside the row give way. Returned is how many tabs are out of sight.
 */
function fitTabs(row: HTMLElement, strip: HTMLElement): number {
  const list = strip.firstElementChild as HTMLElement;
  const tabs = tabsIn(strip);
  const front = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
  // Tabs closed one after the other stay under the pointer: icons come back once it is gone.
  const held = strip.hasAttribute('data-names') && row.matches(':hover');

  strip.toggleAttribute('data-names', true);
  row.style.removeProperty('--tab-max');
  const need = Math.min(list.offsetWidth, (front?.offsetWidth ?? 0) + openTabs(tabs.length)) + NEW_VIEW;
  row.style.setProperty('--tabs-need', `${need}px`);
  const room = row.clientWidth - NEW_VIEW;
  if (list.offsetWidth > room) {
    const most = Math.max(SHORT, tabs.length > 1 ? room - openTabs(tabs.length) : room);
    row.style.setProperty('--tab-max', `${most}px`);
  }
  strip.toggleAttribute('data-crowded', tabs.length > 1 && list.offsetWidth > room);
  strip.toggleAttribute('data-names', false);
  strip.toggleAttribute('data-names', held || list.offsetWidth > room);
  for (const tab of tabs) tab.toggleAttribute('data-short', tab.offsetWidth < SHORT);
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
