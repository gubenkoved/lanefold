/** How long (ms) something stays selected before what git has to work out for it is asked. */
const SETTLE_MS = 150;

/**
 * Waits until what is looked at has stayed the same for a moment (`signal` aborts when it changes):
 * stepping through a list then asks git only about the row it stops at.
 */
export function settle(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, SETTLE_MS);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}
