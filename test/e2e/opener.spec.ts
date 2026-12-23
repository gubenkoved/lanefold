import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, graphRow, historyEditor, planRow } from './support';
import { copyDemoWithRemote } from './syncFixtures';

/*
 * What a menu or picker was opened from: pressed again it closes it, and it stays lit meanwhile.
 */

test.use({ viewport: { width: 1400, height: 800 }, reducedMotion: 'reduce' });

const popup = (page: Page) => page.locator('[data-lf-menu], [data-lf-picker]');

/** Clicks `opener` three times: its popup opens, closes and opens again. */
async function toggles(page: Page, opener: Locator): Promise<void> {
  await opener.click();
  await expect(popup(page)).toHaveCount(1);
  await expect(opener).toHaveAttribute('data-lf-open', '');
  await opener.click();
  await expect(popup(page)).toHaveCount(0);
  await expect(opener).not.toHaveAttribute('data-lf-open');
  await opener.click();
  await expect(popup(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(popup(page)).toHaveCount(0);
}

test('a button closes the menu it opened, and says whether it is open', async ({ page }) => {
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const options = page.getByRole('button', { name: 'View options' });
  for (const opener of [
    options,
    page.getByTitle(/^Branches this view shows/),
    page.getByRole('button', { name: 'New view' }),
    page.getByRole('banner').getByRole('button', { name: /^aurora/ }),
  ])
    await toggles(page, opener);

  await options.click();
  await expect(options).toHaveAttribute('aria-expanded', 'true');
  await options.click();
  await expect(popup(page)).toHaveCount(0);
  await expect(options).not.toHaveAttribute('aria-expanded');
  await expect(options).toBeFocused();
  // Its keys open it as ever: only the press that closed the menu had no click.
  await page.keyboard.press('Enter');
  await expect(popup(page)).toHaveCount(1);
});

test('a press that leaves the button closes its menu, and the next click opens it', async ({ page }) => {
  await page.goto(harnessUrl());
  const options = page.getByRole('button', { name: 'View options' });
  await options.click();
  await expect(popup(page)).toHaveCount(1);
  await options.hover();
  await page.mouse.down();
  await expect(popup(page)).toHaveCount(0);
  await page.mouse.move(700, 600);
  await page.mouse.up();
  await options.click();
  await expect(popup(page)).toHaveCount(1);
});

test('a click elsewhere still acts there: another button opens its own menu, a commit is selected', async ({
  page,
}) => {
  await page.goto(harnessUrl());
  const options = page.getByRole('button', { name: 'View options' });
  const branches = page.getByTitle(/^Branches this view shows/);
  await options.click();
  await expect(options).toHaveAttribute('data-lf-open', '');
  await branches.click();
  await expect(popup(page)).toHaveCount(1);
  await expect(branches).toHaveAttribute('data-lf-open', '');
  await expect(options).not.toHaveAttribute('data-lf-open');
  const row = graphRow(page, 'Improve README');
  await row.getByText('Improve README', { exact: true }).click();
  await expect(popup(page)).toHaveCount(0);
  await expect(row).toHaveAttribute('aria-selected', 'true');
});

test('a branch label in the graph and an action in the history editor close their menus', async ({
  page,
}) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await toggles(
    page,
    graphRow(page, 'Show recent searches').locator('[data-lf-opener]', { hasText: 'feature/search' }),
  );
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await expect(historyEditor(page)).toBeVisible();
  await toggles(page, planRow(page, 'Add dark mode toggle').locator('[data-chip]'));
});

test('a button closes the picker it opened, over a form or a review too', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo() }));
  await graphRow(page, 'Uncommitted changes').click();
  const form = page.getByRole('form', { name: 'Commit' });
  await form.getByRole('button', { name: 'More options' }).click();
  await toggles(page, form.getByRole('button', { name: 'Add…' }));

  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  await toggles(page, page.locator('[data-lf-sheet]').getByTitle('Rebase onto another branch or revision'));
});

test('a click on a button whose menu a right click opened closes it without running the button', async ({
  page,
}) => {
  const { repo } = copyDemoWithRemote({ stash: true });
  await page.goto(harnessUrl({ repo }));
  const fetch = page
    .getByRole('group', { name: 'Sync', exact: true })
    .getByRole('button', { name: 'Fetch', exact: true });
  // Counts the clicks that reach the button.
  await fetch.evaluate((element) => {
    const button = element as unknown as {
      dataset: Record<string, string>;
      addEventListener(type: 'click', listener: () => void): void;
    };
    button.dataset.clicks = '0';
    button.addEventListener('click', () => {
      button.dataset.clicks = String(Number(button.dataset.clicks) + 1);
    });
  });
  await fetch.click({ button: 'right' });
  await expect(popup(page)).toHaveCount(1);
  await fetch.click();
  await expect(popup(page)).toHaveCount(0);
  await expect(fetch).toHaveAttribute('data-clicks', '0');
  // The next click fetches.
  await fetch.click();
  await expect(fetch).toHaveAttribute('data-clicks', '1');
  await expect(page.getByText('origin is up to date')).toBeVisible();
});

test('a row whose menu the keyboard opened keeps its own click', async ({ page }) => {
  await page.goto(harnessUrl());
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree').first();
  const section = tree.getByRole('treeitem', { name: /^Branches/ });
  await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Shift+F10');
  await expect(popup(page)).toHaveCount(1);
  await expect(section).not.toHaveAttribute('data-lf-open');
  await section.click();
  await expect(popup(page)).toHaveCount(0);
  await expect(section).toHaveAttribute('aria-expanded', 'true');
});

test('the button stays clear of the tint while its menu is open', async ({ page }) => {
  await page.goto(harnessUrl());
  const app = page.locator('[data-host]');
  const clip = (value: string | RegExp) => expect(app).toHaveCSS('clip-path', value, { pseudo: 'before' });
  const options = page.getByRole('button', { name: 'View options' });
  await options.click();
  await clip(/^path\(evenodd, /);
  // The tint leaves out the button's box, from its top and a rounded corner in; it follows the
  // button when the toolbar still settles (the commits' count arriving moves it).
  await expect(async () => {
    const path = await app.evaluate((element) => {
      const { getComputedStyle } = globalThis as unknown as {
        getComputedStyle(node: unknown, pseudo: string): { clipPath: string };
      };
      return getComputedStyle(element, '::before').clipPath;
    });
    const box = (await options.boundingBox())!;
    const [, x, y] = /Z M ?([\d.]+)[ ,]([\d.]+)/.exec(path)!;
    expect(Number(y)).toBeCloseTo(box.y, 0);
    expect(Number(x)).toBeGreaterThan(box.x);
    expect(Number(x)).toBeLessThan(box.x + box.width / 2);
  }).toPass({ timeout: 10_000 });
  await options.click();
  await expect(popup(page)).toHaveCount(0);
  await expect(app).not.toHaveAttribute('style', /--lf-popup-clip/);

  // At a point (a commit's own menu) there is no button to keep clear.
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await expect(popup(page)).toHaveCount(1);
  await clip('none');
});

test('high contrast marks the open button with an edge', async ({ page }) => {
  await page.goto(harnessUrl({ theme: 'dark-hc' }));
  const options = page.getByRole('button', { name: 'View options' });
  await expect(options).toHaveCSS('outline-style', 'none');
  await options.click();
  await expect(options).toHaveCSS('outline-style', 'solid');
  await options.click();
  await expect(popup(page)).toHaveCount(0);
});
