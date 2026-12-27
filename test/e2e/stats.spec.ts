import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_REPO, harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow } from './support';

async function openStats(page: Page, repo = DEMO_REPO) {
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Statistics/ }).click();
  await expect(page.getByRole('tab', { name: /Statistics/ })).toHaveAttribute('aria-selected', 'true');
  return page.getByRole('tabpanel', { name: 'Statistics' });
}

async function choose(page: Page, control: string, option: string) {
  await page.getByRole('button', { name: new RegExp('^' + control + ':') }).click();
  await page.getByRole('menuitemcheckbox', { name: option, exact: true }).click();
}

/** A summary group, by its label. */
const tile = (page: Page, label: string) =>
  page.locator('dl > div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) });

const contributors = (page: Page) => page.getByRole('listbox', { name: 'Contributors' });

/** The log search's box: its text is the match count. */
const searchStatus = (page: Page) =>
  page.getByRole('textbox', { name: /Search commits/ }).locator('xpath=..');

test('Statistics opens from "New view" and sums up the history', async ({ page }) => {
  const view = await openStats(page);
  await expect(tile(page, 'Commits')).toContainText('15');
  await expect(tile(page, 'Commits')).toHaveAttribute('title', /2 merges/);
  await expect(tile(page, 'Commits')).toContainText('4 contributors');
  // Lines are counted in the background: the numbers follow.
  await expect(tile(page, 'Lines changed')).toContainText('+55');
  await expect(tile(page, 'Lines changed')).toContainText('−7');
  await expect(tile(page, 'Files changed')).toContainText('12');
  await expect(tile(page, 'Active days')).toContainText('15');
  await expect(tile(page, 'Active days')).toHaveAttribute('title', /5 months/);
  await expect(tile(page, 'Files changed')).toContainText('2 lines');

  const options = contributors(page).getByRole('option');
  await expect(options).toHaveCount(4);
  await expect(options.first()).toContainText('Alice Archer');
  await expect(
    view.getByRole('listbox', { name: 'Files changed most often' }).getByRole('option').first(),
  ).toContainText('forecast.ts');
  await expect(view.getByRole('list', { name: 'Languages' })).toContainText('TypeScript');

  // There is one Statistics tab: choosing it again shows that one.
  await page.getByRole('tab', { name: /Console/ }).click();
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Statistics/ }).click();
  await expect(page.getByRole('tab', { name: /Statistics/ })).toHaveCount(1);
  await expect(page.getByRole('tab', { name: /Statistics/ })).toHaveAttribute('aria-selected', 'true');

  // All branches: the two open branches' five commits too.
  await choose(page, 'History', 'All branches');
  await expect(tile(page, 'Commits')).toContainText('20');

  // A bar of the activity chart opens that week's commits in the log.
  await choose(page, 'History', 'main');
  await expect(tile(page, 'Commits')).toContainText('15');
  await view
    .getByRole('group', { name: 'Commits per week' })
    .getByRole('button', { name: /^Week of Jan 1, 2024: 2 commits/ })
    .click();
  await expect(page.getByRole('tab', { name: 'Week of Jan 1, 2024' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('textbox', { name: /Search commits/ })).toHaveValue(
    'authored:2024-01-01..2024-01-07',
  );
  await expect(searchStatus(page)).toHaveText('2');
});

test('filters to an author and back; their commits open in the log', async ({ page }) => {
  const view = await openStats(page);
  await contributors(page)
    .getByRole('option', { name: /^Carol Chen/ })
    .click();
  const about = view.getByRole('button', { name: 'Contributor: Carol Chen' });
  await expect(about).toHaveAttribute('title', /4 commits .*Feb 2 – Jun 10, 2024/s);
  await expect(tile(page, 'Commits')).toContainText('4');
  await expect(tile(page, 'Commits')).toContainText('27% of commits');
  // Every contributor stays listed; Carol is the one shown.
  await expect(contributors(page).getByRole('option')).toHaveCount(4);
  await expect(contributors(page).getByRole('option', { name: /^Carol Chen/ })).toHaveAttribute(
    'aria-current',
    'true',
  );

  // The filter is saved with the tab.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Contributor: Carol Chen' })).toBeVisible();

  await page.getByRole('button', { name: 'Show commits' }).click();
  await expect(page.getByRole('tab', { name: 'Carol Chen' })).toHaveAttribute('aria-selected', 'true');
  const search = page.getByRole('textbox', { name: /Search commits/ });
  await expect(search).toHaveValue('contributor:"Carol Chen"');
  await expect(searchStatus(page)).toHaveText('4');

  await page.getByRole('tab', { name: /Statistics/ }).click();
  await about.click();
  await page.getByRole('option', { name: 'All contributors' }).click();
  await expect(view.getByRole('button', { name: 'Contributor: All contributors' })).toBeVisible();
  await expect(tile(page, 'Commits')).toContainText('15');
});

test('combines contributors from the picker and rows, including in the log', async ({ page }) => {
  const view = await openStats(page);
  await expect(tile(page, 'Lines changed')).toContainText('+55');
  const control = view.getByRole('button', { name: /^Contributor:/ });
  await control.click();
  const picker = page.getByRole('dialog', { name: 'Contributors' });
  const find = picker.getByRole('combobox');
  await find.fill('alice@example.com');
  await expect(picker.getByRole('option')).toHaveAccessibleName(/Alice Archer.*alice@example.com/);
  await find.press('Enter');
  await expect(tile(page, 'Commits')).toContainText('47% of commits');
  await find.fill('carol');
  await picker.getByRole('option', { name: /Carol Chen/ }).click();
  await expect(tile(page, 'Commits')).toContainText('73% of commits');
  await expect(control).toHaveAccessibleName('Contributor: 2 contributors');
  await page.keyboard.press('Escape');
  await expect(contributors(page).getByRole('option', { selected: true })).toHaveCount(2);
  await page.reload();
  await expect(tile(page, 'Commits')).toContainText('73% of commits');
  await view.getByRole('button', { name: 'Show commits' }).click();
  await expect(searchStatus(page)).toHaveText('11');
  await page.getByRole('tab', { name: /Statistics/ }).click();
  await choose(page, 'Activity interval', 'Monthly');
  await view.getByRole('button', { name: /^February 2024: 4 commits/ }).click();
  await expect(searchStatus(page)).toHaveText('4');
  await page.getByRole('tab', { name: /Statistics/ }).click();
  const rows = contributors(page).getByRole('option');
  await rows.first().click();
  await expect(control).toHaveAccessibleName('Contributor: Carol Chen');
  await rows.first().click();
  await expect(tile(page, 'Commits')).toContainText('73% of commits');
  await choose(page, 'Time range', 'Last 30 days');
  await expect(view.getByRole('heading', { name: /No commits by the selected contributors/ })).toBeVisible();
  await control.click();
  await expect(picker.getByRole('option', { selected: true })).toHaveCount(2);
  await picker.getByRole('option', { name: 'All contributors' }).click();
  await expect(control).toHaveAccessibleName('Contributor: All contributors');
});

test('activity markers stay anchored across months, peak and count changes', async ({ page }) => {
  const view = await openStats(page);
  await expect(tile(page, 'Lines changed')).toContainText('+55');
  await choose(page, 'Activity interval', 'Monthly');
  const bars = view.getByRole('group', { name: 'Commits per month' }).getByRole('button');
  const readout = view.getByRole('region', { name: 'Activity' }).locator('div[aria-hidden="true"][title]');
  for (const width of [1280, 350]) {
    await page.setViewportSize({ width, height: 800 });
    const positions = async (index: number, name: RegExp) => {
      await bars.nth(index).hover();
      await expect(readout.locator('strong')).toHaveText(name);
      return readout.locator('i').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y } = node.getBoundingClientRect();
          return [x, y];
        }),
      );
    };
    const peak = await positions(1, /Peak.*Feb/);
    expect(peak).toHaveLength(3);
    expect(await positions(4, /May/)).toEqual(peak);
    expect(await positions(5, /Jun/)).toEqual(peak);
  }
});

