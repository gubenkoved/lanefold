import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, repoButton } from './support';

/* The open views in one row, wide or narrow: what gives way, and how those out of sight are reached. */

const row = (page: Page) => page.getByRole('tablist', { name: 'Views' });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const newView = (page: Page) => page.getByRole('button', { name: 'New view' });
const openTabs = (page: Page) => page.getByRole('button', { name: /out of sight/ });
const front = (page: Page) => page.getByRole('tab', { selected: true });
const box = async (target: Locator) => (await target.boundingBox())!;

/** Opens the demo with its three tabs, or with four more and Reflog in front; no pointer on them. */
async function open(page: Page, tabs: 3 | 7): Promise<string> {
  await page.setViewportSize({ width: 1400, height: 420 });
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  // They are part of the bar, and take from the tabs' room.
  await expect(page.getByRole('button', { name: '1 stash: show the list' })).toBeVisible();
  if (tabs === 7) {
    for (const [index, name] of [/^Branches/, /^Stashes/, /^Reflog/, /^Statistics/].entries()) {
      await newView(page).click();
      await page.getByRole('menuitem', { name }).click();
      await expect(page.getByRole('tab')).toHaveCount(4 + index);
    }
    await tab(page, 'Reflog').click();
  }
  await page.mouse.move(5, 400);
  return repo;
}

interface Shown {
  /** Tabs whole in sight. */
  readonly whole: string[];
  /** Whether each tab shows its icon. */
  readonly icons: boolean[];
  /** How many tabs the button counts. */
  readonly hidden: number;
}

/** What is used of the DOM's types, which the test project does not have. */
interface Drawn {
  readonly textContent: string;
  readonly parentElement: Drawn;
  readonly offsetWidth: number;
  getBoundingClientRect(): { left: number; right: number };
  querySelector(selector: string): Drawn | null;
  querySelectorAll(selector: string): Iterable<Drawn>;
}

/** What the row shows once it has settled at a width. */
async function shownAt(page: Page, width: number): Promise<Shown> {
  await page.setViewportSize({ width, height: 420 });
  const read = () =>
    row(page).evaluate((element): Shown => {
      const list = element as unknown as Drawn;
      const strip = list.parentElement.getBoundingClientRect();
      const tabs = [...list.querySelectorAll('[role="tab"]')];
      const whole = tabs.filter((tab) => {
        const place = tab.getBoundingClientRect();
        return place.left >= strip.left - 1 && place.right <= strip.right + 1;
      });
      const button = list.parentElement.parentElement.querySelector('[aria-label*="out of sight"]');
      return {
        whole: whole.map((tab) => tab.textContent),
        icons: tabs.map((tab) => tab.querySelector('.codicon:not(.codicon-close)')!.offsetWidth > 0),
        hidden: Number(button?.textContent ?? 0),
      };
    });
  let last = await read();
  await expect
    .poll(async () => {
      const before = JSON.stringify(last);
      last = await read();
      return JSON.stringify(last) === before;
    })
    .toBe(true);
  return last;
}

/** The room of the tabs and the buttons beside them. */
const room = async (page: Page) => (await box(row(page).locator('../..'))).width;

/** The widest window, in steps of ten pixels, that has no room for the icons of the tabs. */
async function firstWithoutIcons(page: Page): Promise<number> {
  for (let width = 1200; width > 700; width -= 10)
    if (!(await shownAt(page, width)).icons.includes(true)) return width;
  throw new Error('The icons never went');
}

for (const tabs of [3, 7] as const)
  test(`${tabs} tabs: never fewer whole in sight than with room kept for close buttons`, async ({ page }) => {
    await open(page, tabs);
    const names = await page.getByRole('tab').allTextContents();
    // A tab kept 24 px for its close button, and stood 42 px from the next: 23 px more than now.
    const widths = await Promise.all(names.map(async (name) => (await box(tab(page, name))).width + 23));
    const before = (space: number): number => {
      const starts = widths.map((_, index) =>
        widths.slice(0, index).reduce((sum, width) => sum + width + 2, 0),
      );
      const last = names.indexOf(tabs === 7 ? 'Reflog' : 'All');
      const total = starts.at(-1)! + widths.at(-1)!;
      const from = total <= space ? 0 : Math.max(0, starts[last]! + widths[last]! - space);
      return starts.filter((start, index) => start >= from && start + widths[index]! <= from + space).length;
    };
    for (const width of [1000, 900, 800, 720, 700, 640, 600, 560]) {
      const shown = await shownAt(page, width);
      expect(shown.whole.length, `at ${width}`).toBeGreaterThanOrEqual(before(await room(page)));
      expect(shown.whole, `at ${width}`).toContain(tabs === 7 ? 'Reflog' : 'All');
      expect(shown.whole.length + shown.hidden, `at ${width}`).toBe(tabs);
      // New view stays, clear of what comes after it.
      const add = await box(newView(page));
      const after = await box(page.getByRole('button', { name: '1 stash: show the list' }));
      expect(add.x + add.width, `at ${width}`).toBeLessThan(after.x);
    }
  });

