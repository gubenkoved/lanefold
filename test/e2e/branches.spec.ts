import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

test.use({ viewport: { width: 1440, height: 520 } });

/** The eye of a row in the branches pane: in sight, as its star is, on the row pointed at. */
const eye = (row: Locator) => row.getByRole('button', { name: /in this view$/ });
async function toggleEye(row: Locator): Promise<void> {
  await row.hover();
  await eye(row).click();
}

test('the branches pane reveals, filters and hides branches in the view', async ({ page }) => {
  await page.goto(harnessUrl());
  const pane = page.getByRole('complementary', { name: 'Branches' });
  const tree = pane.getByRole('tree');
  await expect(tree.getByRole('treeitem', { name: /^main/ }).first()).toBeVisible();

  // Clicking a branch selects its tip in the graph.
  await tree.getByRole('treeitem', { name: 'timezone' }).click();
  await expect(graphRow(page, 'Fix timezone offset in daily view')).toHaveAttribute('aria-selected', 'true');

  // The filter narrows the tree to matching refs, across sections.
  await pane.getByRole('textbox', { name: 'Filter branches and tags' }).fill('maps');
  await expect(tree.getByRole('treeitem', { name: 'experiment/maps' })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'review/maps' })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /timezone/ })).toHaveCount(0);

  // Hiding both maps branches (a click on the eye, Space) takes their own commits out of this view.
  const experiment = tree.getByRole('treeitem', { name: 'experiment/maps' });
  const review = tree.getByRole('treeitem', { name: 'review/maps' });
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();
  await expect(experiment).toHaveAttribute('aria-checked', 'true');
  await toggleEye(experiment);
  await expect(experiment).toHaveAttribute('aria-checked', 'false');
  // From the keyboard (without revealing the branch in the graph): the last row, Space.
  await tree.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await expect(review).toHaveAttribute('aria-checked', 'false');
  await expect(graphRow(page, 'Try vector tiles')).toBeHidden();
  await expect(graphRow(page, 'Prototype radar map layer')).toBeHidden();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();

  // Shown again from the context menu.
  await experiment.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show in this view' }).click();
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();
  await expect(experiment).toHaveAttribute('aria-checked', 'true');
});

test('the eye adds branches to the current branch, and to a view of one branch', async ({ page }) => {
  await page.goto(harnessUrl());
  await page.getByRole('tab', { name: 'main' }).click();
  const panel = page.getByRole('tabpanel', { name: 'main' });
  const pane = panel.getByRole('complementary', { name: 'Branches' });
  const tree = pane.getByRole('tree');
  const filter = pane.getByRole('textbox', { name: 'Filter branches and tags' });
  // The local branch comes first (its remote branch has the same name under origin); a row's
  // name goes on with its buttons while it has focus.
  const item = (name: string) => tree.getByRole('treeitem', { name: new RegExp(`^${name}`) }).first();
  const scope = panel.locator('button[title^="Branches this view shows"]');
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await expect(graphRow(page, 'Show recent searches')).toBeHidden();
  // The branch checked out (one commit ahead of origin/main).
  await expect(item('main')).toHaveAttribute('aria-checked', 'true');

  // Showing a branch adds its commits; the view stays the current branch's.
  await filter.fill('search');
  await expect(item('feature/search')).toHaveAttribute('aria-checked', 'false');
  await toggleEye(item('feature/search'));
  await expect(item('feature/search')).toHaveAttribute('aria-checked', 'true');
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await expect(scope).toContainText('Current branch + feature/search');

  // Choosing a branch the view does not show offers to show it here.
  await filter.fill('maps');
  await item('experiment/maps').click();
  await page.getByRole('button', { name: 'Show it here' }).click();
  await expect(item('experiment/maps')).toHaveAttribute('aria-checked', 'true');
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();
  await expect(scope).toContainText('Current branch +2');

  // A view of one branch (its own tab) takes more next to it; its last one stays.
  await filter.fill('maps');
  await item('experiment/maps').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show only this branch' }).click();
  const maps = page.getByRole('tabpanel', { name: 'experiment/maps' });
  const mapsPane = maps.getByRole('complementary', { name: 'Branches' });
  const mapsItem = (name: string) =>
    mapsPane
      .getByRole('tree')
      .getByRole('treeitem', { name: new RegExp(`^${name}`) })
      .first();
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeHidden();
  const mapsFilter = mapsPane.getByRole('textbox', { name: 'Filter branches and tags' });
  const mapsScope = maps.locator('button[title^="Branches this view shows"]');
  await mapsFilter.fill('search');
  await toggleEye(mapsItem('feature/search'));
  await expect(mapsScope).toContainText('experiment/maps, feature/search');
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
  await toggleEye(mapsItem('feature/search'));
  await expect(mapsScope).toContainText('experiment/maps');
  await expect(graphRow(page, 'Show recent searches')).toBeHidden();
  await mapsFilter.fill('maps');
  await mapsItem('experiment/maps').hover();
  await expect(
    mapsItem('experiment/maps').getByRole('button', { name: 'A view shows one branch at least' }),
  ).toHaveAttribute('aria-disabled', 'true');
});

