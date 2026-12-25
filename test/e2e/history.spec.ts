import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { DEMO_REPO, harnessUrl } from './paths';
import { copyDemo, debugUrl, git, gitRaw, graphRow, graphRows, openedDiffs } from './support';

test('a file’s history opens from its row in the commit details', async ({ page }) => {
  await page.goto(harnessUrl());
  await graphRow(page, 'Update dependencies').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await details.getByRole('button', { name: /forecast\.ts/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'History of this file' }).click();

  await expect(page.getByRole('tab', { name: /forecast\.ts/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('src/forecast.ts', { exact: true })).toBeVisible();
  await expect(graphRow(page, 'Fix timezone offset in daily view')).toBeVisible();
  // Commits that do not touch the file are not in this view.
  await expect(graphRow(page, 'Add login form component')).toBeHidden();
  await expect(graphRow(page, 'Uncommitted changes')).toBeHidden();

  // Lifting the limit shows the whole history.
  await page.getByRole('button', { name: 'Show the whole history' }).click();
  await expect(graphRow(page, 'Add login form component')).toBeVisible();
});

test('line history shows the commits that changed the selected lines', async ({ page, request }) => {
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const args = { repoId: DEMO_REPO, path: 'src/forecast.ts', start: 1, end: 5 };
  const response = await request.get(
    debugUrl(page, 'command', { command: 'openLineHistory', args: JSON.stringify(args) }),
  );
  expect(response.status()).toBe(204);

  await expect(page.getByRole('tab', { name: 'forecast.ts:1–5' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('src/forecast.ts:1–5')).toBeVisible();
  await expect(graphRows(page)).toHaveCount(3);
  // Newest first (rows are a recycled pool: their order is in aria-rowindex, not in the DOM).
  const order = ['Update dependencies', 'Cache forecast responses', 'Add forecast API client'];
  for (const [index, subject] of order.entries())
    await expect(graphRow(page, subject)).toHaveAttribute('aria-rowindex', String(index + 2));
});

test('in a file’s history, Enter opens the file’s own change, and the menu all of the commit’s', async ({
  page,
}) => {
  await page.goto(harnessUrl());
  await graphRow(page, 'Update dependencies').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await details.getByRole('button', { name: /forecast\.ts/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'History of this file' }).click();
  await expect(page.getByRole('tab', { name: /forecast\.ts/ })).toHaveAttribute('aria-selected', 'true');
  // The commit it was opened from is selected, and the graph has the keyboard.
  await expect(graphRow(page, 'Update dependencies')).toHaveAttribute('aria-selected', 'true');

  // The commit changed package.json too.
  const update = git(DEMO_REPO, 'log', '-1', '--format=%H', '--grep=Update dependencies');
  const own = {
    left: `${git(DEMO_REPO, 'rev-parse', `${update}^`)}:src/forecast.ts`,
    right: `${update}:src/forecast.ts`,
  };
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(1);
  expect((await openedDiffs(page))[0]).toMatchObject(own);
  await graphRow(page, 'Update dependencies').dblclick();
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(2);
  expect((await openedDiffs(page))[1]).toMatchObject(own);

  // The menu has both, and says which one Enter is.
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Open changes to forecast.ts' })).toContainText('Enter');
  await page.getByRole('menuitem', { name: 'Open all changes' }).click();
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(3);
  expect([...((await openedDiffs(page))[2]!.files ?? [])].sort()).toEqual([
    'package.json',
    'src/forecast.ts',
  ]);

  // With the whole history back, Enter opens whole commits again.
  await page.getByRole('button', { name: 'Show the whole history' }).click();
  await expect(graphRow(page, 'Add login form component')).toBeVisible();
  await graphRow(page, 'Update dependencies').dblclick();
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(4);
  expect((await openedDiffs(page))[3]!.files).toHaveLength(2);
});

test('a file’s history opened from a commit of another branch starts at that branch', async ({ page }) => {
  await page.goto(harnessUrl());
  const details = page.getByRole('complementary', { name: 'Commit details' });
  // A single match is selected.
  await page.getByRole('textbox', { name: /Search commits/ }).fill('Prototype radar');
  await expect(graphRow(page, 'Prototype radar map layer')).toHaveAttribute('aria-selected', 'true');
  await details.getByRole('button', { name: /map\.ts/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'History of this file' }).click();
  await expect(page.getByRole('tab', { name: /map\.ts/ })).toHaveAttribute('aria-selected', 'true');

  await expect(page.getByRole('tabpanel').getByTitle(/^Branches this view shows/)).toHaveText(
    /experiment\/maps/,
  );
  // What came after it on that branch is there too.
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();
  await expect(graphRow(page, 'Prototype radar map layer')).toHaveAttribute('aria-selected', 'true');
  await expect(details.getByRole('heading', { name: 'Prototype radar map layer' })).toBeVisible();
});

test('a folder’s history opens what a commit changed in the folder', async ({ page, request }) => {
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const args = JSON.stringify({ repoId: DEMO_REPO, path: 'src' });
  await request.get(debugUrl(page, 'command', { command: 'openFileHistory', args }));
  await expect(page.getByRole('tab', { name: 'src' })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Improve README')).toBeHidden();
  const update = git(DEMO_REPO, 'log', '-1', '--format=%H', '--grep=Update dependencies');
  await graphRow(page, 'Update dependencies').dblclick();
  await expect
    .poll(async () => (await openedDiffs(page)).map((diff) => diff.right))
    .toEqual([`${update}:src/forecast.ts`]);

  // Several of its files open together, without those elsewhere.
  await graphRow(page, 'Add forecast API client').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open changes in src' }).click();
  await expect
    .poll(async () => (await openedDiffs(page))[1]?.files)
    .toEqual(['src/api.ts', 'src/forecast.ts']);
});

test('restores an older version of a file from the commit details, and Undo puts it back', async ({
  page,
}) => {
  const repo = copyDemo();
  const current = readFileSync(join(repo, 'src/forecast.ts'), 'utf8');
  const polish = git(repo, 'log', '-1', '--format=%H', '--grep=Polish dashboard layout');
  const older = gitRaw(repo, 'show', `${polish}:src/forecast.ts`);
  expect(older).not.toBe(current);

  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Polish dashboard layout').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await details.getByRole('button', { name: /forecast\.ts/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Restore this version' }).click();
  // Not destructive here (the file has no uncommitted edits): it runs at once, with Undo.
  await expect.poll(() => readFileSync(join(repo, 'src/forecast.ts'), 'utf8')).toBe(older);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => readFileSync(join(repo, 'src/forecast.ts'), 'utf8')).toBe(current);
});