test('the icons of the tabs go and come back at the same width, all at once', async ({ page }) => {
  await open(page, 7);
  const look = async (width: number) => {
    const { icons, hidden } = await shownAt(page, width);
    expect(new Set(icons).size, `at ${width}`).toBe(1);
    return { icons: icons[0], crowded: hidden > 0 };
  };
  const widths = Array.from({ length: 16 }, (_, step) => 1200 - step * 40);
  const narrower = [];
  for (const width of widths) narrower.push(await look(width));
  expect(narrower[0]).toEqual({ icons: true, crowded: false });
  expect(narrower.at(-1)).toEqual({ icons: false, crowded: true });
  const wider = [];
  for (const width of widths.toReversed()) wider.unshift(await look(width));
  expect(wider).toEqual(narrower);
});

test('the close button comes over the end of a name, and not over a short one', async ({ page }) => {
  await open(page, 7);
  const close = (name: string) => tab(page, name).locator('.codicon-close').locator('..');
  const stashes = await box(tab(page, 'Stashes'));
  await expect(close('Stashes')).toHaveCSS('opacity', '0');
  await tab(page, 'Stashes').hover();
  await expect(close('Stashes')).toHaveCSS('opacity', '1');
  expect(await box(tab(page, 'Stashes'))).toEqual(stashes);
  await close('Stashes').click();
  await expect(tab(page, 'Stashes')).toHaveCount(0);
  await expect(tab(page, 'Reflog')).toHaveAttribute('aria-selected', 'true');

  // Without its icon, “All” is too short for one: the middle button closes it, or Delete.
  await page.mouse.move(5, 400);
  await shownAt(page, 700);
  const names = page.getByRole('tab');
  await openTabs(page).click();
  await page.getByRole('menuitemcheckbox', { name: 'All' }).click();
  await tab(page, 'All').hover();
  await expect(close('All')).toBeHidden();
  await tab(page, 'All').click({ button: 'middle' });
  await expect(names).toHaveText(['main', 'Branches', 'Reflog', 'Statistics', 'Console']);
  await expect(tab(page, 'main')).toHaveAttribute('aria-selected', 'true');
});

test('nothing moves under the pointer that closes tabs', async ({ page }) => {
  await open(page, 7);
  // One tab less has room for icons here.
  await page.setViewportSize({ width: await firstWithoutIcons(page), height: 420 });
  const icon = tab(page, 'main').locator('.codicon-target');
  await expect(icon).toBeHidden();
  const main = await box(tab(page, 'main'));
  const stashes = await box(tab(page, 'Stashes'));
  await page.mouse.move(stashes.x + stashes.width - 8, stashes.y + 12);
  await page.mouse.down();
  await page.mouse.up();
  await expect(tab(page, 'Stashes')).toHaveCount(0);
  await expect.poll(async () => (await box(tab(page, 'Reflog'))).x).toBeCloseTo(stashes.x, 0);
  expect(await box(tab(page, 'main'))).toEqual(main);
  await expect(icon).toBeHidden();
  // The icons come back once the pointer has left.
  await page.mouse.move(5, 400);
  await expect(icon).toBeVisible();
});

