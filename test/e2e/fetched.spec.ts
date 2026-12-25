import { execFileSync } from 'node:child_process';
import { cpSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEMO_REMOTE, harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

/*
 * What a fetch brought: at hand from its message and, later, from Fetch's menu, as a search.
 */

test.use({ viewport: { width: 1280, height: 620 }, reducedMotion: 'reduce' });

const NEW = ['Start a changelog', 'Say how to install it'];

/** The demo, with a remote that someone else pushed to: a commit on main and one on a new branch. */
function setup(): { repo: string; push: (subject: string) => void } {
  const repo = copyDemo();
  const remote = join(dirname(repo), 'aurora-remote.git');
  cpSync(DEMO_REMOTE, remote, { recursive: true });
  git(repo, 'remote', 'set-url', 'origin', remote);
  const other = join(dirname(repo), 'other');
  execFileSync('git', ['clone', '-q', remote, other]);
  const push = (subject: string, branch = 'main') => {
    writeFileSync(join(other, `${subject}.md`), `${subject}\n`);
    git(other, 'add', '.');
    git(other, 'commit', '-qm', subject);
    git(other, 'push', '-q', 'origin', `HEAD:${branch}`);
  };
  push(NEW[0]!);
  push(NEW[1]!, 'docs/install');
  return { repo, push };
}

const search = (page: Page) => page.getByRole('textbox', { name: /^Search commits/ });
const searchBox = (page: Page) => page.locator('label').filter({ has: search(page) });
const fetchButton = (page: Page) =>
  page.getByRole('group', { name: 'Sync' }).getByRole('button', { name: 'Fetch' });

/** Fetches, and returns the message of what came. */
async function fetch(page: Page): Promise<Locator> {
  await fetchButton(page).click();
  const message = page.getByRole('status').locator(':scope > *').filter({ hasText: 'Fetched origin' });
  await expect(message).toContainText('(2 new commits)');
  return message;
}

/** The new commits stand out, as what a search found, and the search box has the keyboard. */
async function expectShown(page: Page, subjects = NEW): Promise<void> {
  await expect(search(page)).toHaveValue('fetched:last');
  await expect(search(page)).toBeFocused();
  await expect(searchBox(page)).toContainText(new RegExp(`\\b${subjects.length}$`));
  for (const subject of subjects) await expect(graphRow(page, subject)).not.toHaveClass(/dim/);
  await expect(graphRow(page, 'Improve README')).toHaveClass(/dim/);
}

test('Show in the message finds what came, and Escape brings back the search typed before', async ({
  page,
}) => {
  const { repo } = setup();
  await page.goto(harnessUrl({ repo }));
  await search(page).fill('dark');
  await expect(searchBox(page)).toContainText(/\d$/);
  const message = await fetch(page);
  await expect(message.locator('[data-time-left]')).toHaveCSS('animation-duration', /\b6s/);
  await message.getByRole('button', { name: 'Show' }).click();
  await expectShown(page);
  // It is a search like any other: its arrows, and Filter.
  await page.keyboard.press('ArrowDown');
  await expect(searchBox(page)).toContainText('1 of 2');
  await page.keyboard.press('ArrowDown');
  await expect(searchBox(page)).toContainText('2 of 2');
  await page.getByRole('radio', { name: 'Filter' }).click();
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveCount(0);
  await expect(graphRow(page, NEW[0]!)).toBeVisible();
  await page.getByRole('radio', { name: 'Highlight' }).click();

  await search(page).press('Escape');
  await expect(search(page)).toHaveValue('dark');
  await expect(graphRow(page, 'Add dark mode toggle')).not.toHaveClass(/dim/);
  await expect(graphRow(page, NEW[0]!)).toHaveClass(/dim/);
  await search(page).press('Escape');
  await expect(search(page)).toHaveValue('');
});

test('the arrows keep their place in a search when a fetch brings another match', async ({ page }) => {
  const { repo, push } = setup();
  await page.goto(harnessUrl({ repo }));
  await search(page).fill('add');
  await expect(searchBox(page)).toContainText(/\d$/);
  const found = Number(/\d+$/.exec((await searchBox(page).innerText()).trim())![0]);
  await search(page).press('ArrowDown');
  await search(page).press('ArrowDown');
  await expect(searchBox(page)).toContainText(`2 of ${found}`);
  const at = await page.locator('[role="row"][aria-selected="true"]').getAttribute('aria-label');
  // It is newer than the others, so that the commit the arrows are at is the third of them.
  push('Add a chart of the week');
  await fetchButton(page).click();
  await expect(searchBox(page)).toContainText(`3 of ${found + 1}`);
  await search(page).press('ArrowUp');
  await search(page).press('ArrowDown');
  await expect(searchBox(page)).toContainText(`3 of ${found + 1}`);
  expect(await page.locator('[role="row"][aria-selected="true"]').getAttribute('aria-label')).toBe(at);
});

test('Fetch’s menu shows them later on: after a reload, a fetch that brings nothing, from any tab', async ({
  page,
}) => {
  const { repo, push } = setup();
  await page.goto(harnessUrl({ repo }));
  // Nothing was fetched yet: nothing to show.
  await fetchButton(page).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Fetch and prune…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /fetched last/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await fetch(page);
  await page.reload();
  await fetchButton(page).click();
  const nothing = page.getByRole('status').getByText('origin is up to date');
  await expect(nothing).toBeVisible();
  await expect(page.getByRole('status').getByRole('button', { name: 'Show' })).toHaveCount(0);

  // A tab with the branch checked out alone lacks some of them.
  await page.getByRole('tab', { name: 'main' }).click();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const show = page.getByRole('menuitem', { name: 'Show the 2 commits fetched last' });
  await fetchButton(page).click({ button: 'right' });
  await show.click();
  await expect(page.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
  await expectShown(page);

  // From a tab without a graph, with no tab of every branch left: one opens.
  await search(page).press('Escape');
  await page.getByRole('tab', { name: 'All' }).press('Delete');
  await expect(page.getByRole('tab', { name: 'All' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Console' }).click();
  await fetchButton(page).click({ button: 'right' });
  await show.click();
  await expect(page.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
  await expectShown(page);

  // On screen still when another fetch brings something: it is that now.
  push('Say what is next');
  await fetchButton(page).click();
  await expect(searchBox(page)).toContainText(/\b1$/);
  await expect(graphRow(page, 'Say what is next')).not.toHaveClass(/dim/);
  await expect(graphRow(page, NEW[0]!)).toHaveClass(/dim/);
});

test('a pull shows what it brought too, beside Undo', async ({ page }) => {
  const { repo } = setup();
  // Nothing of one's own to replay: the branch moves forward.
  git(repo, 'reset', '-q', '--hard', 'origin/main');
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Improve README')).toBeVisible();
  await page.getByRole('group', { name: 'Sync' }).getByRole('button', { name: 'Pull' }).click();
  const message = page.getByRole('status').locator(':scope > *').filter({ hasText: 'Fast-forwarded main' });
  await expect(message.getByRole('button', { name: 'Undo' })).toBeVisible();
  await message.getByRole('button', { name: 'Show' }).click();
  // (It fetches the branch it pulls from alone.)
  await expectShown(page, [NEW[0]!]);
});

test('the search box offers the word for it', async ({ page }) => {
  const { repo } = setup();
  await page.goto(harnessUrl({ repo }));
  await fetch(page);
  await search(page).focus();
  await page
    .getByRole('group', { name: 'Search operators' })
    .getByRole('button', { name: /^fetched:last/ })
    .click();
  await expectShown(page);
  // Typed, there is nothing it stands in for.
  await search(page).press('Escape');
  await expect(search(page)).toHaveValue('');
});
