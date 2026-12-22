import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow } from './support';

/*
 * Keeping the working tree tidy: ignoring untracked files, taking files out of git's hands, and
 * deleting what git does not track.
 */

/** Writes files into a repository's working tree (git does not track them yet). */
function write(repo: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
}

/** Opens the repository with the uncommitted changes selected. */
async function openChanges(page: Page, repo: string): Promise<Locator> {
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('heading', { name: 'Uncommitted changes' })).toBeVisible();
  return details;
}

/** A file's row in the details pane: a right click on it opens the file's menu. */
function fileRow(details: Locator, name: string): Locator {
  return details.getByRole('listitem').filter({ hasText: name }).first().locator('[data-main]');
}

test('ignores an untracked file for everyone, and an extension only in this clone', async ({ page }) => {
  const repo = copyDemo();
  write(repo, { 'logs/debug.log': 'debug\n', 'logs/trace.log': 'trace\n', 'scratch.txt': 'scratch\n' });
  const details = await openChanges(page, repo);

  await fileRow(details, 'debug.log').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Ignore' }).click();
  const file = page.getByRole('menuitem', { name: 'This file, for everyone' });
  await expect(page.getByRole('menuitem', { name: 'The folder logs/, for everyone' })).toBeVisible();
  // Pointed at, a choice says the rule it adds, and to which file.
  await file.hover();
  await expect(page.getByText('Adds “/logs/debug.log” to .gitignore, which is committed')).toBeVisible();
  await file.click();
  await expect(page.getByRole('status')).toContainText('Added “/logs/debug.log” to .gitignore');
  expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('/logs/debug.log\n');
  // The file is off the list; the ignore file is on it, to commit.
  await expect(details.getByRole('listitem').filter({ hasText: 'debug.log' })).toHaveCount(0);
  await expect(details.getByRole('listitem').filter({ hasText: '.gitignore' })).toHaveCount(1);

  // Only in this clone: nothing to commit, the rule goes to the git dir.
  await fileRow(details, 'trace.log').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Ignore' }).click();
  await page.getByRole('menuitem', { name: 'Every .log file, only in this clone' }).click();
  await expect(page.getByRole('status')).toContainText('Added “*.log” to .git/info/exclude');
  expect(readFileSync(join(repo, '.git/info/exclude'), 'utf8')).toMatch(/(^|\n)\*\.log\n$/);
  await expect(details.getByRole('listitem').filter({ hasText: 'trace.log' })).toHaveCount(0);
  expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('/logs/debug.log\n');

  // A file at the root has no folder to ignore; a second rule goes on a line of its own.
  await fileRow(details, 'scratch.txt').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Ignore' }).click();
  await expect(page.getByRole('menuitem', { name: 'This file, only in this clone' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^The folder/ })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'This file, for everyone' }).click();
  await expect(page.getByRole('status')).toContainText('Added “/scratch.txt” to .gitignore');
  expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('/logs/debug.log\n/scratch.txt\n');
  expect(git(repo, 'status', '--porcelain', '--untracked-files=all')).toBe(
    'A  NOTES.md\n M src/dashboard.css\n?? .gitignore',
  );
});

