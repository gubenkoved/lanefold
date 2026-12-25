import { describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { WebviewTransport } from '../../src/extension/webviews/transport';
import { RpcEndpoint, type RpcMessage } from '../../src/shared/rpc';

/** A webview that hands over what its page posts, and keeps what it is sent. */
function setup() {
  const listeners = new Set<(message: unknown) => void>();
  const sent: RpcMessage[] = [];
  const webview = {
    postMessage: (message: RpcMessage) => {
      sent.push(message);
      return Promise.resolve(true);
    },
    onDidReceiveMessage: (listener: (message: unknown) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  } as unknown as vscode.Webview;
  const transport = new WebviewTransport(webview, {
    visible: true,
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  });
  return { transport, sent, post: (message: unknown) => listeners.forEach((listener) => listener(message)) };
}

describe('the transport over a VS Code webview', () => {
  it('lets every kind of message through, and nothing else', () => {
    const { transport, post } = setup();
    const received: RpcMessage[] = [];
    transport.onMessage((message) => received.push(message));
    const messages: RpcMessage[] = [
      { kind: 'req', id: 1, method: 'ping', params: undefined },
      { kind: 'res', id: 1, ok: true, result: 'pong' },
      { kind: 'cancel', id: 1 },
      { kind: 'evt', event: 'tick', payload: {} },
    ];
    for (const message of messages) post(message);
    for (const other of [undefined, null, 'req', 7, {}, { kind: 'other' }, { kind: 'toString' }, { kind: 1 }])
      post(other);
    expect(received).toEqual(messages);
  });

  it('stops the work behind a call its page gave up', async () => {
    const { transport, sent, post } = setup();
    const endpoint = new RpcEndpoint<{ slow(): string }, Record<never, never>>(transport);
    let stopped = false;
    endpoint.handle(
      'slow',
      (_, { signal }) =>
        new Promise<string>((resolve) => {
          signal.addEventListener('abort', () => {
            stopped = true;
            resolve('too late');
          });
        }),
    );
    post({ kind: 'req', id: 5, method: 'slow', params: undefined });
    await Promise.resolve();
    expect(stopped).toBe(false);
    post({ kind: 'cancel', id: 5 });
    await vi.waitFor(() => expect(stopped).toBe(true));
    // Nobody waits for an answer.
    expect(sent).toEqual([]);
  });
});
