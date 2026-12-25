import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { joinWrapped } from './joinWrapped';

/** Room a scroll bar takes: joining lines can make one go, which must not break them again. */
const SCROLL_BAR = 16;

/**
 * The text to show in the element: as written where its lines fit, else with the lines of its
 * paragraphs joined (see {@link joinWrapped}).
 */
export function useJoinedLines(text: string, ref: RefObject<HTMLElement | null>): string {
  const joined = useMemo(() => joinWrapped(text), [text]);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || joined.lines.length === 0) return;
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return;
    let measured = '';
    let widest = 0;
    let joins = false;
    const measure = () => {
      if (element.clientWidth === 0) return; // not on screen
      const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(element);
      const font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
      if (font !== measured) {
        measured = context.font = font;
        widest = joined.lines.reduce((max, line) => Math.max(max, context.measureText(line).width), 0);
      }
      joins = widest > element.clientWidth + 1 - (joins ? SCROLL_BAR : 0);
      setNarrow(joins);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [joined, ref]);

  return narrow ? joined.text : text;
}
