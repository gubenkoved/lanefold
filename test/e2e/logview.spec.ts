import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { fixtureDir, harnessUrl } from './paths';
import {
  chooseSearchMode,
  copyDemo,
  fileButton,
  git,
  graphRow,
  graphRows,
  openedDiffs,
  searchMode,
  searchOptions,
  searchStatus,
} from './support';

async function open(page: Page, repo?: string): Promise<void> {
  await page.goto(harnessUrl(repo ? { repo } : {}));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** A new repository without commits: one untracked file in it, or nothing at all. */
function newRepository(file: boolean): string {
  const repo = join(fixtureDir('logview'), 'fresh');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  if (file) writeFileSync(join(repo, 'README.md'), '# Fresh\n');
  return repo;
}

const searchBox = (page: Page) => page.getByRole('textbox', { name: /Search commits/ });
const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });

test('the graph help pairs each arrow key with its destination', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 670 });
  await open(page);
  const keys = details(page).locator('dl');
  await expect(keys.locator('kbd')).toHaveText(['Up arrow', 'Down arrow', 'Left arrow', 'Right arrow']);
  await expect(keys.locator('dt:has(.codicon-arrow-left) + dd')).toHaveText('Go to a child');
  await expect(keys.locator('dt:has(.codicon-arrow-right) + dd')).toHaveText('Go to the first parent');
  const tip = graphRow(page, 'Add dark mode toggle');
  await tip.click();
  await page.keyboard.press('ArrowRight');
  await expect(graphRow(page, 'Improve README')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(tip).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(keys).toBeVisible();
  await page.setViewportSize({ width: 1400, height: 350 });
  await expect(keys).toBeHidden();
  await expect(details(page).getByText('Nothing selected')).toBeVisible();
});

test('wrapped graph help stays below its description in a narrow side pane', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('lanefold.size.details.width', '260'));
  await page.setViewportSize({ width: 1400, height: 467 });
  await open(page);
  const pane = details(page);
  const keys = pane.locator('dl');
  await expect(keys).toBeVisible();
  const description = (await pane.locator('p').boundingBox())!;
  expect((await keys.boundingBox())!.y).toBeGreaterThan(description.y + description.height);
  const last = keys.getByText('Amend a commit with them');
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  const title = pane.getByText('Nothing selected');
  await title.scrollIntoViewIfNeeded();
  await expect(title).toBeInViewport({ ratio: 1 });
});

test('the search box counts the commits to search, then every match', async ({ page }) => {
  await open(page);
  await expect(searchBox(page)).toHaveAttribute('placeholder', 'Search 20 commits');
  await searchBox(page).fill('search');
  await chooseSearchMode(page, 'Filter');
  await expect(graphRows(page)).toHaveCount(3);
  const status = searchStatus(page);
  await expect(status).toContainText('3');
  await expect(status).not.toContainText('No results');
  await expect(status).toHaveAttribute('title', '3 of 20 commits match');
  await expect(page.getByRole('button', { name: 'Next match' })).toBeEnabled();
  // Stepping goes through every match.
  await page.getByRole('button', { name: 'Next match' }).click();
  await expect(status).toContainText('1 of 3');
  await page.getByRole('button', { name: 'Previous match' }).click();
  await page.getByRole('button', { name: 'Previous match' }).click();
  await expect(status).toContainText('2 of 3');

  // The count is the view's, not the filter's: the same again once the search is cleared.
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(searchBox(page)).toHaveAttribute('placeholder', 'Search 20 commits');
});

test('a filter that matches nothing says so and offers the ways back', async ({ page }) => {
  await open(page);
  await searchBox(page).fill('zzzz-nothing');
  await chooseSearchMode(page, 'Filter');
  const graph = page.getByRole('tabpanel').getByRole('grid');
  await expect(graph).toContainText('No commits match ‘zzzz-nothing’');
  await expect(graph).not.toContainText('Nothing this view shows has commits');
  await graph.getByRole('button', { name: 'Switch to Highlight' }).click();
  await expect(searchMode(page, 'Highlight')).toBeVisible();
  await expect(graphRow(page, 'Update dependencies')).toBeVisible();

  await chooseSearchMode(page, 'Filter');
  await graph.getByRole('button', { name: 'Clear search' }).click();
  await expect(searchBox(page)).toHaveValue('');
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
});

