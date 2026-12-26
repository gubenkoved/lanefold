import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { fixtureDir, harnessUrl } from './paths';
import { conflictRow, copyDemo, git, graphRow, openedDiffs, switchRepository } from './support';

test.use({ viewport: { width: 1440, height: 560 } });

/**
 * An app whose submodule libs/lib moved from lib's first commit to its third; lib's second
 * commit is checked out in it (another commit than the recorded one).
 */
function makeApp(): { app: string; commits: string[] } {
  const dir = fixtureDir('submodules');
  const lib = join(dir, 'lib');
  const app = join(dir, 'app');
  mkdirSync(lib, { recursive: true });
  mkdirSync(app);
  git(lib, 'init', '-q', '-b', 'main');
  const commits: string[] = [];
  for (const step of [1, 2, 3]) {
    writeFileSync(join(lib, 'lib.txt'), `step ${step}\n`);
    git(lib, 'add', 'lib.txt');
    git(lib, 'commit', '-q', '-m', `Lib step ${step}`);
    commits.push(git(lib, 'rev-parse', 'HEAD'));
  }
  git(app, 'init', '-q', '-b', 'main');
  writeFileSync(join(app, 'README.md'), '# App\n');
  git(app, 'add', 'README.md');
  git(app, 'commit', '-q', '-m', 'Start the app');
  git(app, 'submodule', 'add', '-q', '--', lib, 'libs/lib');
  const sub = join(app, 'libs/lib');
  git(sub, 'checkout', '-q', commits[0]!);
  git(app, 'add', 'libs/lib');
  git(app, 'commit', '-q', '-m', 'Add lib at step 1');
  git(sub, 'checkout', '-q', commits[2]!);
  git(app, 'add', 'libs/lib');
  git(app, 'commit', '-q', '-m', 'Move lib to step 3');
  git(sub, 'checkout', '-q', commits[1]!);
  return { app, commits };
}

const short = (sha: string) => sha.slice(0, 8);

const submodules = (page: Page) =>
  page.getByRole('complementary', { name: 'Branches' }).getByRole('tree', { name: 'Submodules' });

/** The repository chip at the top names the active repository (its title is the folder). */
const repoChip = (page: Page, folder: string) => page.locator('header').getByTitle(folder, { exact: true });

test('lists a submodule at another commit and updates it to the recorded one', async ({ page }) => {
  const { app, commits } = makeApp();
  await page.goto(harnessUrl({ repo: app }));
  const lib = submodules(page).getByRole('treeitem', { name: 'libs/lib: other commit' });
  await expect(lib).toBeVisible();

  await lib.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Update to the recorded commit…' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('git submodule update -- libs/lib');
  await expect(sheet).toContainText(
    `libs/lib’s HEAD moves from ${short(commits[1]!)} to ${short(commits[2]!)}`,
  );
  await expect(sheet).toContainText('Undo cannot take this back');
  await sheet.getByRole('button', { name: 'Update', exact: true }).click();

  await expect.poll(() => git(join(app, 'libs/lib'), 'rev-parse', 'HEAD')).toBe(commits[2]);
  await expect(page.getByRole('status')).toContainText('libs/lib is at the commit this repository records.');
  await expect(submodules(page).getByRole('treeitem', { name: 'libs/lib: up to date' })).toBeVisible();
});