test('several branches are chosen with Ctrl and Shift, hidden together, and brought back at once', async ({
  page,
}) => {
  await page.goto(harnessUrl());
  const pane = page.getByRole('complementary', { name: 'Branches' });
  const tree = pane.getByRole('tree');
  const local = (name: string) => tree.locator(`[id="branch-row-local:refs/heads/${name}"]`);
  const scope = page.locator('button[title^="Branches this view shows"]');
  const chosen = tree.locator('[data-ref][aria-selected="true"]');
  await expect(local('main')).toBeVisible();

  // A click chooses one; Ctrl and a click one more, and takes it back.
  await local('experiment/maps').click();
  await expect(chosen).toHaveCount(1);
  await local('main').click({ modifiers: ['ControlOrMeta'] });
  await local('hotfix/timezone').click({ modifiers: ['ControlOrMeta'] });
  await expect(chosen).toHaveCount(3);
  await local('main').click({ modifiers: ['ControlOrMeta'] });
  await expect(chosen).toHaveCount(2);

  // The menu acts on both; so does the eye of either.
  await local('experiment/maps').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '2 branches' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^Hide in this view/,
    'Show only these 2',
    'Compare with each other',
    'Add to favorites',
    'Copy 2 names',
    /^Delete 2 branches…/,
  ]);
  await menu.getByRole('menuitem', { name: 'Hide in this view' }).click();
  await expect(local('experiment/maps')).toHaveAttribute('aria-checked', 'false');
  await expect(local('hotfix/timezone')).toHaveAttribute('aria-checked', 'false');
  await expect(scope).toContainText('All branches, 2 hidden');
  await local('hotfix/timezone').hover();
  await expect(eye(local('hotfix/timezone'))).toHaveAccessibleName('Show these 2 in this view');
  await eye(local('hotfix/timezone')).click();
  await expect(scope).toHaveText('All branches');

  // From the keyboard: Shift and the arrows, then Space.
  await local('experiment/maps').click();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(chosen).toHaveCount(2);
  await page.keyboard.press('Space');
  await expect(scope).toContainText('All branches, 2 hidden');

  // The toolbar's menu brings back what is hidden.
  await scope.click();
  await page.getByRole('menuitem', { name: 'Show the 2 hidden again' }).click();
  await expect(scope).toHaveText('All branches');
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();

  // Escape chooses none; Ctrl+A every branch listed.
  await tree.focus();
  await page.keyboard.press('Escape');
  await expect(chosen).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+a');
  await expect(chosen).toHaveCount(await tree.locator('[data-ref]').count());
});

