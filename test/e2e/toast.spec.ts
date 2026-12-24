import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { graphRow, setAnimations } from './support';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

/** Copies a commit's hash, whose toast shows for 2.6 seconds. */
async function copyHash(page: Page): Promise<Locator> {
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Copy commit hash/ }).click();
  const toast = page.getByRole('status').locator(':scope > *').filter({ hasText: 'Copied' });
  await expect(toast).toBeVisible();
  return toast;
}

/** The part of the line that is left, and the time it takes to run out (ms). */
function line(toast: Locator): Promise<{ part: number; ms: number }> {
  return toast.locator('[data-time-left]').evaluate((element) => {
    const { getComputedStyle } = globalThis as unknown as {
      getComputedStyle(node: unknown): Record<string, string>;
    };
    const style = getComputedStyle(element);
    return {
      part: 1 - parseFloat(style.maskPosition!) / 100,
      ms: style.animationName === 'none' ? 0 : parseFloat(style.animationDuration!) * 1000,
    };
  });
}

test('a line along the bottom edge of a toast runs out as the toast goes', async ({ page }) => {
  await page.goto(harnessUrl());
  const toast = await copyHash(page);
  expect((await line(toast)).ms).toBe(2600);
  await expect.poll(async () => (await line(toast)).part).toBeLessThan(0.6);
  await expect(toast).toBeHidden();
});

test('the line lies on the edge of the toast', async ({ page }) => {
  await page.goto(harnessUrl());
  const toast = await copyHash(page);
  await toast.hover();
  await expect(toast.locator('[data-time-left="waiting"]')).toBeVisible();
  // Settled, and not part of the way through its entrance.
  await expect(toast).toHaveCSS('transform', 'none');
  const [box, edge] = await Promise.all([
    toast.boundingBox(),
    toast.locator('[data-time-left]').boundingBox(),
  ]);
  // A pixel further out than the toast's box on every side, over the hairline around it.
  expect(edge!.x).toBeCloseTo(box!.x - 1, 0);
  expect(edge!.y).toBeCloseTo(box!.y - 1, 0);
  expect(edge!.width).toBeCloseTo(box!.width + 2, 0);
  expect(edge!.height).toBeCloseTo(box!.height + 2, 0);
});

test('pointing at a toast fills its line and holds it; it goes on when the pointer leaves', async ({
  page,
}) => {
  await page.goto(harnessUrl());
  const toast = await copyHash(page);
  await expect.poll(async () => (await line(toast)).part).toBeLessThan(0.8);
  await toast.hover();
  // The five seconds the toast will have when the pointer leaves.
  await expect.poll(() => line(toast)).toMatchObject({ part: 1, ms: 0 });
  await page.waitForTimeout(2800);
  expect(await line(toast)).toMatchObject({ part: 1, ms: 0 });
  await page.mouse.move(5, 5);
  await expect.poll(async () => (await line(toast)).ms).toBe(5000);
  await expect.poll(async () => (await line(toast)).part).toBeLessThan(0.9);
  await expect(toast).toBeHidden();
});

test('with less motion there is no line', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(harnessUrl());
  const toast = await copyHash(page);
  // Kept while its line is looked at.
  await toast.hover();
  const drawn = toast.locator('[data-time-left]');
  await expect(drawn).toBeVisible();
  for (const level of ['reduced', 'off'] as const) {
    await setAnimations(page, level);
    await expect(drawn).toBeHidden();
  }
  await setAnimations(page, 'full');
  await expect(drawn).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(drawn).toBeHidden();
  await expect(toast).toBeVisible();
});
