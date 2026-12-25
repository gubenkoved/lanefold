import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, graphRow } from './support';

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
