/** Limit nesting to a fifth of the pane so names and controls stay in view. Fixed offsets
 * (such as the space a file leaves for its expander) apply after the limit. */
export function treeIndent(nesting: number, offset: number): string {
  return `calc(min(${nesting}px, 20%) + ${offset}px)`;
}
