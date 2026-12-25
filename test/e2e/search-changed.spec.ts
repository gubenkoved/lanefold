import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, graphRows, pauseRpc } from './support';

const searchBox = (page: Page) => page.getByRole('textbox', { name: /Search commits/ });
const regexSwitch = (page: Page) => page.getByRole('button', { name: 'Use regular expressions' });
/** The search box as a whole: the input, its switch, its status and its buttons. */
const box = (page: Page) => page.locator('label').filter({ has: searchBox(page) });

/**
 * A copy of the demo whose forecast client got a retry budget that was then raised and dropped:
 * three commits on top of main, of which the middle one keeps the word and changes its line.
 */
function retryBudget(): string {
  const repo = copyDemo({ stash: true });
  const file = join(repo, 'src/forecast.ts');
  const original = readFileSync(file, 'utf8');
  const commit = (content: string, subject: string) => {
    writeFileSync(file, content);
    git(repo, 'commit', '-q', '-am', subject);
  };
  commit(`${original}export const retryBudget = 3;\n`, 'Add a retry budget');
  commit(`${original}export const retryBudget = 5;\n`, 'Raise the retry budget');
  commit(original, 'Drop the retry budget');
  return repo;
}

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Drop the retry budget')).toBeVisible();
}

test('changed: finds the commits that added or removed a text, highlighted or filtered', async ({ page }) => {
  await open(page, retryBudget());

  // The operator is among the tips, and goes into the box from there.
  await searchBox(page).focus();
  await page
    .getByRole('group', { name: 'Search operators' })
    .getByRole('button', { name: /changed:/ })
    .click();
  await expect(searchBox(page)).toHaveValue('changed:');
  await expect(searchBox(page)).toBeFocused();

  // Highlight: the two commits that added and removed the word; the one that raised it kept it.
  await page.keyboard.type('retryBudget');
  await expect(box(page)).toContainText('2');
  await page.getByRole('button', { name: 'Next match' }).click();
  await expect(box(page)).toContainText('1 of 2');
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('heading', { name: 'Drop the retry budget' })).toBeVisible();
  await page.getByRole('button', { name: 'Next match' }).click();
  await expect(details.getByRole('heading', { name: 'Add a retry budget' })).toBeVisible();

  // Filter: only they are left.
  await page.getByRole('radio', { name: 'Filter' }).click();
  await expect(graphRows(page)).toHaveCount(2);
  await expect(graphRow(page, 'Raise the retry budget')).toBeHidden();

  // Quoted, and with other operators.
  await searchBox(page).fill('changed:"retryBudget = 5" message:drop');
  await expect(graphRows(page)).toHaveCount(1);
  await expect(graphRow(page, 'Drop the retry budget')).toBeVisible();
  await searchBox(page).fill('changed:fetchForecast file:src/ @alice');
  await expect(graphRows(page)).toHaveCount(1);
  await expect(graphRow(page, 'Add forecast API client')).toBeVisible();
  await searchBox(page).fill('changed:fetchForecast @bob');
  await expect(page.getByRole('tabpanel').getByRole('grid')).toContainText('No commits match');
});

