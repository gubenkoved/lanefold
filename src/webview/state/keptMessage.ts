import type { HostConnection } from '../bridge/host';

/*
 * The commit message being written in a repository, kept by the host: it is there again after the
 * window reloads, and the same in every view of the repository (the panel, an editor tab).
 *
 * The host is not told of every key. What it has yet to hear is in the view's own state meanwhile,
 * which VS Code keeps when the window closes the very moment after a word was typed.
 */

/** While someone types, the host is told this often (ms), and at once when the view loses focus. */
const TELL_EVERY_MS = 1000;

interface Kept {
  /** Puts a message kept earlier, or written in another view, into the box. */
  readonly show: (message: string) => void;
  /** The message in this view. */
  message: string;
  /** Set while the host has yet to be told of it. */
  timer?: ReturnType<typeof setTimeout>;
  /** Messages the host was told and has not answered yet. */
  telling: number;
}

/** The view's own state: the messages the host has not heard, by repository. */
interface ViewState {
  readonly unheard?: Readonly<Record<string, string>>;
}

let host: HostConnection | undefined;
const kept = new Map<string, Kept>();

const heardByHost = (own: Kept): boolean => own.timer === undefined && own.telling === 0;

/** Notes a message the host has not heard, or that it has heard all (undefined). */
function note(repoId: string, message: string | undefined): void {
  const state = host!.getState<ViewState>();
  const { [repoId]: _, ...others } = state?.unheard ?? {};
  host!.setState({ ...state, unheard: message === undefined ? others : { ...others, [repoId]: message } });
}

function tell(repoId: string, own: Kept): void {
  clearTimeout(own.timer);
  own.timer = undefined;
  own.telling++;
  host!.rpc
    .call('draft.set', { repoId, message: own.message })
    .finally(() => own.telling--)
    .then(
      () => {
        if (heardByHost(own)) note(repoId, undefined);
      },
      // Said again when the view opens the next time.
      () => undefined,
    );
}

function hear(repoId: string, message: string): void {
  const own = kept.get(repoId);
  // Until the host has heard this view, what it says is older than what was typed here.
  if (!own || !heardByHost(own) || own.message === message) return;
  own.message = message;
  own.show(message);
}

async function read(repoId: string): Promise<void> {
  const message = await host!.rpc.call('draft.get', { repoId }).catch(() => undefined);
  if (message !== undefined) hear(repoId, message);
}

/** From now on `show` hears of the repository's message: the one kept, then each from another view. */
export function followMessage(
  connection: HostConnection,
  repoId: string,
  show: (message: string) => void,
): void {
  if (kept.has(repoId)) return;
  if (!host) {
    host = connection;
    host.rpc.on('draft.changed', ({ repoId, message }) => hear(repoId, message));
    // What was said while the view was hidden is lost.
    host.rpc.on('app.resync', () => {
      for (const repoId of kept.keys()) void read(repoId);
    });
    // The other view may be next to be typed in.
    window.addEventListener('blur', () => {
      for (const [repoId, own] of kept) if (own.timer !== undefined) tell(repoId, own);
    });
  }
  const own: Kept = { show, message: '', telling: 0 };
  kept.set(repoId, own);
  const unheard: unknown = host.getState<ViewState>()?.unheard?.[repoId];
  if (typeof unheard !== 'string') {
    void read(repoId);
    return;
  }
  own.message = unheard;
  tell(repoId, own);
  if (unheard) show(unheard);
}

/** The message in this view is now this one. The host hears of an empty one (it was committed) at once. */
export function keepMessage(repoId: string, message: string): void {
  const own = kept.get(repoId);
  if (!own || own.message === message) return;
  own.message = message;
  note(repoId, message);
  if (message === '') tell(repoId, own);
  else own.timer ??= setTimeout(() => tell(repoId, own), TELL_EVERY_MS);
}
