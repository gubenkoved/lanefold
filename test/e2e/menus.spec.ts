import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, drag, git, graphRow } from './support';

// Room for the whole demo history (rows out of view are not in the page) and its menus.
test.use({ viewport: { width: 1400, height: 800 } });

async function open(page: Page, repo?: string): Promise<void> {
  await page.goto(harnessUrl(repo ? { repo } : {}));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('a single commit keeps the common actions in view at panel height', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await open(page);
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  const menu = page.getByRole('menu').first();
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveText([
    /Open changes/,
    'Compare',
    /Copy commit hash/,
    'Copy more',
    'Check out this commit',
    'New branch here…',
    'New tag here…',
    'Cherry-pick onto main',
    'Edit history',
    'Merge or rebase',
    'Navigate',
    'Revert this commit',
    'Reset main to here…',
  ]);
  await expect(items.first()).toBeInViewport({ ratio: 1 });
  await expect(items.last()).toBeInViewport({ ratio: 1 });
  await expect(items.nth(2)).toContainText('Ctrl+C');
  await menu.getByRole('menuitem', { name: 'Edit history' }).hover();
  const edits = page.getByRole('menu').nth(1);
  await expect(edits.getByRole('menuitem', { name: 'Reword…' })).toContainText('F2');
  await expect(edits.getByRole('menuitem', { name: 'Split commit…' })).toBeVisible();
  await expect(edits.getByRole('menuitem', { name: 'Amend with the staged changes…' })).toBeVisible();
});

test('a disabled item says why when pointed at, and stays put when chosen', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Initial commit').click({ button: 'right' });
  const root = page.getByRole('menu').first();
  await expect(root.getByRole('menuitem', { name: 'Cherry-pick onto main' })).toBeDisabled();
  await expect(page.getByText('Point at an action for details')).toBeVisible();
  await root.getByRole('menuitem', { name: 'Merge or rebase' }).click();
  const menu = page.getByRole('menu').nth(1);
  const merge = menu.getByRole('menuitem', { name: 'Merge into main' });
  await expect(merge).toBeDisabled();
  // Merges lie between it and main's tip: a rebase onto it lays them out in a straight line.
  await expect(menu.getByRole('menuitem', { name: 'Rebase main onto here' })).toBeEnabled();
  await merge.hover();
  await expect(page.getByText('main already contains it')).toBeVisible();
  // Clicked anyway (Playwright waits for enabled elements unless forced): nothing happens.
  await merge.click({ force: true });
  await expect(menu).toBeVisible();

  // The arrows reach disabled items too (they are skipped by nothing).
  await page.keyboard.press('Home');
  for (let i = 0; i < 20; i++) {
    if ((await menu.locator('[data-active="true"]').getAttribute('aria-disabled')) === 'true') break;
    await page.keyboard.press('ArrowDown');
  }
  await expect(menu.locator('[data-active="true"]')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
});

