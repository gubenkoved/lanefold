import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, graphRows, openedDiffs } from './support';

/**
 * A copy of the demo whose src/forecast.ts was renamed twice, with an edit after each rename:
 * src/forecast.ts → src/weather.ts → src/api/weather.ts.
 */
function renamedTwice(): string {
  const repo = copyDemo({ stash: true });
  const edit = (path: string, line: string, subject: string) => {
    writeFileSync(join(repo, path), `${readFileSync(join(repo, path), 'utf8')}${line}\n`);
    git(repo, 'commit', '-q', '-am', subject);
  };
  git(repo, 'mv', 'src/forecast.ts', 'src/weather.ts');
  git(repo, 'commit', '-q', '-m', 'Rename the forecast client to weather');
  edit('src/weather.ts', '// Units are metric.', 'Say which units the weather uses');
  mkdirSync(join(repo, 'src/api'));
  git(repo, 'mv', 'src/weather.ts', 'src/api/weather.ts');
  git(repo, 'commit', '-q', '-m', 'Move the weather client to the API folder');
  edit('src/api/weather.ts', '// Rounded to whole degrees.', 'Round the temperatures');
  return repo;
}

/** Opens the history of src/api/weather.ts from the newest commit’s details. */
async function openHistory(page: Page): Promise<void> {
  await graphRow(page, 'Round the temperatures').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await details.getByRole('button', { name: /weather\.ts/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'History of this file' }).click();
  await expect(page.getByRole('tab', { name: /weather\.ts/ })).toHaveAttribute('aria-selected', 'true');
}

test('a file’s history goes on under the names the file had before', async ({ page, request }) => {
  const repo = renamedTwice();
  await page.goto(harnessUrl({ repo }));
  await openHistory(page);

  // The label says so, with the names in its tooltip.
  const label = page.getByTitle(/^Commits that touch src\/api\/weather\.ts/);
  await expect(label).toContainText('src/api/weather.ts');
  await expect(label).toContainText('and 2 earlier names');
  await expect(label).toHaveAttribute(
    'title',
    'Commits that touch src/api/weather.ts, also under the names it had before: src/weather.ts, src/forecast.ts (git log -- src/api/weather.ts src/weather.ts src/forecast.ts)',
  );

  // Commits from before both renames are there, in one connected history; others are not.
  const subjects = [
    'Round the temperatures',
    'Move the weather client to the API folder',
    'Say which units the weather uses',
    'Rename the forecast client to weather',
    'Update dependencies',
  ];
  for (const [index, subject] of subjects.entries())
    await expect(graphRow(page, subject)).toHaveAttribute('aria-rowindex', String(index + 2));
  await expect(graphRow(page, 'Add forecast API client')).toBeVisible();
  await expect(graphRow(page, 'Add login form component')).toBeHidden();

  // A commit shows the file under the name it had there, and its changes open across the rename.
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const rename = git(repo, 'log', '-1', '--format=%H', '--grep=Rename the forecast client');
  await graphRow(page, 'Rename the forecast client to weather').click();
  const renamed = details.getByRole('button', { name: /weather\.ts/ });
  await expect(renamed).toContainText('forecast.ts');
  await expect(renamed).toHaveAttribute('data-emphasized', 'true');
  await renamed.click();
  await expect
    .poll(async () => (await openedDiffs(page)).map((diff) => [diff.left, diff.right]))
    .toContainEqual([`${git(repo, 'rev-parse', `${rename}^`)}:src/forecast.ts`, `${rename}:src/weather.ts`]);

  const older = git(repo, 'log', '-1', '--format=%H', '--grep=Cache forecast responses');
  await graphRow(page, 'Cache forecast responses').click();
  const before = details.getByRole('button', { name: /forecast\.ts/ });
  await expect(before).toHaveAttribute('data-emphasized', 'true');
  await before.click();
  await expect
    .poll(async () => (await openedDiffs(page)).map((diff) => [diff.left, diff.right]))
    .toContainEqual([`${git(repo, 'rev-parse', `${older}^`)}:src/forecast.ts`, `${older}:src/forecast.ts`]);

  // Enter opens the file’s change under the name it had there.
  await page.getByRole('button', { name: 'Open all' }).waitFor();
  const cached = (await openedDiffs(page)).length;
  await graphRow(page, 'Cache forecast responses').click();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(cached + 1);
  expect((await openedDiffs(page))[cached]).toMatchObject({ right: `${older}:src/forecast.ts` });

  // A commit from before the renames that the editor asks for (a blamed line’s, say) is found here.
  const first = git(repo, 'log', '-1', '--format=%H', '--grep=Add forecast API client');
  const reveal = { command: 'revealCommit', args: JSON.stringify({ repoId: repo, sha: first }) };
  expect((await request.get(debugUrl(page, 'command', reveal))).status()).toBe(204);
  await expect(details.getByRole('heading', { name: 'Add forecast API client' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /weather\.ts/ })).toHaveAttribute('aria-selected', 'true');

  // A search of the history finds commits from before the renames.
  await page.getByRole('textbox', { name: /Search commits/ }).fill('message:"Cache forecast"');
  await page.getByRole('radio', { name: 'Filter' }).click();
  await expect(graphRows(page)).toHaveCount(1);
  await expect(graphRow(page, 'Cache forecast responses')).toBeVisible();
});

