import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git } from './support';

/*
 * The scroll bar of the branches pane's lists: thin, over the rows, and there only while a list
 * scrolls or the pointer is at its right edge.
 */

test.use({
  viewport: { width: 1280, height: 420 },
  reducedMotion: 'reduce',
  // Playwright hides the browser's own bars, which would hide one that is still there.
  launchOptions: {
    executablePath: process.env.PW_CHROMIUM_PATH || undefined,
    ignoreDefaultArgs: ['--hide-scrollbars'],
  },
});

const paneOf = (page: Page) => page.getByRole('complementary', { name: 'Branches' });
const treeOf = (page: Page) => paneOf(page).getByRole('tree', { name: 'Branches, remotes and tags' });
const thumbOf = (list: Locator) => list.locator('[data-lf-scroll] [class*="thumb"]');

/** The test project has no DOM types: what is used of a list, typed as far as needed. */
interface List {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly clientWidth: number;
  readonly offsetWidth: number;
}
const scrollTop = (list: Locator) => list.evaluate((el) => Math.round((el as unknown as List).scrollTop));
const range = (list: Locator) =>
  list.evaluate((el) => (el as unknown as List).scrollHeight - (el as unknown as List).clientHeight);

/** A repository with more branches than the pane has room for. */
function longList(): string {
  const repo = copyDemo();
  for (let n = 10; n < 70; n++) git(repo, 'update-ref', `refs/remotes/origin/release-${n}`, 'HEAD');
  return repo;
}

async function open(page: Page): Promise<{ tree: Locator; thumb: Locator; edge: { x: number; y: number } }> {
  await page.goto(harnessUrl({ repo: longList() }));
  const tree = treeOf(page);
  await expect(tree.getByRole('treeitem', { name: /^origin/ })).toBeAttached();
  const box = (await tree.boundingBox())!;
  return { tree, thumb: thumbOf(tree), edge: { x: box.x + box.width - 3, y: box.y + box.height - 30 } };
}

test('it shows while the list scrolls, and takes no width', async ({ page }) => {
  const { tree, thumb } = await open(page);
  expect(await range(tree)).toBeGreaterThan(500);
  expect(
    await tree.evaluate((el) => (el as unknown as List).offsetWidth - (el as unknown as List).clientWidth),
  ).toBe(0);

  // Not at rest, nor for a pointer that is only in the pane.
  await expect(thumb).toHaveCSS('opacity', '0');
  await tree.hover();
  await page.waitForTimeout(300);
  await expect(thumb).toHaveCSS('opacity', '0');

  await page.mouse.wheel(0, 200);
  await expect(thumb).toHaveCSS('opacity', '1');
  const [bar, box] = [(await thumb.boundingBox())!, (await tree.boundingBox())!];
  expect(bar.width).toBe(4);
  expect(bar.y).toBeGreaterThan(box.y + 5);
  await expect(thumb).toHaveCSS('opacity', '0');

  // From the keyboard too, down to the end of the list.
  await tree.focus();
  await page.keyboard.press('End');
  await expect(thumb).toHaveCSS('opacity', '1');
  await expect
    .poll(async () => {
      const at = (await thumb.boundingBox())!;
      return Math.round(box.y + box.height - (at.y + at.height));
    })
    .toBeLessThanOrEqual(6);
});

test('at the right edge it comes up to be dragged, and the wheel still scrolls', async ({ page }) => {
  const { tree, thumb, edge } = await open(page);
  await page.mouse.move(edge.x, edge.y);
  await expect(thumb).toHaveCSS('opacity', '1');
  await expect.poll(async () => (await thumb.boundingBox())!.width).toBe(8);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => scrollTop(tree)).toBe(120);
  await tree.evaluate((el) => ((el as unknown as List).scrollTop = 0));

  // Taken by the thumb, down to the end and further: the pointer may leave the pane meanwhile.
  await expect.poll(async () => (await thumb.boundingBox())!.y).toBeLessThan(edge.y - 200);
  const start = (await thumb.boundingBox())!;
  await page.mouse.move(edge.x, start.y + 5);
  await page.mouse.down();
  expect(await scrollTop(tree)).toBe(0);
  await page.mouse.move(edge.x + 200, start.y + 45, { steps: 4 });
  await expect.poll(() => scrollTop(tree)).toBeGreaterThan(100);
  await expect(thumb).toHaveCSS('opacity', '1');
  await page.mouse.move(edge.x + 200, 2000, { steps: 4 });
  await expect.poll(async () => (await range(tree)) - (await scrollTop(tree))).toBeLessThanOrEqual(1);
  await page.mouse.up();
  await page.mouse.move(edge.x + 200, 200);
  await expect(thumb).toHaveCSS('opacity', '0');
  expect((await range(tree)) - (await scrollTop(tree))).toBeLessThanOrEqual(1);

  // Beside the thumb, a press brings it there. No row is chosen, and the focus stays.
  await page.mouse.click(edge.x, start.y + 5);
  await expect.poll(() => scrollTop(tree)).toBeLessThan(60);
  await expect(tree.locator('[aria-selected="true"]')).toHaveCount(0);
  await expect(tree).not.toBeFocused();
});