test('ranges count recent commits only, and follow new ones', async ({ page }) => {
  const repo = copyDemo();
  const view = await openStats(page, repo);
  await expect(tile(page, 'Commits')).toContainText('15');
  // The demo's history ends in 2024.
  await choose(page, 'Time range', 'Last 30 days');
  await expect(view.getByRole('heading', { name: 'No commits in the last 30 days.' })).toBeVisible();

  writeFileSync(join(repo, 'today.txt'), 'one\ntwo\n');
  git(repo, 'add', 'today.txt');
  git(
    repo,
    '-c',
    'user.name=Erin Example',
    '-c',
    'user.email=erin@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Work done today',
    // The demo has other changes staged: they stay out of it.
    '--',
    'today.txt',
  );
  await expect(tile(page, 'Commits')).toContainText('1');
  await expect(tile(page, 'Lines changed')).toContainText('+2');
  await expect(contributors(page).getByRole('option')).toHaveCount(1);
  await expect(contributors(page)).toContainText('Erin Example');

  await choose(page, 'Time range', 'All time');
  await expect(tile(page, 'Commits')).toContainText('16');
  await expect(contributors(page).getByRole('option')).toHaveCount(5);
});

test('lists keep their columns whatever the numbers: large ones short, whole on hover', async ({ page }) => {
  const repo = copyDemo();
  // Erin writes a large file, then removes most of it: numbers far wider than anyone else's.
  for (const [lines, message] of [
    [150_000, 'Generate a large file'],
    [10_000, 'Trim the large file'],
  ] as const) {
    writeFileSync(join(repo, 'generated.txt'), 'line\n'.repeat(lines));
    git(repo, 'add', 'generated.txt');
    git(
      repo,
      '-c',
      'user.name=Erin Example',
      '-c',
      'user.email=erin@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      message,
      // The demo has other changes staged: they stay out of it.
      '--',
      'generated.txt',
    );
  }
  await openStats(page, repo);
  const erin = contributors(page).getByRole('option', { name: /^Erin Example/ });
  await expect(erin).toHaveAccessibleName(/150,000 lines added, 140,000 removed/);
  const added = erin.getByText('+150K');
  await expect(added).toBeVisible();
  await expect(added).toHaveAttribute('title', '+150,000 −140,000 lines');
  await expect(erin.getByText('−140K')).toBeVisible();

  // Every row's bar starts and ends where the others' do, under the heading's.
  const bars = await contributors(page)
    .getByRole('option')
    .evaluateAll((rows) =>
      rows.map((row) => {
        const bar = row.children[2]!.getBoundingClientRect();
        return `${Math.round(bar.left)}:${Math.round(bar.width)}`;
      }),
    );
  expect(bars).toHaveLength(5);
  expect(new Set(bars).size).toBe(1);
  const heading = await contributors(page).evaluate(
    (list) => list.previousElementSibling!.children[1]!.getBoundingClientRect().left,
  );
  expect(Math.round(heading)).toBe(Number(bars[0]!.split(':')[0]));
});

