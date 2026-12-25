import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEMO_REMOTE, harnessUrl } from './paths';
import {
  branchButton,
  conflictRow,
  copyDemo,
  drag,
  fileButton,
  git,
  graphRow,
  graphRows,
  historyEditor,
  planRow,
  repoButton,
  resolveFile,
} from './support';

/*
 * What a menu acts on stays clear of the tint while the menu is open: the row, every row chosen
 * with it, a pill, a heading or a tab.
 */

test.use({ viewport: { width: 1400, height: 800 }, reducedMotion: 'reduce' });

const menu = (page: Page) => page.locator('[data-lf-menu]');

interface Opening {
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly bottom: number;
}

/** The openings in the tint (their path as `useOpener` writes it), from the top. */
async function openings(page: Page): Promise<Opening[]> {
  const path = await page
    .locator('[data-host]')
    .evaluate((app) =>
      (app as unknown as { style: { getPropertyValue(name: string): string } }).style.getPropertyValue(
        '--lf-popup-clip',
      ),
    );
  const number = '(-?[\\d.e-]+)';
  const corner = `a${number} \\S+ 0 0 1 \\S+ [^hvZ]+`;
  const side = (way: string) => `${way}${number}${corner}`;
  const box = new RegExp(`M${number} ${number}${side('h')}${side('v')}${side('h')}${side('v')}Z`, 'g');
  return [...path.matchAll(box)].map((match) => {
    const [x, y, width, topRight, height, bottomRight, , , , topLeft] = match.slice(1).map(Number) as [
      ...[x: number, y: number, width: number, topRight: number, height: number, bottomRight: number],
      ...[back: number, bottomLeft: number, up: number, topLeft: number],
    ];
    return {
      x: x - topLeft,
      y,
      right: x + width + topRight,
      bottom: y + topRight + height + bottomRight,
    };
  });
}

