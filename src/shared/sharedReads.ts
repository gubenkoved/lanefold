import { RpcError } from './rpc';

interface Entry<T> {
  readonly result: Promise<T>;
  readonly controller: AbortController;
  /** How many still wait for it. */
  waiting: number;
  settled: boolean;
}

/**
 * Reads of things that never change, remembered (the last `limit` asked for) and shared: whoever
 * asks for one that is being read waits for the same read. It is stopped once everybody who
 * waited has given up, so nothing is read for a commit that has been left behind.
 */
export class SharedReads<T> {
  /** By key, the ones asked for longest ago first. */
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly limit: number) {}

  /** What `key` names, read by `start` unless it is known; `signal`: the caller no longer waits. */
  read(key: string, start: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(cancelled());
    let entry = this.entries.get(key);
    if (entry) this.entries.delete(key);
    else entry = this.start(key, start);
    this.entries.set(key, entry);
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
    return this.wait(key, entry, signal);
  }

  /** Whether what `key` names is known: reading it takes no time. */
  has(key: string): boolean {
    return this.entries.get(key)?.settled === true;
  }

  private start(key: string, start: (signal: AbortSignal) => Promise<T>): Entry<T> {
    const controller = new AbortController();
    const entry: Entry<T> = { result: start(controller.signal), controller, waiting: 0, settled: false };
    entry.result.then(
      () => {
        entry.settled = true;
      },
      () => {
        entry.settled = true;
        this.forget(key, entry);
      },
    );
    return entry;
  }

  private wait(key: string, entry: Entry<T>, signal: AbortSignal | undefined): Promise<T> {
    entry.waiting++;
    if (!signal || entry.settled) return entry.result;
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        reject(cancelled());
        entry.waiting--;
        // A moment later: one view can hand the same commit over to another.
        queueMicrotask(() => {
          if (entry.waiting > 0 || entry.settled) return;
          this.forget(key, entry);
          entry.controller.abort();
        });
      };
      signal.addEventListener('abort', leave, { once: true });
      entry.result.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
    });
  }

  private forget(key: string, entry: Entry<T>): void {
    if (this.entries.get(key) === entry) this.entries.delete(key);
  }
}

const cancelled = () => new RpcError('Cancelled', 'cancelled');