test('the commit span fits multi-year histories in two and four columns', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'commit', '--allow-empty', '--date=2025-12-10T12:00:00Z', '-m', 'One more year');
  await openStats(page, repo);
  const span = tile(page, 'Active days');
  await expect(span).toHaveAttribute('title', /1 year, 11 months.*First commit.*2024.*Last commit.*2025/s);
  await expect(span).toContainText('2025');
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 680 });
    await expect(
      page
        .locator(`[data-layout="${width === 320 ? 'narrow' : 'wide'}"]`)
        .filter({ has: span })
        .first(),
    ).toBeVisible();
    expect(
      await span.locator('dt, dd').evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth)),
    ).toBe(true);
  }
});

test('centers the toolbar and dashboard together as the pane grows and scrolls', async ({ page }) => {
  const view = await openStats(page);
  const activity = view.getByRole('region', { name: 'Activity' });
  const title = view.getByText('Statistics', { exact: true });
  const show = view.getByRole('button', { name: 'Show commits' });
  await expect(tile(page, 'Lines changed')).toContainText('+55');
  for (const [width, height] of [
    [2202, 1350],
    [2202, 420],
    [1280, 1350],
  ] as const) {
    await page.setViewportSize({ width, height });
    const column = (await activity.boundingBox())!;
    const action = (await show.boundingBox())!;
    expect(column.width).toBe(Math.min(1680, width));
    expect(column.x).toBe((width - column.width) / 2);
    expect((await title.boundingBox())!.x).toBe(column.x + 20);
    expect(action.x + action.width).toBe(column.x + column.width - 20);
    expect((await tile(page, 'Commits').boundingBox())!.x).toBe(column.x);
    expect((await view.getByRole('region', { name: 'Hotspots' }).boundingBox())!.x).toBe(column.x);
  }
});