/** Expects the openings to be these elements, those next to each other in one group. */
async function expectClear(page: Page, ...groups: readonly (Locator | readonly Locator[])[]): Promise<void> {
  await expect(async () => {
    const wanted = await Promise.all(
      groups.map(async (group) => {
        const rows = Array.isArray(group) ? (group as Locator[]) : [group as Locator];
        const boxes = await Promise.all(rows.map(async (row) => (await row.boundingBox())!));
        return {
          x: Math.min(...boxes.map((box) => box.x)),
          y: Math.min(...boxes.map((box) => box.y)),
          right: Math.max(...boxes.map((box) => box.x + box.width)),
          bottom: Math.max(...boxes.map((box) => box.y + box.height)),
        };
      }),
    );
    const found = await openings(page);
    expect(found).toHaveLength(wanted.length);
    for (const [index, box] of wanted.entries()) {
      const opening = found[index]!;
      expect(Math.abs(opening.x - box.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(opening.y - box.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(opening.bottom - box.bottom)).toBeLessThanOrEqual(1);
      // It ends at the list's scrollbar.
      expect(opening.right).toBeLessThanOrEqual(box.right + 1);
      expect(opening.right).toBeGreaterThanOrEqual(box.right - 18);
    }
  }).toPass({ timeout: 5_000 });
}

/** Opens an element's menu with a right click, checks what stays clear, and closes it. */
async function rightClick(page: Page, target: Locator, clear: Locator = target): Promise<void> {
  await target.click({ button: 'right' });
  await expect(menu(page)).toHaveCount(1);
  await expectClear(page, clear);
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  expect(await openings(page)).toEqual([]);
}

/** The same with Shift+F10, on what a click made the current one. */
async function menuKey(page: Page, clear: Locator): Promise<void> {
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toHaveCount(1);
  await expectClear(page, clear);
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
}

test('a commit stays clear, and all the commits selected with it', async ({ page }) => {
  await page.goto(harnessUrl());
  const row = (subject: string) => graphRow(page, subject);
  await rightClick(page, row('Improve README'));
  await menuKey(page, row('Improve README'));

  // Next to each other they are one opening, apart one each.
  await row('Improve README').click();
  await row('Show recent searches').click({ modifiers: ['Shift'] });
  await row('Update dependencies').click({ button: 'right' });
  await expectClear(page, [row('Improve README'), row('Update dependencies'), row('Show recent searches')]);
  await page.keyboard.press('Escape');
  await row('Add city search box').click({ modifiers: ['ControlOrMeta'] });
  await row('Show recent searches').click({ button: 'right' });
  await expectClear(
    page,
    [row('Improve README'), row('Update dependencies'), row('Show recent searches')],
    row('Add city search box'),
  );
  await page.keyboard.press('Escape');

  // Another commit's menu is its own, and a pill's is the branch's: not its commit's.
  await rightClick(page, row('Polish dashboard layout'));
  const pill = row('Show recent searches').locator('[data-lf-opener]').first();
  await rightClick(page, pill);
  await pill.click();
  await expectClear(page, pill);
});

test('of the repository and its branch, the half that was pressed stays clear', async ({ page }) => {
  await page.goto(harnessUrl());
  for (const half of [repoButton(page), branchButton(page)]) {
    await half.click();
    await expect(page.locator('[data-lf-menu], [data-lf-picker]')).toHaveCount(1);
    await expectClear(page, half);
    await page.keyboard.press('Escape');
    await expect(half).toBeFocused();
  }
});

test('the opening follows its commit as the graph scrolls, and goes with it', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 300 });
  await page.goto(harnessUrl());
  const row = graphRow(page, 'Update dependencies');
  await row.click({ button: 'right' });
  await expectClear(page, row);
  const list = (await graphRows(page).first().locator('..').boundingBox())!;
  const { y, bottom } = (await openings(page))[0]!;
  // The pointer beside the menu, over the rows.
  await page.mouse.move(list.x + 40, list.y + list.height - 10);
  await page.mouse.wheel(0, 30);
  await expect.poll(async () => (await openings(page))[0]!.y).toBeLessThan(y);
  await expectClear(page, row);
  // Cut at the edge of the list, then gone: the row's element shows another commit by then.
  await expect(async () => {
    await page.mouse.wheel(0, 8);
    const [opening] = await openings(page);
    expect(opening!.y).toBe(list.y);
    expect(opening!.bottom - opening!.y).toBeLessThan(bottom - y);
  }).toPass({ intervals: [100] });
  await page.mouse.wheel(0, 400);
  await expect.poll(() => openings(page)).toEqual([]);
  await expect(menu(page)).toHaveCount(1);
  await page.mouse.wheel(0, -2000);
  await expectClear(page, row);
});

test('the opening stays with its commit when another one arrives', async ({ page }) => {
  const repo = copyDemo();
  await page.goto(harnessUrl({ repo }));
  const row = graphRow(page, 'Update dependencies');
  await row.click({ button: 'right' });
  await expectClear(page, row);
  const before = (await openings(page))[0]!;
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Arrived meanwhile');
  await expect(graphRow(page, 'Arrived meanwhile')).toBeVisible();
  await expect.poll(async () => (await openings(page))[0]!.y).toBeGreaterThan(before.y);
  await expectClear(page, row);
  await expect(menu(page)).toHaveCount(1);
});

test('the opening stays with a branch whose pill is drawn anew meanwhile', async ({ page }) => {
  const repo = copyDemo();
  await page.goto(harnessUrl({ repo }));
  const pill = graphRow(page, 'Show recent searches').locator('[data-lf-opener]').first();
  await pill.click({ button: 'right' });
  await expectClear(page, pill);
  const drawn = await pill.elementHandle();
  const before = (await openings(page))[0]!;
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Arrived meanwhile');
  await expect.poll(async () => (await openings(page))[0]?.y ?? 0).toBeGreaterThan(before.y);
  // Another element by now, of the same branch.
  expect(await drawn!.evaluate((element) => element.isConnected)).toBe(false);
  await expectClear(page, pill);
});

