import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { DEMO_REMOTE, harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

/*
 * Every place that finds things by what is typed marks what it matched, and in the same way: the
 * log (see search-matches.spec.ts), the branches pane, the Branches view, the lists to pick from,
 * the files of a commit and the console.
 */

test.use({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });

const LONG = 'feature/keep-the-settings-of-every-panel-that-was-ever-opened-search-again';

/** The demo with branches, a stash and a file that have “search” in different places. */
function setup(): string {
  const repo = copyDemo({ stash: true });
  const origin = join(dirname(repo), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', DEMO_REMOTE, origin]);
  git(repo, 'remote', 'set-url', 'origin', origin);
  git(repo, 'branch', LONG);
  mkdirSync(join(repo, 'src/search'), { recursive: true });
  writeFileSync(join(repo, 'src/search/list.ts'), 'export {};\n');
  writeFileSync(join(repo, 'src/research.ts'), 'export {};\n');
  git(repo, 'add', '--', 'src/search/list.ts', 'src/research.ts');
  git(repo, 'commit', '-q', '-m', 'Add the finder');
  writeFileSync(join(repo, 'src/research.ts'), 'export const draft = 1;\n');
  git(repo, 'stash', 'push', '-q', '-m', 'Half of the search page', '--', 'src/research.ts');
  return repo;
}

const pane = (page: Page) => page.getByRole('complementary', { name: 'Branches' });
const paneFilter = (page: Page) => pane(page).getByRole('textbox', { name: 'Filter branches and tags' });
const view = (page: Page) => page.getByRole('tabpanel');
const branches = (page: Page) => view(page).getByRole('listbox', { name: 'Branches' });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Branches to show' });
const files = (page: Page) =>
  page
    .getByRole('complementary', { name: 'Commit details' })
    .getByRole('list', { name: /files of this commit/i });
const marks = (within: Locator) => within.locator('mark');
/** How a mark looks: its color, and how high it is. */
const look = (element: Locator) =>
  element.evaluate((node) => {
    const { getComputedStyle } = globalThis as unknown as {
      getComputedStyle(node: unknown): { backgroundColor: string };
    };
    return {
      background: getComputedStyle(node).backgroundColor,
      height: Math.round((node as unknown as { offsetHeight: number }).offsetHeight),
    };
  });
/** Whether an element shows whole in the one that would cut it off. */
const inSight = (element: Locator, container: Locator) =>
  Promise.all([element.boundingBox(), container.boundingBox()]).then(
    ([inner, outer]) =>
      !!inner && !!outer && inner.width > 8 && inner.x + inner.width <= outer.x + outer.width,
  );

async function open(page: Page, repo: string, theme?: string): Promise<void> {
  await page.goto(harnessUrl({ repo, theme }));
  await expect(graphRow(page, 'Add the finder')).toBeVisible();
}

async function openBranches(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: 'Branches', exact: true }).click();
  await expect(branches(page).getByRole('option').first()).toBeVisible();
}

async function openPicker(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Several branches/ }).click();
  return picker(page).getByRole('combobox');
}

async function openFiles(page: Page, text: string): Promise<void> {
  await graphRow(page, 'Add the finder').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await details.getByRole('radio', { name: 'All files' }).click();
  await details.getByRole('textbox', { name: 'Find a file by name' }).fill(text);
}

test('the branches pane marks what its filter matched, in branches, remotes and stashes', async ({
  page,
}) => {
  await open(page, setup());
  await expect(marks(pane(page))).toHaveCount(0);
  await paneFilter(page).fill('SEARCH');
  const tree = pane(page).getByRole('tree');
  const here = tree.getByRole('treeitem', { name: 'feature/search', exact: true }).first();
  await expect(marks(here)).toHaveText(['search']);
  await expect(marks(tree.getByRole('treeitem', { name: /Half of the search page/ }))).toHaveText(['search']);

  // A long name is cut around its match, and read out whole.
  const long = tree.getByRole('treeitem', { name: LONG });
  await expect(marks(long)).toHaveText(['search']);
  expect(await inSight(marks(long), long)).toBe(true);

  // Found by the remote's name: its heading says so.
  await paneFilter(page).fill('origin/ma');
  await expect(marks(tree)).toHaveText(['origin', 'ma']);
  await paneFilter(page).fill('');
  await expect(marks(tree)).toHaveCount(0);
});

test('the Branches view marks names, and shows the remote where its name is what matched', async ({
  page,
}) => {
  await open(page, setup());
  await openBranches(page);
  const search = view(page).getByRole('textbox', { name: 'Search the branches by name' });
  await search.fill('fea search');
  const row = branches(page).getByRole('option', { name: /^feature\/search,/ });
  await expect(marks(row)).toHaveText(['fea', 'search']);
  const long = branches(page).getByRole('option', { name: new RegExp(`^${LONG}`) });
  await expect(marks(long)).toHaveText(['fea', 'search']);

  await search.fill('origin/rev');
  const found = branches(page).getByRole('option', { name: /review\/maps/ });
  await expect(marks(found)).toHaveText(['origin', 'rev']);
  await expect(found).toContainText('origin/');
});

