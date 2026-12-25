/** How long (ms) files wait for the counts of their lines before they show without. */
export const LIST_AFTER_MS = 150;

/**
 * Reads changed files with the counts of their lines, for a view of them. Listing the files is
 * quick and counting is not (a commit that reformats everything: 0.04 s and 1.3 s), so when the
 * whole takes a while the files are read without counts as well, and `show` gets those first.
 * `show` undefined (the view has them already): only the whole is read.
 */
export async function filesFirst<T>(
  read: (lines: boolean) => Promise<T>,
  show: ((data: T) => void) | undefined,
): Promise<T> {
  let over = false;
  const timer =
    show &&
    setTimeout(() => {
      read(false).then(
        (data) => {
          if (!over) show(data);
        },
        // The whole read says what is wrong.
        () => undefined,
      );
    }, LIST_AFTER_MS);
  try {
    return await read(true);
  } finally {
    over = true;
    clearTimeout(timer);
  }
}
