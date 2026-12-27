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

for (const [tab, method, text] of [
  ['Log', 'log.open', 'Loading history'],
  ['Statistics', 'stats.get', 'Reading the history'],
  ['Reflog', 'reflog.list', 'Reading the reflog'],
  ['Stashes', 'stash.list', 'Reading the stash list'],
  ['Branches', 'repo.refs', 'Reading the branches'],
] as const) {
  test(`${tab} centers the loading message in the available space`, async ({ page }) => {
    // Counting lines can trigger more than one read before the first result arrives.
    const held: (() => void)[] = [];
    let waiting = true;
    await page.routeWebSocket(/\/rpc/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        if (waiting && JSON.parse(String(message)).method === method) held.push(() => server.send(message));
        else server.send(message);
      });
    });
    await page.goto(harnessUrl());
    if (tab !== 'Log') {
      await page.getByRole('button', { name: 'New view' }).click();
      await page.getByRole('menuitem', { name: tab === 'Reflog' ? /^Reflog/ : tab, exact: true }).click();
    }
    const view = page.getByRole('tabpanel');
    const status = view.getByRole('status').filter({ hasText: text });
    await expect(status).toBeVisible();
    if (tab === 'Statistics') await expect(view.locator('.codicon-loading')).toHaveCount(1);
    for (const width of [1150, 360]) {
      await page.setViewportSize({ width, height: 560 });
      const area = (await status.locator('..').boundingBox())!;
      const icon = (await status.locator('.codicon-loading').boundingBox())!;
      const label = (await status.getByText(text).boundingBox())!;
      expect(Math.abs(label.y + label.height / 2 - area.y - area.height / 2)).toBeLessThan(2);
      expect(Math.abs((icon.x + label.x + label.width) / 2 - area.x - area.width / 2)).toBeLessThan(3);
    }
    waiting = false;
    for (const resume of held) resume();
    if (tab === 'Statistics')
      await expect(view.getByRole('group', { name: 'Commits per week' })).toBeVisible();
    await expect(status).toBeHidden();
  });
}
