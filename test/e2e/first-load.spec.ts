import { expect, test } from '@playwright/test';
import type { HostEvents, InitState } from '../../src/shared/protocol';
import { harnessUrl } from './paths';
import { graphRow } from './support';

test('says it is looking for repositories until the search is over, then what came of it', async ({
  page,
}) => {
  // The harness opens its repositories before a view connects. VS Code does not: the view loads
  // while git and the workspace's repositories are still being looked for.
  let found: InitState | undefined;
  let say: (<K extends keyof HostEvents>(event: K, payload: HostEvents[K]) => void) | undefined;
  await page.routeWebSocket(/\/rpc/, (socket) => {
    const server = socket.connectToServer();
    let init: number | undefined;
    say = (event, payload) => socket.send(JSON.stringify({ kind: 'evt', event, payload }));
    socket.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: number; method?: string };
      if (request.method === 'app.init') init = request.id;
      server.send(message);
    });
    server.onMessage((message) => {
      const response = JSON.parse(String(message)) as { kind: string; id: number; result: InitState };
      if (response.kind !== 'res' || response.id !== init) return socket.send(message);
      found = response.result;
      const result = { ...found, repos: [], activeRepoId: undefined, tabs: undefined, searching: true };
      socket.send(JSON.stringify({ ...response, result }));
    });
  });
  await page.goto(harnessUrl());

  const looking = page.getByText('Looking for repositories…');
  const none = page.getByRole('heading', { name: 'No repository' });
  const initialize = page.getByRole('button', { name: 'Initialize…' });
  await expect(looking).toBeVisible();
  await expect(none).toBeHidden();
  await expect(initialize).toBeHidden();

  say!('repos.searching', { searching: false });
  await expect(none).toBeVisible();
  await expect(initialize).toBeVisible();
  await expect(looking).toBeHidden();

  // One turns up later (opened by hand, say).
  say!('repos.changed', { repos: found!.repos, activeRepoId: found!.activeRepoId });
  await expect(graphRow(page, 'Update dependencies')).toBeVisible();
  await expect(none).toBeHidden();
});