test('a folder acts on every branch in it, and starts a new one there', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  const pane = page.getByRole('complementary', { name: 'Branches' });
  const tree = pane.getByRole('tree');
  const folder = tree.locator('[id="branch-row-local/feature"]');
  const local = (name: string) => tree.locator(`[id="branch-row-local:refs/heads/${name}"]`);
  await expect(folder).toBeVisible();

  // Its eye hides them all, folded or not.
  await toggleEye(folder);
  await expect(local('feature/login')).toHaveAttribute('aria-checked', 'false');
  await expect(local('feature/search')).toHaveAttribute('aria-checked', 'false');
  await toggleEye(local('feature/login'));
  await expect(folder).toContainText('1 of 2');
  await toggleEye(local('feature/login'));

  await folder.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Folder feature/, 2 branches' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Show in this view',
    'Show only feature/*',
    'Add to favorites',
    'Copy 2 names',
    'New branch in feature/…',
    'Delete 2 branches…',
  ]);

  // A new branch: the folder is typed already, and nothing is wrong yet.
  await menu.getByRole('menuitem', { name: 'New branch in feature/…' }).click();
  const sheet = page.getByRole('dialog');
  const name = sheet.getByRole('textbox', { name: /name/i }).first();
  await expect(name).toHaveValue('feature/');
  await expect(name).toBeFocused();
  await expect(sheet.getByRole('button', { name: 'Create branch' })).toBeDisabled();
  await page.keyboard.type('wind');
  await expect(name).toHaveValue('feature/wind');
  await sheet.getByRole('button', { name: 'Create branch' }).click();
  await expect(sheet).toBeHidden();
  await expect(local('feature/wind')).toBeVisible();
  expect(git(repo, 'branch', '--show-current')).toBe('feature/wind');

  // A view of the folder: by its pattern, so the new branch is in it.
  await folder.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show only feature/*' }).click();
  await expect(page.getByRole('tab', { name: 'feature/*' })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
  await expect(graphRow(page, 'Try vector tiles')).toBeHidden();
});

test('Delete reviews every branch chosen, and Undo brings them back', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  const local = (name: string) => tree.locator(`[id="branch-row-local:refs/heads/${name}"]`);
  await local('experiment/maps').click();
  await local('feature/login').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Delete');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Delete 2 branches' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Delete branches', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(local('experiment/maps')).toHaveCount(0);
  expect(git(repo, 'branch', '--format=%(refname:short)')).toBe('feature/search\nhotfix/timezone\nmain');
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(local('experiment/maps')).toBeVisible();

  // Branches here and on a remote are deleted apart: the menu offers each.
  await local('feature/login').click();
  await tree
    .locator('[id="branch-row-remote:origin::refs/remotes/origin/review/maps"]')
    .click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Delete');
  const menu = page.getByRole('menu', { name: '2 branches' });
  await expect(menu.getByRole('menuitem', { name: 'Delete 1 local branch…' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Delete 1 from origin…' })).toBeVisible();
});

test('a branch and a tag with identical labels can be selected independently', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'tag', 'feature/search', 'HEAD');
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Several branches/ }).click();
  const picker = page.getByRole('dialog', { name: 'Branches to show' });
  await picker.getByRole('combobox').fill('feature/search');
  const rows = picker.getByRole('option', { name: /^feature\/search/ });
  await expect(rows).toHaveCount(2);
  await rows.first().click();
  await expect(rows.last()).toHaveAttribute('aria-selected', 'false');
  await picker.getByRole('button', { name: 'Show' }).click();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeHidden();
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
});

test('"New view" shows several branches together', async ({ page }) => {
  await page.goto(harnessUrl());
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Several branches/ }).click();
  const picker = page.getByRole('dialog', { name: 'Branches to show' });
  for (const name of ['feature/search', 'experiment/maps']) {
    await picker.getByRole('combobox').fill(name);
    await picker
      .getByRole('option', { name: new RegExp(`^${name}`) })
      .first()
      .click();
  }
  await picker.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('tab', { name: 'feature/search +1' })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeHidden();
});

test('favorites collect at the top of the pane', async ({ page }) => {
  await page.goto(harnessUrl());
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  const login = tree.getByRole('treeitem', { name: 'login' });
  await login.hover();
  await login.getByRole('button', { name: 'Add to favorites' }).click();
  await expect(tree.getByRole('treeitem', { name: /^Favorites/ })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'feature/login' })).toBeVisible();
});

test('where both do not fit beside the graph, the branches and details panes take turns', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 520 });
  await page.goto(harnessUrl());
  const branches = page.getByRole('complementary', { name: 'Branches' });
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await expect(details).toBeVisible();
  await expect(branches).toBeHidden();

  // The branches toggle stays: showing them puts the details pane away.
  await page.getByRole('button', { name: 'Show branches' }).click();
  await expect(branches.getByRole('tree')).toBeVisible();
  await expect(details).toBeHidden();
  await expect(page.getByRole('button', { name: 'Hide branches' })).toHaveAttribute('aria-pressed', 'true');

  // And the other way round.
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(details).toBeVisible();
  await expect(branches).toBeHidden();
  await expect(page.getByRole('button', { name: 'Show branches' })).toHaveAttribute('aria-pressed', 'false');
});

test('a narrow view has the branches pane too, once it is asked for there', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto(harnessUrl());
  const branches = page.getByRole('complementary', { name: 'Branches' });
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const graph = page.getByRole('tabpanel').getByRole('grid');
  const widthOf = async (locator: Locator) => (await locator.boundingBox())?.width ?? 0;
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await expect(branches).toBeVisible();
  // Made wide where there is room for it.
  const divider = page.getByRole('separator', { name: 'Resize branches' });
  await divider.focus();
  await page.keyboard.press('Home');
  await expect.poll(() => widthOf(branches)).toBeGreaterThan(400);

  // Open in a wide view, it does not take the graph's room in a narrow one by itself.
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(branches).toBeHidden();
  await page.getByRole('button', { name: 'Hide details' }).click();
  await expect(details).toBeHidden();
  await expect(branches).toBeHidden();
  await page.getByRole('button', { name: 'Show details' }).click();

  // Asked for, it takes the details pane's turn, and leaves the graph its least.
  await page.getByRole('button', { name: 'Show branches' }).click();
  await expect(branches.getByRole('tree')).toBeVisible();
  await expect(details).toBeHidden();
  expect(await widthOf(graph)).toBeGreaterThanOrEqual(439);
  await divider.focus();
  await page.keyboard.press('Home');
  await expect(branches).toBeVisible();
  expect(await widthOf(graph)).toBeGreaterThanOrEqual(439);
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(details).toBeVisible();
  await expect(branches).toBeHidden();
  await page.getByRole('button', { name: 'Show branches' }).click();

  // Down to where the graph has its least beside it; there is no button where there is no room.
  await page.setViewportSize({ width: 672, height: 520 });
  await expect(branches).toBeVisible();
  await page.setViewportSize({ width: 660, height: 520 });
  await expect(branches).toBeHidden();
  await expect(page.getByRole('button', { name: /(Show|Hide) branches/ })).toBeHidden();

  // Each is remembered by itself: closed in a narrow view, it stays open in a wide one.
  await page.setViewportSize({ width: 760, height: 520 });
  await page.getByRole('button', { name: 'Hide branches' }).click();
  await expect(branches).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 520 });
  await expect(branches).toBeVisible();
});

/** Holds the commits of every history back, as in a large repository, until the result is called. */
async function holdCommits(page: Page): Promise<() => void> {
  const held: (() => void)[] = [];
  let holding = true;
  await page.routeWebSocket(/\/rpc/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (holding && typeof message === 'string' && /"log\.(chunk|end)"/.test(message.slice(0, 200)))
        held.push(() => socket.send(message));
      else socket.send(message);
    });
  });
  return () => {
    holding = false;
    for (const send of held.splice(0)) send();
  };
}

