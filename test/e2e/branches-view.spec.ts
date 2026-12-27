import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { setTheme } from './themes';
import { DEMO_REMOTE, harnessUrl } from './paths';
import { copyDemo, git, graphRow, tickOption } from './support';

/* The Branches view: finding branches, acting on them, and choosing which a remote's fetches bring. */

test.use({ viewport: { width: 1440, height: 760 } });

/**
 * A private copy of the demo repository, with a private copy of its remote as origin. The remote
 * has three branches more than the demo's, fetched: bot/one, bot/two and old/idea.
 */
function setup(): { repo: string; origin: string } {
  const repo = copyDemo({ stash: true });
  const origin = join(dirname(repo), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', DEMO_REMOTE, origin]);
  for (const name of ['bot/one', 'bot/two', 'old/idea']) git(origin, 'branch', name, 'main');
  git(repo, 'remote', 'set-url', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  return { repo, origin };
}

const view = (page: Page) => page.getByRole('tabpanel');
const list = (page: Page) => view(page).getByRole('listbox', { name: 'Branches' });
const row = (page: Page, name: string) =>
  list(page).getByRole('option', { name: new RegExp(`^${name}(,|$)`) });
const search = (page: Page) => view(page).getByRole('textbox', { name: 'Search the branches by name' });
const details = (page: Page) => view(page).getByRole('complementary');
const refs = (repo: string, pattern: string) =>
  git(repo, 'for-each-ref', '--format=%(refname:lstrip=2)', pattern).split('\n').filter(Boolean);

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: 'Branches', exact: true }).click();
  await expect(row(page, 'main')).toBeVisible();
}

test('finds branches by name, best match first, and says how each stands', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  // One row for a branch here and the one it tracks.
  await expect(row(page, 'feature/login')).toHaveCount(1);
  await expect(details(page)).toContainText('Local, and on origin');
  await expect(row(page, 'main')).toHaveAccessibleName(
    /^main, Checked out, and on origin: 1 commit to push, Add dark mode toggle, Carol Chen/,
  );
  await expect(row(page, 'feature/search')).toHaveAccessibleName(/3 commits of its own, 2 behind main$/);
  await search(page).fill('bot');
  await expect(list(page).getByRole('option')).toHaveCount(2);
  await expect(details(page).getByRole('heading', { name: '2 branches found' })).toBeVisible();

  await search(page).press('Enter');
  await expect(row(page, 'bot/one')).toHaveAttribute('aria-selected', 'true');
  await expect(details(page).getByRole('heading', { name: 'bot/one' })).toBeVisible();
  await expect(details(page)).toContainText('On origin');

  // A filter: merged into main.
  await search(page).fill('');
  await view(page).getByRole('button', { name: 'Status compared with main: Any status' }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Merged/ }).click();
  await expect(row(page, 'old/idea')).toBeVisible();
  await expect(row(page, 'feature/search')).toHaveCount(0);
  await expect(view(page).getByRole('button', { name: 'Status compared with main: Merged' })).toBeVisible();
  // With no branch chosen, the details have the same filter, in the same words.
  await list(page).press('Escape');
  await details(page)
    .getByRole('button', { name: /^Not merged/ })
    .click();
  await expect(row(page, 'feature/search')).toBeVisible();
  await expect(row(page, 'old/idea')).toHaveCount(0);
});

/** Branches of the remote whose latest commit is so many days old, by someone, all named aged/…. */
function addAged(
  repo: string,
  origin: string,
  aged: readonly [name: string, author: string, days: number][],
) {
  for (const [name, author, days] of aged) {
    const date = `${Math.floor(Date.now() / 1000) - days * 86_400} +0000`;
    const who = {
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: `${author.split(' ')[0]!.toLowerCase()}@nimbus.dev`,
    };
    const sha = execFileSync('git', ['-C', origin, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', name], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...who,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: author,
        GIT_COMMITTER_EMAIL: who.GIT_AUTHOR_EMAIL,
        GIT_COMMITTER_DATE: date,
      },
    }).trim();
    git(origin, 'update-ref', `refs/heads/aged/${name}`, sha);
  }
  git(repo, 'fetch', '-q', 'origin');
}

/** Those of them that are listed, in order. */
const listed = (page: Page) =>
  list(page)
    .getByRole('option')
    .evaluateAll((rows) => rows.map((one) => one.getAttribute('aria-label')!.split(',')[0]!.slice(5)));

test('filters by an age that is picked, or typed', async ({ page }) => {
  const { repo, origin } = setup();
  addAged(repo, origin, [
    ['week', 'Nia Nolan', 3],
    ['spring', 'Nia Nolan', 100],
    ['winter', 'Nia Nolan', 200],
    ['ancient', 'Nia Nolan', 1500],
  ]);
  await open(page, repo);
  await search(page).fill('aged/');
  await expect.poll(() => listed(page)).toEqual(['week', 'spring', 'winter', 'ancient']);

  const button = view(page).getByRole('button', { name: /^Latest commit: / });
  const picker = page.getByRole('dialog', { name: 'Latest commit' });
  const text = picker.getByRole('combobox');
  const option = (name: string) => picker.getByRole('option', { name, exact: true });
  await button.click();
  await expect(option('Any age 4')).toHaveAttribute('aria-selected', 'true');
  await option('Over 6 months ago 2').click();
  await expect(picker).toBeHidden();
  await expect.poll(() => listed(page)).toEqual(['winter', 'ancient']);
  await expect(button).toHaveAccessibleName('Latest commit: Over 6 months ago');

  // One of your own: how many it finds shows before it is chosen, and it stays in the list.
  await button.click();
  await text.fill('3-7m');
  await expect(option('3 to 7 months ago 2')).toBeVisible();
  await text.press('Enter');
  await expect.poll(() => listed(page)).toEqual(['spring', 'winter']);
  await expect(button).toHaveAccessibleName('Latest commit: 3 to 7 months ago');
  await button.click();
  await expect(option('3 to 7 months ago 2')).toHaveAttribute('aria-selected', 'true');
  await text.fill('45');
  await text.press('ArrowDown');
  await text.press('Enter');
  await expect(button).toHaveAccessibleName('Latest commit: Over 45 days ago');
  await expect.poll(() => listed(page)).toEqual(['spring', 'winter', 'ancient']);

  // What is no age changes nothing.
  await button.click();
  await text.fill('soon');
  await expect(picker).toContainText('Try 6 months');
  await text.press('Enter');
  await expect(picker).toBeVisible();
  await text.fill('any');
  await text.press('Enter');
  await expect(button).toHaveAccessibleName('Latest commit: Any age');
  await expect.poll(() => listed(page)).toHaveLength(4);
});

