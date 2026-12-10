import { create } from 'zustand';

/**
 * Where a view's details pane goes: beside the graph (or list) while the view is wide enough
 * and under it once it is narrow ('auto'), or always one of the two.
 */
export type DetailsPlacement = 'auto' | 'beside' | 'below';

/** Width below which the details pane moves under the graph (or list, in other views), on auto. */
export const STACK_BELOW = 700;

const KEY = 'lanefold.detailsPlacement';

function stored(): DetailsPlacement {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'beside' || value === 'below' ? value : 'auto';
  } catch {
    return 'auto';
  }
}

/** One choice for every view and tab: changing it moves every open pane at once. */
const usePlacementStore = create<{ placement: DetailsPlacement }>(() => ({ placement: stored() }));

export function useDetailsPlacement(): DetailsPlacement {
  return usePlacementStore((state) => state.placement);
}

/** The choice now (for a menu, built as it opens). */
export function detailsPlacement(): DetailsPlacement {
  return usePlacementStore.getState().placement;
}

export function setDetailsPlacement(placement: DetailsPlacement): void {
  usePlacementStore.setState({ placement });
  try {
    localStorage.setItem(KEY, placement);
  } catch {
    // Not persisted; fine.
  }
}

/** Whether the pane sits under the graph, for a view this wide (0: not measured yet). */
export function isStacked(placement: DetailsPlacement, width: number): boolean {
  if (placement === 'below') return true;
  if (placement === 'beside') return false;
  return width > 0 && width < STACK_BELOW;
}

/** The same, read from the shared choice. */
export function useStacked(width: number): boolean {
  return isStacked(useDetailsPlacement(), width);
}

/** The most a stacked pane may take: most of the view, leaving the graph a few rows. */
export function stackedMax(height: number): number {
  return Math.max(640, Math.round(height - 160));
}

const LABELS: Record<DetailsPlacement, string> = {
  auto: 'Automatic',
  beside: 'Beside the graph',
  below: 'Below the graph',
};

const HINTS: Record<DetailsPlacement, string> = {
  auto: `Beside, and below once the view is narrower than ${STACK_BELOW}px`,
  beside: 'Always beside, however narrow the view',
  below: 'Always below, however wide the view',
};

/** Menu entries choosing the placement (for the view options and the details button). */
export function placementEntries(current: DetailsPlacement = detailsPlacement()) {
  return (['auto', 'beside', 'below'] as const).map((placement) => ({
    id: `details-${placement}`,
    label: LABELS[placement],
    hint: HINTS[placement],
    checked: current === placement,
    onSelect: () => setDetailsPlacement(placement),
  }));
}