test('a branch clicked before its commits are here is gone to once they are', async ({ page }) => {
  const release = await holdCommits(page);
  await page.goto(harnessUrl());
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  const toast = page.getByRole('status').filter({ hasText: 'is not in this view' });
  const picked = graphRow(page, 'Fix timezone offset in daily view');

  // The branches are known before the commits: nothing says yet that one is not in this view.
  await tree.getByRole('treeitem', { name: 'timezone' }).click();
  await expect(picked).toHaveCount(0);
  await expect(toast).toHaveCount(0);
  release();
  await expect(picked).toHaveAttribute('aria-selected', 'true');
  await expect(toast).toHaveCount(0);
});

test('of two branches clicked before their commits are here, the last one is gone to', async ({ page }) => {
  const release = await holdCommits(page);
  await page.goto(harnessUrl());
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  await tree.getByRole('treeitem', { name: 'timezone' }).click();
  // The branch experiment/maps, under its folder (the first of two called maps).
  await tree.getByRole('treeitem', { name: 'maps' }).first().click();
  release();
  await expect(graphRow(page, 'Try vector tiles')).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Fix timezone offset in daily view')).toHaveAttribute('aria-selected', 'false');
});

test('a branch the view leaves out is said to be missing only once every commit is here', async ({
  page,
}) => {
  const release = await holdCommits(page);
  await page.goto(harnessUrl());
  await page.getByRole('tab', { name: 'main' }).click();
  const tree = page
    .getByRole('tabpanel', { name: 'main' })
    .getByRole('complementary', { name: 'Branches' })
    .getByRole('tree');
  const toast = page.getByRole('status').filter({ hasText: 'feature/search is not in this view' });
  // The local branch comes first; origin has one of the same name.
  await tree.getByRole('treeitem', { name: 'search' }).first().click();
  await expect(toast).toHaveCount(0);
  release();
  await expect(toast).toBeVisible();
  await expect(toast.getByRole('button', { name: 'Show it here' })).toBeVisible();
});