test('the authors asked for before they are known are listed once they are', async ({ page }) => {
  let answer: (() => void) | undefined;
  await page.routeWebSocket(/\/rpc/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (message.toString().includes('"branches.tips"')) answer = () => server.send(message);
      else server.send(message);
    });
  });
  const { repo, origin } = setup();
  addAged(repo, origin, [['one', 'Nia Nolan', 1]]);
  await open(page, repo);
  await expect.poll(() => !!answer).toBe(true);
  const button = view(page).getByRole('button', { name: /^Author: / });
  const picker = page.getByRole('dialog', { name: 'Latest commit by' });
  await button.click();
  await expect(picker).toHaveCount(0);
  answer!();
  await expect(picker.getByRole('option', { name: /^Nia Nolan/ })).toBeVisible();
});

test('filters by several authors, one after another, or by everyone but them', async ({ page }) => {
  const { repo, origin } = setup();
  addAged(repo, origin, [
    ['one', 'Nia Nolan', 1],
    ['two', 'Omar Ortiz', 2],
    ['three', 'Pia Pope', 3],
    ['four', 'Omar Ortiz', 400],
  ]);
  await open(page, repo);
  await search(page).fill('aged/');
  await expect.poll(() => listed(page)).toEqual(['one', 'two', 'three', 'four']);

  const button = view(page).getByRole('button', { name: /^Author: / });
  const picker = page.getByRole('dialog', { name: 'Latest commit by' });
  const text = picker.getByRole('combobox');
  const option = (name: string | RegExp) => picker.getByRole('option', { name });
  const except = picker.getByRole('checkbox', { name: 'Everyone but these' });
  await button.click();
  await expect(option('Any author')).toHaveAttribute('aria-selected', 'true');
  await expect(except).toBeDisabled();
  // Each counts at once, and the list stays for more.
  await option(/^Omar Ortiz/).click();
  await expect.poll(() => listed(page)).toEqual(['two', 'four']);
  await text.fill('nia');
  await text.press('Enter');
  await expect.poll(() => listed(page)).toEqual(['one', 'two', 'four']);
  await expect(button).toHaveAccessibleName('Author: Omar Ortiz, Nia Nolan');
  await except.click();
  await expect.poll(() => listed(page)).toEqual(['three']);
  await expect(button).toHaveAccessibleName('Author: Not Omar Ortiz, Nia Nolan');
  // Only one, whatever was checked before.
  await text.fill('pia');
  await text.press('ControlOrMeta+Enter');
  await expect(button).toHaveAccessibleName('Author: Pia Pope');
  await text.fill('');
  await option(/^Omar Ortiz/).hover();
  await option(/^Omar Ortiz/)
    .getByText('Only')
    .click();
  await expect.poll(() => listed(page)).toEqual(['two', 'four']);
  await text.press('Escape');
  await expect(picker).toBeHidden();
  await expect(button).toBeFocused();

  // In a narrow panel, the filters are in one menu that says what each is set to.
  await page.setViewportSize({ width: 560, height: 760 });
  await view(page).getByRole('button', { name: 'Filters: 1' }).click();
  await page.getByRole('menuitem', { name: 'Age…' }).click();
  await page.getByRole('dialog', { name: 'Latest commit' }).getByRole('combobox').fill('1y');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => listed(page)).toEqual(['four']);
  await view(page).getByRole('button', { name: 'Filters: 2' }).click();
  await expect(page.getByRole('menuitem', { name: 'Age…' })).toContainText('Over a year ago');
  await page.getByRole('menuitem', { name: 'Author…' }).click();
  await option('Any author').click();
  await expect(option('Any author')).toHaveAttribute('aria-selected', 'true');
  await text.press('Escape');
  await view(page).getByRole('button', { name: 'Filters: 1' }).click();
  await page.getByRole('menuitem', { name: 'Clear all filters' }).click();
  await expect(row(page, 'main')).toBeVisible();
});

test('selects several, and deletes them on the remote after a review', async ({ page }) => {
  const { repo, origin } = setup();
  await open(page, repo);
  await search(page).fill('bot');
  await row(page, 'bot/one').click();
  await row(page, 'bot/two').click({ modifiers: ['Shift'] });
  await expect(details(page).getByRole('heading', { name: '2 branches selected' })).toBeVisible();
  await details(page)
    .getByRole('button', { name: /^Delete/ })
    .click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('bot/one');
  await sheet
    .getByRole('button', { name: /^Delete/ })
    .last()
    .click();
  await expect(sheet).toBeHidden();
  await expect(list(page).getByRole('option')).toHaveCount(0);
  expect(refs(origin, 'refs/heads/bot/')).toEqual([]);
});

test('hides the details for a wider list, and remembers it', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  const width = async () => (await list(page).boundingBox())!.width;
  const before = await width();
  await view(page)
    .getByRole('button', { name: /^Hide details/ })
    .click();
  await expect(details(page)).toHaveCount(0);
  expect(await width()).toBeGreaterThan(before + 200);
  // What can be done with branches is in their menu as well.
  await row(page, 'bot/one').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Stop fetching…' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(row(page, 'main')).toBeVisible();
  await expect(details(page)).toHaveCount(0);
  await view(page)
    .getByRole('button', { name: /^Show details/ })
    .click();
  await expect(details(page)).toBeVisible();
});

test('View options says which columns show, and where the details go', async ({ page }) => {
  const { repo } = setup();
  await page.setViewportSize({ width: 1400, height: 800 });
  await open(page, repo);
  const heading = (name: RegExp) => view(page).getByRole('button', { name });
  const commitWidth = async () => (await row(page, 'main').locator('> span').nth(1).boundingBox())!.width;

  await expect(heading(/^Sort by author/)).toBeVisible();
  const before = await commitWidth();
  await tickOption(page, 'Author', 'Columns');
  await expect(heading(/^Sort by author/)).toHaveCount(0);
  // The latest commit has its room.
  expect(await commitWidth()).toBeGreaterThan(before);

  // The headings' own menu has the columns too, and the choice is remembered.
  await heading(/^Sort by date/).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Ahead and behind' }).click();
  await expect(heading(/^Compared with/)).toHaveCount(0);
  await page.reload();
  await expect(row(page, 'main')).toBeVisible();
  await expect(heading(/^Sort by date/)).toBeVisible();
  await expect(heading(/^Sort by author/)).toHaveCount(0);
  await expect(heading(/^Compared with/)).toHaveCount(0);

  await tickOption(page, 'Below the list', 'Details pane');
  await expect
    .poll(async () => (await details(page).boundingBox())!.y)
    .toBeGreaterThan((await list(page).boundingBox())!.y + 20);
  await view(page).getByRole('button', { name: 'View options' }).click();
  await page.getByRole('menuitem', { name: /^Compare with another branch/ }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
});

/** The headings, in the order they are in on screen. */
const headings = (page: Page) => view(page).getByRole('toolbar', { name: 'Columns' });
const headingOrder = (page: Page) =>
  headings(page)
    .locator('[data-column]')
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute('data-column')));
const cell = (page: Page, column: string) => headings(page).locator(`[data-column='${column}']`);
const widthOf = async (page: Page, column: string) => (await cell(page, column).boundingBox())!.width;
const edge = (page: Page, column: string) =>
  headings(page).getByRole('separator', { name: `Width of ${column}`, exact: true });

