import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git } from './support';

/*
 * In the branches pane a folder that holds one thing is one row with it: "docs/onboarding" for the
 * one branch in it, "dependabot/npm" for a folder in a folder. It branches, and is a folder.
 */

test.use({ viewport: { width: 1440, height: 700 }, reducedMotion: 'reduce' });

const LONG = 'dependencies/upgrade-build-and-release';

function setup(): string {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', LONG, 'main~1');
  for (const name of ['react', 'vite'])
    git(repo, 'update-ref', `refs/remotes/origin/dependabot/npm/${name}`, 'main~2');
  return repo;
}

const treeOf = (page: Page) => page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
const rowOf = (page: Page, id: string) => treeOf(page).locator(`[id="branch-row-${id}"]`);
const ofBranch = (page: Page, name: string) => rowOf(page, `local:refs/heads/${name}`);
/** The two parts of a row's name: its folders, and what follows them. */
const parts = (row: Locator) => row.locator('[aria-hidden="true"]:not(.codicon):not(:has(.codicon))');
const color = (element: Locator) =>
  element.evaluate((node) => {
    const { getComputedStyle } = globalThis as unknown as {
      getComputedStyle(element: unknown): { color: string };
    };
    return getComputedStyle(node).color;
  });
const isCut = (element: Locator) => element.evaluate((node) => node.scrollWidth > node.clientWidth);

test('a folder with one branch is one row, until it holds a second', async ({ page }) => {
  const repo = setup();
  await page.goto(harnessUrl({ repo }));
  const timezone = ofBranch(page, 'hotfix/timezone');
  await expect(timezone).toHaveAccessibleName(/^hotfix\/timezone/);
  await expect(timezone).toHaveAttribute('aria-level', '2');
  await expect(rowOf(page, 'local/hotfix')).toHaveCount(0);
  await expect(rowOf(page, 'local/feature')).toHaveAttribute('aria-expanded', 'true');

  // A folder that holds only a folder: one row, with what both hold, folded as one.
  const npm = rowOf(page, 'remote:origin:/dependabot/npm');
  await expect(npm).toHaveAccessibleName(/^dependabot\/npm\s*2/);
  await expect(rowOf(page, 'remote:origin:/dependabot')).toHaveCount(0);

  // A new branch beside it, from its own menu: that of a branch among others has no such entry.
  await ofBranch(page, 'feature/search').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /^Check out/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^New branch in/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await timezone.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New branch in hotfix/…' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('textbox', { name: 'Branch name' })).toHaveValue('hotfix/');
  await page.keyboard.press('End');
  await page.keyboard.type('clock');
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  await expect(rowOf(page, 'local/hotfix')).toHaveAccessibleName(/^hotfix\s*2/);
  await expect(timezone).toHaveAccessibleName(/^timezone/);
  await expect(timezone).toHaveAttribute('aria-level', '3');
});

test('a branch alone in its folder is chosen, renamed and listed first as any other', async ({ page }) => {
  const repo = setup();
  git(repo, 'switch', '-q', 'hotfix/timezone');
  await page.goto(harnessUrl({ repo }));
  const tree = treeOf(page);
  const chosen = tree.locator('[data-ref][aria-selected="true"]');
  const first = rowOf(page, 'local:first:refs/heads/hotfix/timezone');
  const own = ofBranch(page, 'hotfix/timezone');
  // The branch you are on, once at the top and once in its place.
  for (const row of [first, own]) {
    await expect(row).toHaveAccessibleName(/^hotfix\/timezone/);
    await expect(row).toHaveAttribute('aria-current', 'true');
  }
  await first.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'New branch in hotfix/…' })).toBeVisible();
  await page.keyboard.press('Escape');

  // From one joined row to another, with the folder between them.
  await ofBranch(page, 'experiment/maps').click();
  await own.click({ modifiers: ['Shift'] });
  await expect(chosen).toHaveCount(5);
  await own.click({ button: 'right' });
  await expect(page.getByRole('menu')).toContainText('4 branches');
  await page.keyboard.press('Escape');

  await ofBranch(page, 'experiment/maps').click();
  await tree.press('F2');
  const sheet = page.getByRole('dialog');
  const name = sheet.getByRole('textbox').first();
  await expect(name).toHaveValue('experiment/maps');
  await name.fill('experiment/tiles');
  await page.keyboard.press('Enter');
  await expect(ofBranch(page, 'experiment/tiles')).toHaveAccessibleName(/^experiment\/tiles/);
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the folder is quieter than the name, and gives way first, in ${theme}`, async ({ page }) => {
    await page.addInitScript("localStorage.setItem('lanefold.size.branches.width', '170')");
    await page.goto(harnessUrl({ repo: setup(), theme }));
    const long = ofBranch(page, LONG);
    await expect(long).toHaveAttribute('title', new RegExp(`^${LONG}`));
    const maps = ofBranch(page, 'experiment/maps');
    const [folder, name] = [parts(maps).nth(0), parts(maps).nth(1)];
    await expect(folder).toHaveText('experiment');
    await expect(name).toHaveText('/maps');
    expect(await isCut(folder)).toBe(true);
    expect(await isCut(name)).toBe(false);
    expect(await color(folder)).not.toBe(await color(name));
    for (const row of [maps, long]) {
      expect(await lowContrast(row, 4.5, { hidden: true })).toEqual([]);
      await row.click();
      await expect(row).toHaveAttribute('aria-selected', 'true');
      expect(await lowContrast(row, 4.5, { hidden: true })).toEqual([]);
    }
    // Too long for the pane by itself: a letter of the folder and the dots stay in sight.
    expect(await isCut(parts(long).nth(1))).toBe(true);
    expect((await parts(long).nth(0).boundingBox())!.width).toBeGreaterThan(18);
  });