test('a list to pick from marks the words in names and descriptions', async ({ page }) => {
  await open(page, setup());
  const input = await openPicker(page);
  await expect(marks(picker(page))).toHaveCount(0);
  await input.fill('sea fea');
  const option = picker(page)
    .getByRole('option', { name: /^feature\/search/ })
    .first();
  // In the name, and in the branch it tracks.
  await expect(marks(option)).toHaveText(['fea', 'sea', 'fea', 'sea']);
  // What the text can mean by itself is no match.
  await input.fill('feature/*');
  const glob = picker(page).getByRole('option', { name: /feature\/\*/ });
  await expect(glob).toBeVisible();
  await expect(marks(glob)).toHaveCount(0);
});

test('finding a file marks its name, or with a “/” its path', async ({ page }) => {
  await open(page, setup());
  await openFiles(page, 'search');
  // By name: the folder is not what matched.
  await expect(files(page).getByRole('listitem')).toHaveCount(1);
  await expect(marks(files(page))).toHaveText(['search']);
  await expect(files(page).getByRole('listitem').first()).toContainText('research.ts');

  await openFiles(page, 'src/search/li');
  await expect(marks(files(page))).toHaveText(['li', 'src/search']);
});

test('the console marks what its filter matched in commands, across their words', async ({ page }) => {
  await open(page, setup());
  await page.getByRole('tab', { name: /Console/ }).click();
  await page.getByRole('button', { name: 'All commands' }).click();
  const log = page.getByRole('log');
  await expect(log.getByRole('button', { name: /for-each-ref/ }).first()).toBeVisible();
  await expect(marks(log)).toHaveCount(0);
  await page.getByPlaceholder('Filter commands').fill('GIT for-each-ref');
  const found = log.getByRole('button', { name: /for-each-ref/ }).first();
  await expect(marks(found).first()).toHaveText('git for-each-ref');
  // Every row is here because something in it matched, and shows it.
  const rows = log.locator('[data-entry]');
  await expect.poll(() => rows.count()).toBeGreaterThan(0);
  expect(await rows.filter({ hasNot: page.locator('mark') }).count()).toBe(0);
  expect(await inSight(marks(found).first(), found)).toBe(true);
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`every filter marks its matches alike, and readably, in ${theme}`, async ({ page }) => {
    const readable = (within: Locator) =>
      expect.poll(() => lowContrast(within, 4.5, { hidden: true })).toEqual([]);
    await open(page, setup(), theme);
    await page.getByRole('textbox', { name: /Search commits/ }).fill('finder');
    const amber = await look(marks(graphRow(page, 'Add the finder')).first());
    await page.getByRole('textbox', { name: /Search commits/ }).fill('');

    await paneFilter(page).fill('search');
    const tree = pane(page).getByRole('tree');
    const half = tree.getByRole('treeitem', { name: /Half of the search page/ });
    await expect(marks(half)).toHaveCount(1);
    expect(await look(marks(half))).toEqual(amber);
    await readable(marks(half).locator('..'));
    await readable(marks(tree.getByRole('treeitem', { name: LONG })).locator('..'));

    await openFiles(page, 'src/search/li');
    await expect(marks(files(page))).toHaveCount(2);
    // Files are in smaller letters, and commands in a font of their own: as high as those are.
    expect((await look(marks(files(page)).first())).background).toBe(amber.background);
    await page.mouse.move(2, 2);
    for (const at of [0, 1]) await readable(marks(files(page)).nth(at).locator('..'));

    const input = await openPicker(page);
    await input.fill('sea');
    const options = picker(page).getByRole('option', { name: /search/ });
    await expect.poll(() => options.count()).toBeGreaterThan(1);
    await readable(options.first());
    await readable(options.nth(1));
    expect(await look(marks(options.nth(1)).first())).toEqual(amber);
    await page.keyboard.press('Escape');

    await openBranches(page);
    await view(page).getByRole('textbox', { name: 'Search the branches by name' }).fill('search');
    const rows = branches(page).getByRole('option', { name: /search/ });
    await expect(marks(rows.nth(1))).not.toHaveCount(0);
    expect(await look(marks(rows.nth(1)).first())).toEqual(amber);
    for (const at of [0, 1]) await readable(marks(rows.nth(at)).first().locator('..'));

    await page.getByRole('tab', { name: /Console/ }).click();
    await page.getByRole('button', { name: 'All commands' }).click();
    await page.getByPlaceholder('Filter commands').fill('git for-each-ref --');
    const command = page
      .getByRole('log')
      .getByRole('button', { name: /for-each-ref/ })
      .first();
    await expect(marks(command).first()).toBeVisible();
    expect((await look(marks(command).first())).background).toBe(amber.background);
    await readable(marks(command).first().locator('..'));
  });