test('statistics notices gain margins and rounded corners only with room around the dashboard', async ({
  page,
}) => {
  const repo = copyDemo();
  git(repo, 'switch', '--detach', 'HEAD');
  const view = await openStats(page, repo);
  // Detached HEAD uses the same notice as partial line counts, even on a short history.
  const notice = view.locator('p').filter({ hasText: 'HEAD is detached' });
  await expect(notice).toBeVisible();
  for (const width of [350, 1280, 1680, 1700, 2202]) {
    await page.setViewportSize({ width, height: 700 });
    const centered = width >= 1700;
    const column = (await view.locator('dl').boundingBox())!;
    const box = (await notice.boundingBox())!;
    const inset = centered ? 20 : 0;
    expect(box.x).toBe(column.x + inset);
    expect(box.width).toBe(column.width - 2 * inset);
    if (centered) await expect(notice).not.toHaveCSS('border-radius', '0px');
    else await expect(notice).toHaveCSS('border-radius', '0px');
  }
});

test('fits a narrow panel', async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 800 });
  const view = await openStats(page);
  await expect(tile(page, 'Commits')).toContainText('15');
  // Nothing moves while the lines are counted: the toolbar's progress keeps its place.
  const shown = await tile(page, 'Commits').boundingBox();
  await expect(tile(page, 'Lines changed')).toContainText('+55');
  expect(await tile(page, 'Commits').boundingBox()).toEqual(shown);
  // Two tiles a row.
  const [first, second, third] = await Promise.all(
    ['Commits', 'Active days', 'Files changed'].map((label) => tile(page, label).boundingBox()),
  );
  expect(Math.abs(first!.y - second!.y)).toBeLessThan(2);
  expect(third!.y).toBeGreaterThan(first!.y + first!.height);
  // Nothing wider than the panel.
  const boxes = await Promise.all(
    (await view.locator('section, dl > div, button[aria-haspopup="menu"]').all()).map((element) =>
      element.boundingBox(),
    ),
  );
  expect(boxes.length).toBeGreaterThanOrEqual(10);
  for (const box of boxes) {
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(520);
  }
  await expect(contributors(page).getByRole('option').first()).toBeVisible();

  await page.setViewportSize({ width: 350, height: 800 });
  const control = view.getByRole('button', { name: /^Activity shows:/ });
  const interval = view.getByRole('button', { name: /^Activity interval:/ });
  const box = await control.boundingBox();
  expect(box!.y).toBe((await interval.boundingBox())!.y);
  await choose(page, 'Activity shows', 'Lines');
  await expect(control).toHaveAccessibleName('Activity shows: Lines');
  expect(await control.boundingBox()).toEqual(box);
});

