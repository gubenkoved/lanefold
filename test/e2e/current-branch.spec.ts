import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git } from './support';

/*
 * The branch you are on and the main branch are the first of the branches pane, wherever they are
 * in the alphabet. One in a folder has its row there as well: the two are one branch.
 */

test.use({ viewport: { width: 1440, height: 520 }, reducedMotion: 'reduce' });

const treeOf = (page: Page) => page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
const rowOf = (page: Page, id: string) => treeOf(page).locator(`[id="branch-row-${id}"]`);
const ofBranch = (page: Page, name: string) => rowOf(page, `local:refs/heads/${name}`);
const firstOf = (page: Page, name: string) => rowOf(page, `local:first:refs/heads/${name}`);
/** What the pane lists under Branches, in order. */
const listed = (page: Page) =>
  treeOf(page)
    .locator('[role="treeitem"]')
    .evaluateAll((rows) => {
      const ids = rows.map((row) => row.id.slice('branch-row-'.length));
      const from = ids.indexOf('local') + 1;
      return ids.slice(from, from + 4);
    });

function onLogin(): string {
  const repo = copyDemo({ stash: true });
  git(repo, 'switch', '-q', 'feature/login');
  return repo;
}

test('the branch you are on comes first, then main, and keeps its place in its folder', async ({ page }) => {
  const repo = onLogin();
  await page.goto(harnessUrl({ repo }));
  await expect(firstOf(page, 'feature/login')).toBeVisible();
  expect(await listed(page)).toEqual([
    'local:first:refs/heads/feature/login',
    'local:refs/heads/main',
    'local:refs/heads/experiment/maps',
    'local/feature',
  ]);

  // Both rows say that it is the current one, and the first one that there is another.
  await expect(treeOf(page).locator('[aria-current="true"]')).toHaveCount(2);
  await expect(firstOf(page, 'feature/login')).toHaveAttribute('aria-current', 'true');
  await expect(ofBranch(page, 'feature/login')).toHaveAttribute('aria-current', 'true');
  await expect(firstOf(page, 'feature/login')).toHaveAccessibleDescription(/listed again below/);
  await expect(ofBranch(page, 'feature/login')).not.toHaveAccessibleDescription(/listed again/);
  // It counts once.
  await expect(rowOf(page, 'local')).toHaveAccessibleName(/^Branches\s*5/);
  await expect(rowOf(page, 'local/feature')).toHaveAccessibleName(/^feature\s*2/);

  // In no folder, and it is listed once; on no branch, main is the first.
  git(repo, 'switch', '-q', 'main');
  await expect(firstOf(page, 'feature/login')).toHaveCount(0);
  expect((await listed(page))[0]).toBe('local:refs/heads/main');
  await expect(treeOf(page).locator('[aria-current="true"]')).toHaveCount(1);
  git(repo, 'switch', '-q', '--detach', 'feature/login');
  await expect(treeOf(page).locator('[aria-current="true"]')).toHaveCount(0);
  expect((await listed(page))[0]).toBe('local:refs/heads/main');
});

test('the main branch is the one of the repository, whatever its name', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  // The one its remote says, with a name that no list of usual names has.
  git(repo, 'branch', '-m', 'main', 'work/trunk');
  git(repo, 'update-ref', 'refs/remotes/origin/work/trunk', 'work/trunk');
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/work/trunk');
  git(repo, 'switch', '-q', 'feature/login');
  await page.goto(harnessUrl({ repo }));
  await expect(ofBranch(page, 'work/trunk')).toBeVisible();
  expect(await listed(page)).toEqual([
    'local:first:refs/heads/feature/login',
    'local:refs/heads/work/trunk',
    'local:refs/heads/experiment/maps',
    'local/feature',
  ]);
});

test('one that shares no folder is listed once, and goes to its place when you leave it', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'switch', '-q', '-c', 'docs/onboarding');
  await page.goto(harnessUrl({ repo }));
  const tree = treeOf(page);
  const row = ofBranch(page, 'docs/onboarding');
  const chosen = tree.locator('[data-ref][aria-selected="true"]');
  const onIt = [
    'local:refs/heads/docs/onboarding',
    'local:refs/heads/main',
    'local:refs/heads/experiment/maps',
    'local/feature',
  ];
  await expect(row).toBeVisible();
  expect(await listed(page)).toEqual(onIt);
  await expect(tree.getByRole('treeitem', { name: 'docs/onboarding' })).toHaveCount(1);
  await expect(tree.locator('[aria-current="true"]')).toHaveCount(1);
  await expect(row).not.toHaveAccessibleDescription(/listed again/);
  await expect(rowOf(page, 'local')).toHaveAccessibleName(/^Branches\s*6/);

  // One row does all that two did: its menu, the eye, a range.
  await row.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'New branch in docs/…' })).toBeVisible();
  await page.keyboard.press('Escape');
  await row.click();
  await ofBranch(page, 'experiment/maps').click({ modifiers: ['Shift'] });
  await expect(chosen).toHaveCount(3);
  await row.click();
  await expect(chosen).toHaveCount(1);

  // Away and back: the row that was used keeps the focus, and is still the one chosen.
  const focused = /local:refs\/heads\/docs\/onboarding$/;
  git(repo, 'switch', '-q', 'main');
  await expect.poll(() => listed(page)).toEqual([onIt[1], onIt[0], onIt[2], onIt[3]]);
  await expect(tree).toHaveAttribute('aria-activedescendant', focused);
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toHaveAttribute('aria-checked', 'true');
  await row.press('Space');
  await expect(row).toHaveAttribute('aria-checked', 'false');
  await row.press('Space');
  git(repo, 'switch', '-q', 'docs/onboarding');
  await expect.poll(() => listed(page)).toEqual(onIt);
  await expect(tree).toHaveAttribute('aria-activedescendant', focused);
});

