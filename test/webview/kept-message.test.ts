import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { HostConnection } from '../../src/webview/bridge/host';
import type * as KeptMessage from '../../src/webview/state/keptMessage';

type Handler = (payload: unknown) => void;

/**
 * The host's side: what it keeps, what it was told, and answers that can be held back. `state` is
 * the view's own, as VS Code gives it back to a view that opens again.
 */
function fakeHost(message = '', state?: unknown) {
  const handlers = new Map<string, Handler>();
  const told: string[] = [];
  const answers: (() => void)[] = [];
  const host = {
    message,
    state,
    told,
    held: false,
    release: () => answers.splice(0).forEach((answer) => answer()),
    send: (event: string, payload: unknown = {}) => handlers.get(event)?.(payload),
  };
  const rpc = {
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    emit: () => undefined,
    call: async (method: string, params: { message: string }) => {
      if (method === 'draft.get') return host.message;
      if (method !== 'draft.set') return new Promise(() => undefined);
      told.push(params.message);
      host.message = params.message;
      if (host.held) await new Promise<void>((resolve) => answers.push(resolve));
      return undefined;
    },
  };
  return Object.assign(host, {
    connection: {
      kind: 'vscode',
      rpc,
      getState: () => structuredClone(host.state),
      setState: (next: unknown) => (host.state = structuredClone(next)),
    } as unknown as HostConnection,
  });
}

describe('the commit message being written', () => {
  let kept: typeof KeptMessage;
  let shown: string[];

  /** Connects a view of `repo` to the host and waits for what the host kept. */
  async function follow(host: ReturnType<typeof fakeHost>) {
    vi.resetModules();
    kept = await import('../../src/webview/state/keptMessage');
    kept.followMessage(host.connection, 'repo', (message) => shown.push(message));
    await vi.advanceTimersByTimeAsync(0);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    shown = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is told to the host now and then, not at every key', async () => {
    const host = fakeHost();
    await follow(host);
    const text = 'Give the grid some room';
    for (let end = 1; end <= text.length; end++) {
      kept.keepMessage('repo', text.slice(0, end));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(host.told).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.told).toHaveLength(3);
    expect(host.message).toBe(text);
    // Nothing more to say.
    kept.keepMessage('repo', text);
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.told).toHaveLength(3);
  });

  it('is told at once when the view loses focus, and when it is committed', async () => {
    const host = fakeHost();
    await follow(host);
    kept.keepMessage('repo', 'One');
    window.dispatchEvent(new Event('blur'));
    expect(host.told).toEqual(['One']);
    kept.keepMessage('repo', 'One two');
    kept.keepMessage('repo', '');
    expect(host.told).toEqual(['One', '']);
    window.dispatchEvent(new Event('blur'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.told).toHaveLength(2);
  });

  it('keeps the words the host never heard, for when the view opens again', async () => {
    const host = fakeHost('Give the grid');
    await follow(host);
    kept.keepMessage('repo', 'Give the grid some room');
    expect(host.told).toEqual([]);

    // The window closed right then: the next one starts from what the view had.
    const next = fakeHost('Give the grid', host.state);
    shown = [];
    await follow(next);
    expect(shown).toEqual(['Give the grid some room']);
    expect(next.message).toBe('Give the grid some room');

    // Heard by now, it is the host's word that counts.
    shown = [];
    await follow(fakeHost('Written since in another view', next.state));
    expect(shown).toEqual(['Written since in another view']);
  });

  it('comes back as it was kept, and again when messages were dropped', async () => {
    const host = fakeHost('From before');
    await follow(host);
    expect(shown).toEqual(['From before']);
    // Read again once messages were dropped, it is shown only when it is another.
    host.send('app.resync');
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual(['From before']);
    host.message = 'Written in another view, and never heard of';
    host.send('app.resync');
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual(['From before', 'Written in another view, and never heard of']);
  });

  it('follows another view, but never sets back what is typed here', async () => {
    const host = fakeHost();
    await follow(host);
    host.send('draft.changed', { repoId: 'repo', message: 'Elsewhere' });
    host.send('draft.changed', { repoId: 'another', message: 'Not this one' });
    expect(shown).toEqual(['Elsewhere']);

    // Typed and not told yet, then told and not answered yet: what comes in is older.
    kept.keepMessage('repo', 'Elsewhere, and here');
    host.send('draft.changed', { repoId: 'repo', message: 'Elsewhere again' });
    host.held = true;
    await vi.advanceTimersByTimeAsync(1000);
    host.send('draft.changed', { repoId: 'repo', message: 'Elsewhere again' });
    expect(shown).toEqual(['Elsewhere']);
    host.release();
    await vi.advanceTimersByTimeAsync(0);
    host.send('draft.changed', { repoId: 'repo', message: 'Later than both' });
    expect(shown).toEqual(['Elsewhere', 'Later than both']);
    // What was shown is not told back.
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.told).toEqual(['Elsewhere, and here']);
  });
});
