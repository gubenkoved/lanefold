/** For two related flexible tracks (before/after, name/bar), remember their share of the
 * available space. Numeric tracks keep their natural size and narrow layouts can stack the pair. */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { followPointer } from './followPointer';
import { usePersistentSize } from './Splitter';
import styles from '../graph/Column.module.css';

export function useColumnSplit(key: string, label: string, initial: number, track: number) {
  const [saved, save] = usePersistentSize(`columns.${key}`, initial);
  const [preview, setPreview] = useState<number>();
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);
  const limit = (v: number) => Math.round(Math.max(15, Math.min(85, v)));
  const share = limit(preview ?? saved);
  const resize = (event: PointerEvent<HTMLElement>) => {
    const grid = event.currentTarget.closest('[data-split-grid]');
    if (event.button !== 0 || !grid) return;
    // Resolved grid tracks are pixels. Exclude the gutters and the fixed columns.
    const tracks = getComputedStyle(grid).gridTemplateColumns.split(' ').map(parseFloat);
    const left = tracks[track]!;
    const total = left + tracks[track + 1]!;
    if (!total || !Number.isFinite(total)) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    stop.current?.();
    let next = share;
    stop.current = followPointer(event, {
      onMove: (dx) => {
        next = limit(((left + dx) * 100) / total);
        setPreview(next);
      },
      onEnd: (done) => {
        setPreview(undefined);
        if (done && next !== share) save(next);
      },
    });
  };
  const reset = () => save(initial);
  return {
    style: { '--lf-start': `${share}fr`, '--lf-end': `${100 - share}fr` } as CSSProperties,
    edge: (
      <span
        role="separator"
        aria-orientation="vertical"
        aria-label={`Width of ${label}`}
        aria-valuenow={share}
        aria-valuemin={15}
        aria-valuemax={85}
        aria-valuetext={`${share}% of available space`}
        tabIndex={0}
        className={`${styles.edge} ${styles.split}`}
        data-active={preview !== undefined || undefined}
        title="Drag or press Left or Right to resize. Double-click or press Enter to reset."
        onPointerDown={resize}
        onDoubleClick={reset}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
            save(limit(share + (event.key === 'ArrowLeft' ? -5 : 5)));
          else if (event.key === 'Enter') reset();
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {preview !== undefined ? (
          <span className={styles.widthHint} aria-hidden="true">
            {share}%
          </span>
        ) : null}
      </span>
    ),
  };
}
