/** The order of columns that can be moved, whichever list they are in. */

/** Moves a column to just before another one (`before` undefined: to the end). */
export function moveInOrder<T>(order: readonly T[], id: T, before: T | undefined): readonly T[] {
  if (id === before) return order;
  const rest = order.filter((other) => other !== id);
  const at = before === undefined ? rest.length : rest.indexOf(before);
  if (at < 0) return order;
  const next = [...rest.slice(0, at), id, ...rest.slice(at)];
  return next.every((other, index) => other === order[index]) ? order : next;
}

/**
 * Moves a column past its neighbour on screen, to the left (-1) or right (1); `visible`: the
 * columns on screen, in order. Undefined when it is the first or last column already.
 */
export function shiftInOrder<T>(
  order: readonly T[],
  id: T,
  direction: -1 | 1,
  visible: readonly T[],
): readonly T[] | undefined {
  const index = visible.indexOf(id);
  const neighbour = index < 0 ? undefined : visible[index + direction];
  if (neighbour === undefined) return undefined;
  if (direction < 0) return moveInOrder(order, id, neighbour);
  // To the right: before whatever follows the neighbour (columns switched off keep their places).
  const rest = order.filter((other) => other !== id);
  return moveInOrder(order, id, rest[rest.indexOf(neighbour) + 1]);
}

/** An order that names only some of the columns: each of the others after the one it usually follows. */
export function completeOrder<T>(named: readonly T[], all: readonly T[]): readonly T[] {
  const order = [...named];
  all.forEach((id, index) => {
    if (!order.includes(id)) order.splice(index === 0 ? 0 : order.indexOf(all[index - 1]!) + 1, 0, id);
  });
  return order;
}