test('the regular expression switch: patterns in the text and in changed:, from the keyboard, kept with the tab', async ({
  page,
}) => {
  await open(page, retryBudget());
  // As words, a pattern matches nothing.
  await searchBox(page).fill('changed:"retryBudget = [0-9];$"');
  await page.getByRole('radio', { name: 'Filter' }).click();
  await expect(page.getByRole('tabpanel').getByRole('grid')).toContainText('No commits match');
  await expect(regexSwitch(page)).toHaveAttribute('aria-pressed', 'false');

  // The switch is the stop after the box: Space presses it, and the cursor's place is its own.
  await searchBox(page).focus();
  await page.keyboard.press('Tab');
  await expect(regexSwitch(page)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(regexSwitch(page)).toHaveAttribute('aria-pressed', 'true');

  // As a pattern, changed: matches lines: the commit that only raised the number too.
  for (const subject of ['Drop the retry budget', 'Raise the retry budget', 'Add a retry budget'])
    await expect(graphRow(page, subject)).toBeVisible();
  await expect(graphRows(page)).toHaveCount(3);

  // The text and message: are patterns as well.
  await searchBox(page).fill('^(raise|drop) the');
  await expect(graphRows(page)).toHaveCount(2);
  await searchBox(page).fill('message:"budget$" changed:"= 5"');
  await expect(graphRows(page)).toHaveCount(2);
  await expect(graphRow(page, 'Add a retry budget')).toBeHidden();

  // The tab keeps the switch.
  await page.reload();
  await expect(graphRow(page, 'Drop the retry budget')).toBeVisible();
  await expect(regexSwitch(page)).toHaveAttribute('aria-pressed', 'true');
  await searchBox(page).fill('^(raise|drop) the');
  await expect(graphRows(page)).toHaveCount(2);

  // Clicked, it leaves the cursor in the box; off again, the words are words.
  await searchBox(page).focus();
  await regexSwitch(page).click();
  await expect(searchBox(page)).toBeFocused();
  await expect(regexSwitch(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('tabpanel').getByRole('grid')).toContainText('No commits match');
});

test('an expression git cannot read is told in the search box, not in a toast', async ({ page }) => {
  await open(page, retryBudget());
  await regexSwitch(page).click();
  await searchBox(page).fill('changed:retry(Budget');
  const reason = page.getByRole('alert');
  await expect(reason).toHaveText(
    '‘retry(Budget’ is not a regular expression git can read: Unmatched ( or \\(',
  );
  await expect(box(page)).toHaveAttribute('data-error', 'true');
  await expect(box(page)).toContainText('Error');
  await expect(searchBox(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(searchBox(page)).toHaveAccessibleDescription(/Unmatched \( or/);
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(page.getByRole('status').getByRole('alert')).toHaveCount(0);
  // The graph stays as it was.
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();

  // In the message and the author too.
  await searchBox(page).fill('message:[');
  await expect(reason).toContainText('‘[’ is not a regular expression git can read');
  await searchBox(page).fill('@*bob');
  await expect(reason).toContainText('‘*bob’ is not a regular expression git can read');

  // Mended, or taken as words, the search runs and the error is gone.
  await searchBox(page).fill('changed:retry(Budget)');
  await expect(reason).toBeHidden();
  await expect(box(page)).toHaveAttribute('data-error', 'false');
  await expect(box(page)).toContainText('3');
  await searchBox(page).fill('changed:retry(Budget');
  await expect(reason).toBeVisible();
  await regexSwitch(page).click();
  await expect(reason).toBeHidden();
  await expect(box(page)).toContainText('No results');
});

test('all repositories: changed: and the switch search every repository', async ({ page }) => {
  const aurora = retryBudget();
  const nimbus = join(dirname(aurora), 'nimbus');
  execFileSync('git', ['init', '-q', '-b', 'main', nimbus]);
  writeFileSync(join(nimbus, 'limits.go'), 'const retryBudget = 2\n');
  git(nimbus, 'add', '-A');
  git(nimbus, 'commit', '-q', '-m', 'Give requests a retry budget');
  writeFileSync(join(nimbus, 'limits.go'), 'const retryBudget = 4\n');
  git(nimbus, 'commit', '-q', '-am', 'Double the retry budget');
  const params = new URLSearchParams({ theme: 'dark-modern', session: randomUUID() });
  params.append('repo', aurora);
  params.append('repo', nimbus);
  await page.goto(`/?${params.toString()}`);
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await expect(graphRow(page, 'Double the retry budget')).toBeVisible();

  // The commits of both repositories that added or removed the word.
  await expect(page.getByRole('radio', { name: 'Filter' })).toHaveCount(0);
  await searchBox(page).fill('changed:retryBudget');
  await page.getByRole('radio', { name: 'Filter' }).click();
  await expect(graphRows(page)).toHaveCount(3);
  for (const subject of ['Give requests a retry budget', 'Drop the retry budget', 'Add a retry budget'])
    await expect(graphRow(page, subject)).toBeVisible();

  // As a pattern: those that changed its line as well; highlighted, the others stay in view.
  await regexSwitch(page).click();
  await expect(graphRows(page)).toHaveCount(5);
  await searchBox(page).fill('changed:"retryBudget = [45]"');
  await expect(graphRows(page)).toHaveCount(3);
  await page.getByRole('radio', { name: 'Highlight' }).click();
  await expect(box(page)).toContainText('3');
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();

  // A bad pattern is told here too.
  await searchBox(page).fill('changed:retry(');
  await expect(page.getByRole('alert')).toContainText('‘retry(’ is not a regular expression git can read');
});

/** What only a search needs: in the box, and the choice beside it. */
const ofASearch = (page: Page) => [
  ...['Previous match', 'Next match', 'Clear search'].map((name) => page.getByRole('button', { name })),
  ...['Highlight', 'Filter'].map((name) => page.getByRole('radio', { name })),
];

/** What `read` finds once two looks at it agree: the panes follow a new width a moment later. */
async function settled<T>(read: () => Promise<T>): Promise<T> {
  let last = await read();
  await expect(async () => {
    const before = last;
    last = await read();
    expect<unknown>(last).toEqual(before);
  }).toPass({ intervals: [150] });
  return last;
}

test('the regex button stays under the pointer from the first letter on', async ({ page }) => {
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const regex = regexSwitch(page);
  // With room to spare, where the box is narrower than it could be, and on a line of its own.
  for (const width of [960, 620, 400]) {
    await page.setViewportSize({ width, height: 420 });
    const target = (await settled(() => regex.boundingBox()))!;
    await searchBox(page).fill('search');
    await expect(box(page)).toContainText('3');
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
    await expect(searchBox(page)).toHaveValue('search');
    await expect(regex).toHaveAttribute('aria-pressed', 'true');
    await expect(searchBox(page)).toBeFocused();
    await regex.click();
    await searchBox(page).fill('');
  }
});

test('the buttons of a search are there while something is typed, and nothing else moves', async ({
  page,
}) => {
  // Not one for the letters typed before, which a slow machine has time to send.
  const duringSearch = await pauseRpc(page, 'log.search', 1, '"text":"search"');
  await page.setViewportSize({ width: 800, height: 420 });
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  // The search box and every button of the toolbar: the box's own, and those on its far side (the
  // tips under the empty box are not of it).
  const toolbar = page.locator('div:has(> [aria-label="Search results"])');
  const controls = toolbar.locator('label, button:visible');
  const places = () =>
    controls.evaluateAll((all) =>
      Object.fromEntries(
        all
          .filter((control) => !control.closest('[aria-label="Search operators"]'))
          .map((control) => {
            const { x, y, right } = control.getBoundingClientRect();
            const name = control.getAttribute('aria-label') ?? control.textContent;
            return [control.tagName === 'LABEL' ? 'the box' : name, [x, y, right]];
          }),
      ),
    );
  await expect(searchBox(page)).toHaveAttribute('placeholder', 'Search 20 commits');
  for (const control of ofASearch(page)) await expect(control).toHaveCount(0);
  // The last ones stand side by side: no text between them, and no room kept for any.
  const options = (await page.getByRole('button', { name: 'View options' }).boundingBox())!;
  const details = (await page.getByRole('button', { name: /details \(right-click/ }).boundingBox())!;
  expect(details.x - (options.x + options.width)).toBeLessThan(10);

  for (const width of [1200, 800, 620, 400]) {
    await page.setViewportSize({ width, height: 420 });
    const rest = await settled(places);
    // The first letter brings them, before anything is found.
    await searchBox(page).fill('s');
    for (const control of ofASearch(page)) await expect(control).toBeVisible();
    expect(await places()).toMatchObject(rest);
    await searchBox(page).fill('');
    for (const control of ofASearch(page)) await expect(control).toHaveCount(0);
    expect(await places()).toEqual(rest);
  }

  await page.setViewportSize({ width: 800, height: 420 });
  await searchBox(page).fill('s');
  await page.getByRole('radio', { name: 'Filter' }).click();
  const start = await settled(places);
  await searchBox(page).fill('search');
  await duringSearch(async () => {
    await expect(box(page)).toContainText('Searching');
    expect(await places()).toEqual(start);
  });
  await expect(box(page).getByTitle('3 of 20 commits match')).toBeVisible();
  expect(await places()).toEqual(start);
  await box(page).getByRole('button', { name: 'Next match' }).click();
  await expect(box(page)).toContainText('1 of 3');
  expect(await places()).toEqual(start);
  await searchBox(page).fill('nomatch');
  await expect(box(page)).toContainText('No results');
  expect(await places()).toEqual(start);
  await regexSwitch(page).click();
  await searchBox(page).fill('message:[');
  await expect(box(page)).toContainText('Error');
  expect(await places()).toEqual(start);
});

test('focus is never lost as the buttons of a search go', async ({ page }) => {
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const graph = page.getByRole('tabpanel').getByRole('grid');
  // Escape and the button both lead back to the graph.
  await searchBox(page).fill('search');
  await page.keyboard.press('Escape');
  await expect(searchBox(page)).toHaveValue('');
  await expect(graph).toBeFocused();
  await searchBox(page).fill('search');
  await box(page).getByRole('button', { name: 'Clear search' }).focus();
  await page.keyboard.press('Enter');
  await expect(searchBox(page)).toHaveValue('');
  await expect(graph).toBeFocused();
  // Emptied by hand, the cursor stays in the box; the keys step through what the next search finds.
  await searchBox(page).fill('search');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await expect(searchBox(page)).toBeFocused();
  await page.keyboard.type('search');
  await expect(box(page)).toContainText('3');
  await page.keyboard.press('Enter');
  await expect(box(page)).toContainText('1 of 3');
  await page.keyboard.press('Shift+Enter');
  await expect(box(page)).toContainText('3 of 3');
});

test('Highlight or Filter is one choice for every view, open ones and later ones', async ({ page }) => {
  await page.goto(harnessUrl());
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const front = page.getByRole('tabpanel').filter({ visible: true });
  const search = front.getByRole('textbox', { name: /Search commits/ });
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await tab('main').click();
  await search.fill('README');
  await expect(front.getByRole('radio', { name: 'Highlight' })).toHaveAttribute('aria-checked', 'true');
  await tab('All').click();
  await search.fill('README');
  await front.getByRole('radio', { name: 'Filter' }).click();
  await expect(graphRows(page)).toHaveCount(1);

  await tab('main').click();
  await expect(front.getByRole('radio', { name: 'Filter' })).toHaveAttribute('aria-checked', 'true');
  await expect(graphRows(page)).toHaveCount(1);
  await page.reload();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await search.fill('README');
  await expect(front.getByRole('radio', { name: 'Filter' })).toHaveAttribute('aria-checked', 'true');
  await expect(graphRows(page)).toHaveCount(1);
});

test('a narrow search leaves room for typing and keeps Clear away from Highlight', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await searchBox(page).fill('nomatch');
  await expect(box(page)).toContainText('No results');
  expect((await searchBox(page).boundingBox())!.width).toBeGreaterThan(50);
  await page.getByRole('radio', { name: 'Filter' }).click();
  await page.getByRole('radio', { name: 'Highlight' }).click();
  await box(page).getByRole('button', { name: 'Clear search' }).click();
  await expect(searchBox(page)).toHaveValue('');
  await searchBox(page).fill('search');

  // In a short panel, give the graph its row back as soon as the controls fit together.
  await page.setViewportSize({ width: 520, height: 300 });
  const highlight = page.getByRole('radio', { name: 'Highlight' });
  await expect
    .poll(async () => (await highlight.boundingBox())!.y)
    .toBe((await regexSwitch(page).boundingBox())!.y);
});