test('a commit’s author opens the statistics filtered to them', async ({ page }) => {
  await page.goto(harnessUrl());
  await graphRow(page, 'Add dark mode toggle').click();
  await page
    .getByRole('complementary', { name: 'Commit details' })
    .getByRole('button', { name: 'Statistics for Carol Chen' })
    .click();
  await expect(page.getByRole('tab', { name: /Statistics/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Contributor: Carol Chen' })).toHaveAttribute(
    'title',
    /4 commits/,
  );
});

test('works from the keyboard', async ({ page }) => {
  const view = await openStats(page);
  await expect(tile(page, 'Commits')).toContainText('15');

  const ranges = view.getByRole('button', { name: 'Time range: All time' });
  await ranges.press('Enter');
  await expect(page.getByRole('menuitemcheckbox', { name: 'All time' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(ranges).toBeFocused();
  // The chart is one tab stop too, at the newest period; its numbers show on focus.
  const bars = view.getByRole('group', { name: 'Commits per week' }).getByRole('button');
  await expect(bars).toHaveCount(24);
  await expect(bars.last()).toHaveAttribute('tabindex', '0');
  await bars.last().focus();
  await page.keyboard.press('ArrowLeft');
  await expect(bars.nth(22)).toBeFocused();
  await expect(view.getByText('Week of Jun 3, 2024')).toBeVisible();

  // Lists: arrows move, Enter chooses.
  const list = contributors(page);
  await list.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(view.getByRole('button', { name: 'Contributor: Carol Chen' })).toBeVisible();
});

test('the Show Statistics command opens the view, or brings it back', async ({ page, request }) => {
  await page.goto(harnessUrl());
  // The tabs show once the page is connected: the host can send it commands.
  await expect(page.getByRole('tab').first()).toBeVisible();
  const command = () => request.get(debugUrl(page, 'command', { command: 'showStatistics' }));
  expect((await command()).status()).toBe(204);
  const tab = page.getByRole('tab', { name: /Statistics/ });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tile(page, 'Commits')).toContainText('15');

  // Again from another tab: the same tab comes back, no second one.
  await page.getByRole('tab').first().click();
  await expect(tab).toHaveAttribute('aria-selected', 'false');
  expect((await command()).status()).toBe(204);
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tab).toHaveCount(1);
});

test('Statistics lets a name or path borrow room from the bar and restores the split', async ({ page }) => {
  await page.setViewportSize({ width: 1450, height: 860 });
  const panel = await openStats(page);
  await expect(tile(page, 'Lines changed')).toContainText('+55');
  for (const name of ['Author', 'File']) {
    const edge = panel.getByRole('separator', { name: 'Width of ' + name, exact: true });
    const x = async () => (await edge.boundingBox())!.x;
    const start = await x();
    await edge.press('ArrowRight');
    await expect.poll(x).toBeGreaterThan(start);
    await edge.dblclick();
    await expect.poll(x).toBeCloseTo(start, 0);
    const b = (await edge.boundingBox())!;
    await page.mouse.move(b.x + 4, b.y + 6);
    await page.mouse.down();
    await page.mouse.move(b.x - 40, b.y + 6, { steps: 5 });
    await page.mouse.up();
    await expect.poll(x).toBeLessThan(start - 35);
    await edge.press('Enter');
    await expect.poll(x).toBeCloseTo(start, 0);
  }
});

test('activity keeps its height across measures, scales and reloads', async ({ page }) => {
  await page.setViewportSize({ width: 1150, height: 940 });
  const view = await openStats(page);
  await expect(tile(page, 'Lines changed')).toContainText('+55');
  const grip = view.getByRole('separator', { name: 'Activity height' });
  const height = () => grip.getAttribute('aria-valuenow');
  const position = async () => (await view.getByRole('region', { name: 'Hotspots' }).boundingBox())!.y;
  const initial = await position();
  await choose(page, 'Activity shows', 'Lines');
  await expect(view.getByRole('button', { name: 'Activity shows: Lines' })).toBeVisible();
  await choose(page, 'View options', 'Linear');
  expect(await position()).toEqual(initial);
  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 78, { steps: 5 });
  await page.mouse.up();
  await expect.poll(height).toBe('254');
  await choose(page, 'Activity shows', 'Commits');
  expect(await position()).toBe(initial + 70);
  await page.reload();
  await expect(view.getByRole('button', { name: 'View options: Author date' })).toHaveAttribute(
    'title',
    /Linear/,
  );
  await expect.poll(height).toBe('254');
  await grip.press('ArrowDown');
  await expect.poll(height).toBe('270');
  await grip.dblclick();
  await expect.poll(height).toBe('184');
  await choose(page, 'Hotspots by', 'Folders');
  await expect(view.getByRole('listbox', { name: 'Folders changed most often' })).toBeVisible();
});

test('custom periods persist and keep log searches within the selected dates', async ({ page }) => {
  const view = await openStats(page);
  await choose(page, 'Time range', 'Last 2 years');
  await choose(page, 'Time range', 'Custom duration…');
  const editor = page.getByRole('dialog');
  await editor.getByRole('spinbutton').fill('8');
  await editor.getByRole('combobox').selectOption('weeks');
  await editor.getByRole('button', { name: 'Apply' }).click();
  await expect(view.getByRole('button', { name: 'Time range: Last 8 weeks' })).toBeVisible();
  await choose(page, 'Time range', 'Choose dates…');
  await editor.getByLabel('From').fill('2024-01-01');
  await editor.getByLabel('Through').fill('2023-12-30');
  await editor.getByRole('button', { name: 'Apply' }).click();
  await expect(editor.getByRole('alert')).toContainText('Start');
  await editor.getByLabel('Through').fill('2024-01-07');
  await editor.getByRole('button', { name: 'Apply' }).click();
  await expect(tile(page, 'Commits').locator('dd').first()).toHaveText('2');
  await page.reload();
  await expect(tile(page, 'Commits').locator('dd').first()).toHaveText('2');
  await view.getByRole('button', { name: 'Show commits' }).click();
  await expect(page.getByRole('textbox', { name: /Search commits/ })).toHaveValue(
    'authored:2024-01-01..2024-01-07',
  );
  await expect(searchStatus(page)).toHaveText('2');
});

test('activity regroups two years without changing the range and drills into a single day', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 780 });
  const view = await openStats(page);
  await choose(page, 'Time range', 'Choose dates…');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('From').fill('2023-01-01');
  await dialog.getByLabel('Through').fill('2024-12-31');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  const bars = (unit: string) =>
    view.getByRole('group', { name: 'Commits per ' + unit, exact: true }).getByRole('button');
  await expect(bars('week')).toHaveCount(106);
  await choose(page, 'Activity interval', 'Monthly');
  await expect(bars('month')).toHaveCount(24);
  await choose(page, 'Activity interval', 'Daily');
  await expect(bars('day')).toHaveCount(731);
  await expect(tile(page, 'Commits').locator('dd').first()).toHaveText('15');
  await expect(bars('day').first()).toBeInViewport();
  await expect(bars('day').last()).toBeInViewport();
  await choose(page, 'Activity interval', 'Auto');
  await expect(bars('week')).toHaveCount(106);
  await choose(page, 'Activity interval', 'Daily');
  await expect(bars('day')).toHaveCount(731);
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(bars('day').last()).toBeInViewport();
  await page.reload();
  await expect(bars('day')).toHaveCount(731);
  await expect(bars('day').last()).toBeInViewport();
  expect((await bars('day').first().boundingBox())!.width).toBeGreaterThanOrEqual(1);
  await bars('day').last().press('Home');
  await expect(bars('day').first()).toBeInViewport();
  await bars('day').first().press('End');
  await expect(bars('day').last()).toBeInViewport();
  await view.getByRole('button', { name: /^Mon, Jun 10, 2024: 1 commit/ }).click();
  await expect(page.getByRole('textbox', { name: /Search commits/ })).toHaveValue('authored:2024-06-10');
  await expect(searchStatus(page)).toHaveText('1');
});

