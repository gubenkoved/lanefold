import type { PointerEvent as ReactPointerEvent } from 'react';

export interface PointerFollower {
  /** How far (px) the pointer is to the right of where it was pressed, and where it is. */
  readonly onMove: (dx: number, clientX: number) => void;
  /** It was let go (`done`), or the drag was taken back: with Escape, or by the system. */
  readonly onEnd: (done: boolean) => void;
}

/** Follows a pressed pointer sideways, wherever it goes, until it is let go. Returns how to stop. */
export function followPointer(event: ReactPointerEvent, { onMove, onEnd }: PointerFollower): () => void {
  const { pointerId, clientX: from } = event;
  const move = (e: PointerEvent) => {
    if (e.pointerId === pointerId) onMove(e.clientX - from, e.clientX);
  };
  const end = (done: boolean) => {
    stop();
    onEnd(done);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId === pointerId) end(true);
  };
  const cancel = (e: PointerEvent) => {
    if (e.pointerId === pointerId) end(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    end(false);
  };
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
  return stop;
}
