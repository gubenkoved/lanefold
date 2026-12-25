import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

/** Sooner after the rows moved, nobody has seen the row they click on. */
const SEEN_MS = 500;

const rowAt = (target: EventTarget) =>
  target instanceof Element ? target.closest('[role="treeitem"]')?.id : undefined;

/**
 * For a tree whose rows move under a pointer that rests, once its `content` is another: after a
 * switch, the branch you are on is listed first. A click right then is meant for the row that was
 * there (the second one of a double click, say), and does nothing on the one that took its place.
 */
export function useMeantClicks(content: unknown) {
  const pointer = useRef<{ x: number; y: number; row: string | undefined }>(undefined);
  const moved = useRef(-Infinity);
  useLayoutEffect(() => {
    moved.current = performance.now();
  }, [content]);

  const onPointerMove = ({ clientX: x, clientY: y, target }: PointerEvent) => {
    // Browsers send one for rows that move under it as well.
    if (x !== pointer.current?.x || y !== pointer.current.y) pointer.current = { x, y, row: rowAt(target) };
  };
  const onClick = (event: MouseEvent) => {
    if (!pointer.current || rowAt(event.target) === pointer.current.row) return;
    if (performance.now() - moved.current > SEEN_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return {
    onPointerMove,
    onClickCapture: onClick,
    onDoubleClickCapture: onClick,
    onContextMenuCapture: onClick,
  };
}
