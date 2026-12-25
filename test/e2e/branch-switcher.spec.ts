import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { fixtureDir, harnessUrl } from './paths';
import { branchButton, copyDemo, git, repoButton, switchRepository } from './support';

/*
 * The branch in the top bar opens the list of branches to switch to; the repository beside it
 * opens its menu.
 */

const list = (page: Page) => page.getByRole('dialog', { name: 'Switch branch' });
const input = (page: Page) => list(page).getByRole('combobox');
const options = (page: Page) => list(page).getByRole('option');
/** The names listed, without what else their rows say. */
const names = (page: Page) => options(page).locator('[class*="label"]').allTextContents();
const current = (repo: string) => git(repo, 'branch', '--show-current');

async function openList(page: Page): Promise<void> {
  await branchButton(page).click();
  await expect(input(page)).toBeFocused();
}

test('the branch lists the others, those used lately first, and Enter goes to one', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  for (const name of ['hotfix/timezone', 'feature/login', 'main']) git(repo, 'switch', '-q', name);
  await page.goto(harnessUrl({ repo }));
  await expect(repoButton(page)).toHaveText('aurora');
  await expect(branchButton(page)).toHaveText('main');

  // Both are reached with Tab, and Escape goes back to the one that was pressed.
  await repoButton(page).focus();
  await page.keyboard.press('Tab');
  await expect(branchButton(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeHidden();
  await expect(branchButton(page)).toBeFocused();

  await openList(page);
  const found = await names(page);
  expect(found.slice(0, 2)).toEqual(['feature/login', 'hotfix/timezone']);
  expect(found).toContain('main');
  // A remote branch is listed where there is no local one to go to.
  expect(found).toContain('origin/review/maps');
  expect(found).not.toContain('origin/main');
  await expect(options(page).filter({ hasText: /^main/ })).toContainText('(current branch)');
  await expect(options(page).filter({ hasText: /^main/ }).locator('[data-sync="up"]')).toContainText('1');

  await page.keyboard.press('Enter');
  await expect(branchButton(page)).toHaveText('feature/login');
  await expect(branchButton(page)).toBeFocused();
  expect(current(repo)).toBe('feature/login');
  await page.getByRole('button', { name: /^Undo: Check out/ }).click();
  await expect(branchButton(page)).toHaveText('main');
});

test('typing finds branches by words in any order, and offers a new one of that name', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await openList(page);
  await page.keyboard.type('log fea');
  await expect(options(page)).toHaveCount(1);
  await expect(options(page).locator('mark')).toHaveText(['fea', 'log']);

  // One that exists on a remote is not offered as a new one.
  await input(page).fill('origin/main');
  await expect(options(page)).toHaveText([/^origin\/main/]);
  await expect(list(page).getByRole('button', { name: 'New branch…', exact: true })).toBeVisible();

  await input(page).fill('try this');
  await expect(options(page)).toHaveCount(0);
  await expect(list(page).getByRole('button', { name: 'New branch try-this…' })).toBeVisible();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Create branch try-this' });
  await expect(sheet.getByRole('textbox', { name: 'Branch name' })).toHaveValue('try-this');
  await page.keyboard.press('Control+Enter');
  await expect(branchButton(page)).toHaveText('try-this');
  expect(current(repo)).toBe('try-this');

  // A remote branch is checked out as a local one.
  await openList(page);
  await page.keyboard.type('maps review');
  await page.keyboard.press('Enter');
  await expect(branchButton(page)).toHaveText('review/maps');
  expect(git(repo, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/review/maps');
});

test('edits in the way are reviewed first, as from everywhere else', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'other', 'main~3');
  const [changed] = git(repo, 'diff', '--name-only', 'other', 'main').split('\n');
  appendFileSync(join(repo, changed!), 'mine\n');
  await page.goto(harnessUrl({ repo }));
  await openList(page);
  await page.keyboard.type('other');
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Check out other' });
  await expect(sheet.getByRole('radiogroup', { name: /^Your changes/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect(current(repo)).toBe('main');
});

test('each repository has its branch in the menu, and its own branches in the list', async ({ page }) => {
  const aurora = copyDemo({ stash: true });
  const nimbus = join(dirname(aurora), 'nimbus');
  execFileSync('git', ['init', '-q', '-b', 'trunk', nimbus]);
  git(nimbus, 'commit', '-q', '--allow-empty', '-m', 'Start');
  git(nimbus, 'branch', 'feature/metrics');
  const url = new URL(harnessUrl({ repo: aurora }), 'http://harness');
  url.searchParams.append('repo', nimbus);
  await page.goto(url.pathname + url.search);
  await repoButton(page).click();
  await expect(page.getByRole('menuitemcheckbox', { name: /aurora/ })).toContainText('main');
  await expect(page.getByRole('menuitemcheckbox', { name: /nimbus/ })).toContainText('trunk');
  await page.keyboard.press('Escape');
  await expect(repoButton(page)).toBeFocused();

  await switchRepository(page, aurora, nimbus);
  await expect(branchButton(page)).toHaveText('trunk');
  await openList(page);
  expect((await names(page)).sort()).toEqual(['feature/metrics', 'trunk']);
});

test('on no branch, before the first commit, and with a branch open in another worktree', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'worktree', 'add', '-q', join(dirname(repo), 'login'), 'feature/login');
  git(repo, 'switch', '-q', '--detach', 'main~1');
  await page.goto(harnessUrl({ repo }));
  const sha = git(repo, 'rev-parse', '--short=7', 'HEAD');
  await expect(branchButton(page)).toHaveAccessibleName(`Detached at ${sha}: switch branch`);
  await expect(branchButton(page)).toHaveText(sha);
  await openList(page);
  await expect(
    options(page)
      .filter({ hasText: /^feature\/login/ })
      .getByTitle(/^Checked out in /),
  ).toBeVisible();
  // The branch one came from is the one used last.
  await expect(options(page).first()).toHaveText(/^main/);
  await page.keyboard.press('Enter');
  await expect(branchButton(page)).toHaveText('main');

  const empty = join(fixtureDir('branch-switcher'), 'empty');
  execFileSync('git', ['init', '-q', '-b', 'start', empty]);
  await page.goto(harnessUrl({ repo: empty }));
  await expect(branchButton(page)).toHaveAccessibleName('On start, with no commits yet: switch branch');
  await openList(page);
  await expect(list(page)).toContainText('No branches yet: the first commit creates start');
  await expect(list(page).getByRole('button', { name: /New branch/ })).toHaveCount(0);
});

test('a long branch name leaves both halves in reach in a narrow panel', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const long = 'feature/keep-the-settings-of-every-panel-that-was-ever-opened';
  git(repo, 'switch', '-q', '-c', long);
  await page.goto(harnessUrl({ repo }));
  for (const width of [900, 640, 480, 320, 240]) {
    await page.setViewportSize({ width, height: 420 });
    await expect(repoButton(page)).toBeInViewport({ ratio: 1 });
    await expect(branchButton(page)).toBeInViewport({ ratio: 1 });
    await expect(branchButton(page).locator('.codicon-git-branch')).toBeInViewport({ ratio: 1 });
    await expect(branchButton(page)).toHaveAttribute('title', `On ${long}: switch branch`);
  }
  await openList(page);
  await expect(options(page).first()).toBeInViewport({ ratio: 1 });
  await expect(options(page).filter({ hasText: long })).toHaveAttribute('title', new RegExp(`^${long}`));
});
