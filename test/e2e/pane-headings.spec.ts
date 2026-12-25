import { expect, test, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git } from './support';

/*
 * The headings of the branches pane, and the numbers on them and on folders: how many branches
 * each holds, shown alike as it says the same thing.
 */

test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });

const paneOf = (page: Page) => page.getByRole('complementary', { name: 'Branches' });
const treeOf = (page: Page) => paneOf(page).getByRole('tree', { name: 'Branches, remotes and tags' });

/** A branch's row, by its name alone: pointed at, a row is called after its buttons as well. */
const branch = (page: Page, name: string) =>
  treeOf(page)
    .locator('[data-ref]')
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();

/** How each number looks, and how far it is from the name before it. */
async function looks(pane: Locator): Promise<string[]> {
  return pane.locator('[data-lf-count]').evaluateAll((counts) => {
    // The test project has no DOM types: what is used of them, typed as far as needed.
    interface Box {
      readonly previousElementSibling: Box;
      getBoundingClientRect(): { left: number; right: number; height: number };
    }
    const { getComputedStyle } = globalThis as unknown as {
      getComputedStyle(element: Box): Record<string, string>;
    };
    return (counts as unknown as Box[]).map((count) => {
      const style = getComputedStyle(count);
      const { left, height } = count.getBoundingClientRect();
      const gap = left - count.previousElementSibling.getBoundingClientRect().right;
      return [
        ...['color', 'backgroundColor', 'boxShadow', 'borderRadius', 'fontSize', 'fontWeight'].map(
          (name) => style[name],
        ),
        ...['letterSpacing', 'textTransform', 'minWidth', 'padding'].map((name) => style[name]),
        `${Math.round(height)} high`,
        `${Math.round(gap)} after`,
      ].join(' | ');
    });
  });
}

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the numbers on headings and folders look the same and read well (${theme})`, async ({ page }) => {
    const repo = copyDemo({ stash: true });
    git(repo, 'branch', 'hotfix/clock');
    git(repo, 'worktree', 'add', '-q', join(repo, '..', 'aurora-login'), 'feature/login');
    await page.goto(harnessUrl({ repo, theme }));
    const tree = treeOf(page);
    const search = branch(page, 'search');
    await search.hover();
    await search.getByRole('button', { name: 'Add to favorites' }).click();

    for (const name of [/^Favorites 1/, /^Branches \d/, /^origin \d/, /^Tags \d/, /^Stashes 1/])
      await expect(tree.getByRole('treeitem', { name })).toBeAttached();
    await expect(tree.getByRole('treeitem', { name: /^feature \d/ }).first()).toBeAttached();
    await expect(paneOf(page).getByRole('group', { name: 'Worktrees' })).toContainText('Worktrees2');

    const found = await looks(paneOf(page));
    expect(found.length).toBeGreaterThan(7);
    expect([...new Set(found)]).toHaveLength(1);

    // On what is pointed at and what is chosen too.
    await tree
      .getByRole('treeitem', { name: /^feature \d/ })
      .first()
      .click({ modifiers: ['ControlOrMeta'] });
    await tree.getByRole('treeitem', { name: /^Branches/ }).hover();
    expect(await lowContrast(paneOf(page))).toEqual([]);
  });

test('a remote is called what it is called, and a favorite has its star on its own row', async ({ page }) => {
  await page.goto(harnessUrl());
  const tree = treeOf(page);
  const heading = tree.getByRole('treeitem', { name: /^origin/ });
  await expect(heading.getByText('origin', { exact: true })).toHaveCSS('text-transform', 'none');

  const login = branch(page, 'login');
  await login.hover();
  await login.getByRole('button', { name: 'Add to favorites' }).click();
  const favorite = branch(page, 'feature/login');
  await heading.hover();
  await expect(login.getByRole('button', { name: 'Remove from favorites' })).toBeVisible();
  await expect(favorite.getByRole('button', { name: 'Remove from favorites' })).toBeHidden();
  // There it comes up to take the branch out.
  await favorite.hover();
  await favorite.getByRole('button', { name: 'Remove from favorites' }).click();
  await expect(tree.getByRole('treeitem', { name: /^Favorites/ })).toHaveCount(0);
});

test('a long folder name is cut before its number', async ({ page }) => {
  const repo = copyDemo();
  const folder = 'a-folder-with-a-name-that-is-far-too-long-for-the-pane-it-is-in';
  for (const name of ['one', 'two']) git(repo, 'branch', `${folder}/${name}`);
  await page.goto(harnessUrl({ repo }));
  const row = treeOf(page).getByRole('treeitem', { name: new RegExp(`^${folder}`) });
  const count = row.locator('[data-lf-count]');
  const inside = async () => {
    const [box, number, eye] = await Promise.all([
      row.boundingBox(),
      count.boundingBox(),
      row.locator('button').boundingBox(),
    ]);
    const end = box!.x + box!.width;
    return number!.x + number!.width <= (eye?.x ?? end) && (eye ? eye.x + eye.width : 0) <= end;
  };
  expect(await inside()).toBe(true);
  await row.hover();
  await expect(row.getByRole('button')).toBeVisible();
  expect(await inside()).toBe(true);
});

test.describe('in a low pane', () => {
  test.use({ viewport: { width: 1440, height: 330 } });

  test('a heading stays over its branches, and where it is when it closes', async ({ page }) => {
    const repo = copyDemo();
    // Two remotes, each with more branches than the pane has room for.
    for (const remote of ['origin', 'upstream'])
      for (let n = 10; n < 40; n++) git(repo, 'update-ref', `refs/remotes/${remote}/release-${n}`, 'HEAD');
    await page.goto(harnessUrl({ repo }));
    const tree = treeOf(page);
    const top = async (row: Locator) =>
      Math.round((await row.boundingBox())!.y - (await tree.boundingBox())!.y);
    const local = tree.getByRole('treeitem', { name: /^Branches/ });
    const origin = tree.getByRole('treeitem', { name: /^origin/ });
    await expect(origin).toBeAttached();

    // Scrolled into the remote's branches, its heading is what is at the top.
    await branch(page, 'release-30').scrollIntoViewIfNeeded();
    await tree.hover();
    await expect.poll(() => top(origin)).toBe(0);
    await expect(branch(page, 'release-30')).toBeInViewport({ ratio: 0.95 });

    // Closed, it is still there, and opens again in place.
    await origin.click({ position: { x: 60, y: 11 } });
    await expect(origin).toHaveAttribute('aria-expanded', 'false');
    expect(await top(origin)).toBe(0);
    expect(await top(tree.getByRole('treeitem', { name: /^upstream/ }))).toBe(28);
    await origin.click({ position: { x: 60, y: 11 } });
    await expect(origin).toHaveAttribute('aria-expanded', 'true');

    // From the keyboard, no row stops under a heading, and a heading is shown where it belongs.
    await tree.focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Home');
    await expect.poll(() => top(local)).toBe(0);
    await expect.poll(() => top(tree.getByRole('treeitem').nth(1))).toBe(22);
    await page.keyboard.press('End');
    const rows = await tree.getByRole('treeitem').count();
    for (let step = 1; step < rows; step++) {
      await page.keyboard.press('ArrowUp');
      const id = (await tree.getAttribute('aria-activedescendant'))!;
      const focused = page.locator(`[id="${id}"]`);
      const isHeading = (await focused.getAttribute('aria-level')) === '1';
      expect(await top(focused), id).toBeGreaterThanOrEqual(isHeading ? 0 : 22);
      await expect(focused).toBeInViewport({ ratio: 0.95 });
    }
  });
});