test('stops tracking a file after a review, ignoring it; Undo tracks it again', async ({ page }) => {
  const repo = copyDemo();
  const details = await openChanges(page, repo);
  await fileRow(details, 'dashboard.css').click({ button: 'right' });
  // No ignore rule hides a tracked file: it is offered what does.
  await expect(page.getByRole('menuitem', { name: 'Ignore' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Stop tracking…' }).click();

  const sheet = page.getByRole('dialog', { name: 'Stop tracking dashboard.css' });
  await expect(sheet).toContainText('rm --cached -q -- src/dashboard.css');
  await expect(sheet).toContainText('the file stays on disk');
  await expect(sheet).toContainText('It is staged as deleted');
  await expect(sheet.getByRole('checkbox', { name: 'Also ignore it, in .gitignore' })).toBeChecked();
  await expect(sheet).toContainText('“/src/dashboard.css” is added to .gitignore');
  await sheet.getByRole('button', { name: 'Stop tracking', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Stopped tracking dashboard.css');
  expect(git(repo, 'status', '--porcelain', '--untracked-files=all')).toBe(
    'A  NOTES.md\nD  src/dashboard.css\n?? .gitignore',
  );
  expect(existsSync(join(repo, 'src/dashboard.css'))).toBe(true);
  expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('/src/dashboard.css\n');

  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('status')).toContainText('Tracked again, as before.');
  expect(git(repo, 'status', '--porcelain', '--untracked-files=all')).toBe(
    'A  NOTES.md\n M src/dashboard.css',
  );
  expect(existsSync(join(repo, '.gitignore'))).toBe(false);
});

test('“Stop Tracking…” from VS Code reviews a folder; without a rule its files show up as untracked', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  // What the Explorer's “Lanefold: Stop Tracking…” sends for a folder.
  const args = JSON.stringify({
    repoId: repo,
    operation: { kind: 'stopTracking', paths: ['.github'], ignore: true },
    review: true,
  });
  await page.request.get(debugUrl(page, 'command', { command: 'runOperation', args }));
  const sheet = page.getByRole('dialog', { name: 'Stop tracking .github/' });
  await expect(sheet).toContainText('rm --cached -r -q -- .github');
  await expect(sheet).toContainText('everything in the folder');
  await expect(sheet).toContainText('“/.github/” is added to .gitignore');
  await sheet.getByRole('checkbox', { name: 'Also ignore it, in .gitignore' }).uncheck();
  await expect(sheet).toContainText('It shows up as untracked afterwards.');
  await expect(sheet).not.toContainText('is added to .gitignore');
  await sheet.getByRole('button', { name: 'Stop tracking', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'ls-files', '--', '.github')).toBe('');
  expect(existsSync(join(repo, '.gitignore'))).toBe(false);
  expect(git(repo, 'status', '--porcelain')).toMatch(/^D {2}\.github\/[^\n]+\n\?\? \.github\/$/);
});

test('cleans the working tree after listing what goes; Undo brings the files back', async ({ page }) => {
  const repo = copyDemo();
  write(repo, {
    '.gitignore': '*.cache\n',
    'scratch.txt': 'scratch\n',
    'build/out.js': 'out\n',
    'build/deep/map.js': 'map\n',
    'big.cache': 'cached\n',
  });
  git(repo, 'add', '.gitignore');
  const details = await openChanges(page, repo);
  await details.getByRole('button', { name: 'Clean…' }).click();

  const sheet = page.getByRole('dialog', { name: 'Clean the working tree' });
  const listed = sheet.getByRole('list', { name: 'What is deleted' }).getByRole('listitem');
  await expect(listed).toHaveText(['build/2 files', 'scratch.txt']);
  await expect(sheet).toContainText('clean -f -d');
  await expect(sheet).toContainText('Deletes files');
  await expect(sheet).toContainText('Lanefold saves a snapshot first, so Undo brings them back');

  // With ignored files, it says what Undo cannot do, before anything runs.
  const what = sheet.getByRole('radiogroup', { name: 'Delete' });
  await what.getByRole('radio', { name: 'Ignored files too' }).click();
  await expect(listed).toHaveText(['big.cache', 'build/2 files', 'scratch.txt']);
  await expect(sheet).toContainText('clean -f -d -x');
  await expect(sheet).toContainText('Deletes ignored files for good');
  await expect(sheet).toContainText('Undo cannot bring those back');
  await what.getByRole('radio', { name: 'Only ignored files' }).click();
  await expect(listed).toHaveText(['big.cache']);
  await expect(sheet).toContainText('Undo cannot bring them back');

  await what.getByRole('radio', { name: 'Untracked files' }).click();
  await expect(listed).toHaveText(['build/2 files', 'scratch.txt']);
  await expect(sheet).not.toContainText('Undo cannot bring');
  await sheet.getByRole('button', { name: 'Delete files' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Cleaned the working tree');
  await expect(page.getByRole('status')).toContainText('Deleted 1 file and 1 folder.');
  expect(existsSync(join(repo, 'scratch.txt')) || existsSync(join(repo, 'build'))).toBe(false);
  // Ignored files, and changes to tracked ones, are no part of it.
  expect(readFileSync(join(repo, 'big.cache'), 'utf8')).toBe('cached\n');
  expect(git(repo, 'status', '--porcelain')).toBe('A  .gitignore\nA  NOTES.md\n M src/dashboard.css');

  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('status')).toContainText('The deleted files are back.');
  expect(readFileSync(join(repo, 'scratch.txt'), 'utf8')).toBe('scratch\n');
  expect(readFileSync(join(repo, 'build/deep/map.js'), 'utf8')).toBe('map\n');
});

test('“Clean Working Tree…” with nothing untracked says so, and can still delete ignored files', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  write(repo, { '.git/info/exclude': 'node_modules/\n', 'node_modules/lib/index.js': 'lib\n' });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  // What “Lanefold: Clean Working Tree…” sends.
  const args = JSON.stringify({ repoId: repo, operation: { kind: 'clean' }, review: true });
  await page.request.get(debugUrl(page, 'command', { command: 'runOperation', args }));
  const sheet = page.getByRole('dialog', { name: 'Clean the working tree' });
  await expect(sheet).toContainText('There are no untracked files to delete.');
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await sheet.getByRole('radio', { name: 'Only ignored files' }).click();
  await expect(sheet.getByRole('list', { name: 'What is deleted' }).getByRole('listitem')).toHaveText([
    'node_modules/1 file',
  ]);
  await sheet.getByRole('button', { name: 'Delete files' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Deleted 1 folder.');
  expect(existsSync(join(repo, 'node_modules'))).toBe(false);
  // Nothing was saved, so there is nothing to undo.
  await expect(page.getByRole('status').getByRole('button', { name: 'Undo' })).toHaveCount(0);
});

test('Clean opens the changed folder and requires new approval after every addition', async ({ page }) => {
  const repo = copyDemo();
  write(repo, {
    '.gitignore': 'local/\n',
    'local/build.log': 'log',
    'local/state.json': '{}',
    'other.txt': 'other',
  });
  git(repo, 'add', '.gitignore');
  const details = await openChanges(page, repo);
  await details.getByRole('button', { name: 'Clean…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Clean the working tree' });
  const remove = sheet.getByRole('button', { name: 'Delete files' });
  await sheet.getByRole('radio', { name: 'Only ignored files' }).click();
  // No early confirmation while a new scope is being calculated.
  await page.keyboard.press('Control+Enter');
  const folder = sheet.getByRole('button', { name: /local\/.*2 files/ });
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  await folder.press('Enter');
  await expect(sheet.getByText('state.json')).toBeVisible();
  await folder.click();
  await expect(sheet.getByText('state.json')).toBeHidden();
  write(repo, { 'local/private.env': 'new' });
  await remove.click();
  await expect(sheet.getByRole('alert')).toContainText('Nothing was deleted');
  await expect(sheet.getByRole('alert')).toHaveAttribute('data-variant', 'band');
  await expect(sheet.getByRole('button', { name: /local\/.*3 files/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(sheet.getByRole('listitem').filter({ hasText: 'New since review' }).last()).toContainText(
    'private.env',
  );
  const consent = sheet.getByRole('checkbox', { name: /I reviewed the updated list/ });
  await expect(consent).not.toBeChecked();
  await expect(remove).toBeDisabled();
  await page.keyboard.press('Control+Enter');
  await consent.check();
  await expect(remove).toBeEnabled();
  write(repo, { 'local/deep/another.txt': 'later' });
  await remove.click();
  await expect(sheet.getByText('deep/another.txt')).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(remove).toBeDisabled();
  expect(readFileSync(join(repo, 'local/private.env'), 'utf8')).toBe('new');
  expect(readFileSync(join(repo, 'local/deep/another.txt'), 'utf8')).toBe('later');
  await consent.check();
  await remove.click();
  await expect(sheet).toBeHidden();
  expect(existsSync(join(repo, 'local'))).toBe(false);
  expect(readFileSync(join(repo, 'other.txt'), 'utf8')).toBe('other');
});

test('Clean shows additions beyond the first page without expanding every folder', async ({ page }) => {
  const repo = copyDemo();
  for (let n = 0; n < 55; n++) write(repo, { ['out/' + n + '.txt']: 'data' });
  write(repo, { 'other/old.txt': 'kept' });
  const details = await openChanges(page, repo);
  await details.getByRole('button', { name: 'Clean…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Clean the working tree' });
  await expect(sheet.getByText('55 files', { exact: true })).toBeVisible();
  write(repo, { 'out/z.txt': 'latest' });
  await sheet.getByRole('button', { name: 'Delete files' }).click();
  await expect(sheet.getByText('z.txt')).toBeInViewport();
  await expect(sheet.getByRole('button', { name: /other\// })).toHaveAttribute('aria-expanded', 'false');
  await sheet.getByRole('button', { name: 'Show 6 more' }).click();
  await expect(sheet.getByText('9.txt', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect(readFileSync(join(repo, 'out/z.txt'), 'utf8')).toBe('latest');
});
