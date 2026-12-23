import type { FetchProgress } from '../../shared/operations';
import type { GitProgress } from '../git/progress';
import { Emitter, type Disposable } from '../util/emitter';

/** How often views hear how far a fetch is, at most. */
const EVERY_MS = 250;

export interface FetchUpdate {
  /** The fetch going on; undefined once it is over. */
  readonly fetching?: FetchProgress;
  /** The remote was added right before, by the same operation: views do not know it yet. */
  readonly remoteAdded?: boolean;
}

/** The remote a `git fetch` names; undefined when it fetches all of them. */
export function fetchedRemote(args: readonly string[]): string | undefined {
  return args.includes('--all') ? undefined : args.slice(1).find((arg) => !arg.startsWith('-'));
}

/** Follows the fetch an operation runs, for views to show which remote it is and how far it is. */
export class FetchTracker implements Disposable {
  private readonly emitter = new Emitter<FetchUpdate>();
  readonly onDidChange = this.emitter.event;
  private going:
    { remote?: string; since: number; at: Omit<FetchProgress, 'remote' | 'elapsedMs'> } | undefined;
  private last = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  get current(): FetchProgress | undefined {
    if (!this.going) return undefined;
    const { remote, since, at } = this.going;
    return { ...at, ...(remote === undefined ? {} : { remote }), elapsedMs: performance.now() - since };
  }

  begin(remote: string | undefined, remoteAdded: boolean): void {
    this.going = { remote, since: performance.now(), at: { stage: 'starting' } };
    this.tell(remoteAdded);
  }

  report({ finished, stage, ...rest }: GitProgress): void {
    // Once everything is here, git still checks it and writes the branches, without a word.
    const received = finished && stage !== 'counting' && stage !== 'compressing';
    if (stage === 'checking' || received) this.reach({ stage: 'finishing' });
    else this.reach({ stage, ...rest });
  }

  /** Git is done: the operation still reads what it brought. */
  finishing(): void {
    this.reach({ stage: 'finishing' });
  }

  end(): void {
    if (!this.going) return;
    this.going = undefined;
    this.tell();
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.emitter.dispose();
  }

  private reach(at: Omit<FetchProgress, 'remote' | 'elapsedMs'>): void {
    if (!this.going) return;
    this.going.at = at;
    const wait = this.last + EVERY_MS - performance.now();
    if (wait <= 0) this.tell();
    else this.timer ??= setTimeout(() => this.tell(), wait);
  }

  private tell(remoteAdded = false): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.last = performance.now();
    this.emitter.fire({ fetching: this.current, ...(remoteAdded ? { remoteAdded } : {}) });
  }
}