test('the chosen commit stays where it is on screen when a filter goes or comes', async ({ page }) => {
  // A panel that shows less than half of the history.
  await page.setViewportSize({ width: 1280, height: 330 });
  await open(page);
  const clear = page.getByRole('button', { name: 'Clear search' });
  const top = async (subject: string) => (await graphRow(page, subject).boundingBox())?.y;

  // With nothing chosen, the graph is back at its top.
  await searchBox(page).fill('add');
  await chooseSearchMode(page, 'Filter');
  await expect(graphRows(page)).toHaveCount(5);
  await clear.click();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeInViewport();

  // Chosen among the results, from a list that was never scrolled.
  await searchBox(page).fill('add');
  await expect(graphRows(page)).toHaveCount(5);
  const found = graphRow(page, 'Add login form component');
  await found.click();
  await expect(found).toHaveAttribute('aria-selected', 'true');
  const before = await top('Add login form component');
  await clear.click();
  // Among its neighbors again.
  await expect(graphRow(page, 'Validate credentials on submit')).toBeInViewport();
  await expect(found).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => top('Add login form component')).toBe(before);

  // The same with Highlight, which marks the matches in the whole history.
  await page.keyboard.press('Home');
  await searchBox(page).fill('add');
  await expect(graphRows(page)).toHaveCount(5);
  await found.click();
  await chooseSearchMode(page, 'Highlight');
  await expect(graphRow(page, 'Validate credentials on submit')).toBeInViewport();
  await expect.poll(() => top('Add login form component')).toBe(before);

  // And back to the results, where it is in sight as well.
  await chooseSearchMode(page, 'Filter');
  await expect(graphRows(page)).toHaveCount(5);
  await expect(found).toBeInViewport();
  await expect(found).toHaveAttribute('aria-selected', 'true');
});

test('a new commit comes into view above the chosen one, in a graph that shows its top', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 330 });
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  const chosen = graphRow(page, 'Improve README');
  await chosen.click();
  await expect(chosen).toHaveAttribute('aria-selected', 'true');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Made in a terminal');
  await expect(graphRow(page, 'Made in a terminal')).toBeInViewport({ ratio: 1 });
  await expect(chosen).toHaveAttribute('aria-selected', 'true');
});

test('the search tips are reached with Tab and put their operator in the box', async ({ page }) => {
  await open(page);
  await searchBox(page).focus();
  const tips = page.getByRole('group', { name: 'Search operators' });
  await expect(tips).toBeVisible();
  // Options come first. The tips stay while focus is on the menu button.
  await page.keyboard.press('Tab');
  await expect(searchOptions(page)).toBeFocused();
  await expect(tips).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(tips.getByRole('button', { name: /^@/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tips.getByRole('button', { name: /hash/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(searchBox(page)).toBeFocused();
  await expect(searchBox(page)).toHaveValue('#');

  // Past the last tip, Tab goes on to the toolbar (not to the page).
  await searchBox(page).fill('');
  await searchBox(page).focus();
  // The options button, the operator list, then the toolbar.
  const stops = (await tips.getByRole('button').count()) + 2;
  for (let i = 0; i < stops; i++) await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'All branches' })).toBeFocused();
  await expect(tips).toBeHidden();
});

test('scrollbar markers show only while the graph scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  const markers = page.getByRole('tabpanel').locator('canvas[class*="markers"]');
  await expect(markers).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 420 });
  await expect(markers).toBeVisible();
});

test('dragging is told about: the help lists it, the uncommitted changes row says it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  await expect(details(page).getByText('Drag Uncommitted changes')).toBeVisible();
  await expect(details(page).getByText('Amend a commit with them')).toBeVisible();
  await expect(details(page).getByText('Drag a branch pill')).toBeVisible();
  await expect(graphRow(page, 'Uncommitted changes')).toHaveAttribute('title', /drag it onto a commit/);
});

