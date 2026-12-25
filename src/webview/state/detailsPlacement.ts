import { create } from 'zustand';

/**
 * Where a view's details pane goes: beside the graph (or list) while the view is wide enough
 * and under it once it is narrow ('auto'), or one of the two whenever it fits.
 */
export type DetailsPlacement = 'auto' | 'beside' | 'below';

/** Width below which the details pane moves under the graph (or list, in other views), on auto. */
const STACK_BELOW = 700;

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

/**
 * Whether the pane sits under the graph or list, in a view this wide (0: not measured yet).
 * Beside needs room for both: `besideFrom` is the narrowest view that has it, below which the
 * pane goes under after all rather than leave the graph or list no room.
 *
 * Under needs height for both in turn: `belowFrom` is the shortest view that has it, below which
 * the pane stays beside where that fits. A view that shows its pane as one line when it is short
 * (the log, the reflog) leaves it out.
 */
export function isStacked(
  placement: DetailsPlacement,
  width: number,
  besideFrom: number,
  height = 0,
  belowFrom = 0,
): boolean {
  const narrow = width > 0 && width < (placement === 'beside' ? besideFrom : STACK_BELOW);
  if (placement !== 'below' && !narrow) return false;
  const short = height > 0 && height < belowFrom;
  return !(short && width >= besideFrom);
}

/** The same, read from the shared choice. */
export function useStacked(width: number, besideFrom: number, height?: number, belowFrom?: number): boolean {
  return isStacked(useDetailsPlacement(), width, besideFrom, height, belowFrom);
}

/** The placement in a word, whatever the details are of. */
export const PLACEMENT_NAMES: Readonly<Record<DetailsPlacement, string>> = {
  auto: 'Automatic',
  beside: 'Beside',
  below: 'Below',
};

const LABELS: Record<DetailsPlacement, (of: string) => string> = {
  auto: () => PLACEMENT_NAMES.auto,
  beside: (of) => `Beside the ${of}`,
  below: (of) => `Below the ${of}`,
};

const HINTS: Record<DetailsPlacement, string> = {
  auto: `Beside, and below once the view is narrower than ${STACK_BELOW}px`,
  beside: 'Beside, unless the view is too narrow for both',
  below: 'Below, however wide the view',
};

/**
 * Menu entries choosing the placement (for the view options and the details button), of the
 * details of a graph, or of a list.
 */
export function placementEntries(
  current: DetailsPlacement = detailsPlacement(),
  of: 'graph' | 'list' = 'graph',
) {
  return (['auto', 'beside', 'below'] as const).map((placement) => ({
    id: `details-${placement}`,
    label: LABELS[placement](of),
    hint: HINTS[placement],
    checked: current === placement,
    stays: true,
    onSelect: () => setDetailsPlacement(placement),
  }));
}

/**
 * A pane's size as shown, and its divider's range: the saved size, fitted to a view of `total`
 * (0: not measured yet) where the list or graph beside (or above) it keeps `keep`, and the
 * divider its hairline. The saved size stays as it is, for when there is room again.
 */
export function fitPane(saved: number, min: number, cap: number, total: number, keep: number) {
  const max = total > 0 ? Math.max(min, Math.min(cap, Math.floor(total) - keep - 1)) : cap;
  return { min, max, size: Math.min(max, Math.max(min, saved)) };
}