async function dragBy(page: Page, target: Locator, dx: number, release = true): Promise<void> {
  const box = (await target.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  if (release) await page.mouse.up();
}

test('columns are moved by dragging, from the keyboard and from the menu, and stay so', async ({ page }) => {
  const { repo } = setup();
  await page.setViewportSize({ width: 1800, height: 760 });
  await open(page, repo);
  const usual = ['name', 'subject', 'author', 'date', 'standing', 'sha'];
  await expect.poll(() => headingOrder(page)).toEqual(usual);

  // Dragged to the left of the author, without sorting by it.
  const from = (await cell(page, 'date').boundingBox())!;
  const to = (await cell(page, 'author').boundingBox())!;
  await dragBy(page, cell(page, 'date').getByRole('button'), to.x - from.x - from.width / 2 + 10);
  const moved = ['name', 'subject', 'date', 'author', 'standing', 'sha'];
  await expect.poll(() => headingOrder(page)).toEqual(moved);
  await expect(page.getByRole('button', { name: 'Sort by date (now)' })).toBeVisible();
  // The rows follow.
  const cells = row(page, 'main').locator('> span');
  await expect(cells.nth(3)).toContainText('Carol Chen');

  // Escape takes a drag back.
  await dragBy(page, cell(page, 'name').getByRole('button'), 700, false);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await headingOrder(page)).toEqual(moved);

  // A drag ends without sorting, and the next key sorts.
  await dragBy(page, cell(page, 'subject').getByRole('button'), 20);
  const author = page.getByRole('button', { name: /^Sort by author/ });
  await author.focus();
  await page.keyboard.press('Enter');
  await expect(author).toHaveAccessibleName('Sort by author (now)');

  // From the keyboard, the heading keeps the focus.
  await page.keyboard.press('Alt+ArrowLeft');
  await expect
    .poll(() => headingOrder(page))
    .toEqual(usual.toSpliced(3, 1).toSpliced(2, 1, 'author', 'date'));
  await expect(author).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('button', { name: 'Latest commit', exact: true })).toBeFocused();

  await page.reload();
  await expect(row(page, 'main')).toBeVisible();
  expect(await headingOrder(page)).toEqual(usual);
  await cell(page, 'sha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move Commit hash left' }).click();
  await expect
    .poll(() => headingOrder(page))
    .toEqual(['name', 'subject', 'author', 'date', 'sha', 'standing']);
  await cell(page, 'sha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reset columns' }).click();
  await expect.poll(() => headingOrder(page)).toEqual(usual);
});

test('columns are resized at their edges, and the latest commit has the room that is left', async ({
  page,
}) => {
  const { repo } = setup();
  await page.setViewportSize({ width: 1800, height: 760 });
  await open(page, repo);
  const [name, subject, author] = [
    await widthOf(page, 'name'),
    await widthOf(page, 'subject'),
    await widthOf(page, 'author'),
  ];
  await dragBy(page, edge(page, 'Branch'), -80);
  await expect.poll(() => widthOf(page, 'name')).toBeCloseTo(name - 80, 0);
  expect(await widthOf(page, 'subject')).toBeCloseTo(subject + 80, 0);
  // Past the latest commit, the column after the edge.
  await dragBy(page, edge(page, 'Author'), -40);
  await expect.poll(() => widthOf(page, 'author')).toBeCloseTo(author + 40, 0);
  expect(await widthOf(page, 'name')).toBeCloseTo(name - 80, 0);

  // A drag taken back.
  await dragBy(page, edge(page, 'Author'), 60, false);
  await expect.poll(() => widthOf(page, 'author')).toBeCloseTo(author - 20, 0);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => widthOf(page, 'author')).toBeCloseTo(author + 40, 0);

  // From the keyboard, and as wide as the text with a double-click.
  await page.getByRole('button', { name: 'Sort by author' }).focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => widthOf(page, 'author')).toBeCloseTo(author + 56, 0);
  await edge(page, 'Author').dblclick();
  await expect.poll(() => widthOf(page, 'author')).toBeLessThan(author);
  const names = row(page, 'main').locator('> span').nth(2).locator('> span').last();
  expect(await names.evaluate((text) => text.scrollWidth <= text.clientWidth)).toBe(true);
  const fitted = await widthOf(page, 'author');

  // The widths stay: when the details go, and the next time.
  await view(page)
    .getByRole('button', { name: /^Hide details/ })
    .click();
  await expect.poll(() => widthOf(page, 'subject')).toBeGreaterThan(subject + 300);
  expect(await widthOf(page, 'author')).toBeCloseTo(fitted, 0);
  await page.reload();
  await expect(row(page, 'main')).toBeVisible();
  expect(await widthOf(page, 'author')).toBeCloseTo(fitted, 0);
  expect(await widthOf(page, 'name')).toBeCloseTo(name - 80, 0);
});

