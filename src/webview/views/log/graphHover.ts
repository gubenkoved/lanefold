import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { GraphView, PillTarget } from '../../graph/GraphView';

/** What the pointer rests on in the graph: a row's commit, or a pill on it (whose card shows instead). */
export interface HoverTarget {
  readonly row: number;
  /** The pill's bounds, or the point where the pointer rests on the commit. */
  readonly rect: DOMRect;
  readonly pill?: PillTarget;
}

/** What a hover card takes to stay while the pointer is on it (see GraphView.holdCard). */
export interface CardHold {
  onPointerEnter(): void;
  onPointerLeave(): void;
  onPointerDown(event: PointerEvent<HTMLElement>): void;
}

/** Keys that are only held for another (Ctrl for Ctrl+C): they leave the card. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/**
 * The card of what the pointer rests on in a graph: `onHover` and `onPillHover` are the graph's
 * callbacks, `hold` goes on the card, `dismiss` takes it away (a click, a menu). A key takes it
 * away too, except copying what is selected in it.
 */
export function useGraphHover(graphRef: { readonly current: GraphView | undefined }) {
  const [target, setTarget] = useState<HoverTarget>();
  /** A press that began in the card (selecting its text): it keeps the card until it ends. */
  const pressing = useRef(false);
  const onHover = useCallback(
    (row: number | undefined, rect: DOMRect | undefined) =>
      setTarget(row === undefined || !rect ? undefined : { row, rect }),
    [],
  );
  const onPillHover = useCallback(
    (pill: PillTarget, row: number, rect: DOMRect) => setTarget({ row, rect, pill }),
    [],
  );
  const dismiss = useCallback(() => {
    graphRef.current?.dismissHover();
    setTarget(undefined);
  }, [graphRef]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (MODIFIERS.has(event.key)) return;
      const copy = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c';
      if (copy && window.getSelection()?.toString()) return;
      dismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, dismiss]);

  const hold = useMemo<CardHold>(
    () => ({
      onPointerEnter: () => graphRef.current?.holdCard(true),
      onPointerLeave: () => {
        if (!pressing.current) graphRef.current?.holdCard(false);
      },
      onPointerDown: (event) => {
        const card = event.currentTarget;
        pressing.current = true;
        const end = new AbortController();
        const release = () => {
          end.abort();
          pressing.current = false;
          if (!card.matches(':hover')) graphRef.current?.holdCard(false);
        };
        window.addEventListener('pointerup', release, { capture: true, signal: end.signal });
        window.addEventListener('pointercancel', release, { capture: true, signal: end.signal });
      },
    }),
    [graphRef],
  );

  return { target, onHover, onPillHover, dismiss, hold };
}