test('a narrow sync review keeps both URLs and the notice icon inside the pane', async ({ page }) => {
  const { app } = makeApp();
  const oldUrl = 'https://example.invalid/legacy/lib.git';
  const newUrl = 'https://example.invalid/engineering/long-submodule-name-for-review.git';
  git(app, 'config', 'submodule.libs/lib.url', oldUrl);
  git(app, 'config', '-f', '.gitmodules', 'submodule.libs/lib.url', newUrl);
  await page.goto(harnessUrl({ repo: app }));
  await submodules(page)
    .getByRole('treeitem', { name: /libs\/lib/ })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Sync its changed URL from .gitmodules…' }).click();
  const sheet = page.getByRole('dialog');
  const notice = sheet.getByRole('listitem').filter({ hasText: oldUrl });
  await expect(notice).toBeVisible();
  await page.setViewportSize({ width: 320, height: 300 });
  await notice.scrollIntoViewIfNeeded();
  await expect.poll(() => notice.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(notice.locator('.codicon')).toBeInViewport({ ratio: 1 });
  await expect(notice).toHaveText(`Change the URL for libs/lib from ${oldUrl} to ${newUrl}.`);
});

test('opens a submodule in Lanefold from the keyboard', async ({ page }) => {
  const { app } = makeApp();
  await page.goto(harnessUrl({ repo: app }));
  const tree = submodules(page);
  await expect(tree.getByRole('treeitem', { name: /^libs\/lib/ })).toBeVisible();
  await tree.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(tree).toHaveAttribute(
    'aria-activedescendant',
    (await tree.getByRole('treeitem', { name: /^libs\/lib/ }).getAttribute('id'))!,
  );
  await page.keyboard.press('Enter');

  // Lanefold now shows lib's own repository and history.
  await expect(repoChip(page, join(app, 'libs/lib'))).toBeVisible();
  await expect(graphRow(page, 'Lib step 2')).toBeVisible();
  await expect(graphRow(page, 'Move lib to step 3')).toBeHidden();
  // The app stays one menu away.
  await repoChip(page, join(app, 'libs/lib')).click();
  await page.getByRole('menuitemcheckbox', { name: /^app/ }).click();
  await expect(graphRow(page, 'Move lib to step 3')).toBeVisible();
});

test('submodule menu hints distinguish recorded and checked out commits even in a narrow menu', async ({
  page,
}) => {
  const { app, commits } = makeApp();
  await page.goto(harnessUrl({ repo: app }));
  await submodules(page).getByRole('treeitem', { name: 'libs/lib: other commit' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show changes since the recorded commit' }).hover();
  const panel = page.getByRole('menu').locator('..');
  const recorded = short(commits[2]!);
  const local = short(commits[1]!);
  const description = `Recorded ${recorded} to Checked out ${local}`;
  const hint = panel.getByTitle(description);
  await expect(hint.getByText('Recorded', { exact: true })).toBeVisible();
  await expect(hint.getByText('Checked out', { exact: true })).toBeVisible();
  // Constrain the open menu directly. Resizing the window dismisses menus.
  await panel.evaluate((element) => {
    // It keeps the width it opened with as its least.
    element.style.minWidth = '0';
    element.style.width = '200px';
  });
  await expect(hint.getByText('Recorded', { exact: true })).toBeHidden();
  await expect(hint.getByText('Checked out', { exact: true })).toBeHidden();
  await expect(hint.locator('code')).toHaveText([recorded, local]);
  await expect(hint.locator('svg[aria-hidden="true"]')).toBeVisible();
  await expect(hint.getByText(description, { exact: true })).toBeAttached();
  await expect(hint.locator('code').last()).toBeInViewport({ ratio: 1 });
  await panel.evaluate((element) => {
    element.style.removeProperty('width');
  });
  await expect(hint.getByText('Checked out', { exact: true })).toBeVisible();
});

test('shows the commits a submodule change brings, in the submodule', async ({ page }) => {
  const { app, commits } = makeApp();
  await page.goto(harnessUrl({ repo: app }));
  await graphRow(page, 'Move lib to step 3').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const change = details.getByRole('button', { name: /lib/ }).filter({ hasText: ' to ' });
  await expect(change).toContainText(`${short(commits[0]!)} to ${short(commits[2]!)}`);

  await change.click({ button: 'right' });
  const show = page.getByRole('menuitem', { name: 'Show the commits in lib' });
  await show.hover();
  const before = short(commits[0]!);
  const after = short(commits[2]!);
  const hint = page.getByTitle(`Before ${before} to After ${after}`);
  await expect(hint.locator('code')).toHaveText([before, after]);
  await expect(hint.locator('svg[aria-hidden="true"]')).toBeVisible();
  await show.click();

  // In lib's repository, a comparison of the two commits.
  await expect(repoChip(page, join(app, 'libs/lib'))).toBeVisible();
  await expect(
    page.getByRole('tab', { name: `${commits[0]!} compared with ${commits[2]!}` }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toContainText('Lib step 3');
  await expect(page.getByRole('tabpanel')).toContainText('Lib step 2');
});

async function showLibCommits(page: Page) {
  await graphRow(page, 'Move lib to step 3').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await details.getByRole('button', { name: /lib/ }).filter({ hasText: ' to ' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show the commits in lib' }).click();
}

test('All repositories reviews initialization in the repository that owns the submodule', async ({
  page,
}) => {
  const { app } = makeApp();
  const aurora = copyDemo();
  git(app, 'submodule', 'deinit', '-q', '-f', '--', 'libs/lib');
  await page.goto(harnessUrl({ repo: aurora }) + '&repo=' + encodeURIComponent(app));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await showLibCommits(page);
  await page.getByRole('status').getByRole('button', { name: 'Initialize in app…' }).click();
  await expect(repoChip(page, app)).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Initialize libs/lib');
});

for (const state of ['uninitialized', 'missing'] as const) {
  test(`submodule suggestion expires on repository switch (${state})`, async ({ page }) => {
    const { app } = makeApp();
    const other = join(dirname(app), 'nimbus');
    git(app, 'clone', '-q', app, other);
    if (state === 'uninitialized') git(app, 'submodule', 'deinit', '-q', '-f', '--', 'libs/lib');
    else {
      rmSync(join(app, 'libs/lib'), { recursive: true });
      git(other, 'submodule', 'init');
    }
    await page.goto(harnessUrl({ repo: app }) + '&repo=' + encodeURIComponent(other));
    await showLibCommits(page);
    const action = page
      .getByRole('status')
      .getByRole('button', { name: state === 'uninitialized' ? 'Initialize…' : 'Check it out…' });
    await expect(action).toBeVisible();
    await switchRepository(page, app, other);
    await expect(action).toBeHidden({ timeout: 2000 });
    expect(existsSync(join(other, 'libs/lib/.git'))).toBe(false);
  });
}

test('the working tree shows the submodule’s other commit, ready to stage', async ({ page }) => {
  const { app, commits } = makeApp();
  await page.goto(harnessUrl({ repo: app }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const item = details.getByRole('listitem').filter({ hasText: 'lib' }).first();
  await expect(item).toContainText(`${short(commits[2]!)} to ${short(commits[1]!)}`);
  await item.hover();
  await item.getByRole('button', { name: 'Stage' }).click();
  await expect.poll(() => git(app, 'diff', '--cached', '--name-only')).toBe('libs/lib');
  await expect(details.getByText('Staged', { exact: true })).toBeVisible();
});

test('the form to add a submodule names its folder after the URL and checks it', async ({ page }) => {
  const { app } = makeApp();
  await page.goto(harnessUrl({ repo: app }));
  await submodules(page)
    .getByRole('treeitem', { name: /^Submodules/ })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add a submodule…' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Repository URL' }).fill('https://example.com/team/charts.git');
  await expect(sheet.getByRole('textbox', { name: 'Folder' })).toHaveValue('charts');
  await expect(sheet).toContainText('git submodule add -- https://example.com/team/charts.git charts');

  await sheet.getByRole('textbox', { name: 'Folder' }).fill('libs/lib');
  // Said at the field it is about, which reads as invalid; the run button waits for a good one.
  await expect(sheet).toContainText('libs/lib is taken by the submodule libs/lib');
  await expect(sheet.getByRole('textbox', { name: 'Folder' })).toHaveAttribute('aria-invalid', 'true');
  await expect(sheet.getByRole('button', { name: 'Add submodule' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
});

/**
 * An app stopped in a merge of `side`, which moved libs/lib to another commit than main did
 * (neither follows from the other): a conflict over the submodule. Main's commit is checked out.
 */
function makeConflict(): { app: string; ours: string; theirs: string } {
  const dir = fixtureDir('submodules');
  const lib = join(dir, 'lib');
  const app = join(dir, 'app');
  mkdirSync(lib, { recursive: true });
  mkdirSync(app);
  git(lib, 'init', '-q', '-b', 'main');
  const commit = (message: string, text: string) => {
    writeFileSync(join(lib, 'lib.txt'), text);
    git(lib, 'add', 'lib.txt');
    git(lib, 'commit', '-q', '-m', message);
    return git(lib, 'rev-parse', 'HEAD');
  };
  const base = commit('Lib one', 'one\n');
  const ours = commit('Lib two', 'two\n');
  git(lib, 'checkout', '-q', '-b', 'alt', base);
  const theirs = commit('Lib alt', 'alt\n');
  git(lib, 'checkout', '-q', 'main');

  git(app, 'init', '-q', '-b', 'main');
  writeFileSync(join(app, 'README.md'), '# App\n');
  git(app, 'add', 'README.md');
  git(app, 'commit', '-q', '-m', 'Start the app');
  git(app, 'submodule', 'add', '-q', '--', lib, 'libs/lib');
  const sub = join(app, 'libs/lib');
  const record = (sha: string, message: string) => {
    git(sub, 'checkout', '-q', sha);
    git(app, 'add', 'libs/lib');
    git(app, 'commit', '-q', '-m', message);
  };
  record(base, 'Add lib');
  git(app, 'checkout', '-q', '-b', 'side');
  record(theirs, 'Side: lib alt');
  git(app, 'checkout', '-q', 'main');
  record(ours, 'Main: lib two');
  expect(() => git(app, 'merge', 'side')).toThrow();
  return { app, ours, theirs };
}

test('a conflicted submodule offers each side’s commit, never a text merge', async ({ page }) => {
  const { app, ours, theirs } = makeConflict();
  await page.goto(harnessUrl({ repo: app }));
  const banner = page.getByRole('region', { name: 'Operation in progress' });
  const item = conflictRow(page, 'libs/lib');
  await expect(item).toContainText(`${short(ours)} and ${short(theirs)}`);
  // Both commits and the whole action still fit at the pane's minimum width.
  await page.getByRole('separator', { name: 'Resize details' }).press('End');
  const resolve = item.getByRole('button', { name: 'Resolve', exact: true });
  await expect(resolve).toBeInViewport({ ratio: 1 });
  expect(await item.evaluate((row) => row.scrollWidth - row.clientWidth)).toBe(0);
  await resolve.click();
  await expect(page.getByRole('menuitem')).toHaveText([
    'Compare the two commits',
    'Keep main’s commit',
    'Use side’s commit',
    'Mark resolved as it is now',
  ]);
  await page.getByRole('menuitem', { name: 'Use side’s commit' }).click();
  await expect(page.getByRole('status')).toContainText(`libs/lib records ${short(theirs)}`);
  await expect(page.getByRole('status')).toContainText(`Its folder has ${short(ours)} checked out`);
  await expect
    .poll(() => git(app, 'ls-files', '--stage', '--', 'libs/lib'))
    .toBe(`160000 ${theirs} 0\tlibs/lib`);
  await expect(banner).toContainText('all resolved');
  // Its row stays, and opens the conflict again.
  await expect(item).toContainText(`side’s version, ${short(theirs)}`);
  await item.getByRole('button', { name: 'Reopen' }).click();
  await expect(item).toContainText(`${short(ours)} and ${short(theirs)}`);
  // No editor was asked to open anything.
  expect(await openedDiffs(page)).toEqual([]);
});

test('a commit made inside a submodule shows at once', async ({ page }) => {
  const { app, commits } = makeApp();
  const sub = join(app, 'libs/lib');
  git(sub, 'checkout', '-q', commits[2]!);
  await page.goto(harnessUrl({ repo: app }));
  await expect(submodules(page).getByRole('treeitem', { name: 'libs/lib: up to date' })).toBeVisible();
  writeFileSync(join(sub, 'lib.txt'), 'edited\n');
  await expect(submodules(page).getByRole('treeitem', { name: 'libs/lib: changed' })).toBeVisible();
  // Committing changes only the submodule's own git dir (in the app's .git/modules).
  git(sub, 'commit', '-q', '-am', 'Edit inside lib');
  await expect(submodules(page).getByRole('treeitem', { name: 'libs/lib: other commit' })).toBeVisible();
});

test('a deleted submodule folder is checked out again', async ({ page }) => {
  const { app, commits } = makeApp();
  rmSync(join(app, 'libs/lib'), { recursive: true, force: true });
  await page.goto(harnessUrl({ repo: app }));
  const lib = submodules(page).getByRole('treeitem', { name: 'libs/lib: not checked out' });
  await expect(lib).toBeVisible();
  // Among the changes it offers to come back, not to be staged as removed.
  await graphRow(page, 'Uncommitted changes').click();
  const item = page
    .getByRole('complementary', { name: 'Commit details' })
    .getByRole('listitem')
    .filter({ hasText: 'lib' })
    .first();
  await expect(item).toContainText(`was ${short(commits[2]!)}`);
  await item.hover();
  await expect(item.getByRole('button', { name: 'Check libs/lib out again…' })).toBeVisible();
  await expect(item.getByRole('button', { name: 'Stage' })).toHaveCount(0);
  await lib.dblclick();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('git checks it out again from its repository, kept in .git/modules.');
  await sheet.getByRole('button', { name: 'Update', exact: true }).click();
  await expect.poll(() => existsSync(join(app, 'libs/lib/lib.txt'))).toBe(true);
  await expect(submodules(page).getByRole('treeitem', { name: 'libs/lib: up to date' })).toBeVisible();
});

test('the repository menu reaches submodules where the branches pane does not fit', async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 640 });
  const { app } = makeApp();
  await page.goto(harnessUrl({ repo: app }));
  await expect(graphRow(page, 'Move lib to step 3')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Branches' })).toHaveCount(0);
  await repoChip(page, app).click();
  await page.getByRole('menuitem', { name: 'Submodules (1)…' }).click();
  // Each menu opens in place of the one before (no cascade to squeeze into the side bar).
  await page.getByRole('menuitem', { name: 'libs/lib · other commit' }).click();
  await expect(page.getByRole('menu')).toHaveCount(1);
  await page.getByRole('menuitem', { name: 'Update to the recorded commit…' }).click();
  await expect(page.getByRole('dialog')).toContainText('git submodule update -- libs/lib');
});