test('its two rows are one branch: chosen, counted and hidden once', async ({ page }) => {
  await page.goto(harnessUrl({ repo: onLogin() }));
  const chosen = treeOf(page).locator('[data-ref][aria-selected="true"]');
  await firstOf(page, 'feature/login').click();
  await expect(chosen).toHaveCount(2);

  // A range over both, with what is between them.
  await ofBranch(page, 'feature/login').click({ modifiers: ['Shift'] });
  await expect(chosen).toHaveCount(4);
  await firstOf(page, 'feature/login').click({ button: 'right' });
  await expect(page.getByRole('menu')).toContainText('3 branches');
  await page.keyboard.press('Escape');

  // Taken out by either row.
  await ofBranch(page, 'feature/login').click({ modifiers: ['ControlOrMeta'] });
  await expect(chosen).toHaveCount(2);
  await expect(firstOf(page, 'feature/login')).toHaveAttribute('aria-selected', 'false');

  // The same menu, and the keys of a branch.
  await firstOf(page, 'feature/login').click({ button: 'right' });
  await expect(page.getByRole('menu')).toContainText('Branch feature/login');
  await page.keyboard.press('Escape');
  await page.keyboard.press('F2');
  await expect(page.getByRole('dialog')).toContainText('feature/login');
});

test('after a switch the focus stays on the branch, and the list where it was scrolled to', async ({
  page,
}) => {
  const repo = onLogin();
  await page.setViewportSize({ width: 1440, height: 330 });
  await page.goto(harnessUrl({ repo }));
  const tree = treeOf(page);
  await firstOf(page, 'feature/login').click();
  await tree.press('ArrowDown');
  await tree.press('ArrowUp');
  await expect(tree).toHaveAttribute('aria-activedescendant', /local:first:refs\/heads\/feature\/login$/);
  git(repo, 'switch', '-q', 'main');
  // Not listed first any more: on its row in the folder.
  await expect(tree).toHaveAttribute('aria-activedescendant', /local:refs\/heads\/feature\/login$/);

  await tree.evaluate((element) => element.scrollTo({ top: 60 }));
  const search = ofBranch(page, 'feature/search');
  const { y } = (await search.boundingBox())!;
  git(repo, 'switch', '-q', 'feature/login');
  await expect(firstOf(page, 'feature/login')).toBeAttached();
  expect((await search.boundingBox())!.y).toBe(y);
});

test('the list stays as it is while git is slow to answer', async ({ page }) => {
  let slow = false;
  await page.routeWebSocket(/.*/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const late = slow && message.toString().includes('"log.open"');
      setTimeout(() => server.send(message), late ? 2500 : 0);
    });
  });
  const repo = onLogin();
  await page.setViewportSize({ width: 1440, height: 330 });
  await page.goto(harnessUrl({ repo }));
  await expect(firstOf(page, 'feature/login')).toBeVisible();
  const tree = treeOf(page);
  await tree.evaluate((element) => element.scrollTo({ top: 60 }));
  // The fewest rows it ever has from here on.
  await page.evaluate(`
    const tree = document.querySelector('[role="tree"]');
    window.fewest = Infinity;
    new MutationObserver(() => {
      window.fewest = Math.min(window.fewest, tree.querySelectorAll('[role="treeitem"]').length);
    }).observe(tree, { childList: true, subtree: true });
  `);
  const { y } = (await ofBranch(page, 'feature/search').boundingBox())!;
  slow = true;
  git(repo, 'switch', '-q', 'main');
  await expect(firstOf(page, 'feature/login')).toHaveCount(0);
  expect((await ofBranch(page, 'feature/search').boundingBox())!.y).toBe(y);
  expect(await page.evaluate('window.fewest')).toBeGreaterThan(8);
});

test('a click meant for a row does not go to the one that took its place', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  const search = ofBranch(page, 'feature/search');
  const login = ofBranch(page, 'feature/login');
  const box = (await search.boundingBox())!;
  const [x, y] = [box.x + 90, box.y + box.height / 2];
  // Right as the rows move under the pointer, a double click goes to whatever is there now.
  await page.evaluate(`
    new MutationObserver((changes, observer) => {
      if (!document.querySelector('[id*=":first:"]')) return;
      observer.disconnect();
      const target = document.elementFromPoint(${x}, ${y});
      window.hit = target.closest('[role="treeitem"]').id;
      for (const type of ['click', 'dblclick'])
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    }).observe(document.querySelector('[role="tree"]'), { childList: true });
  `);
  await page.mouse.dblclick(x, y);
  await expect(firstOf(page, 'feature/search')).toBeVisible();
  expect(await page.evaluate('window.hit')).toBe(await login.getAttribute('id'));
  await expect(login).toHaveAttribute('aria-selected', 'false');

  // Once it can be seen, the row takes clicks, also from a pointer that has not moved.
  await expect(async () => {
    await page.mouse.click(x, y);
    await expect(login).toHaveAttribute('aria-selected', 'true', { timeout: 200 });
  }).toPass();
  expect(git(repo, 'branch', '--show-current')).toBe('feature/search');
});
