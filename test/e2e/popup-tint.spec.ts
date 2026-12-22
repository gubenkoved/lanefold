import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, graphRow } from './support';

const clear = 'rgba(0, 0, 0, 0)';
const half = / \/ 0\.5\)$/;

async function setTint(page: Page, popupTint: number): Promise<void> {
  const response = await page.request.get(debugUrl(page, 'settings', { set: JSON.stringify({ popupTint }) }));
  expect(response.ok()).toBe(true);
}

function tint(surface: Locator): Promise<string> {
  return surface.evaluate((element, transparent) => {
    const { getComputedStyle } = globalThis as unknown as {
      getComputedStyle(node: unknown, pseudo: string): { backgroundColor: string; pointerEvents: string };
    };
    const layer = getComputedStyle(element, '::before');
    if (layer.backgroundColor !== transparent && layer.pointerEvents !== 'none')
      throw new Error('The tint would intercept clicks outside the popup');
    return layer.backgroundColor;
  }, clear);
}

test('the co-author picker replaces the local file tint and restores it on dismissal', async ({ page }) => {
  await page.goto(harnessUrl());
  await graphRow(page, 'Uncommitted changes').click();
  const app = page.locator('[data-host]');
  const form = page.getByRole('form', { name: 'Commit' });
  await form.getByRole('button', { name: 'More options' }).click();
  expect(await tint(form)).toMatch(half);
  expect(await tint(app)).toBe(clear);

  await form.getByRole('button', { name: 'Add…' }).click();
  const picker = page.getByRole('dialog', { name: 'Co-authors' });
  await expect(picker).toBeVisible();
  expect(await tint(form)).toBe(clear);
  expect(await tint(app)).toMatch(half);

  await setTint(page, 25);
  await expect.poll(() => tint(app)).toMatch(/ \/ 0\.25\)$/);
  await setTint(page, 0);
  await expect.poll(() => tint(app)).toBe(clear);
  await expect(picker.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  expect(await tint(form)).toBe(clear);
  await setTint(page, 50);
  await expect.poll(() => tint(form)).toMatch(half);
  expect(await tint(app)).toBe(clear);
  await form.getByRole('button', { name: 'Done' }).click();
  expect(await tint(form)).toBe(clear);
});

test('hover leaves history clear, then the menu, review and target picker tint it once', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }), theme: 'light-modern' }));
  const app = page.locator('[data-host]');
  const row = graphRow(page, 'Show recent searches');
  await row.getByText('Show recent searches', { exact: true }).hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  expect(await tint(app)).toBe(clear);

  await row.getByText('feature/search', { exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  expect(await tint(app)).toMatch(half);
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const backdrop = page.locator('[data-lf-sheet]');
  await expect(backdrop).toHaveCSS('background-color', half);
  await expect(backdrop).toHaveCSS('backdrop-filter', 'none');
  expect(await tint(app)).toBe(clear);

  await backdrop.getByTitle('Rebase onto another branch or revision').click();
  const picker = page.getByRole('dialog', { name: 'Rebase onto', exact: true });
  await expect(picker).toBeVisible();
  await expect(backdrop).toHaveCSS('background-color', clear);
  expect(await tint(app)).toMatch(half);
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(backdrop).toHaveCSS('background-color', half);
  await setTint(page, 0);
  await expect(backdrop).toHaveCSS('background-color', clear);
  await expect(backdrop.getByRole('dialog')).toBeVisible();
});

test('high contrast keeps the existing review backdrop until tint is disabled', async ({ page }) => {
  await page.goto(harnessUrl({ theme: 'dark-hc' }));
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  expect(await tint(page.locator('[data-host]'))).toBe(clear);
  await page.getByRole('menuitem', { name: /New branch/ }).click();
  const backdrop = page.locator('[data-lf-sheet]');
  await expect(backdrop).toHaveCSS('background-color', / \/ 0\.45\)$/);
  await setTint(page, 0);
  await expect(backdrop).toHaveCSS('background-color', clear);
  await expect(backdrop).toHaveCSS('backdrop-filter', 'none');
});