test('file rows keep staging available on focus without a neighboring discard button', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Uncommitted changes').click();
  const pane = details(page);
  await expect(pane.getByRole('button', { name: 'Unstage NOTES.md', exact: true })).toBeAttached();
  await pane
    .getByRole('listitem')
    .filter({ hasText: 'dashboard.css' })
    .first()
    .locator('[data-main]')
    .focus();
  await expect(pane.getByRole('button', { name: 'Stage src/dashboard.css', exact: true })).toBeVisible();
  await expect(
    pane.getByRole('button', { name: 'Discard changes to src/dashboard.css…', exact: true }),
  ).toHaveCount(0);
});

test('compact log keeps history visible and restores saved details sizes when space returns', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('lanefold.size.details.width', '950');
    localStorage.setItem('lanefold.size.details.height', '600');
  });
  await page.setViewportSize({ width: 740, height: 420 });
  await open(page);
  const divider = page.getByRole('separator', { name: 'Resize details' });
  await expect(divider).toHaveAttribute('aria-valuenow', '444');
  // With a narrow graph the row's center can land on the main branch pill.
  const tip = graphRow(page, 'Add dark mode toggle');
  await tip.getByText('Add dark mode toggle', { exact: true }).click();
  await expect(tip).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 1600, height: 420 });
  await expect(divider).toHaveAttribute('aria-valuenow', '950');

  await page.setViewportSize({ width: 520, height: 520 });
  await expect(divider).toHaveAttribute('aria-orientation', 'horizontal');
  const grid = page.getByRole('tabpanel').getByRole('grid');
  await expect.poll(async () => (await grid.boundingBox())!.height).toBeGreaterThan(100);
  await page.setViewportSize({ width: 520, height: 900 });
  await expect(divider).toHaveAttribute('aria-valuenow', '600');
  await divider.press('ArrowDown');
  await expect(divider).toHaveAttribute('aria-valuenow', '584');
});

test('compact log opens files and returns to the selected row with keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 300 });
  await open(page);
  const grid = page.getByRole('tabpanel').getByRole('grid');
  const pane = details(page);
  const row = graphRow(page, 'Update dependencies');
  const before = await grid.boundingBox();
  await row.click();
  await expect(pane).toContainText('Update dependencies');
  await expect(pane).toContainText('2 files changed');
  await expect(row).toBeInViewport({ ratio: 1 });
  expect(await grid.boundingBox()).toEqual(before);
  await pane.getByRole('button', { name: 'View changes' }).press('Enter');
  await expect(grid).toBeHidden();
  const back = pane.getByRole('button', { name: 'Back to graph' });
  await expect(back).toBeFocused();
  await fileButton(pane, /package\.json/).click();
  await expect.poll(async () => (await openedDiffs(page)).at(-1)?.title).toContain('package.json');
  await expect(back).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(grid).toBeFocused();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toBeInViewport({ ratio: 1 });
  expect(await grid.boundingBox()).toEqual(before);
});

test('compact log keeps a draft across the summary and a switch to the full layout', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 300 });
  await open(page);
  await graphRow(page, 'Uncommitted changes').click();
  const pane = details(page);
  const view = pane.getByRole('button', { name: 'View changes' });
  await expect(view).toBeInViewport({ ratio: 1 });
  await view.click();
  const message = pane.getByRole('textbox', { name: 'Commit message' });
  await message.fill('Notes draft');
  await pane.getByRole('button', { name: 'Back to graph' }).click();
  await view.click();
  await expect(message).toHaveValue('Notes draft');
  await page.setViewportSize({ width: 520, height: 700 });
  await expect(pane.getByRole('button', { name: 'Back to graph' })).toBeHidden();
  await expect(message).toHaveValue('Notes draft');
  await page.setViewportSize({ width: 520, height: 300 });
  await expect(view).toBeVisible();
});

test('compact log keeps a lower selected row visible when the split pane opens', async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 500 });
  await open(page);
  const row = graphRow(page, 'Debounce search requests');
  await row.click();
  await expect(details(page).getByRole('heading', { name: 'Debounce search requests' })).toBeVisible();
  await expect(row).toBeInViewport({ ratio: 1 });
});