test('the divider beside it still resizes the pane, from the line on', async ({ page }) => {
  const { tree, thumb } = await open(page);
  const box = (await tree.boundingBox())!;
  const edge = box.x + box.width;
  const y = box.y + 200;
  // The last pixel of the pane is the bar's, the line and what is beside it the divider's.
  await page.mouse.move(edge - 1, y);
  await expect(thumb).toHaveCSS('opacity', '1');
  for (const x of [edge + 0.5, edge + 6]) {
    const before = (await tree.boundingBox())!.width;
    const by = x - edge;
    await page.mouse.move(edge + by, y);
    await page.mouse.down();
    await page.mouse.move(edge + by + 40, y, { steps: 3 });
    await expect.poll(async () => (await tree.boundingBox())!.width).toBe(before + 40);
    await page.mouse.move(edge + by, y, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => (await tree.boundingBox())!.width).toBe(before);
  }
});

test('it leaves the buttons of a row alone', async ({ page }) => {
  const { tree, thumb } = await open(page);
  await tree.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => scrollTop(tree)).toBe(300);
  await expect(thumb).toHaveCSS('opacity', '0');
  const row = tree.locator('[data-ref]', { hasText: 'release-20' });
  await row.hover();
  const hide = row.getByRole('button', { name: 'Hide in this view' });
  const button = (await hide.boundingBox())!;
  await page.mouse.wheel(0, 1);
  await expect(thumb).toHaveCSS('opacity', '1');
  expect((await thumb.boundingBox())!.x).toBeGreaterThanOrEqual(button.x + button.width);
  // Up to its last pixel.
  await hide.click({ position: { x: button.width - 1.5, y: button.height / 2 } });
  await expect(row).toHaveAttribute('data-shown', 'false');
});

test('a list that fits has none, and its rows reach the edge', async ({ page }) => {
  const { tree, thumb, edge } = await open(page);
  const bar = tree.locator('[data-lf-scroll]');
  for (const name of [/^Tags/, /^origin/])
    await tree.getByRole('treeitem', { name }).click({ position: { x: 60, y: 11 } });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(bar).toBeHidden();
  expect(await range(tree)).toBe(0);
  const first = tree.locator('[data-ref]').first();
  const box = (await first.boundingBox())!;
  await page.mouse.click(edge.x, box.y + box.height / 2);
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(thumb).toBeHidden();

  // Longer again, it scrolls again.
  await tree.getByRole('treeitem', { name: /^origin/ }).click({ position: { x: 60, y: 11 } });
  await expect.poll(() => range(tree)).toBeGreaterThan(300);
  await page.mouse.move(edge.x, box.y + 60);
  await expect(thumb).toHaveCSS('opacity', '1');
});

test('the worktrees under the branches have the same one', async ({ page }) => {
  const repo = copyDemo();
  for (let n = 1; n <= 12; n++) git(repo, 'worktree', 'add', '-q', '--detach', `${repo}-tree-${n}`, 'HEAD');
  await page.goto(harnessUrl({ repo }));
  const list = paneOf(page).getByRole('group', { name: 'Worktrees' });
  await expect(list).toContainText('Worktrees13');
  const thumb = thumbOf(list);
  const all = await range(list);
  expect(all).toBeGreaterThan(50);
  await expect(thumb).toHaveCSS('opacity', '0');
  await list.hover();
  await page.mouse.wheel(0, 2000);
  await expect(thumb).toHaveCSS('opacity', '1');
  await expect.poll(() => scrollTop(list)).toBe(all);
  // The bar does not make the list any longer.
  expect(await range(list)).toBe(all);
  const [bar, box] = [(await thumb.boundingBox())!, (await list.boundingBox())!];
  expect(box.y + box.height - (bar.y + bar.height)).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height - (bar.y + bar.height)).toBeLessThanOrEqual(2);
});