test('a folded Author keeps its icon, its sort direction and the full identity', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  const author = headings(page).getByRole('button', { name: /^Sort by author/ });
  const person = author.locator('.codicon-person');
  const identity = row(page, 'main').locator('> span').nth(2);
  const avatar = identity.locator('> span').first();
  await expect(identity).toContainText('Carol Chen');

  // Drag through the gap between a readable name and a single avatar.
  await dragBy(page, edge(page, 'Author'), 105, false);
  await expect(person).toBeVisible();
  await expect(headings(page).getByText('34 px')).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => widthOf(page, 'author')).toBe(34);
  await expect(author).toHaveAccessibleName('Sort by author');
  await expect(person).toHaveAttribute('aria-hidden', 'true');
  await expect(identity).toHaveText('CC');
  await expect(identity).toHaveAttribute('title', 'Carol Chen <carol@aurora.dev>');
  await expect(row(page, 'main')).toHaveAccessibleName(/Carol Chen/);
  const center = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    return box.x + box.width / 2;
  };
  expect(await center(person)).toBeCloseTo(await center(avatar), 0);

  await author.click();
  await expect(author).toHaveAccessibleName('Sort by author (now)');
  await expect(author.locator('.codicon-chevron-down')).toBeVisible();
  await author.click();
  await expect(author).toHaveAccessibleName('Sort by author (now the other way round)');
  const arrow = author.locator('.codicon-chevron-up');
  await expect(arrow).toBeVisible();
  const box = (await cell(page, 'author').boundingBox())!;
  const left = (await person.boundingBox())!;
  const right = (await arrow.boundingBox())!;
  expect(left.x).toBeGreaterThanOrEqual(box.x);
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  expect(right.x + right.width).toBeLessThanOrEqual(box.x + box.width);
  await page.mouse.move(0, 0);
  for (const theme of ['dark-modern', 'light-modern']) {
    await setTheme(page, theme);
    await expect.poll(() => lowContrast(author, 4.5, { icons: true })).toEqual([]);
  }

  await author.press('Shift+ArrowRight');
  await expect.poll(() => widthOf(page, 'author')).toBe(70);
  await expect(person).toBeVisible(); // The sort arrow needs room too.
  await edge(page, 'Author').dblclick();
  await expect(identity).toContainText('Carol Chen');
  await expect(author).toHaveText('Author');
  await expect(person).toHaveCount(0);
});

test('both column menus set author widths, and a narrow list keeps the preference', async ({ page }) => {
  const { repo, origin } = setup();
  addAged(repo, origin, [['long', 'Nia Extremelylongsurname', 4]]);
  await open(page, repo);
  const author = headings(page).getByRole('button', { name: /^Sort by author/ });
  const choose = (name: RegExp) => page.getByRole('menuitem', { name }).click();
  const width = (pixels: number) => expect.poll(() => widthOf(page, 'author')).toBe(pixels);
  await author.click({ button: 'right' });
  await choose(/^Avatar only/);
  await width(34);
  await page.reload();
  await expect(author.locator('.codicon-person')).toBeVisible();
  await width(34);
  await author.press('Shift+F10');
  await choose(/^Compact names/);
  await width(108);
  const long = row(page, 'aged/long');
  await expect(long.getByText('Nia E.', { exact: true })).toBeVisible();
  await expect(long).toHaveAccessibleName(/Nia Extremelylongsurname/);
  await author.click({ button: 'right' });
  await choose(/^Fit to text/);
  await expect(long.getByText('Nia Extremelylongsurname', { exact: true })).toBeVisible();

  await view(page).getByRole('button', { name: 'View options' }).click();
  await choose(/^Columns/);
  await choose(/^Author width/);
  await choose(/^Standard width/);
  await width(168);
  await choose(/^Compact names/);
  await width(108);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 650, height: 760 });
  await expect(author.locator('.codicon-person')).toBeVisible();
  await width(34);
  await page.setViewportSize({ width: 1440, height: 760 });
  await width(108);
  await expect(author).toHaveText('Author');

  await author.press('Alt+ArrowLeft');
  await tickOption(page, 'Commit hash', 'Columns');
  const order = await headingOrder(page);
  await author.click({ button: 'right' });
  await choose(/^Reset widths/);
  await width(168);
  expect(await headingOrder(page)).toEqual(order);
});

test('dates and hashes use the room given to them, including the date setting', async ({ page }) => {
  await page.setViewportSize({ width: 2000, height: 760 });
  const { repo } = setup();
  await open(page, repo);
  const main = row(page, 'main').locator('> span');
  const date = main.nth(3);
  const hash = main.last();
  await tickOption(page, 'Day and time');
  await expect.poll(() => widthOf(page, 'date')).toBe(138);
  await dragBy(page, edge(page, 'Date'), 80);
  await expect(cell(page, 'date').locator('.codicon-calendar')).toBeVisible();
  await expect(date).toHaveText(/^2024$|^Jun 2024$/);
  await edge(page, 'Date').dblclick();
  await expect(date).toHaveText(/Jun .*2024, .*:/);
  await edge(page, 'Commit hash').dblclick();
  const full = git(repo, 'rev-parse', 'main');
  await expect(hash).toHaveText(full);
  await page.setViewportSize({ width: 1440, height: 760 });
  await expect(cell(page, 'sha')).toHaveCount(0);
  await cell(page, 'date').click({ button: 'right' });
  await expect(page.getByRole('menuitemcheckbox', { name: /^Commit hash/ })).toContainText('No room');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 2000, height: 760 });
  await expect(hash).toHaveText(full);
});

test('files, lines and the remote have columns, counted only while they show', async ({ page }) => {
  const { repo } = setup();
  git(repo, 'branch', 'private', 'feature/search');
  await page.setViewportSize({ width: 1900, height: 760 });
  await page.addInitScript(() => {
    const log: string[] = [];
    Object.assign(globalThis, { asked: log });
    const parse = JSON.stringify.bind(JSON);
    JSON.stringify = ((value: unknown, ...rest: never[]) => {
      const { method, params } = (value ?? {}) as { method?: string; params?: { lines?: boolean } };
      if (method === 'branches.changes') log.push(params?.lines ? 'lines' : 'files');
      return parse(value, ...rest);
    }) as typeof JSON.stringify;
  });
  await open(page, repo);
  const asked = () => page.evaluate(() => (globalThis as unknown as { asked: string[] }).asked);
  const show = (name: string) => tickOption(page, name, 'Columns');
  const at = async (name: string, column: string) =>
    row(page, name)
      .locator('> span')
      .nth((await headingOrder(page)).indexOf(column));
  // The hash shows from the start; nothing is counted for columns that do not.
  await expect(await at('main', 'sha')).toHaveText(git(repo, 'rev-parse', '--short=8', 'main'));
  await expect(row(page, 'feature/search')).toHaveAccessibleName(/3 commits of its own/);
  expect(await asked()).toEqual([]);

  const [files] = git(repo, 'diff', '--shortstat', 'origin/main...feature/search').match(/\d+/)!;
  await show('Files changed');
  await expect(await at('feature/search', 'files')).toHaveText(files);
  expect([...new Set(await asked())]).toEqual(['files']);
  // Nothing to say of one that is merged, or of the branch compared with.
  await expect(await at('old/idea', 'files')).toHaveText('');

  await show('Lines changed');
  await expect(await at('feature/search', 'lines')).toHaveText(/^\+\d/);
  await expect(row(page, 'feature/search')).toHaveAccessibleName(/\d+ lines? added/);

  await show('Remote');
  await expect(await at('private', 'remote')).toHaveText('Only here');
  await expect(await at('main', 'remote')).toHaveText(/^origin1/);
  // What the column says, the name does not say again.
  await expect((await at('main', 'name')).locator('[data-sync]')).toHaveCount(0);
  await view(page).getByRole('button', { name: 'Sort by remote' }).click();
  await expect(list(page).getByRole('option').first()).toHaveAccessibleName(/to push/);
  await expect(list(page).getByRole('option').last()).toHaveAccessibleName(/tracks no remote branch/);
});

