import { useEffect, useRef, type ComponentProps } from 'react';
import styles from './ScrollArea.module.css';

/** How long the bar stays after the last scroll: as long as the graph's. */
const REST_MS = 900;
const MIN_THUMB = 24;

/**
 * A list that scrolls under a thin bar of its own, drawn over the rows: nothing at rest, there
 * while the list scrolls or the pointer is at its right edge, where it can be dragged. It keeps to
 * the space a row leaves after its buttons, and takes no width.
 */
export function ScrollArea({ className, children, ...props }: ComponentProps<'div'>) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => attachBar(bar.current!), []);
  return (
    <div {...props} className={[styles.area, className].filter(Boolean).join(' ')}>
      {/* In the list, so that the wheel scrolls it over the bar as well. */}
      <div ref={bar} className={styles.bar} aria-hidden="true" data-lf-scroll="rest" hidden>
        <div className={styles.track}>
          <div className={styles.thumb} />
        </div>
      </div>
      {children}
    </div>
  );
}

/** Keeps the bar where its list is scrolled to, outside React: a list does not render as it scrolls. */
function attachBar(bar: HTMLDivElement): () => void {
  const area = bar.parentElement!;
  const track = bar.firstElementChild as HTMLDivElement;
  const thumb = track.firstElementChild as HTMLDivElement;
  const done = new AbortController();
  const { signal } = done;
  let resting: ReturnType<typeof setTimeout> | undefined;

  const place = () => {
    const room = area.scrollHeight - area.clientHeight;
    const length = track.clientHeight;
    const size = Math.min(length, Math.max(MIN_THUMB, (area.clientHeight / area.scrollHeight) * length));
    thumb.style.height = `${size}px`;
    thumb.style.transform = `translateY(${room > 0 ? (area.scrollTop / room) * (length - size) : 0}px)`;
  };
  /** After the list or its rows changed. A list that fits has no bar, and its edge is the rows'. */
  const measure = () => {
    // A pixel short at both ends: rounded up, the bar would be what makes the list scroll.
    const height = `${Math.max(0, area.clientHeight - 2)}px`;
    if (track.style.height !== height) track.style.height = height;
    // The bar sticks inside the list's padding, and covers that as well.
    track.style.top = `${1 - parseFloat(getComputedStyle(area).paddingTop)}px`;
    bar.hidden = area.clientHeight === 0 || area.scrollHeight - area.clientHeight <= 1;
    if (!bar.hidden) place();
  };
  const resize = new ResizeObserver(measure);
  resize.observe(area);
  const rows = new MutationObserver(measure);
  rows.observe(area, { childList: true });

  area.addEventListener(
    'scroll',
    () => {
      if (bar.hidden) return;
      place();
      bar.dataset.lfScroll = 'moving';
      clearTimeout(resting);
      resting = setTimeout(() => (bar.dataset.lfScroll = 'rest'), REST_MS);
    },
    { passive: true, signal },
  );
  // Pressing the bar leaves the focus where it is.
  track.addEventListener('mousedown', (event) => event.preventDefault(), { signal });
  track.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0) return;
      const box = thumb.getBoundingClientRect();
      const ratio =
        (area.scrollHeight - area.clientHeight) / Math.max(1, track.clientHeight - thumb.offsetHeight);
      // Beside the thumb: it comes to the pointer, and follows from there.
      if (event.clientY < box.top || event.clientY > box.bottom)
        area.scrollTop += (event.clientY - (box.top + box.bottom) / 2) * ratio;
      const startY = event.clientY;
      const startScroll = area.scrollTop;
      const drag = new AbortController();
      const during = { signal: AbortSignal.any([drag.signal, signal]) };
      const end = () => {
        delete bar.dataset.dragging;
        drag.abort();
      };
      bar.dataset.dragging = 'true';
      track.setPointerCapture(event.pointerId);
      track.addEventListener(
        'pointermove',
        (move) => (area.scrollTop = startScroll + (move.clientY - startY) * ratio),
        during,
      );
      // A pointer taken away (touch turned into a gesture, capture lost) ends the drag as well.
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
        track.addEventListener(type, end, during);
    },
    { signal },
  );

  measure();
  return () => {
    done.abort();
    resize.disconnect();
    rows.disconnect();
    clearTimeout(resting);
  };
}
