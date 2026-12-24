import { autoUpdate, computePosition, flip, offset, shift, type Placement } from '@floating-ui/dom';
import { useCallback } from 'react';

/**
 * Beside a point, a card changes sides where it has no room, and moves up as far as it needs to at
 * the window's bottom edge, which keeps it at the pointer's height. In a view too narrow for both
 * sides it goes below or above the point, never over it.
 */
const flipBeside = flip({
  padding: 8,
  crossAxis: false,
  fallbackPlacements: ['left-start', 'bottom-start', 'top-start'],
});

/** The graph supplies fresh bounds after fitting its rows. Other views keep the source element. */
export function positionCard(
  anchor: DOMRect | Element,
  card: HTMLElement,
  placement: Placement,
  gap: number,
) {
  const reference = anchor instanceof Element ? anchor : { getBoundingClientRect: () => anchor };
  const point = !(anchor instanceof Element) && !anchor.width && !anchor.height;
  let revision = 0;
  // A card can grow after opening, e.g. when a tag's message arrives.
  const stop = autoUpdate(reference, card, () => {
    const current = ++revision;
    if (anchor instanceof Element && !anchor.getClientRects().length) {
      card.style.visibility = 'hidden';
      return;
    }
    void computePosition(reference, card, {
      strategy: 'fixed',
      placement,
      middleware: [
        offset(gap),
        point ? flipBeside : flip({ padding: 8 }),
        shift({ padding: 8, crossAxis: true }),
      ],
    }).then(({ x, y }) => {
      if (current !== revision) return;
      card.style.left = `${x}px`;
      card.style.top = `${y}px`;
      card.style.visibility = 'visible';
    });
  });
  return () => {
    revision++;
    stop();
  };
}

export function useCardPosition(
  anchor: DOMRect | Element,
  gap: number,
  placement: Placement = 'bottom-start',
) {
  return useCallback(
    (card: HTMLDivElement | null) => {
      if (card) return positionCard(anchor, card, placement, gap);
    },
    [anchor, gap, placement],
  );
}
