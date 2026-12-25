import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, graphRows } from './support';

test.use({ viewport: { width: 1440, height: 620 } });

/**
 * A copy of the demo with three stashes: “Login form half done” made on feature/login (the
 * newest, stash@{0}), then “README idea” and “Dashboard experiment”, both made on main's commit.
 */
function demoWithStashes(): string {
  const repo = copyDemo();
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  appendFileSync(join(repo, 'README.md'), 'An idea.\n');
  git(repo, 'stash', 'push', '-q', '-m', 'README idea');
  git(repo, 'checkout', '-q', 'feature/login');
  appendFileSync(join(repo, 'README.md'), 'Login, half done.\n');
  git(repo, 'stash', 'push', '-q', '-m', 'Login form half done');
  git(repo, 'checkout', '-q', 'main');
  return repo;
}

const stashList = (repo: string) => git(repo, 'stash', 'list', '--format=%gd %gs');

function branchesTree(page: Page) {
  return page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
}

test('the branches pane lists the stashes: folded at first, remembered, filtered, and a way to their commits', async ({
  page,
}) => {
  const repo = demoWithStashes();
  await page.goto(harnessUrl({ repo }));
  const pane = page.getByRole('complementary', { name: 'Branches' });
  const tree = branchesTree(page);
  const section = tree.getByRole('treeitem', { name: /^Stashes/ });
  // Folded like the tags, with a count.
  await expect(section).toContainText('3');
  await expect(section).toHaveAttribute('aria-expanded', 'false');
  await expect(tree.getByRole('treeitem', { name: /Dashboard experiment/ })).toHaveCount(0);

  await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'true');
  const login = tree.getByRole('treeitem', { name: /Login form half done/ });
  // Its message, the branch it was made on and its age.
  await expect(login).toContainText('feature/login');
  await expect(login).toContainText(/just now|\d+[smh] ago/);
  await expect(login).toHaveAttribute('title', /^stash@\{0\}: Login form half done · on feature\/login · /);

  // A click goes to the commit it was made on, and so does Enter.
  await login.click();
  await expect(graphRow(page, 'Remember the last sign')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveAttribute('aria-selected', 'true');
  // The stashes made on the selected commit are marked, as its branches are.
  await expect(tree.getByRole('treeitem', { name: /README idea/ })).toHaveAttribute('aria-selected', 'true');
  await expect(login).toHaveAttribute('aria-selected', 'false');

  // The pane's filter finds stashes too: by message, and by the branch they were made on.
  const filter = pane.getByRole('textbox', { name: 'Filter branches and tags' });
  await filter.fill('idea');
  await expect(tree.getByRole('treeitem')).toHaveCount(2);
  await expect(tree.getByRole('treeitem', { name: /README idea/ })).toBeVisible();
  await filter.fill('feature/login');
  await expect(login).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /README idea/ })).toHaveCount(0);
  await filter.fill('');

  // Unfolded is remembered; with no stash left, the section is gone.
  await page.reload();
  await expect(branchesTree(page).getByRole('treeitem', { name: /README idea/ })).toBeVisible();
  git(repo, 'stash', 'clear');
  await expect(branchesTree(page).getByRole('treeitem', { name: /^Stashes/ })).toHaveCount(0);
});

test('a stash’s menu in the pane applies, pops, drops and shows it; the keyboard reaches all of it', async ({
  page,
}) => {
  const repo = demoWithStashes();
  await page.goto(harnessUrl({ repo }));
  const tree = branchesTree(page);
  await tree.getByRole('treeitem', { name: /^Stashes/ }).click();
  const idea = tree.getByRole('treeitem', { name: /README idea/ });

  await idea.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('stash@{1} README idea');
  for (const name of [
    /^Apply/,
    /^Pop \(apply and remove\)/,
    /^Branch from this stash…/,
    /^Show in Stashes/,
    /^Show the commit it was made on/,
    /^Drop…/,
  ])
    await expect(menu.getByRole('menuitem', { name })).toBeVisible();
  // Opens the Stashes tab on that stash, not on the newest one.
  await menu.getByRole('menuitem', { name: 'Show in Stashes' }).click();
  const list = page.getByRole('listbox', { name: 'Stashes' });
  await expect(list.getByRole('option', { selected: true })).toContainText('README idea');
  await expect(page.getByRole('complementary', { name: 'Stash details' })).toContainText('README.md');

  // Back in the log: the menu from the keyboard, and Delete drops after a review.
  await page.getByRole('tab', { name: 'All' }).click();
  await idea.click();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toContainText('stash@{1} README idea');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.keyboard.press('Delete');
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('stash drop stash@{1}');
  await sheet.getByRole('button', { name: 'Drop', exact: true }).click();
  await expect
    .poll(() => stashList(repo))
    .toBe('stash@{0} On feature/login: Login form half done\nstash@{1} On main: Dashboard experiment');
  await expect(idea).toHaveCount(0);

  // Undo puts it back where it was, between the other two.
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect
    .poll(() => stashList(repo))
    .toBe(
      [
        'stash@{0} On feature/login: Login form half done',
        'stash@{1} On main: README idea',
        'stash@{2} On main: Dashboard experiment',
      ].join('\n'),
    );
  await expect(idea).toBeVisible();

  // Applied from the menu: its changes are back, and it stays on the list.
  await idea.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Apply', exact: true }).click();
  await expect.poll(() => git(repo, 'status', '--porcelain')).toBe('M README.md');
  expect(stashList(repo).split('\n')).toHaveLength(3);
});

