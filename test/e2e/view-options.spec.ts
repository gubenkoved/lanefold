import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEMO_REPO, harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, setSettings } from './support';

const optionsButton = (page: Page) =>
  page.getByRole('tabpanel').getByRole('button', { name: 'View options' });
const menus = (page: Page) => page.getByRole('menu');
const submenu = (page: Page, name: string) => page.getByRole('menu', { name, exact: true });
const entry = (page: Page, name: RegExp) => page.getByRole('menuitem', { name });
const choice = (page: Page, name: string) => page.getByRole('menuitemcheckbox', { name, exact: true });
/** What screen readers hear after a tick. */
const said = (page: Page) => page.locator('[data-lf-menu]').getByRole('status');

const rowHeight = async (row: Locator) => (await row.boundingBox())!.height;
/** Whether a menu shows whole: nothing of it is scrolled away. */
const whole = (menu: Locator) =>
  menu.evaluate((element) => {
    const { scrollHeight, clientHeight } = element as unknown as {
      scrollHeight: number;
      clientHeight: number;
    };
    return scrollHeight <= clientHeight;
  });

async function open(page: Page): Promise<void> {
  await page.goto(harnessUrl({ repo: DEMO_REPO }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('in a short panel all of View options is in sight, and ticks leave it open', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 360 });
  await open(page);
  await optionsButton(page).click();
  expect(await whole(menus(page))).toBe(true);

  await choice(page, 'Hide merge commits').click();
  await expect(choice(page, 'Hide merge commits')).toBeChecked();
  await expect(said(page)).toHaveText('Hide merge commits: checked');
  await choice(page, 'By commit date').click();
  await expect(choice(page, 'By commit date')).toBeChecked();
  await expect(choice(page, 'Keep branches together')).not.toBeChecked();
  await choice(page, 'Hide merge commits').click();
  await expect(said(page)).toHaveText('Hide merge commits: not checked');

  // One column after another: the row that opens them counts along.
  await expect(entry(page, /^Columns/)).toHaveAccessibleName('Columns 3 on');
  await entry(page, /^Columns/).click();
  expect(await whole(submenu(page, 'Columns'))).toBe(true);
  await choice(page, 'Commit date').click();
  await choice(page, 'Lines changed').click();
  await expect(entry(page, /^Columns/)).toHaveAccessibleName('Columns 5 on');
  await expect(page.getByRole('columnheader', { name: 'Lines', exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Commit date', exact: true })).toBeVisible();

  await entry(page, /^Details pane/).click();
  await expect(submenu(page, 'Columns')).toHaveCount(0);
  await choice(page, 'Below the graph').click();
  await expect(entry(page, /^Details pane/)).toHaveAccessibleName('Details pane Below');
  await entry(page, /^Look/).click();
  expect(await whole(submenu(page, 'Look'))).toBe(true);

  // What acts once closes it.
  await entry(page, /^All settings/).click();
  await expect(menus(page)).toHaveCount(0);
  const commands = await page.request.get(debugUrl(page, 'host-commands'));
  expect(await commands.json()).toContainEqual({ command: 'openSettings' });
});

test('View options work from the keyboard, and Escape goes one menu back', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 360 });
  await open(page);
  await optionsButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(menus(page)).toHaveCount(1);
  const active = async () => {
    const menu = menus(page).last();
    await expect(menu).toBeFocused();
    const id = await menu.getAttribute('aria-activedescendant');
    return page.locator(`[id="${id}"]`);
  };
  // Up from the top: the end of the menu, then Look.
  await page.keyboard.press('ArrowUp');
  await expect(await active()).toHaveAccessibleName('All settings…');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  await expect(submenu(page, 'Look')).toBeFocused();
  await expect(await active()).toHaveAccessibleName('Compact');
  await page.keyboard.press('Space');
  await expect(await active()).toBeChecked();
  await expect(said(page)).toHaveText('Compact: checked');
  await expect.poll(() => rowHeight(graphRow(page, 'Add dark mode toggle'))).toBe(22);
  await page.keyboard.press('ArrowLeft');
  await expect(menus(page)).toHaveCount(1);
  await expect(await active()).toHaveAccessibleName('Look');

  await page.keyboard.type('Columns');
  await expect(await active()).toHaveAccessibleName(/^Columns/);
  await page.keyboard.press('ArrowRight');
  await expect(submenu(page, 'Columns')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menus(page)).toHaveCount(1);
  await expect(await active()).toHaveAccessibleName(/^Columns/);
  await page.keyboard.press('Escape');
  await expect(menus(page)).toHaveCount(0);
  await expect(optionsButton(page)).toBeFocused();
});

