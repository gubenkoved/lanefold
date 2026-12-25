import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, setSettings } from './support';

/** The filled pill: the branch checked out, or HEAD without one. */
const current = (page: Page) => page.getByRole('tabpanel').locator('[class*="_pillHead_"]');

/** The texts in `element` that are hard to read, once its colors have settled. */
async function hardToRead(element: Locator): Promise<string[]> {
  // The test project has no DOM types: what is used of them, typed as far as needed.
  type Animated = { getAnimations(): { finished: Promise<unknown> }[] };
  await element.evaluate(async (node) => {
    await Promise.all((node as unknown as Animated).getAnimations().map((animation) => animation.finished));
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