test('tabs out of sight are counted, and listed with the others', async ({ page }) => {
  await open(page, 7);
  const { hidden, whole } = await shownAt(page, 700);
  expect(whole).not.toContain('All');
  await expect(openTabs(page)).toHaveAccessibleName(`${hidden} tabs out of sight: show the list`);

  // From the keyboard, as other menus: the check is on the tab in front.
  await openTabs(page).focus();
  await page.keyboard.press('Enter');
  const list = page.getByRole('menu');
  await expect(list.getByRole('menuitemcheckbox')).toHaveText(await page.getByRole('tab').allTextContents());
  await expect(list.getByRole('menuitemcheckbox', { checked: true })).toHaveText('Reflog');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(openTabs(page)).toBeFocused();

  // The first one is out of sight: chosen, it is in front, whole and has the focus.
  await page.keyboard.press('Enter');
  await expect(list).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(front(page)).toHaveText('All');
  await expect(front(page)).toBeFocused();
  await expect(front(page)).toBeInViewport({ ratio: 1 });

  // The arrow keys go on from there, and bring each tab into sight; End brings the last one.
  for (const name of ['main', 'Branches', 'Stashes', 'Reflog', 'Statistics', 'Console', 'All']) {
    await page.keyboard.press('ArrowRight');
    await expect(front(page)).toHaveText(name);
    await expect(front(page)).toBeFocused();
    await expect.poll(async () => (await shownAt(page, 700)).whole).toContain(name);
  }
  // Moved past the others with Alt, a tab stays in sight too.
  for (let step = 0; step < 6; step++) await page.keyboard.press('Alt+ArrowRight');
  await expect(page.getByRole('tab').last()).toHaveText('All');
  await expect(front(page)).toBeFocused();
  await expect.poll(async () => (await shownAt(page, 700)).whole).toContain('All');

  // A wheel scrolls the row, and leaves what is in front.
  await tab(page, 'Console').hover();
  await page.mouse.wheel(0, -1000);
  await expect.poll(async () => (await shownAt(page, 700)).whole).toContain('main');
  await expect(front(page)).toHaveText('All');
});

test('a tab is dragged past the end of a row that scrolls', async ({ page }) => {
  await open(page, 7);
  await tab(page, 'All').click();
  await shownAt(page, 700);
  const from = await box(tab(page, 'All'));
  const strip = await box(row(page).locator('..'));
  const end = strip.x + strip.width - 4;
  await page.mouse.move(from.x + 12, from.y + 12);
  await page.mouse.down();
  for (let x = from.x + 12; x < end; x += 6) await page.mouse.move(x, from.y + 12);
  // Held near the end, the row scrolls on.
  await expect
    .poll(async () => {
      for (let step = 0; step < 6; step++) await page.mouse.move(end + step / 2, from.y + 12);
      return page.getByRole('tab').last().textContent();
    })
    .toBe('All');
  await page.mouse.up();
  await expect(front(page)).toHaveText('All');
  await expect.poll(async () => (await shownAt(page, 700)).whole).toContain('All');
  await expect(page.getByRole('tab')).toHaveText([
    'main',
    'Branches',
    'Stashes',
    'Reflog',
    'Statistics',
    'Console',
    'All',
  ]);
});

test('a long branch name gives way to the tab in front, the repository’s name does not', async ({ page }) => {
  const repo = await open(page, 7);
  const branch = 'docs/onboarding-for-people-who-never-used-this';
  git(repo, 'switch', '-q', '-c', branch);
  await expect(tab(page, branch)).toBeVisible();
  for (const width of [700, 640, 600, 560]) {
    expect((await shownAt(page, width)).whole, `at ${width}`).toContain('Reflog');
    const name = repoButton(page).getByText('aurora');
    // Not a letter of it is cut.
    const [shown, whole] = await name.evaluate((element) => {
      const { clientWidth, scrollWidth } = element as unknown as Record<string, number>;
      return [clientWidth, scrollWidth];
    });
    expect(shown, `at ${width}`).toBe(whole);
  }
  // The history of that branch in front: as much of its name as there is room for.
  await openTabs(page).click();
  await page.getByRole('menuitemcheckbox', { name: branch }).click();
  await expect.poll(async () => (await shownAt(page, 600)).whole).toContain(branch);
});

test.describe('with fingers', () => {
  test.use({ hasTouch: true });

  test('the tab in front has its close button in sight', async ({ page }) => {
    await open(page, 7);
    const close = (name: string) => tab(page, name).locator('.codicon-close');
    await expect(close('Reflog')).toBeVisible();
    // The end of another name chooses that tab.
    const stashes = await box(tab(page, 'Stashes'));
    await page.touchscreen.tap(stashes.x + stashes.width - 6, stashes.y + 12);
    await expect(front(page)).toHaveText('Stashes');
    await expect(page.getByRole('tab')).toHaveCount(7);
    await expect(close('Reflog')).toBeHidden();
    await close('Stashes').tap();
    await expect(page.getByRole('tab')).toHaveCount(6);
    // One too short for the pointer’s button has it as well.
    await shownAt(page, 700);
    await openTabs(page).tap();
    await page.getByRole('menuitemcheckbox', { name: 'All' }).tap();
    await close('All').tap();
    await expect(tab(page, 'All')).toHaveCount(0);
  });
});