test('the look goes into the settings: it holds after a reload and in the other windows', async ({
  page,
  context,
}) => {
  const session = randomUUID();
  const repo = copyDemo();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Made just now');
  const url = harnessUrl({ repo, session });
  const row = (on: Page) => graphRow(on, 'Made just now');
  const other = await context.newPage();
  for (const one of [page, other]) {
    await one.goto(url);
    await expect(row(one)).toBeVisible();
    expect(await rowHeight(row(one))).toBe(26);
  }
  await page.bringToFront();
  await optionsButton(page).click();
  await entry(page, /^Look/).click();
  await expect(choice(page, 'Comfortable')).toBeChecked();
  await choice(page, 'Spacious').click();
  await choice(page, 'Day and time').click();
  await choice(page, 'Angular').click();
  for (const name of ['Spacious', 'Day and time', 'Angular']) await expect(choice(page, name)).toBeChecked();
  await expect(choice(page, 'Comfortable')).not.toBeChecked();

  await page.reload();
  for (const one of [page, other]) {
    await expect.poll(() => rowHeight(row(one))).toBe(30);
    await expect(row(one)).toContainText(/\d:\d\d/);
  }
  const settings = await page.request.get(debugUrl(page, 'settings', { set: '{}' }));
  expect(await settings.json()).toMatchObject({
    density: 'spacious',
    dateFormat: 'absolute',
    graphStyle: 'angular',
  });
});

test('View options say so when the settings of the workspace decide the look', async ({ page }) => {
  await open(page);
  await setSettings(page, { density: 'compact', ofWorkspace: ['density'] });
  await expect.poll(() => rowHeight(graphRow(page, 'Add dark mode toggle'))).toBe(22);
  await optionsButton(page).click();
  await entry(page, /^Look/).click();
  const look = submenu(page, 'Look');
  await expect(look).toContainText('Row height, set by this workspace');
  await expect(choice(page, 'Compact')).toBeChecked();
  await expect(choice(page, 'Spacious')).toBeDisabled();
  await choice(page, 'Spacious').hover();
  await expect(page.getByText('The settings of this workspace decide it')).toBeVisible();
  // The others are the person's own.
  await choice(page, 'Day and time').click();
  await expect(choice(page, 'Day and time')).toBeChecked();
});

test('the menu of the headings stays open from tick to tick, and closes once a column moved', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 720 });
  await open(page);
  const heading = (name: string) => page.getByRole('columnheader', { name, exact: true });
  await heading('Author').click({ button: 'right' });
  await choice(page, 'Committer').click();
  await expect(heading('Committer')).toBeVisible();
  await choice(page, 'Files changed').click();
  await expect(heading('Files')).toBeVisible();
  await entry(page, /^Move Author right/).click();
  await expect(menus(page)).toHaveCount(0);

  // From the keyboard, a heading can take its own column away: the menu stays where it was, and
  // the focus goes to a heading that is there.
  await heading('Author').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menus(page)).toBeFocused();
  // Where it is once it has opened.
  await page.evaluate('Promise.allSettled(document.getAnimations().map((one) => one.finished))');
  const before = await menus(page).boundingBox();
  await page.keyboard.type('Author');
  await page.keyboard.press('Enter');
  await expect(heading('Author')).toBeHidden();
  await expect(choice(page, 'Author')).not.toBeChecked();
  expect(await menus(page).boundingBox()).toEqual(before);
  await page.keyboard.press('Escape');
  await expect(heading('Commit message')).toBeFocused();
});

test('the log of all repositories has the same View options', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 360 });
  const params = new URLSearchParams({ theme: 'dark-modern', session: randomUUID() });
  for (const repo of [copyDemo(), copyDemo()]) params.append('repo', repo);
  await page.goto(`/?${params}`);
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await page.getByRole('button', { name: 'New view' }).click();
  await entry(page, /^All repositories/).click();
  await optionsButton(page).click();
  expect(await whole(menus(page))).toBe(true);
  await choice(page, 'Hide merge commits').click();
  await expect(choice(page, 'Hide merge commits')).toBeChecked();
  await entry(page, /^Columns/).click();
  await choice(page, 'Files changed').click();
  await expect(entry(page, /^Columns/)).toHaveAccessibleName('Columns 4 on');
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('columnheader', { name: 'Files', exact: true })).toBeVisible();
  await expect(entry(page, /^Look/)).toBeVisible();
});

test('the Branches view keeps its options open too, and all in sight', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 360 });
  await open(page);
  await page.getByRole('button', { name: 'New view' }).click();
  await entry(page, /^Branches$/).click();
  const view = page.getByRole('tabpanel');
  await expect(view.getByRole('listbox', { name: 'Branches' })).toBeVisible();
  await optionsButton(page).click();
  expect(await whole(menus(page))).toBe(true);
  await entry(page, /^Columns/).click();
  expect(await whole(submenu(page, 'Columns'))).toBe(true);
  await choice(page, 'Author').click();
  await expect(entry(page, /^Author width/)).toBeDisabled();
  await choice(page, 'Remote').click();
  await expect(choice(page, 'Author')).not.toBeChecked();
  await expect(choice(page, 'Remote')).toBeChecked();
  await expect(view.getByRole('button', { name: /^Sort by author/ })).toHaveCount(0);
  await expect(view.getByRole('button', { name: /^Sort by remote/ })).toBeVisible();
  await entry(page, /^Reset columns/).click();
  await expect(menus(page)).toHaveCount(0);
  await expect(view.getByRole('button', { name: /^Sort by author/ })).toBeVisible();

  // The menu of its headings as well; its own heading gone, the focus goes to another.
  await view.getByRole('button', { name: /^Sort by author/ }).focus();
  await page.keyboard.press('Shift+F10');
  await choice(page, 'Author').click();
  await expect(choice(page, 'Author')).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(view.getByRole('button', { name: /^Sort by branch/ })).toBeFocused();
});
