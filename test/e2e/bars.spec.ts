import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

/*
 * What the buttons of the top bar and the toolbars say by their look: color means that something is
 * set out of the ordinary.
 */

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });

/** How a button is drawn, apart from its icon. */
const look = (target: Locator) =>
  target.evaluate((element) => {
    const { getComputedStyle } = globalThis as unknown as {
      getComputedStyle(element: unknown): { backgroundColor: string; boxShadow: string };
    };
    const { backgroundColor, boxShadow } = getComputedStyle(element);
    return { background: backgroundColor, edge: boxShadow };
  });
const QUIET = { background: 'rgba(0, 0, 0, 0)', edge: 'none' };

/** Opens a view from the menu for new ones. */
async function openView(page: Page, name: RegExp): Promise<void> {
  await button(page, 'New view').click();
  await page.getByRole('menuitem', { name }).click();
}

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`an open pane shows by its icon, and only what is set has color (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 600 });
    await page.goto(harnessUrl({ theme }));
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    const branches = button(page, /^(Hide|Show) branches$/);
    const details = button(page, /^(Hide|Show) details/);
    const options = button(page, 'View options');
    // Away from the buttons: pointed at, they are lit.
    await page.mouse.move(700, 400);
    for (const [pane, icon] of [
      [branches, 'layout-sidebar-left'],
      [details, 'layout-sidebar-right'],
    ] as const) {
      await expect(pane).toHaveAttribute('aria-pressed', 'true');
      await expect(pane).toHaveAccessibleName(/^Hide/);
      await expect(pane.locator(`.codicon-${icon}`)).toBeVisible();
      await expect.poll(() => look(pane)).toEqual(QUIET);
      await pane.click();
      await expect(pane).toHaveAttribute('aria-pressed', 'false');
      await expect(pane).toHaveAccessibleName(/^Show/);
      await expect(pane.locator(`.codicon-${icon}-off`)).toBeVisible();
      await expect.poll(() => look(pane)).not.toEqual(QUIET);
      await page.mouse.move(700, 400);
      await expect.poll(() => look(pane)).toEqual(QUIET);
    }

    await expect.poll(() => look(options)).toEqual(QUIET);
    await options.click();
    await page.getByRole('menuitemcheckbox', { name: /Hide merge commits/ }).click();
    await expect(options).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(700, 400);
    await expect.poll(() => look(options)).not.toEqual(QUIET);
  });

test('the pane buttons are the same in the other views', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 600 });
  // All repositories takes two of them.
  const url = new URL(harnessUrl({ repo: copyDemo() }), 'http://harness');
  url.searchParams.append('repo', copyDemo());
  await page.goto(url.pathname + url.search);
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  for (const view of [/^Branches/, /All repositories/]) {
    await openView(page, view);
    const details = button(page, /^Hide details/);
    await expect(details).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(500, 500);
    await expect.poll(() => look(details)).toEqual(QUIET);
  }
});

test('the usual order chosen by hand is nothing out of the ordinary', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo() }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const options = button(page, 'View options');
  const choose = async (name: RegExp) => {
    await options.click();
    await page.getByRole('menuitemcheckbox', { name }).click();
  };
  await choose(/By commit date/);
  await expect(options).toHaveAttribute('aria-pressed', 'true');
  await choose(/Keep branches together/);
  await expect(options).toHaveAttribute('aria-pressed', 'false');
});

test('the stashes are counted beside the commits to pull and push', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  appendFileSync(join(repo, 'README.md'), 'Another.\n');
  git(repo, 'stash', '-q');
  await page.goto(harnessUrl({ repo }));
  const stashes = button(page, /: show the list$/);
  await expect(stashes).toHaveAccessibleName('2 stashes: show the list');
  await expect(stashes).toHaveAttribute('title', '2 stashes: show the list');
  await expect(stashes.locator('.codicon-git-stash')).toBeVisible();
  await expect(stashes).toHaveText('2');
  await stashes.click();
  await expect(page.getByRole('tab', { name: /Stashes/ })).toHaveAttribute('aria-selected', 'true');
});

test('Undo and Redo say why they are off, to the pointer and the keyboard', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const [undo, redo] = [button(page, 'Nothing to undo'), button(page, 'Nothing to redo')];
  for (const off of [undo, redo]) {
    await expect(off).toBeDisabled();
    // The browser shows a tooltip only where the pointer meets the button.
    await expect(off).toHaveCSS('pointer-events', 'auto');
    await expect(off).toHaveAttribute('title', /^Nothing to/);
    await off.click({ force: true });
    await expect(off.getByText(/^Nothing to/)).toBeHidden();
  }
  // One drawing, and its mirror image.
  await expect(undo.locator('.codicon-reply')).toBeVisible();
  await expect(redo.locator('.codicon-reply')).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');

  await button(page, 'Refresh').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(redo).toBeFocused();
  await expect(redo.getByText('Nothing to redo')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Shift+Tab');
  await expect(undo.getByText('Nothing to undo')).toBeInViewport({ ratio: 1 });
  await expect(redo.getByText('Nothing to redo')).toBeHidden();

  // Once there is something to undo, it does; pressed from the keyboard, focus stays where it was.
  git(repo, 'branch', 'spare', 'main~1');
  await page.getByRole('treeitem', { name: 'spare' }).dblclick();
  const back = button(page, /^Undo: Check out spare/);
  await expect(back).toBeEnabled();
  await back.focus();
  await page.keyboard.press('Enter');
  await expect(button(page, /^Redo: Check out spare/)).toBeEnabled();
  await expect(undo).toBeFocused();
  expect(git(repo, 'branch', '--show-current')).toBe('main');
});
