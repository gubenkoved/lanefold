import { expect, test, type Page } from '@playwright/test';
import type { RpcMessage } from '../../src/shared/rpc';
import { harnessUrl } from './paths';
import { graphRow, openedDiffs, pauseRpc } from './support';

/*
 * A commit that changed thousands of files takes git a while to count: its files show before
 * their counts, and git stops when another commit is chosen meanwhile. (Here the answer is held
 * back instead.)
 */

const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });

test('files show while git still counts their lines', async ({ page }) => {
  const pending = await pauseRpc(page, 'commit.details');
  await page.goto(harnessUrl());
  await graphRow(page, 'Update dependencies').click();
  const pane = details(page);
  const file = pane.getByRole('listitem').filter({ hasText: 'package.json' });
  const counting = pane.getByTitle('Counting lines…');
  await pending(async () => {
    await expect(file).toBeVisible();
    await expect(counting).toBeVisible();
    await expect(file.getByTitle(/additions/)).toHaveCount(0);
    await expect(pane.getByText('Loading changes…')).toBeHidden();
    // They can be opened already.
    await file.locator('[data-main]').click();
    await expect.poll(async () => (await openedDiffs(page)).length).toBe(1);
    await expect(pane.getByRole('button', { name: 'Open all' })).toBeEnabled();
  });
  await expect(file.getByTitle(/additions/)).toBeVisible();
  await expect(counting).toBeHidden();
});

test('choosing another commit stops reading the one before', async ({ page }) => {
  const sent: RpcMessage[] = [];
  page.on('websocket', (socket) =>
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(String(payload)) as RpcMessage)),
  );
  const reads = () =>
    sent.flatMap((message) =>
      message.kind === 'req' && message.method === 'commit.details'
        ? [
            {
              sha: (message.params as { sha: string }).sha,
              stopped: sent.some((other) => other.kind === 'cancel' && other.id === message.id),
            },
          ]
        : [],
    );
  const pending = await pauseRpc(page, 'commit.details');
  await page.goto(harnessUrl());
  const pane = details(page);
  await graphRow(page, 'Update dependencies').click();
  await pending(async () => {
    await expect(pane.getByTitle('Counting lines…')).toBeVisible();
    await graphRow(page, 'Improve README').click();
    await expect(pane.getByRole('listitem').filter({ hasText: 'README.md' })).toBeVisible();
    await expect(pane.getByTitle(/additions/)).toBeVisible();
    const [first] = reads();
    expect(first!.stopped).toBe(true);
    expect(reads().filter((read) => read.sha !== first!.sha && read.stopped)).toEqual([]);
  });
  // Chosen again, it is read again.
  await graphRow(page, 'Update dependencies').click();
  const file = pane.getByRole('listitem').filter({ hasText: 'package.json' });
  await expect(file.getByTitle(/additions/)).toBeVisible();
});