test('switches clocks, restores the choice and opens only the contributing commits', async ({ page }) => {
  const repo = copyDemo();
  writeFileSync(join(repo, 'late.txt'), 'late\n');
  git(repo, 'add', 'late.txt');
  git(
    repo,
    '-c',
    'user.name=Erin Example',
    '-c',
    'user.email=erin@example.com',
    'commit',
    '--date=2024-01-02T12:00:00Z',
    '-qm',
    'Committed later',
  );
  const view = await openStats(page, repo);
  await choose(page, 'Time range', 'Choose dates…');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('From').fill('2024-01-01');
  await dialog.getByLabel('Through').fill('2024-01-07');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  const commits = tile(page, 'Commits').locator('dd').first();
  await expect(commits).toHaveText('3');
  await choose(page, 'View options', 'Commit date');
  await expect(commits).toHaveText('2');
  await page.reload();
  await expect(commits).toHaveText('2');
  await expect(view.getByText('Committer local time')).toBeVisible();
  await view.getByRole('button', { name: 'Show commits' }).click();
  const box = page.getByRole('textbox', { name: /Search commits/ });
  await expect(box).toHaveValue('committed:2024-01-01..2024-01-07');
  await expect(searchStatus(page)).toHaveText('2');
  await expect(page.getByRole('radio', { name: 'Filter' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('tab', { name: /Statistics/ }).click();
  await choose(page, 'View options', 'Author date');
  await expect(commits).toHaveText('3');
  await view
    .getByRole('listbox', { name: 'Files changed most often' })
    .getByRole('option', { name: /late.txt/ })
    .click();
  await expect(box).toHaveValue(/authored:2024-01-01\.\.2024-01-07 hotspot:late.txt counted:/);
  await expect(searchStatus(page)).toHaveText('1');
  await expect(graphRow(page, 'Committed later')).toBeVisible();
});
