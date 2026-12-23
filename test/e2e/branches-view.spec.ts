import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_REMOTE, harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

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
  await view(page)
    .getByRole('button', { name: /Merged or not/ })
    .click();
  await page.getByRole('menuitemcheckbox', { name: 'Merged into main', exact: true }).click();
  await expect(row(page, 'old/idea')).toBeVisible();
  await expect(row(page, 'feature/search')).toHaveCount(0);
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
  const options = () => view(page).getByRole('button', { name: 'View options' }).click();
  const heading = (name: RegExp) => view(page).getByRole('button', { name });
  const nameWidth = async () => (await row(page, 'main').locator('> span').first().boundingBox())!.width;

  await expect(heading(/^Sort by author/)).toBeVisible();
  const before = await nameWidth();
  await options();
  await page.getByRole('menuitemcheckbox', { name: 'Author' }).click();
  await expect(heading(/^Sort by author/)).toHaveCount(0);
  // The other columns take its room.
  expect(await nameWidth()).toBeGreaterThan(before);

  // The headings' own menu has the columns too, and the choice is remembered.
  await heading(/^Sort by date/).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Ahead and behind' }).click();
  await expect(heading(/^Compared with/)).toHaveCount(0);
  await page.reload();
  await expect(row(page, 'main')).toBeVisible();
  await expect(heading(/^Sort by date/)).toBeVisible();
  await expect(heading(/^Sort by author/)).toHaveCount(0);
  await expect(heading(/^Compared with/)).toHaveCount(0);

  await options();
  await page.getByRole('menuitemcheckbox', { name: /^Below the list/ }).click();
  await expect
    .poll(async () => (await details(page).boundingBox())!.y)
    .toBeGreaterThan((await list(page).boundingBox())!.y + 20);
  await options();
  await page.getByRole('menuitem', { name: /^Compare with another branch/ }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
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
  for (const width of [1440, 1000, 900, 790, 700, 620]) {
    await page.setViewportSize({ width, height: 420 });
    await expect(bar.getByRole('button', { name: /^Where: / })).toBeVisible();
    await expect
      .poll(() =>
        bar
          .locator('button[aria-haspopup="menu"] > span:first-child')
          .evaluateAll((labels) =>
            labels
              .filter((label) => label.scrollWidth > label.clientWidth + 1)
              .map((label) => label.textContent),
          ),
      )
      .toEqual([]);
  }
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
  await sheet.getByRole('radio', { name: /^Only these/ }).click();
  const names = sheet.getByRole('textbox', { name: /^Names, or patterns/ });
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
  await details(page).getByRole('button', { name: 'Fetch and switch to it' }).click();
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
