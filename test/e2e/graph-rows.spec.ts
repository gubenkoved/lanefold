import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, graphRows, setSettings } from './support';

/** How wide an element is, how wide its text needs it, and where it starts. */
async function measured(element: Locator): Promise<{ left: number; width: number; needs: number }> {
  // The test project has no DOM types: what is used of them, typed as far as needed.
  type Box = { getBoundingClientRect(): { left: number; width: number }; scrollWidth: number };
  return element.evaluate((node) => {
    const box = node as unknown as Box;
    const { left, width } = box.getBoundingClientRect();
    return { left, width, needs: box.scrollWidth };
  });
}

/** The filled pill: the branch checked out, or HEAD without one. */
const current = (page: Page) => graphRows(page).locator('[class*="_pillHead_"]');

/** The texts in `element` that are hard to read, once its colors have settled. */
async function hardToRead(element: Locator): Promise<string[]> {
  // The test project has no DOM types: what is used of them, typed as far as needed.
  type Animated = { getAnimations(): { finished: Promise<unknown> }[] };
  await element.evaluate(async (node) => {
    await Promise.allSettled(
      (node as unknown as Animated).getAnimations().map((animation) => animation.finished),
    );
  });
  return lowContrast(element);
}

for (const theme of ['dark-modern', 'light-modern'])
  test(`the branch checked out can be read on any lane color (${theme})`, async ({ page }) => {
    const repo = copyDemo();
    await page.goto(harnessUrl({ repo, theme }));
    const pill = current(page);
    await expect(pill).toHaveText(/main/);
    // The name and the counts beside it, at rest and under the pointer.
    const readable = async () => {
      await page.mouse.move(2, 2);
      expect(await hardToRead(pill)).toEqual([]);
      await pill.hover();
      expect(await hardToRead(pill)).toEqual([]);
    };
    await readable();
    // An own color, far too light for white text.
    await setSettings(page, { colors: ['#fff3a0'] });
    await expect(pill).toHaveAttribute('style', /--c: ?#fff3a0/);
    await readable();
    // The other branches keep the lane's color, in their tint and edge.
    await expect(
      graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).locator('..'),
    ).toHaveAttribute('style', /--c: ?#fff3a0/);

    git(repo, 'checkout', '-q', '--detach');
    await expect(pill).toHaveText('HEAD');
    await readable();
  });

test('the uncommitted changes say what they are first and whole, and count in short where it is narrow', async ({
  page,
}) => {
  const repo = copyDemo();
  for (const name of ['a.txt', 'b.txt']) writeFileSync(join(repo, name), 'New.\n');
  await page.setViewportSize({ width: 1600, height: 420 });
  await page.goto(harnessUrl({ repo }));
  const row = graphRow(page, 'Uncommitted changes');
  const words = row.getByText('Uncommitted changes', { exact: true });
  const counts = row.locator('[class*="_wipChip_"]');
  await expect(counts).toHaveText(['1 staged', '1 modified', '2 untracked']);
  for (const [width, shown] of [
    // The details beside the graph leave it less than they do once they are below.
    [560, ['1 staged', '3 not staged']],
    [900, ['1 staged', '3 not staged']],
    [720, ['4']],
  ] as const) {
    await page.setViewportSize({ width, height: 420 });
    await expect(counts).toHaveText([...shown]);
    const { left, width: has, needs } = await measured(words);
    expect(needs).toBeLessThanOrEqual(Math.ceil(has));
    expect((await measured(counts.first())).left).toBeGreaterThanOrEqual(left + has);
    await expect(counts.last()).toBeInViewport({ ratio: 1 });
  }
  // What a count of several kinds is made of is its tooltip.
  await expect(counts).toHaveAttribute('title', '1 staged, 1 modified, 2 untracked');
  const after = graphRows(page).locator('[class*="_subject_"] + [class*="_refs_"]');
  await expect(after).toHaveCount(1);
  // The row's place is taken by commits as the graph scrolls: their pills come first again.
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, 2000);
  await expect(row).toBeHidden();
  await expect(after).toHaveCount(0);
});
