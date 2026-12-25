import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, openReview, setAnimations } from './support';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

/** Copies a commit's hash, whose toast shows for 2.6 seconds. */
async function copyHash(page: Page): Promise<Locator> {
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Commit hash' }).click();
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
      // It comes before the animation that fills the line up.
      ms: style.animationName!.includes('run-out') ? parseFloat(style.animationDuration!) * 1000 : 0,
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

/** Holds the animation that fills a line up as soon as it starts, to look at any moment of it. */
async function holdFilling(page: Page): Promise<(toast: Locator, at: number | 'end') => Promise<void>> {
  interface Filling {
    readonly animationName: string;
    readonly effect: { getComputedTiming(): { readonly duration: number } };
    currentTime: number;
    pause(): void;
    finish(): void;
  }
  await page.evaluate(() => {
    const { document } = globalThis as unknown as {
      document: {
        addEventListener(
          type: 'animationstart',
          listener: (event: { animationName: string; target: { getAnimations(): Filling[] } }) => void,
        ): void;
      };
    };
    document.addEventListener('animationstart', ({ animationName, target }) => {
      if (!animationName.includes('fill-up')) return;
      target
        .getAnimations()
        .find((animation) => animation.animationName === animationName)
        ?.pause();
    });
  });
  return (toast, at) =>
    toast.locator('[data-time-left]').evaluate((element, at) => {
      const filling = (element as unknown as { getAnimations(): Filling[] })
        .getAnimations()
        .find(({ animationName }) => animationName.includes('fill-up'))!;
      if (at === 'end') filling.finish();
      else filling.currentTime = at * filling.effect.getComputedTiming().duration;
    }, at);
}

test('the line fills up from where it was, also when the pointer leaves meanwhile', async ({ page }) => {
  await page.goto(harnessUrl());
  const toast = await copyHash(page);
  // The one of a new toast has nothing to fill up.
  await expect.poll(async () => (await line(toast)).part).toBeLessThan(0.7);
  const fillingAt = await holdFilling(page);
  await toast.hover();
  await expect(toast.locator('[data-time-left="waiting"]')).toBeVisible();

  await fillingAt(toast, 0);
  const { part: before } = await line(toast);
  expect(before).toBeGreaterThan(0);
  expect(before).toBeLessThan(0.7);
  await fillingAt(toast, 0.5);
  const { part: meanwhile } = await line(toast);
  expect(meanwhile).toBeGreaterThan(before);
  expect(meanwhile).toBeLessThan(1);

  // It goes on filling up while the time runs, and does not start again.
  await page.mouse.move(5, 5);
  await expect.poll(async () => (await line(toast)).ms).toBe(5000);
  const { part: running } = await line(toast);
  expect(running).toBeLessThanOrEqual(meanwhile);
  expect(running).toBeGreaterThan(before - 0.3);
  await fillingAt(toast, 'end');
  expect((await line(toast)).part).toBeGreaterThan(meanwhile);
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

test('a review opens without the last message on it, and an offer is back when it closes', async ({
  page,
}) => {
  // As short as the bottom panel often is: a message has no other place than on the review.
  await page.setViewportSize({ width: 1280, height: 260 });
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  const messages = page.getByRole('status').locator(':scope > *');
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Check out this commit' }).click();
  const offer = messages.filter({ has: page.getByRole('button', { name: 'New branch here…' }) });
  await expect(offer).toBeVisible();
  await copyHash(page);

  const sheet = await openReview(page, repo, { kind: 'reset', to: 'HEAD~1', mode: 'hard' });
  // Not only when its ten seconds are over.
  await expect(messages).toHaveCount(0, { timeout: 3000 });
  await expect(sheet.getByRole('button', { name: 'Hard reset' })).toBeVisible();

  // What only said something is gone. What offers something is as it was, with time to reach it.
  await page.keyboard.press('Escape');
  await expect(offer).toBeVisible();
  await expect(messages).toHaveCount(1);
  expect((await line(offer)).ms).toBeGreaterThanOrEqual(5000);
  await offer.getByRole('button', { name: 'New branch here…' }).click();
  await expect(sheet.getByRole('textbox', { name: 'Branch name' })).toBeFocused();
  expect(git(repo, 'branch', '--show-current')).toBe('');
});

test('what a review did takes the place of the message that waited for it', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  const messages = page.getByRole('status').locator(':scope > *');
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Check out this commit' }).click();
  await expect(messages).toContainText('new commits won’t belong to one');

  const sheet = await openReview(page, repo, { kind: 'checkout', target: 'main' });
  await expect(messages).toHaveCount(0, { timeout: 3000 });
  await sheet.getByRole('button', { name: 'Check out' }).click();
  await expect(sheet).toBeHidden();
  await expect(messages).toHaveCount(1);
  await expect(messages).toContainText('Checked out main');
  await expect(messages).not.toContainText('new commits won’t belong to one');
});