test('lists the branches of the sources checked, with several remotes', async ({ page }) => {
  const { repo, origin } = setup();
  git(repo, 'branch', 'private');
  const fork = join(dirname(repo), 'fork.git');
  execFileSync('git', ['clone', '-q', '--bare', origin, fork]);
  git(fork, 'branch', 'fork-only', 'main');
  git(repo, 'remote', 'add', 'fork', fork);
  git(repo, 'fetch', '-q', 'fork');
  await open(page, repo);
  const where = view(page).getByRole('button', { name: /^Where: / });
  const source = (name: RegExp) => page.getByRole('menuitemcheckbox', { name });
  await expect(where).toHaveText('All sources');
  // One of a name on two remotes is listed for each, with the remote's name.
  await expect(row(page, 'origin/bot/one')).toBeVisible();
  await expect(row(page, 'fork/bot/one')).toBeVisible();

  // Checked off one after another: the menu stays open.
  await where.click();
  await source(/^origin/).click();
  await expect(source(/^origin/)).toHaveAttribute('aria-checked', 'false');
  await expect(where).toHaveText('Local, fork');
  await expect(row(page, 'origin/bot/one')).toHaveCount(0);
  await expect(row(page, 'fork/bot/one')).toBeVisible();
  await source(/^fork/).click();
  await expect(where).toHaveText('Local');
  await expect(list(page).getByRole('option', { name: /^fork\// })).toHaveCount(0);
  // One stays checked, and says why.
  await expect(source(/^Local \d/)).toHaveAttribute('aria-disabled', 'true');

  // Only one of them, at the end of its row or with Ctrl+Enter.
  await source(/^fork/).hover();
  await page.getByTitle('Only fork (Ctrl+Enter)').click();
  await expect(where).toHaveText('fork');
  await expect(row(page, 'fork/fork-only')).toBeVisible();
  await expect(row(page, 'private')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Control+Enter');
  await expect(where).toHaveText('origin');
  await source(/^Local only/).click();
  await expect(where).toHaveText('Local only');
  await expect(row(page, 'private')).toBeVisible();
  await expect(row(page, 'main')).toHaveCount(0);
  await expect(list(page).getByRole('option', { name: /^(origin|fork)\// })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(where).toBeFocused();
});

test('says what the list is narrowed to in full, in a panel of any width', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  const bar = view(page).getByRole('toolbar', { name: 'Find branches' });
  const cutOff = () =>
    bar
      .locator('button[aria-haspopup] > span:first-child')
      .evaluateAll((labels) =>
        labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent),
      );
  const check = async (widths: readonly number[]) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 420 });
      // With little room, every filter is in one menu.
      await expect(bar.getByRole('button', { name: /^Where: / })).toHaveCount(width < 740 ? 0 : 1);
      await expect.poll(cutOff).toEqual([]);
    }
  };
  await check([1440, 1000, 900, 790, 740, 700, 620]);
  // An age of your own can be long.
  await page.setViewportSize({ width: 1440, height: 420 });
  await bar.getByRole('button', { name: /^Latest commit/ }).click();
  await page.getByRole('dialog').getByRole('combobox').fill('6 months to 2 years');
  await page.keyboard.press('Enter');
  await expect(bar.getByRole('button', { name: 'Latest commit: 6 months to 2 years ago' })).toBeVisible();
  await check([1440, 1000, 900, 790, 740, 700, 620]);
});

test('opens the exact ahead and behind commits with editable branch filters', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  const branch = row(page, 'feature/search');
  const query = page.getByRole('textbox', { name: /Search commits/ });
  const back = page.getByRole('tab', { name: 'Branches', exact: true });
  await branch.getByTitle('Show 3 commits ahead of main').click();
  await expect(query).toHaveValue('branch:refs/heads/feature/search exclude:refs/remotes/origin/main');
  await expect(page.getByRole('radio', { name: 'Filter' })).toHaveAttribute('aria-checked', 'true');
  await expect(query.locator('xpath=..')).toHaveText('3');
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
  await expect(graphRow(page, 'Improve README')).toHaveCount(0);
  await back.click();
  await branch.getByTitle('Show 2 commits behind main').click();
  await expect(query).toHaveValue('branch:refs/remotes/origin/main exclude:refs/heads/feature/search');
  await expect(query.locator('xpath=..')).toHaveText('2');
  await expect(graphRow(page, 'Improve README')).toBeVisible();
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveCount(0);
  await back.click();
  await branch.click();
  await list(page).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'View', exact: true }).hover();
  await expect(page.getByRole('menuitem', { name: /Show commits behind main/ })).toBeVisible();
});

test('opens the compared commits for a tag without treating the tag as a branch', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  await view(page)
    .getByRole('button', { name: /Compare with another branch$/ })
    .click();
  await page.getByRole('dialog').getByRole('combobox').fill('v1.0.0');
  await page
    .getByRole('dialog')
    .getByRole('option', { name: /^v1\.0\.0/ })
    .first()
    .click();
  await row(page, 'feature/search').getByTitle('Show 3 commits ahead of v1.0.0').click();
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
  await expect(graphRow(page, 'Polish dashboard layout')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /Search commits/ })).toHaveValue('');
});

test('compares with another branch than the main one', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  await view(page)
    .getByRole('button', { name: /Compare with another branch$/ })
    .click();
  await page.getByRole('dialog').getByRole('combobox').fill('feature/search');
  await page
    .getByRole('dialog')
    .getByRole('option', { name: /feature\/search/ })
    .first()
    .click();
  await expect(view(page).getByRole('button', { name: 'Sort by vs. feature/search' })).toBeVisible();
  await expect(row(page, 'main')).toHaveAccessibleName(/3 commits of its own, 3 behind feature\/search$/);
  // The branch compared with has nothing to say about itself.
  await expect(row(page, 'feature/search')).not.toContainText('Merged');
});

