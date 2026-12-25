import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { fixtureDir, harnessUrl } from './paths';
import { git, graphRow } from './support';

const TRACKED = ['app/a.txt', 'app/b.txt', 'lib/c.txt', 'lib/d.txt'];
const NEW = ['new/e.txt', 'new/f.txt'];

/** A repository where each of the tracked files has a changed line, and two files are new. */
function changedRepo(tracked: readonly string[] = TRACKED): string {
  const repo = fixtureDir('staging-focus');
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch=main');
  for (const path of tracked) write(path, 'before\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Add the files');
  for (const path of tracked) write(path, 'after\n');
  for (const path of NEW) write(path, 'new\n');
  return repo;
}

async function openChanges(page: Page, repo: string) {
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const button = (name: string) => details.getByRole('button', { name, exact: true });
  await expect(button('Stage new/f.txt')).toBeAttached();
  return { details, button, row: (path: string) => details.locator(`button[data-main][title="${path}"]`) };
}

const staged = (repo: string) => git(repo, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);

test('staging from the keyboard goes on with the next file, then the one before, then the heading', async ({
  page,
}) => {
  const repo = changedRepo();
  const { details, button, row } = await openChanges(page, repo);
  await row('app/a.txt').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(button('Stage app/b.txt')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Stage lib/c.txt')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('Stage lib/d.txt')).toBeFocused();
  // The last one: back to the one before it.
  await page.keyboard.press('Enter');
  await expect(button('Stage app/a.txt')).toBeFocused();
  // The arrows work from here on: the row's own keys.
  await page.keyboard.press('Shift+Tab');
  await expect(row('app/a.txt')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const heading = (title: string) => details.locator('header').getByText(title, { exact: true });
  await expect(heading('Staged')).toBeFocused();
  expect(staged(repo)).toEqual(TRACKED);

  await page.keyboard.press('Tab');
  await expect(
    details.locator('[data-group="staged"]').getByRole('button', { name: 'Open all' }),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button('Unstage all')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading('Changes')).toBeFocused();
  expect(staged(repo)).toEqual([]);
  await button('Stage all').last().focus();
  await page.keyboard.press('Enter');
  await expect(heading('Staged')).toBeFocused();
  expect(staged(repo)).toEqual(NEW);
});

test('staging from a file’s menu, or its only hunk, goes on with the next row', async ({ page }) => {
  const repo = changedRepo();
  const { details, button, row } = await openChanges(page, repo);
  await row('app/a.txt').focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Stage', exact: true })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(row('app/b.txt')).toBeFocused();

  await page.keyboard.press('ArrowRight');
  await details.getByRole('listbox').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(button('Stage hunk')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row('lib/c.txt')).toBeFocused();
  expect(staged(repo)).toEqual(['app/a.txt', 'app/b.txt']);
});

test('in the tree, staging a folder’s last file goes on in the next folder', async ({ page }) => {
  const repo = changedRepo();
  await page.addInitScript(() => localStorage.setItem('lanefold.fileTree', '1'));
  const { button } = await openChanges(page, repo);
  await button('Stage app/b.txt').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(button('Stage lib/c.txt')).toBeFocused();
});

test('in a long list, staging keeps its place too', async ({ page }) => {
  const many = Array.from({ length: 300 }, (_, i) => `many/file-${String(i).padStart(3, '0')}.txt`);
  const repo = changedRepo(many);
  const { button, row } = await openChanges(page, repo);
  await row(many[0]!).focus();
  await page.keyboard.press('End');
  await expect(row(many[299]!)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(button(`Stage ${many[299]}`)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(`Stage ${many[297]}`)).toBeFocused();
  await expect(button(`Stage ${many[297]}`)).toBeInViewport();
});

test('staging with the mouse leaves the next file as it is', async ({ page }) => {
  const repo = changedRepo();
  const { button, row } = await openChanges(page, repo);
  await row('app/b.txt').hover();
  await button('Stage app/b.txt').click();
  await expect(row('app/b.txt')).toHaveCount(1);
  await expect(button('Unstage app/b.txt')).toBeAttached();
  await expect(button('Stage app/b.txt')).toHaveCount(0);
  await expect(page.locator('body')).toBeFocused();
});