test('commit menus: what HEAD already has is disabled, HEAD itself is not offered to itself', async ({
  page,
}) => {
  await open(page);
  // On main after its last merge: a rebase onto what main holds in a straight line does nothing.
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Merge or rebase' }).hover();
  const rebase = page.getByRole('menuitem', { name: 'Rebase main onto here' });
  await expect(rebase).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Rebase interactively…' })).toBeDisabled();
  await rebase.hover();
  await expect(page.getByText('main already contains it')).toBeVisible();
  await page.keyboard.press('Escape');

  // On main below its last merge: merging and picking do nothing. The history editor goes past
  // merges, and says what that does to them.
  await graphRow(page, 'Initial commit').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: 'Edit main from here…' }).hover();
  await expect(page.getByText('Flattens the 2 merges after it into a straight line')).toBeVisible();
  // The first commit has nothing to fold into.
  await expect(page.getByRole('menuitem', { name: 'Squash into parent…' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // A merge itself is nothing to edit.
  await graphRow(page, /Merge branch 'hotfix\/timezone'/).click({ button: 'right' });
  const history = page.getByRole('menuitem', { name: 'Edit history' });
  await expect(history).toBeDisabled();
  await history.hover();
  await expect(page.getByText('Merge commits can’t be edited here')).toBeVisible();
  await page.keyboard.press('Escape');

  // On another branch: the branch to check out.
  await graphRow(page, 'Debounce search requests').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Merge or rebase' }).hover();
  await expect(page.getByRole('menuitem', { name: 'Merge into main' })).toBeEnabled();
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await expect(page.getByText('Check out feature/search to edit it')).toBeVisible();
  await page.keyboard.press('Escape');

  // HEAD's own commit: no picking, merging, rebasing or comparing it onto itself.
  await graphRow(page, 'Add dark mode toggle').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Revert this commit' })).toBeVisible();
  for (const name of ['Cherry-pick onto main', 'Merge or rebase'])
    await expect(page.getByRole('menuitem', { name })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('local branches keep navigation and both push choices in view at panel height', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 430 });
  await open(page);
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  await tree.getByRole('treeitem', { name: 'search', exact: true }).first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Branch feature/search' });
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveText([
    'Check out',
    'New branch from here…',
    'Compare with main',
    'Compare with…',
    'Copy name',
    'Merge feature/search into main',
    'Rebase main onto feature/search',
    'Push to origin/feature/search',
    'Push to another branch…',
    'Edit branch',
    'View',
    'Delete branch',
    'Delete branch and origin/feature/search…',
  ]);
  await expect(items.first()).toBeInViewport({ ratio: 1 });
  await expect(items.last()).toBeInViewport({ ratio: 1 });
  await menu.getByRole('menuitem', { name: 'Edit branch' }).hover();
  await page.keyboard.press('ArrowRight');
  const submenu = page.getByRole('menu').nth(1);
  await expect(submenu.getByRole('menuitem')).toHaveText([
    'Rename…',
    'Rebase interactively…',
    'Open in a new worktree…',
    'Change upstream…',
    'Stop tracking origin/feature/search',
  ]);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(submenu.getByRole('menuitem')).toHaveText([
    'Show only this branch',
    'Reflog of this branch',
    'Go to origin/feature/search',
    'Add to favorites',
    /Hide in this view/,
  ]);
});

test('a branch’s label in the graph offers what its row in the pane does: a favorite, hidden here', async ({
  page,
}) => {
  await open(page);
  const pill = graphRow(page, 'Try vector tiles').getByText('experiment/maps', { exact: true });
  const view = page.getByRole('menuitem', { name: 'View', exact: true });
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  await pill.click({ button: 'right' });
  await view.click();
  await page.getByRole('menuitem', { name: 'Add to favorites' }).click();
  await expect(tree.getByRole('treeitem', { name: /^Favorites/ })).toBeVisible();
  await pill.click({ button: 'right' });
  await view.click();
  await expect(page.getByRole('menuitem', { name: 'Remove from favorites' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Hide in this view' }).click();
  await expect(tree.getByRole('treeitem', { name: 'experiment/maps' }).first()).toHaveAttribute(
    'aria-checked',
    'false',
  );
});

test('branch menus: the current branch leaves out acting on itself; merged branches say so', async ({
  page,
}) => {
  await open(page);
  await graphRow(page, 'Add dark mode toggle').getByText('main', { exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Branch main' });
  await expect(menu.getByRole('menuitem', { name: /Pull from origin\/main/ })).toBeVisible();
  for (const name of [
    /^Check out$/,
    /^Merge main into main$/,
    /^Rebase main onto main$/,
    /^Compare with main$/,
  ])
    await expect(menu.getByRole('menuitem', { name })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Push to another branch…' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Delete branch' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Delete branch' }).hover();
  await expect(page.getByText('Check out another branch first')).toBeVisible();
  await page.keyboard.press('Escape');

  await graphRow(page, 'Remember the last signed-in user')
    .getByText('feature/login', { exact: true })
    .click();
  const merge = page.getByRole('menuitem', { name: 'Merge feature/login into main' });
  await expect(merge).toBeDisabled();
  await merge.hover();
  await expect(page.getByText('main already contains feature/login')).toBeVisible();
});

test('a right click on a branch or tag pill opens its menu, not its commit’s', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Polish dashboard layout')
    .getByText('v1.0.0', { exact: true })
    .click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Tag v1.0.0' });
  await expect(menu.getByRole('menuitem', { name: 'Delete local tag' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Open changes' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await graphRow(page, 'Show recent searches')
    .getByText('feature/search', { exact: true })
    .click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Branch feature/search' })).toBeVisible();
});

test('the branch on a commit is first in its menu, and what acts on the commit takes the branch', async ({
  page,
}) => {
  await open(page);
  const commit = graphRow(page, 'Show recent searches');
  await commit.getByText('Show recent searches').click({ button: 'right' });
  const menu = page.getByRole('menu').first();
  await expect(menu.getByRole('menuitem').first()).toHaveText('feature/search');
  await expect(menu.getByRole('menuitem', { name: 'Check out feature/search' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Check out this commit (detached)' })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Merge or rebase' }).hover();
  const merges = page.getByRole('menu').nth(1);
  await expect(merges.getByRole('menuitem')).toHaveText([
    'Merge feature/search into main',
    'Rebase main onto feature/search',
    'Rebase interactively…',
  ]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  // By keyboard: the branch's own menu, as its pill opens it.
  await commit.getByText('feature/search', { exact: true }).click();
  const own = await page
    .getByRole('menu', { name: 'Branch feature/search' })
    .getByRole('menuitem')
    .allInnerTexts();
  await page.keyboard.press('Escape');
  await commit.getByText('Show recent searches').click();
  await page.keyboard.press('Shift+F10');
  await expect(menu.getByRole('menuitem').first()).toHaveText('feature/search');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await expect(
    page.getByRole('menu').nth(1).getByRole('menuitem', { name: 'New branch from here…' }),
  ).toBeVisible();
  expect(await page.getByRole('menu').nth(1).getByRole('menuitem').allInnerTexts()).toEqual(own);
});

test('with two branches on a commit, both are listed and the actions stay about the commit', async ({
  page,
}) => {
  const repo = copyDemo();
  git(repo, 'branch', 'second', 'feature/search');
  await open(page, repo);
  await graphRow(page, 'Show recent searches').getByText('Show recent searches').click({ button: 'right' });
  const items = page.getByRole('menu').first().getByRole('menuitem');
  await expect(items.filter({ hasText: /^(feature\/search|second)$/ })).toHaveCount(2);
  await expect(items.filter({ hasText: /^Check out/ })).toHaveText(['Check out this commit']);
  await items.filter({ hasText: 'Merge or rebase' }).hover();
  await expect(page.getByRole('menuitem', { name: 'Merge into main' })).toBeVisible();
});

test('the +N of a commit opens what it stands for: a list, or the menu of the only one', async ({ page }) => {
  const repo = copyDemo();
  for (const name of [
    'a-rather-long-tag-name',
    'another-quite-long-tag-name',
    'one-more-quite-long-tag-name',
  ])
    git(repo, 'tag', name, 'feature/search');
  await open(page, repo);
  const row = graphRow(page, 'Show recent searches');
  const more = row.locator('[data-lf-key^="more "]');
  const hidden = Number((await more.innerText()).slice(1));
  expect(hidden).toBeGreaterThan(1);
  await more.click();
  const list = page.getByRole('menu', { name: `${hidden} more on this commit` });
  await expect(list.getByRole('menuitem')).toHaveCount(hidden);
  await list.getByRole('menuitem').last().hover();
  await expect(page.getByRole('menuitem', { name: 'Delete local tag' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await more.click({ button: 'right' });
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');

  for (const name of ['another-quite-long-tag-name', 'one-more-quite-long-tag-name'])
    git(repo, 'tag', '-d', name);
  await page.reload();
  // Narrow enough that the one tag left has no room beside the branch.
  await page.setViewportSize({ width: 760, height: 800 });
  await expect(more).toHaveText('+1');
  await more.click();
  await expect(page.getByRole('menu', { name: 'Tag a-rather-long-tag-name' })).toBeVisible();
});

test('hints read as git commands or as notes', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Revert this commit' }).hover();
  await expect(page.getByText('$ git revert 1c1a40e3')).toBeVisible();
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: 'Drop commit…' }).hover();
  await expect(page.getByText('leave it out of the history', { exact: true })).toBeVisible();
  await expect(page.getByText('$ leave it out of the history')).toHaveCount(0);
});

test('dragging a commit onto another names both, and the fold names the commit', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Update dependencies').click();
  await drag(page, 'Update dependencies', 'Improve README');
  const menu = page.getByRole('menu', { name: 'Update dependencies to 1c1a40e3' });
  await expect(menu.getByRole('menuitem', { name: 'Squash into “Improve README”…' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Fixup into “Improve README”…' })).toBeVisible();
  await expect(page.getByText(/drop commit/i)).toHaveCount(0);
});

test('a commit dropped short of HEAD says where to drop it, and the toast picks it', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  await graphRow(page, 'Show recent searches').click();
  await drag(page, 'Show recent searches', 'Update dependencies');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(
    page.getByRole('status').filter({ hasText: 'Drop it on main to cherry-pick it there' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Cherry-pick onto main' }).click();
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s')).toBe('Show recent searches');
});

test('uncommitted changes dropped where they cannot go say why', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Uncommitted changes').click();
  await drag(page, 'Uncommitted changes', 'Debounce search requests');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(
    page.getByRole('status').filter({ hasText: 'Check out feature/search to amend it' }),
  ).toBeVisible();
  await graphRow(page, 'Uncommitted changes').click();
  await drag(page, 'Uncommitted changes', 'Initial commit');
  await expect(
    page.getByRole('status').filter({ hasText: 'Amending reaches back to the last merge, 6f7248cf' }),
  ).toBeVisible();
});

test('uncommitted changes dropped with nothing staged: stage all and amend', async ({ page }) => {
  const repo = copyDemo();
  git(repo, 'reset', '-q');
  await open(page, repo);
  await graphRow(page, 'Uncommitted changes').click();
  await drag(page, 'Uncommitted changes', 'Improve README');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(
    page.getByRole('status').filter({ hasText: 'Nothing is staged to amend “Improve README” with' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Stage all and amend…' }).click();
  // Everything is staged, and the amend waits for review.
  await expect(page.getByRole('dialog', { name: /^Amend .+ with the staged changes$/ })).toBeVisible();
  expect(git(repo, 'diff', '--cached', '--name-only').split('\n').sort()).toEqual([
    'NOTES.md',
    'src/dashboard.css',
  ]);
  await page.keyboard.press('Escape');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Add dark mode toggle');

  // With something staged, the drop offers the amend itself.
  await graphRow(page, 'Uncommitted changes').click();
  await drag(page, 'Uncommitted changes', 'Improve README');
  const menu = page.getByRole('menu', { name: 'Uncommitted changes to 1c1a40e3' });
  await expect(
    menu.getByRole('menuitem', { name: 'Amend “Improve README” with the staged changes…' }),
  ).toBeEnabled();
});

test('a menu keeps its width while the pointer moves between items with long and short hints', async ({
  page,
}) => {
  await open(page);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  const root = page.getByRole('menu');
  const hash = root.getByRole('menuitem', { name: /Copy commit hash/ });
  await hash.hover();
  const width = (await root.boundingBox())!.width;
  await root.getByRole('menuitem', { name: 'New tag here…' }).hover();
  expect((await root.boundingBox())!.width).toBe(width);
  await page.getByRole('menuitem', { name: 'Copy more', exact: true }).hover();
  const submenu = page.getByRole('menu').nth(1);
  const widths = new Set<number>();
  for (const name of ['Short hash', 'Subject', 'Full message', 'Copy as patch', 'Short hash']) {
    await submenu.getByRole('menuitem', { name }).hover();
    await expect(submenu.locator('[data-active="true"]')).toContainText(name);
    widths.add(Math.round((await submenu.boundingBox())!.width));
  }
  expect(widths.size).toBe(1);
});

test('scrolling a submenu under a stationary pointer leaves Reset reachable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 300 });
  await open(page);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  const menu = page.getByRole('menu').first();
  const edit = menu.getByRole('menuitem', { name: 'Edit history' });
  const reset = menu.getByRole('menuitem', { name: /Reset main to here/ });
  await menu.getByRole('menuitem', { name: /Open changes/ }).hover();
  // Scrolling can place Edit history under the pointer without any mouse movement.
  const box = (await edit.boundingBox())!;
  const distance = await menu.evaluate((list) => list.scrollHeight - list.clientHeight - list.scrollTop);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - distance);
  await page.mouse.wheel(0, distance);
  await expect(reset).toBeInViewport({ ratio: 1 });
  // Give an accidental hover the full submenu delay to fire.
  await page.waitForTimeout(300);
  expect(await edit.getAttribute('aria-expanded')).toBe('false');
  expect(await edit.evaluate((item) => item.matches(':hover'))).toBe(true);
  await reset.click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('a row crossed on the way into a submenu does not stay highlighted', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  // The submenu's delay runs only when told to, however long the moves below take.
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500));
  const menu = page.getByRole('menu').first();
  const submenu = page.getByRole('menu').nth(1);
  const highlighted = menu.locator('[data-active="true"]');
  const edit = menu.getByRole('menuitem', { name: 'Edit history' });
  const crossed = menu.getByRole('menuitem', { name: 'Revert this commit' });
  const drop = submenu.getByRole('menuitem', { name: 'Drop commit…' });
  await edit.hover();
  await page.clock.runFor(200);
  await expect(drop).toBeVisible();

  // Straight for an entry lower down: over another row, and off it before its delay is up.
  await crossed.hover();
  await expect(crossed).toHaveAttribute('data-active', 'true');
  await expect(page.getByText('$ git revert 1c1a40e3')).toBeVisible();
  await drop.hover();
  await expect(drop).toHaveAttribute('data-active', 'true');
  await expect(highlighted).toHaveCount(1);
  await expect(highlighted).toHaveText('Edit history');
  await expect(page.getByText('$ git revert 1c1a40e3')).toHaveCount(0);

  // Still so once the delay would have run, and going back out leads on from the submenu's row.
  await page.clock.runFor(1000);
  await expect(drop).toBeVisible();
  await expect(highlighted).toHaveText('Edit history');
  await page.keyboard.press('ArrowLeft');
  await expect(submenu).toBeHidden();
  await expect(highlighted).toHaveText('Edit history');
});

test('a submenu opened by key while the pointer’s delay runs stays closed once left', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500));
  const submenu = page.getByRole('menu').nth(1);
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.keyboard.press('ArrowRight');
  await expect(submenu).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(submenu).toBeHidden();

  await page.clock.runFor(1000);
  await expect(submenu).toBeHidden();
  // The keys still open it.
  await page.keyboard.press('ArrowRight');
  await expect(submenu).toBeVisible();
});

test('typing goes to the next entry that starts with the letters, in submenus too', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  const [menu, submenu] = [page.getByRole('menu').first(), page.getByRole('menu').nth(1)];
  const active = (of = menu) => of.locator('[data-active="true"]');
  await expect(menu).toBeFocused();
  await page.keyboard.press('c');
  await expect(active()).toHaveText('Compare');
  await page.keyboard.press('c');
  await expect(active()).toContainText('Copy commit hash');
  // Any other key ends the word, as a pause does.
  await page.keyboard.press('Home');
  await page.keyboard.type('Check');
  await expect(active()).toHaveText('Check out this commit');
  await page.keyboard.type(' out');
  await expect(active()).toHaveText('Check out this commit');
  // Nothing starts with this: all stays as it is.
  await page.keyboard.type('x');
  await expect(active()).toHaveText('Check out this commit');
  await page.keyboard.press('Home');
  await page.keyboard.press('e');
  await expect(active()).toHaveText('Edit history');
  await page.keyboard.press('ArrowRight');
  await expect(submenu).toBeFocused();
  await page.keyboard.type('re');
  await expect(active(submenu)).toContainText('Reword…');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  // With no word begun, Space presses the entry.
  await page.keyboard.press('Space');
  await expect(menu).toBeHidden();
  await expect(page.getByRole('region', { name: /Edit history of main/ })).toBeVisible();
});