test('the commit a stash was made on carries a stash pill, which opens the newest of them and has their menu', async ({
  page,
}) => {
  const repo = demoWithStashes();
  await page.goto(harnessUrl({ repo }));
  const head = graphRow(page, 'Add dark mode toggle');
  const pill = head.getByRole('img', { name: '2 stashes', exact: true });
  // One pill for both, with their number, and its card names them.
  await expect(pill).toHaveText('2');
  await pill.hover();
  const card = page.getByRole('tooltip');
  await expect(card).toContainText('2 stashes made on this commit');
  await expect(card).toContainText(
    /stash@\{1\}: README idea · on main · .*stash@\{2\}: Dashboard experiment · on main · /,
  );
  const single = graphRow(page, 'Remember the last sign').getByRole('img', { name: 'stash', exact: true });
  await single.hover();
  await expect(card).toContainText('A stash made on this commit');
  await expect(card).toContainText(/stash@\{0\}: Login form half done · on feature\/login · /);
  await page.mouse.move(2, 2);
  // No row of its own: the graph has the same commits as without stashes.
  const rows = await graphRows(page).count();

  // Its menu is the stash's menu; with several, each under its name.
  await single.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('stash@{0} Login form half done');
  await expect(menu.getByRole('menuitem', { name: 'Branch from this stash…' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Show in Stashes' })).toBeVisible();
  await page.keyboard.press('Escape');
  await pill.click({ button: 'right' });
  await expect(menu).toContainText('2 stashes made on this commit');
  await menu.getByRole('menuitem', { name: /stash@\{2\} Dashboard experiment/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Pop (apply and remove)' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // A click opens the Stashes tab on the newest of them (not the newest of all).
  await pill.click();
  const list = page.getByRole('listbox', { name: 'Stashes' });
  await expect(list.getByRole('option', { selected: true })).toContainText('README idea');

  // Popped, it leaves the pill; the last one gone, the pill goes too.
  await page.getByRole('tab', { name: 'All' }).click();
  git(repo, 'stash', 'drop', '-q', 'stash@{1}');
  await expect(head.getByRole('img', { name: 'stash', exact: true })).toHaveText('1');
  expect(await graphRows(page).count()).toBe(rows);
  git(repo, 'stash', 'drop', '-q', 'stash@{1}');
  await expect(head.getByRole('img', { name: /stash/ })).toHaveCount(0);
});

test('a branch from a stash: reviewed with a name, the changes back there, and Undo puts everything back', async ({
  page,
}) => {
  const repo = copyDemo();
  const before = git(repo, 'status', '--porcelain');
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  const made = git(repo, 'rev-parse', 'HEAD');
  // main moves on, and newer stashes pile up above it.
  appendFileSync(join(repo, 'README.md'), 'More.\n');
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qam', 'Extend the README');
  appendFileSync(join(repo, 'README.md'), 'An idea.\n');
  git(repo, 'stash', 'push', '-q', '-m', 'README idea');
  const list = stashList(repo);

  await page.goto(harnessUrl({ repo }));
  const tree = branchesTree(page);
  await tree.getByRole('treeitem', { name: /^Stashes/ }).click();
  await tree.getByRole('treeitem', { name: /Dashboard experiment/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Branch from this stash…' }).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Create a branch from stash@{1} “Dashboard experiment”');
  // Nothing runs without a name.
  const create = sheet.getByRole('button', { name: 'Create branch' });
  await expect(create).toBeDisabled();
  await sheet.getByRole('textbox', { name: 'Branch name' }).fill('experiment/dashboard');
  await expect(sheet).toContainText('stash branch experiment/dashboard stash@{1}');
  await expect(sheet).toContainText(`new at ${made.slice(0, 8)}`);
  await expect(sheet).toContainText('Undo takes this back');
  await create.click();
  await expect(sheet).toBeHidden();

  await expect.poll(() => git(repo, 'branch', '--show-current')).toBe('experiment/dashboard');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(made);
  // Its changes are back as they were stashed, what was staged staged again.
  expect(git(repo, 'status', '--porcelain')).toBe(before);
  await expect.poll(() => stashList(repo)).toBe('stash@{0} On main: README idea');
  await expect(page.getByRole('status')).toContainText('Created branch experiment/dashboard from stash@{1}');
  await expect(tree.getByRole('treeitem', { name: /Dashboard experiment/ })).toHaveCount(0);
  await expect(graphRow(page, 'Uncommitted changes')).toBeVisible();

  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'branch', '--show-current')).toBe('main');
  await expect.poll(() => stashList(repo)).toBe(list);
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(git(repo, 'branch', '--list', 'experiment/dashboard')).toBe('');
  await expect(tree.getByRole('treeitem', { name: /Dashboard experiment/ })).toBeVisible();
});

test('a branch from a stash is blocked, with the reason, while uncommitted changes are in the way', async ({
  page,
}) => {
  const repo = copyDemo();
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  // The stash changes src/dashboard.css: an edit of it here is in its way.
  appendFileSync(join(repo, 'src/dashboard.css'), '/* mine */\n');
  await page.goto(harnessUrl({ repo }));
  // From the Stashes tab this time.
  await page.getByRole('button', { name: '1 stash: show the list' }).click();
  await page
    .getByRole('complementary', { name: 'Stash details' })
    .getByRole('button', { name: 'Branch…' })
    .click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Branch name' }).fill('experiment/dashboard');
  await expect(sheet).toContainText(
    'Your uncommitted changes to src/dashboard.css are in the way: the stash changes that file too.',
  );
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await page.keyboard.press('Escape');
  expect(git(repo, 'branch', '--show-current')).toBe('main');
  expect(stashList(repo)).toBe('stash@{0} On main: Dashboard experiment');
});