test('Follow renames is a view option, remembered with the tab', async ({ page }) => {
  const repo = renamedTwice();
  const url = harnessUrl({ repo });
  await page.goto(url);
  await openHistory(page);
  const label = page.getByTitle(/^Commits that touch src\/api\/weather\.ts/);
  await expect(label).toContainText('and 2 earlier names');
  const options = page.getByRole('button', { name: 'View options' });
  await expect(options).toHaveAttribute('aria-pressed', 'false');

  // Switched off, the history is the path’s own.
  await options.click();
  const follow = page.getByRole('menuitemcheckbox', { name: 'Follow renames' });
  await expect(follow).toHaveAttribute('aria-checked', 'true');
  await follow.click();
  await expect(label).not.toContainText('earlier name');
  await expect(graphRows(page)).toHaveCount(2);
  await expect(graphRow(page, 'Say which units the weather uses')).toBeHidden();
  await expect(options).toHaveAttribute('aria-pressed', 'true');

  // The tab remembers it.
  await page.reload();
  await expect(page.getByRole('tab', { name: /weather\.ts/ })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Round the temperatures')).toBeVisible();
  await expect(graphRows(page)).toHaveCount(2);
  await options.click();
  await expect(follow).toHaveAttribute('aria-checked', 'false');

  // Switched on again from the keyboard, the earlier commits come back.
  await follow.focus();
  await page.keyboard.press('Enter');
  await expect(label).toContainText('and 2 earlier names');
  await expect(graphRow(page, 'Add forecast API client')).toBeVisible();
});

test('a folder’s history has no renames to follow, and a file never renamed says nothing of names', async ({
  page,
  request,
}) => {
  const repo = renamedTwice();
  await page.goto(harnessUrl({ repo }));
  const details = page.getByRole('complementary', { name: 'Commit details' });

  // A file that was never renamed: the option is there, the label names the file alone.
  await graphRow(page, 'Update dependencies').click();
  await details.getByRole('button', { name: /package\.json/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'History of this file' }).click();
  const label = page.getByTitle(/^Commits that touch package\.json/);
  await expect(label).toHaveAttribute('title', 'Commits that touch package.json (git log -- package.json)');
  await expect(label).not.toContainText('earlier name');
  await page.getByRole('button', { name: 'View options' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Follow renames' })).toBeVisible();
  await page.keyboard.press('Escape');

  // A folder (as the editor asks for its history): every commit in it, and nothing to follow.
  const history = (args: Record<string, string>) =>
    request.get(debugUrl(page, 'command', { command: 'openFileHistory', args: JSON.stringify(args) }));
  expect((await history({ repoId: repo, path: 'src/api' })).status()).toBe(204);
  await expect(page.getByRole('tab', { name: 'api' })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRows(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'View options' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'First parent only' })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Follow renames' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The file as an older commit has it (a blamed revision, say): followed from there back.
  const units = git(repo, 'log', '-1', '--format=%H', '--grep=Say which units');
  expect((await history({ repoId: repo, path: 'src/weather.ts', rev: units })).status()).toBe(204);
  await expect(page.getByRole('tab', { name: 'weather.ts' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTitle(/^Commits that touch src\/weather\.ts/)).toContainText('and 1 earlier name');
  await expect(graphRow(page, 'Say which units the weather uses')).toHaveAttribute('aria-rowindex', '2');
  await expect(graphRow(page, 'Add forecast API client')).toBeVisible();
});

test('the history of lines opens the file’s change under the name it had, too', async ({ page, request }) => {
  const repo = renamedTwice();
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Round the temperatures')).toBeVisible();
  const args = JSON.stringify({ repoId: repo, path: 'src/api/weather.ts', start: 1, end: 5 });
  await request.get(debugUrl(page, 'command', { command: 'openLineHistory', args }));
  await expect(page.getByRole('tab', { name: /weather\.ts:1–5/ })).toHaveAttribute('aria-selected', 'true');

  // Before both renames the file was src/forecast.ts, and the commit changed another file too.
  await graphRow(page, 'Cache forecast responses').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('button', { name: /forecast\.ts/ })).toHaveAttribute(
    'data-emphasized',
    'true',
  );
  await page.keyboard.press('Enter');
  const older = git(repo, 'log', '-1', '--format=%H', '--grep=Cache forecast responses');
  await expect
    .poll(async () => (await openedDiffs(page)).map((diff) => diff.right))
    .toEqual([`${older}:src/forecast.ts`]);
});
