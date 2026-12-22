import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, graphRows } from './support';

async function command(page: Page, command: string, args: Record<string, string>) {
  const url = debugUrl(page, 'command', { command, args: JSON.stringify(args) });
  expect((await page.request.get(url)).status()).toBe(204);
}

test('Show in graph from blame selects the commit in All and returns to the same file selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 946, height: 350 });
  const repoId = copyDemo();
  const sha = git(repoId, 'rev-parse', 'HEAD');
  await page.goto(harnessUrl({ repo: repoId }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await command(page, 'openFileHistory', { repoId, path: 'README.md' });
  const file = page.getByRole('tab', { name: /README.md/ });
  await expect(file).toHaveAttribute('aria-selected', 'true');
  await graphRow(page, 'Improve README').getByText('Improve README', { exact: true }).click();
  await command(page, 'revealCommit', { repoId, sha });
  await expect(page.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Add dark mode toggle' })).toBeVisible();
  const back = page.getByRole('button', { name: 'Back to README.md history' });
  await expect(back).toBeVisible();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 240 });
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(graphRow(page, 'Add dark mode toggle')).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(file).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Improve README')).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveCount(0);
  await expect(back).toHaveCount(0);
});

test('blame leaves a filtered All tab intact and the return action is dismissible', async ({ page }) => {
  const repoId = copyDemo();
  await page.goto(harnessUrl({ repo: repoId }));
  await page.getByRole('radio', { name: 'Filter' }).click();
  const search = page.getByRole('textbox', { name: /Search commits/ });
  await search.fill('message:"Improve README"');
  await expect(graphRows(page)).toHaveCount(1);
  await command(page, 'revealCommit', { repoId, sha: git(repoId, 'rev-parse', 'HEAD') });
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Back to All' })).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss navigation' }).click();
  await expect(page.getByRole('button', { name: 'Back to All' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'All', exact: true }).click();
  await expect(search).toHaveValue('message:"Improve README"');
  await expect(graphRows(page)).toHaveCount(1);
});

test('a blamed commit outside All still offers its own history', async ({ page }) => {
  const repoId = copyDemo();
  const sha = git(repoId, 'commit-tree', 'HEAD^{tree}', '-m', 'An unreferenced commit');
  await page.goto(harnessUrl({ repo: repoId }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await command(page, 'revealCommit', { repoId, sha });
  const notice = page.getByRole('region', { name: 'Commit navigation' });
  await expect(notice).toContainText(sha.slice(0, 8));
  await notice.getByRole('button', { name: 'Show its history' }).click();
  await expect(graphRow(page, 'An unreferenced commit')).toBeVisible();
});

test('blame skips an All tab with its own live filter and keeps Back tied to the source file', async ({
  page,
}) => {
  const repoId = copyDemo();
  await page.goto(harnessUrl({ repo: repoId }));
  await page.getByRole('radio', { name: 'Filter' }).click();
  const search = page.getByRole('textbox', { name: /Search commits/ });
  await search.fill('message:"Add dark mode toggle"');
  await expect(graphRows(page)).toHaveCount(1);
  await command(page, 'openFileHistory', { repoId, path: 'README.md' });
  await expect(graphRow(page, 'Improve README')).toBeVisible();
  await command(page, 'revealCommit', { repoId, sha: git(repoId, 'rev-parse', 'HEAD') });
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveAttribute('aria-selected', 'true');
  await expect(search).toHaveValue('');
  await expect(graphRow(page, 'Improve README')).toBeVisible();
  await page.getByRole('button', { name: 'Back to README.md history' }).click();
  await expect(page.getByRole('tab', { name: /README.md/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'All', exact: true }).click();
  await expect(search).toHaveValue('message:"Add dark mode toggle"');
  await expect(graphRows(page)).toHaveCount(1);
});