test.describe('in a narrow view', () => {
  test.use({ viewport: { width: 520, height: 700 } });

  test('the file lists stay reachable above the commit box', async ({ page }) => {
    await open(page);
    await graphRow(page, 'Uncommitted changes').click();
    const pane = details(page);
    const file = pane.getByRole('listitem').filter({ hasText: 'dashboard.css' }).first();
    await file.scrollIntoViewIfNeeded();
    await expect(file).toBeInViewport({ ratio: 1 });
    // Nothing covers it: the commit box is not over the lists.
    const box = pane.getByRole('form', { name: 'Commit' });
    const [fileBox, formBox] = [(await file.boundingBox())!, (await box.boundingBox())!];
    expect(fileBox.y + fileBox.height <= formBox.y || formBox.y + formBox.height <= fileBox.y).toBe(true);
    // Writing a message brings the whole box into view, its button too.
    await box.getByRole('textbox', { name: 'Commit message' }).click();
    await expect(box.getByRole('button', { name: /^Commit/ }).first()).toBeInViewport({ ratio: 1 });
  });

  test('with nothing selected the details take one line; the scope keeps its name', async ({ page }) => {
    await open(page);
    const pane = details(page);
    await expect(pane).toContainText('Select a commit to see its changes.');
    expect((await pane.boundingBox())!.height).toBeLessThan(60);
    await expect(page.getByRole('button', { name: 'All branches' })).toBeVisible();
    // A selection opens the pane to its size.
    await graphRow(page, 'Update dependencies').click();
    await expect(pane.getByRole('heading', { name: 'Update dependencies' })).toBeVisible();
    expect((await pane.boundingBox())!.height).toBeGreaterThan(150);
  });
});

test('a repository without commits shows its uncommitted changes, ready for the first commit', async ({
  page,
}) => {
  await page.goto(harnessUrl({ repo: newRepository(true) }));
  await expect(details(page).getByRole('heading', { name: 'Uncommitted changes' })).toBeVisible();
  await expect(details(page).getByRole('textbox', { name: 'Commit message' })).toHaveAttribute(
    'placeholder',
    /^Message of the first commit on main/,
  );
  await expect(details(page).getByRole('button', { name: 'Stash…' })).toBeDisabled();
  await expect(details(page).getByRole('button', { name: 'Stage README.md', exact: true })).toBeAttached();

  await page.goto(harnessUrl({ repo: newRepository(false) }));
  await expect(details(page).getByRole('heading', { name: 'No commits yet' })).toBeVisible();
  await expect(details(page)).toContainText('Add files, stage them and make the first commit.');
  await expect(details(page)).not.toContainText('Select a commit');
});

test('F2 on a commit the history editor cannot reach says why', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await graphRow(page, 'Debounce search requests').click();
  await page.keyboard.press('F2');
  await expect(
    page.getByRole('status').filter({ hasText: 'Check out feature/search to edit it' }),
  ).toBeVisible();
});

test('a filtered view keeps the colors of the whole history', async ({ page }) => {
  await open(page);
  // A pill takes its commit's lane color (`--c` in its style).
  const pillStyle = () =>
    graphRow(page, 'Improve README').getByText('main', { exact: true }).locator('..').getAttribute('style');
  const style = await pillStyle();
  expect(style).toContain('--c:');
  await searchBox(page).fill('README');
  await chooseSearchMode(page, 'Filter');
  await expect(graphRows(page)).toHaveCount(1);
  await expect.poll(pillStyle).toBe(style);
});

test.describe('commit text rendering', () => {
  test.use({ deviceScaleFactor: 1, viewport: { width: 1400, height: 420 } });

  test('subjects stay sharp when recycled rows return after smooth scrolling', async ({ page }) => {
    // A single lane keeps the text at the same x position throughout the scroll.
    const repo = newRepository(false);
    for (let n = 0; n < 36; n++) git(repo, 'commit', '--allow-empty', '-qm', 'Review the commit history');
    await page.goto(harnessUrl({ repo }));
    const sample = graphRows(page).and(page.locator('[data-row="1"]'));
    const subject = sample.locator('[class*="subject"]');
    await expect(subject).toHaveText('Review the commit history');
    const box = (await subject.boundingBox())!;
    const height = (await sample.boundingBox())!.height;
    // Compare the same eight subjects within one run, independent of the platform font.
    const clip = { x: box.x, y: Math.floor(box.y), width: 140, height: 8 * height };
    const before = await page.screenshot({ clip });
    await page.mouse.move(box.x, box.y);
    await page.mouse.wheel(0, 20 * height);
    await expect(sample).toHaveCount(0);
    await page.mouse.wheel(0, -20 * height);
    await page.mouse.move(0, 0);
    await expect.poll(async () => (await subject.boundingBox())?.y).toBe(box.y);
    const after = await page.screenshot({ clip });
    expect(after.equals(before)).toBe(true);
  });
});