test('after a drop, what was dropped and the commit it was dropped on stay clear', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo() }));
  // Another commit is selected: the menu is not about it.
  await graphRow(page, 'Polish dashboard layout').click();
  const pill = graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true });
  const target = graphRow(page, 'Add dark mode');
  // Pills are drawn anew as what is known of their commits arrives: measured once they are there.
  let from = { x: 0, y: 0 };
  await expect(async () => {
    from = (await pill.boundingBox({ timeout: 500 }))!;
    expect(from).not.toBeNull();
  }).toPass();
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(from.x + 22, from.y + 10, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(menu(page)).toHaveCount(1);
  await expectClear(page, target, graphRow(page, 'Show recent searches').locator('[data-lf-key]').first());
  await page.keyboard.press('Escape');

  await drag(page, 'Polish dashboard layout', 'Improve README');
  await expect(menu(page)).toHaveCount(1);
  await expectClear(page, graphRow(page, 'Improve README'), graphRow(page, 'Polish dashboard layout'));
});

test('of the files git stopped on, the one to resolve stays clear, or all that are open', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const files = ['README.md', 'src/dashboard.css', 'src/forecast.ts'];
  for (const branch of ['feature/layout', 'main']) {
    git(repo, 'checkout', '-q', ...(branch === 'main' ? [branch] : ['-b', branch]));
    for (const file of files) writeFileSync(join(repo, file), `${branch}\n`);
    git(repo, 'commit', '-q', '-am', `Rewrite on ${branch}`);
  }
  expect(() => git(repo, 'merge', 'feature/layout')).toThrow();
  await page.goto(harnessUrl({ repo }));
  const [first, second, third] = files.map((file) => conflictRow(page, file)) as [Locator, Locator, Locator];
  await second.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expectClear(page, second);
  await page.keyboard.press('Escape');
  await rightClick(page, third);

  // The button for all is about those still open, and is clear itself.
  const all = page.getByRole('button', { name: 'Resolve all' });
  await all.click();
  await expectClear(page, all, [first, second, third]);
  await page.keyboard.press('Escape');
  await resolveFile(page, files[1]!, 'Keep main');
  await expect(second).toContainText('main’s version');
  await all.click();
  await expectClear(page, all, first, third);
});

test('rows of the branches pane, headings, tabs and files stay clear', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'worktree', 'add', '-q', join(repo, '..', 'second'), 'feature/login');
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Improve README')).toBeVisible();
  const pane = page.getByRole('complementary', { name: 'Branches' });
  const item = (name: string | RegExp) => pane.getByRole('treeitem', { name }).first();
  await rightClick(page, item(/^Branches/));
  await rightClick(page, item(/^hotfix\/timezone/));
  await menuKey(page, item(/^hotfix\/timezone/));
  await item(/^Stashes/).click();
  await rightClick(page, pane.getByRole('treeitem').last());
  await rightClick(page, pane.getByTitle(/second/).last());

  await rightClick(page, page.getByRole('tab', { name: 'main' }).first());
  const heading = (column: string) => page.getByRole('grid').locator(`[data-column="${column}"]`).first();
  await rightClick(page, heading('date'));
  // Over the lanes, the menu is about all the columns.
  const message = (await heading('message').boundingBox())!;
  await page.mouse.click(message.x - 12, message.y + 8, { button: 'right' });
  await expectClear(page, heading('message').locator('..'));
  await page.keyboard.press('Escape');
  await rightClick(page, page.getByRole('button', { name: /details \(right-click/ }));

  // A file's row: its button, with what is beside it.
  await graphRow(page, 'Update dependencies').click();
  const file = fileButton(page, /package\.json/).first();
  await rightClick(page, file, file.locator('..'));
  await file.focus();
  await menuKey(page, file.locator('..'));
});