test('names the branch compared with in full over its column, sorted by it too', async ({ page }) => {
  const { repo } = setup();
  // Two remotes have a main: the heading says whose it is.
  git(repo, 'remote', 'add', 'backup', join(dirname(repo), 'backup.git'));
  git(repo, 'update-ref', 'refs/remotes/backup/main', 'main~1');
  await open(page, repo);
  await view(page)
    .getByRole('button', { name: /Compare with another branch$/ })
    .click();
  await page.getByRole('dialog').getByRole('combobox').fill('origin/main');
  await page
    .getByRole('dialog')
    .getByRole('option', { name: /^origin\/main/ })
    .first()
    .click();
  const heading = view(page).getByRole('button', { name: /^Sort(ed)? by vs\. origin\/main/ });
  const missing = () =>
    heading.getByText('Vs. origin/main').evaluate((text) => text.scrollWidth - text.clientWidth);
  await expect.poll(missing).toBe(0);
  await heading.click();
  await expect(heading).toHaveAttribute('aria-pressed', 'true');
  expect(await missing()).toBe(0);
});

test('leaves branches out of what is fetched, and finds them again on the remote', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  await search(page).fill('bot');
  await row(page, 'bot/one').click();
  await page.keyboard.press('ControlOrMeta+a');
  await details(page)
    .getByRole('button', { name: /^Stop fetching/ })
    .click();
  const sheet = page.getByRole('dialog', { name: 'Branches to fetch from origin' });
  await expect(sheet.getByRole('radio', { name: /^All but these/ })).toBeChecked();
  await expect(sheet.getByRole('list', { name: 'Left out' })).toContainText('bot/*');
  await expect(sheet).toContainText('2 leave this repository');
  await sheet.getByRole('button', { name: 'Leave out 2' }).click();
  await expect(sheet).toBeHidden();
  expect(refs(repo, 'refs/remotes/origin/bot/')).toEqual([]);
  expect(git(repo, 'config', '--get-all', 'remote.origin.fetch').split('\n')).toEqual([
    '+refs/heads/*:refs/remotes/origin/*',
    '^refs/heads/bot/*',
  ]);

  // The search looks among the others when asked to.
  await expect(row(page, 'bot/one')).toHaveCount(0);
  await list(page)
    .getByRole('option', { name: /^Look among the branches of origin/ })
    .click();
  await expect(list(page).getByText('2 branches on origin, not fetched here')).toBeVisible();
  await expect(
    view(page)
      .getByRole('status')
      .filter({ hasText: /^2 found$/ }),
  ).toBeVisible();
  await row(page, 'bot/two').click();
  await expect(details(page)).toContainText('On origin, not fetched here');
  await details(page).getByRole('button', { name: 'Fetch it once' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Fetched origin/bot/two' })).toBeVisible();
  await expect(list(page).getByText('1 branch on origin, not fetched here')).toBeVisible();
  expect(refs(repo, 'refs/remotes/origin/bot/')).toEqual(['origin/bot/two']);

  // By keyboard: past the line between them, where Enter asks again, it fetches.
  await search(page).press('ArrowDown');
  await expect(row(page, 'bot/two')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(list(page).getByText('1 branch on origin, not fetched here')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'bot/one')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Fetched origin/bot/one' })).toBeVisible();
});

test('fetches only the branches chosen, and switches to one that was not', async ({ page }) => {
  const { repo } = setup();
  await open(page, repo);
  await view(page).getByRole('button', { name: 'Choose what to fetch…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Branches to fetch from origin' });
  // The arrow keys go past a way that brings a field; choosing it with a click goes to the field.
  const names = sheet.getByRole('textbox', { name: /^Names, or patterns/ });
  await sheet.getByRole('radio', { name: /^All branches/ }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(names).toBeVisible();
  await expect(sheet.getByRole('radio', { name: /^Only these/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(sheet.getByRole('radio', { name: /^All but these/ })).toBeChecked();
  await page.keyboard.press('Home');
  await expect(names).toBeHidden();
  await sheet.getByRole('radio', { name: /^Only these/ }).click();
  await expect(names).toBeFocused();
  await names.fill('a*b*c');
  await expect(names).toHaveAttribute('aria-invalid', 'true');
  await names.fill('review/*');
  await expect(sheet.getByText('Matches 1 branch.')).toBeVisible();
  await names.press('Enter');
  await expect(sheet.getByRole('list', { name: 'Fetched' })).toContainText('review/*');
  // What local branches pull from is always kept.
  await expect(sheet.getByRole('list', { name: 'Fetched' })).toContainText('always kept');
  await sheet.getByRole('button', { name: /^Leave out/ }).click();
  await expect(sheet).toBeHidden();
  const here = refs(repo, 'refs/remotes/origin/');
  expect(here).toContain('origin/review/maps');
  expect(here).toContain('origin/main');
  expect(here).not.toContain('origin/old/idea');

  await expect(details(page)).toContainText('Only some branches of origin are fetched');
  await search(page).fill('idea');
  await list(page)
    .getByRole('option', { name: /^Look among/ })
    .click();
  await row(page, 'old/idea').click();
  await details(page).getByRole('button', { name: 'Fetch and check out' }).click();
  await expect.poll(() => git(repo, 'branch', '--show-current')).toBe('old/idea');
  expect(git(repo, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/old/idea');
  // Fetched from now on.
  git(repo, 'fetch', '-q', '--prune', 'origin');
  expect(refs(repo, 'refs/remotes/origin/old/')).toEqual(['origin/old/idea']);
});

test('the branches pane hands a long search over, and folders can stop being fetched', async ({ page }) => {
  const { repo, origin } = setup();
  const main = git(origin, 'rev-parse', 'main');
  execFileSync('git', ['-C', origin, 'update-ref', '--stdin'], {
    input: Array.from({ length: 450 }, (_, n) => `create refs/heads/wx/ticket-${1000 + n} ${main}\n`).join(
      '',
    ),
  });
  git(repo, 'fetch', '-q', 'origin');
  await page.goto(harnessUrl({ repo }));
  const pane = page.getByRole('complementary', { name: 'Branches' });
  await pane.getByRole('textbox', { name: 'Filter branches and tags' }).fill('ticket');
  const all = pane.getByRole('button', { name: 'Show all 450 in Branches' });
  await all.scrollIntoViewIfNeeded();
  await all.click();
  await expect(search(page)).toHaveValue('ticket');
  await expect(details(page).getByRole('heading', { name: '450 branches found' })).toBeVisible();

  await page.getByRole('tab', { name: 'All', exact: true }).click();
  await pane.getByRole('textbox', { name: 'Filter branches and tags' }).fill('');
  await pane.getByRole('treeitem', { name: /^wx\b/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Stop fetching wx/*…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Branches to fetch from origin' });
  await sheet.getByRole('button', { name: 'Leave out 450' }).click();
  await expect(sheet).toBeHidden();
  expect(refs(repo, 'refs/remotes/origin/wx/')).toEqual([]);
});

/**
 * As `setup`, with six branches of Carol's on origin. One of them is fetched, with main: the others
 * are found once origin is asked.
 */
function setupAway(): { repo: string; origin: string } {
  const { repo, origin } = setup();
  for (const name of ['plan', 'add-tiles', 'fix-login', 'old-map', 'try-wind', 'use-cache'])
    git(origin, 'branch', `carol/${name}`, 'main');
  git(repo, 'remote', 'set-branches', 'origin', 'main', 'carol/plan');
  git(repo, 'fetch', '-q', '--prune', 'origin');
  return { repo, origin };
}

async function findAway(page: Page, remote = 'origin'): Promise<void> {
  await search(page).fill('carol');
  await list(page)
    .getByRole('option', { name: new RegExp(`^Look among the branches of ${remote} `) })
    .click();
  await expect(list(page).getByText(`5 branches on ${remote}, not fetched here`)).toBeVisible();
}

test('the branches pane finds a branch by its words, and sends on for those not fetched', async ({
  page,
}) => {
  const { repo } = setupAway();
  await page.goto(harnessUrl({ repo }));
  const pane = page.getByRole('complementary', { name: 'Branches' });
  const filter = pane.getByRole('textbox', { name: 'Filter branches and tags' });
  await filter.fill('login feature');
  await expect(pane.getByRole('treeitem', { name: 'feature/login' }).locator('mark')).toHaveText([
    'feature',
    'login',
  ]);

  // Not here: the Branches view can ask origin, and starts with the same words.
  await filter.fill('wind try');
  await expect(pane).toContainText('No branches or tags match “wind try”.');
  const look = pane.getByRole('button', { name: 'Look in Branches' });
  // (Offered once it is known that some of origin's branches are not fetched.)
  await expect(look).toBeVisible();
  await filter.press('Tab');
  await expect(look).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search(page)).toHaveValue('wind try');
  await list(page)
    .getByRole('option', { name: /^Look among the branches of origin / })
    .click();
  await expect(row(page, 'carol/try-wind')).toBeVisible();

  // With every branch fetched, the view knows no more than the pane.
  git(repo, 'remote', 'set-branches', 'origin', '*');
  await page.getByRole('tab', { name: 'All', exact: true }).click();
  await expect(pane).toContainText('No branches or tags match “wind try”.');
  await expect(look).toBeHidden();
});

const selected = (page: Page) => list(page).getByRole('option', { selected: true });
const isSelected = (page: Page, names: string[]) =>
  expect
    .poll(async () =>
      (await selected(page).evaluateAll((rows) => rows.map((one) => one.getAttribute('aria-label')))).map(
        (name) => name?.split(',')[0],
      ),
    )
    .toEqual(names);
const carol = (...names: string[]) => names.map((name) => `carol/${name}`);
const toast = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

test('selects branches that are not fetched, apart from those that are, and fetches them in one go', async ({
  page,
}) => {
  const { repo } = setupAway();
  await open(page, repo);
  await findAway(page);
  // Everything listed counts.
  await expect(
    view(page)
      .getByRole('status')
      .filter({ hasText: /^6 found$/ }),
  ).toBeVisible();
  await expect(details(page).getByRole('heading', { name: '6 branches found' })).toBeVisible();
  await expect(details(page)).toContainText('1 here, 5 on origin and not fetched');

  await row(page, 'carol/add-tiles').click();
  await row(page, 'carol/old-map').click({ modifiers: ['ControlOrMeta'] });
  await isSelected(page, carol('add-tiles', 'old-map'));
  await expect(details(page).getByRole('heading', { name: '2 branches selected' })).toBeVisible();
  await expect(details(page)).toContainText('On origin, not fetched here');
  await row(page, 'carol/old-map').click({ modifiers: ['ControlOrMeta'] });
  await isSelected(page, carol('add-tiles'));
  await row(page, 'carol/try-wind').click({ modifiers: ['Shift'] });
  await isSelected(page, carol('old-map', 'try-wind'));
  // One of the other kind starts a new selection, either way.
  await row(page, 'carol/plan').click({ modifiers: ['ControlOrMeta'] });
  await isSelected(page, carol('plan'));
  await row(page, 'carol/fix-login').click({ modifiers: ['Shift'] });
  await isSelected(page, carol('fix-login'));

  // From the keyboard, a selection goes no further than its kind.
  await page.keyboard.press('Shift+ArrowDown');
  await isSelected(page, carol('fix-login', 'old-map'));
  await page.keyboard.press('Shift+Home');
  await isSelected(page, carol('add-tiles', 'fix-login'));
  await page.keyboard.press('Shift+ArrowUp');
  await isSelected(page, carol('add-tiles', 'fix-login'));
  await page.keyboard.press('ControlOrMeta+a');
  await isSelected(page, carol('add-tiles', 'fix-login', 'old-map', 'try-wind', 'use-cache'));
  await row(page, 'carol/plan').click();
  await page.keyboard.press('ControlOrMeta+a');
  await isSelected(page, carol('plan'));
  await list(page).getByText('Select all 5').click();
  await expect(details(page).getByRole('heading', { name: '5 branches selected' })).toBeVisible();

  const before = git(repo, 'config', '--get-all', 'remote.origin.fetch');
  await details(page).getByRole('button', { name: 'Fetch these once' }).click();
  await expect(toast(page, 'Fetched 5 branches from origin')).toBeVisible();
  expect(refs(repo, 'refs/remotes/origin/carol/')).toHaveLength(6);
  expect(git(repo, 'config', '--get-all', 'remote.origin.fetch')).toBe(before);
  // They stay selected: now there is more to do with them.
  await expect(list(page).getByText(/not fetched here$/)).toHaveCount(0);
  await expect(selected(page)).toHaveCount(5);
  await expect(details(page).getByRole('heading', { name: '5 branches selected' })).toBeVisible();
  await expect(details(page).getByRole('button', { name: 'Show in graph' })).toBeEnabled();
});

test('the menu of several that are not fetched says how many, and Enter fetches them all', async ({
  page,
}) => {
  const { repo, origin } = setupAway();
  await open(page, repo);
  await findAway(page);
  await row(page, 'carol/add-tiles').click();
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('Shift+ArrowUp');
  await isSelected(page, carol('add-tiles', 'fix-login', 'old-map', 'try-wind'));
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('4 branches');
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^Fetch these once/,
    /^Fetch these from now on…/,
    /^Copy 4 names/,
  ]);
  await menu.getByRole('menuitem', { name: 'Copy 4 names' }).click();
  await expect(toast(page, '4 names')).toBeVisible();
  // On one of them, for all of them; on another, for that one.
  await row(page, 'carol/old-map').click({ button: 'right' });
  await expect(menu).toContainText('4 branches');
  await page.keyboard.press('Escape');
  await row(page, 'carol/use-cache').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Fetch and check out' })).toBeVisible();
  await page.keyboard.press('Escape');
  await isSelected(page, carol('use-cache'));

  // One was deleted there meanwhile: the others come, and it leaves the list.
  git(origin, 'branch', '-D', 'carol/old-map');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await isSelected(page, carol('old-map', 'try-wind', 'use-cache'));
  await page.keyboard.press('Enter');
  const said = toast(page, 'Fetched 2 branches from origin');
  await expect(said).toBeVisible();
  await expect(said).toContainText('origin no longer has carol/old-map');
  await isSelected(page, carol('try-wind', 'use-cache'));
  await expect(list(page).getByText('2 branches on origin, not fetched here')).toBeVisible();
  await expect(row(page, 'carol/old-map')).toHaveCount(0);
});

test('fetches many from now on: how many come, one command, and the pattern they share', async ({ page }) => {
  const { repo, origin } = setupAway();
  await open(page, repo);
  await findAway(page);
  await list(page).getByText('Select all 5').click();
  await details(page).getByRole('button', { name: 'Fetch these from now on…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Branches to fetch from origin' });
  const names = sheet.getByRole('list', { name: 'Fetched' });
  await expect(names.getByText('new', { exact: true })).toHaveCount(5);
  await expect(sheet).toContainText('change this list again');
  await expect(sheet).toContainText('5 come with this fetch');
  // What is here stays, also what no fetch brings (bot/one and the others).
  await expect(sheet).not.toContainText('leave this repository');
  await expect(sheet).toContainText('remote set-branches --add origin');
  await expect(sheet).not.toContainText('config --add');
  // The only other one that fits is here already.
  await expect(sheet).toContainText('With these, every branch that starts with carol/ is here');
  await sheet.getByRole('button', { name: 'Fetch carol/* instead' }).click();
  await expect(names).toContainText('carol/*');
  await expect(names).toContainText('6 branches');
  await expect(names).not.toContainText('carol/old-map');
  await expect(sheet).toContainText('5 come with this fetch');
  await sheet.getByRole('button', { name: 'List the names instead' }).click();
  await expect(names).toContainText('carol/old-map');
  await sheet.getByRole('button', { name: 'Fetch carol/* instead' }).click();
  await sheet.getByRole('button', { name: 'Fetch 5' }).click();
  await expect(sheet).toBeHidden();
  await expect(selected(page)).toHaveCount(5);
  expect(refs(repo, 'refs/remotes/origin/carol/')).toHaveLength(6);
  expect(git(repo, 'config', '--get-all', 'remote.origin.fetch').split('\n')).toContain(
    '+refs/heads/carol/*:refs/remotes/origin/carol/*',
  );
  git(origin, 'branch', 'carol/next', 'main');
  git(repo, 'fetch', '-q', 'origin');
  expect(refs(repo, 'refs/remotes/origin/carol/')).toContain('origin/carol/next');
});

test('selects branches that are not fetched across remotes', async ({ page }) => {
  const { repo, origin } = setupAway();
  const fork = join(dirname(repo), 'fork.git');
  execFileSync('git', ['clone', '-q', '--bare', origin, fork]);
  git(repo, 'remote', 'add', '-t', 'main', 'fork', fork);
  git(repo, 'fetch', '-q', 'fork');
  git(fork, 'branch', '-D', 'carol/plan');
  await open(page, repo);
  await findAway(page);
  await findAway(page, 'fork');
  await row(page, 'fork/carol/try-wind').click();
  // Past the line between them.
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(details(page).getByRole('heading', { name: '3 branches selected' })).toBeVisible();
  await expect(details(page)).toContainText('On fork and origin, not fetched here');
  await expect(details(page).getByRole('button', { name: 'Fetch 2 of fork from now on…' })).toBeVisible();
  await expect(details(page).getByRole('button', { name: 'Fetch 1 of origin from now on…' })).toBeVisible();
  await details(page).getByRole('button', { name: 'Fetch these once' }).click();
  await expect(toast(page, 'Fetched 3 branches: 2 from fork and 1 from origin')).toBeVisible();
  await expect(selected(page)).toHaveCount(3);
  expect(refs(repo, 'refs/remotes/fork/carol/')).toHaveLength(2);
});

test('selects and fetches thousands of branches at once', async ({ page }) => {
  const { repo, origin } = setupAway();
  const main = git(origin, 'rev-parse', 'main').trim();
  execFileSync('git', ['-C', origin, 'update-ref', '--stdin'], {
    input: Array.from({ length: 3000 }, (_, n) => `create refs/heads/import/${n} ${main}\n`).join(''),
  });
  await open(page, repo);
  await search(page).fill('import/');
  await list(page)
    .getByRole('option', { name: /^Look among the branches of origin / })
    .click();
  await list(page).getByText('Select all 3,000').click();
  await expect(details(page).getByRole('heading', { name: '3,000 branches selected' })).toBeVisible();
  // Too many names for the settings, and the pattern that stands for all of them is offered.
  await details(page).getByRole('button', { name: 'Fetch these from now on…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Branches to fetch from origin' });
  await expect(sheet.getByRole('button', { name: 'Fetch import/* instead' })).toBeVisible();
  await expect(sheet).toContainText('That is 3,001 names, and git reads them all at every fetch');
  await sheet.getByRole('button', { name: 'Fetch import/* instead' }).click();
  await expect(sheet.getByRole('button', { name: /^Fetch 3,000$/ })).toBeEnabled();
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await details(page).getByRole('button', { name: 'Fetch these once' }).click();
  await expect(toast(page, 'Fetched 3,000 branches from origin')).toBeVisible();
  await expect(details(page).getByRole('heading', { name: '3,000 branches selected' })).toBeVisible();
  expect(refs(repo, 'refs/remotes/origin/import/')).toHaveLength(3000);
});