test('author suggestions keep the name and email together when they fit', async ({ page }) => {
  const repo = copyDemo();
  const email = 'alexandra.rivera@studio.example';
  git(repo, 'commit', '--author', `Alexandra Rivera <${email}>`, '-m', 'Copilot integration');
  await open(page, repo);
  await searchBox(page).fill('Copilot @Ale');
  const tips = page.getByRole('group', { name: 'Search operators' });
  const row = tips.getByRole('button', { name: /Alexandra Rivera/ });
  await expect(row).toContainText(email);
  const lines = () =>
    row.evaluate((button) => {
      const style = button.ownerDocument.defaultView!.getComputedStyle(button);
      const content = button.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      return Math.round(content / parseFloat(style.lineHeight));
    });
  expect(await lines()).toBe(1);

  await page.setViewportSize({ width: 320, height: 420 });
  await expect.poll(lines).toBe(2);
  expect(await tips.evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  await row.click();
  await expect(searchBox(page)).toHaveValue('Copilot author:"Alexandra Rivera"');
});

test('search help completes a branch and inserts a calendar range alongside existing terms', async ({
  page,
}) => {
  await open(page);
  const input = searchBox(page);
  const tips = page.getByRole('group', { name: 'Search operators' });
  await input.fill('branch:mai');
  await tips.getByRole('button', { name: /branch:main/ }).click();
  await expect(input).toHaveValue('branch:main');
  await input.press('End');
  await page.keyboard.type(' auth');
  await tips.getByRole('button', { name: /^authored:/ }).click();
  await expect(input).toHaveValue('branch:main authored:');
  await tips.getByRole('button', { name: /Choose dates/ }).click();
  await tips.getByLabel('From').fill('2024-01-01');
  await tips.getByLabel('Through').fill('2024-01-07');
  await tips.getByRole('button', { name: 'Apply' }).click();
  await expect(input).toHaveValue('branch:main authored:2024-01-01..2024-01-07');
  await expect(searchStatus(page)).toHaveText('2');
  await input.press('End');
  await input.press('Control+Space');
  await tips.getByRole('button', { name: /^is:/ }).click();
  await input.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue(/ is:nonmerge$/);
  await input.fill('authored:2025-02-29');
  await expect(searchStatus(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('note')).toBeHidden();
  await searchStatus(page).click();
  await expect(page.getByRole('note')).toHaveText('February 2025 has 28 days.');
  await input.press('Control+Space');
  await expect(tips).toBeVisible();
  await expect(page.getByRole('note')).toBeHidden();
  await input.fill('branch:main authored:2024-1-1..2024-1-7');
  await expect(searchStatus(page)).toHaveText('2');
  await input.fill('authored:2024-2-9');
  await expect(input).toHaveValue('authored:2024-2-9');
  await expect(tips).toBeHidden();
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
});

test('the operator reference stays available with automatic help turned off', async ({ page }) => {
  await open(page);
  const input = searchBox(page);
  const tips = page.getByRole('group', { name: 'Search operators' });
  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByRole('menuitem', { name: 'Search help' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Off', exact: true }).click();
  await page.reload();
  await input.focus();
  await expect(tips).toBeHidden();
  await searchOptions(page).click();
  await page.getByRole('menuitem', { name: 'Search help' }).click();
  await expect(tips).toBeVisible();
  await tips.getByRole('button', { name: /^committed:/ }).click();
  await expect(input).toHaveValue('committed:');
  await expect(tips).toBeHidden();
});