test('a heading held at the top of the branches pane stays clear, and what shows of a row under it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 330 });
  const repo = copyDemo();
  for (let n = 10; n < 40; n++) git(repo, 'update-ref', `refs/remotes/origin/release-${n}`, 'HEAD');
  await page.goto(harnessUrl({ repo }));
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  const origin = tree.getByRole('treeitem', { name: /^origin/ });
  await expect(origin).toBeAttached();
  // The remote's own place goes above the top, and its second row half under the heading.
  await tree.evaluate((list) => {
    interface Box {
      scrollTop: number;
      getBoundingClientRect(): { top: number };
      querySelector(selector: string): Box;
    }
    const box = list as unknown as Box;
    const heading = box.querySelector('[id^="branch-row-remote:origin:"][aria-level="1"]');
    box.scrollTop += heading.getBoundingClientRect().top - box.getBoundingClientRect().top + 33;
  });
  const at = (await tree.boundingBox())!;
  await expect.poll(async () => (await origin.boundingBox())!.y).toBe(at.y);
  await rightClick(page, origin);

  await page.mouse.click(at.x + 80, at.y + 27, { button: 'right' });
  await expect(menu(page)).toHaveCount(1);
  await expect(async () => {
    const [opening, ...others] = await openings(page);
    expect(others).toEqual([]);
    expect(Math.round(opening!.y - at.y)).toBe(22);
    expect(Math.round(opening!.bottom - opening!.y)).toBe(11);
  }).toPass({ timeout: 5_000 });
});

test('rows of the Branches view stay clear, one or several', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 320 });
  await page.goto(harnessUrl());
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Branches/ }).click();
  const rows = page.getByRole('listbox', { name: /Branches/i }).getByRole('option');
  await expect(rows.nth(4)).toBeVisible();
  const at = { position: { x: 60, y: 10 } };
  await rows.nth(1).click({ button: 'right', ...at });
  await expectClear(page, rows.nth(1));
  await page.keyboard.press('Escape');
  await menuKey(page, rows.nth(1));
  await rows.nth(3).click({ modifiers: ['ControlOrMeta'], ...at });
  await rows.nth(3).click({ button: 'right', ...at });
  await expectClear(page, rows.nth(1), rows.nth(3));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+F10');
  await expectClear(page, rows.nth(1), rows.nth(3));
  await page.keyboard.press('Escape');
  const headings = page.getByRole('toolbar', { name: 'Columns' });
  await rightClick(page, headings.locator('[data-column]').first());
  // Beside the headings, the menu is about all of them.
  await headings.click({ button: 'right', position: { x: 2, y: 10 } });
  await expectClear(page, headings);
});

test('branches that are not fetched stay clear, one or several', async ({ page }) => {
  const repo = copyDemo();
  const origin = join(dirname(repo), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', DEMO_REMOTE, origin]);
  for (const name of ['add-tiles', 'fix-login', 'old-map', 'try-wind', 'use-cache'])
    git(origin, 'branch', `carol/${name}`, 'main');
  git(repo, 'remote', 'set-url', 'origin', origin);
  git(repo, 'remote', 'set-branches', 'origin', 'main');
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Branches/ }).click();
  await page.getByRole('textbox', { name: 'Search the branches by name' }).fill('carol');
  const list = page.getByRole('listbox', { name: 'Branches' });
  await list.getByRole('option', { name: /^Look among the branches of origin/ }).click();
  const row = (name: string) => list.getByRole('option', { name: new RegExp(`^carol/${name}(,|$)`) });
  await rightClick(page, row('fix-login'));
  await menuKey(page, row('fix-login'));

  await row('old-map').click({ modifiers: ['Shift'] });
  await row('use-cache').click({ modifiers: ['ControlOrMeta'] });
  const all = [[row('fix-login'), row('old-map')], row('use-cache')];
  await row('old-map').click({ button: 'right' });
  await expect(menu(page)).toContainText('3 branches');
  await expectClear(page, ...all);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+F10');
  await expectClear(page, ...all);
  await page.keyboard.press('Escape');
  // Another one's menu is its own.
  await rightClick(page, row('add-tiles'));
});

test('in the history editor, the commits an action is for stay clear', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo() }));
  await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await expect(historyEditor(page)).toBeVisible();
  const row = (subject: string) => planRow(page, subject);
  await rightClick(page, row('Update dependencies'));
  await row('Improve README').click({ modifiers: ['ControlOrMeta'] });
  // From the action's chip as well: it changes the action of both.
  await row('Improve README').locator('[data-chip]').click();
  await expect(menu(page)).toHaveCount(1);
  await expect(row('Improve README').locator('[data-chip]')).toHaveAttribute('data-lf-open', '');
  await expectClear(page, [row('Improve README'), row('Update dependencies')]);
});
