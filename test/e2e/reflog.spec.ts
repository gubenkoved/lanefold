import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, subjects } from './support';

test('the reflog says what happened in words, and takes focus when it opens', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'checkout', '-q', 'feature/login');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');

  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const list = page.getByRole('listbox', { name: 'Reflog' });
  await expect(list).toBeFocused();
  const entries = list.getByRole('option');
  await expect(entries.nth(0)).toContainText('Reset main to 1c1a40e3 “Improve README”');
  await expect(entries.nth(1)).toContainText('Checked out main');
  await expect(entries.nth(2)).toContainText('Checked out feature/login');
  // What git noted stays at hand: in the tooltip, and at the entry's name in its details.
  await expect(entries.nth(0)).toHaveAttribute('title', 'HEAD@{0}: reset: moving to HEAD~1');
  await page.keyboard.press('ArrowDown');
  await expect(entries.nth(1)).toHaveAttribute('aria-selected', 'true');
  const name = page
    .getByRole('complementary', { name: 'Reflog entry' })
    .getByRole('button', { name: 'HEAD@{1}' });
  const note = page.getByRole('tooltip');
  await expect(name).toHaveAccessibleDescription('Git noted: checkout: moving from feature/login to main');
  await expect(note).toBeHidden();
  // From the list over the divider to the pane.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(name).toBeFocused();
  await expect(note).toHaveText('Git noted: checkout: moving from feature/login to main');
  await expect(note).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(note).toBeHidden();
  await name.hover();
  await expect(note).toBeVisible();
});

test('resizing the open reflog picker keeps the active branch visible and selectable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 780 });
  await page.goto(harnessUrl());
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const source = page.getByRole('button', { name: /^Reflog of / });
  await source.click();
  const picker = page.getByRole('dialog', { name: 'Reflog of' });
  await expect(picker.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('PageDown');
  const active = picker.getByRole('option', { selected: true });
  const name = await active.innerText();
  await page.setViewportSize({ width: 520, height: 280 });
  await expect(picker).toBeInViewport({ ratio: 1 });
  await expect(active).toHaveText(name);
  await expect(active).toBeInViewport({ ratio: 1 });
  // Enough room for several branches below the button, then only room in the center.
  const gap = async () => {
    const button = (await source.boundingBox())!;
    return Math.round((await picker.boundingBox())!.y - button.y - button.height);
  };
  await expect.poll(gap).toBe(4);
  await page.setViewportSize({ width: 520, height: 190 });
  await expect
    .poll(async () => {
      const box = (await picker.boundingBox())!;
      return Math.round(box.y + box.height / 2);
    })
    .toBe(95);
  await expect(active).toHaveText(name);
  await expect(active).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 520, height: 280 });
  await expect.poll(gap).toBe(4);
  await page.keyboard.press('Escape');
  await expect(source).toBeFocused();
  await source.click();
  await picker.getByRole('combobox').fill('feature/login');
  await page.setViewportSize({ width: 820, height: 330 });
  await expect(picker.getByRole('combobox')).toHaveValue('feature/login');
  await picker.getByRole('option', { name: 'feature/login', exact: true }).click();
  await expect(source).toHaveText('feature/login');
});

test('compact reflog keeps keyboard focus visible on the way to recovery', async ({ page }) => {
  const repo = copyDemo();
  git(repo, 'switch', '-q', '--detach');
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Keep the dashboard filters');
  const lost = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', 'main');
  await page.setViewportSize({ width: 520, height: 300 });
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const list = page.getByRole('listbox', { name: 'Reflog' });
  await expect(list).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const entry = list.getByRole('option', { selected: true });
  await expect(entry).toContainText(lost.slice(0, 8));
  await expect(entry).toContainText('lost');
  const pane = page.getByRole('complementary', { name: 'Reflog entry' });
  const branch = pane.getByRole('button', { name: 'New branch…' });
  const view = pane.getByRole('button', { name: 'View details' });
  await page.keyboard.press('Tab');
  await expect(view).toBeFocused();
  await expect(view).toBeInViewport({ ratio: 1 });
  await expect(branch).toBeHidden();
  await page.keyboard.press('Enter');
  const back = pane.getByRole('button', { name: 'Back to list' });
  await expect(back).toBeFocused();
  await expect(list).toBeHidden();
  await expect(pane.getByRole('note')).toBeInViewport({ ratio: 1 });
  await pane.getByText('NOTES.md').scrollIntoViewIfNeeded();
  await expect(pane.getByText('NOTES.md')).toBeInViewport({ ratio: 1 });
  await expect(back).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(branch).toBeInViewport({ ratio: 1 });
  await expect(branch).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(lost.slice(0, 8));
  await page.keyboard.press('Escape');
  await expect(branch).toBeFocused();
  await page.keyboard.press('Tab');
  const more = pane.getByRole('button', { name: 'More actions' });
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  const actions = page.getByRole('menu', { name: `Lost commit ${lost.slice(0, 8)}` });
  await expect(actions.getByRole('menuitem', { name: 'New branch here…' })).toHaveCount(0);
  await expect(actions.getByRole('menuitem').last()).toHaveText(`Reset main to ${lost.slice(0, 8)}…`);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await back.click();
  await expect(list).toBeFocused();
  await expect(entry).toContainText(lost.slice(0, 8));
  await expect(entry).toBeInViewport({ ratio: 1 });
});

test('reflog fits oversized saved panes and restores their sizes when space returns', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('lanefold.size.reflog.details', '900');
    localStorage.setItem('lanefold.size.reflog.details.height', '600');
  });
  await page.setViewportSize({ width: 740, height: 420 });
  await page.goto(harnessUrl());
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const pane = page.getByRole('complementary', { name: 'Reflog entry' });
  const splitter = page.getByRole('separator', { name: 'Resize reflog details' });
  await expect(pane).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1600, height: 420 });
  await expect(splitter).toHaveAttribute('aria-valuenow', '900');
  await page.setViewportSize({ width: 520, height: 510 });
  await expect(splitter).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(pane).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 520, height: 900 });
  await expect(splitter).toHaveAttribute('aria-valuenow', '600');
  await splitter.press('ArrowDown');
  await expect(splitter).toHaveAttribute('aria-valuenow', '584');
});

test('the reflog finds a commit a hard reset lost, and a branch brings it back', async ({ page }) => {
  const repo = copyDemo();
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Work I am about to lose');
  const lost = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');

  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();

  const list = page.getByRole('listbox', { name: 'Reflog' });
  const entry = list.getByRole('option', { name: /Work I am about to lose/ });
  await expect(entry).toContainText('lost');
  await entry.click({ button: 'right' });
  const sha = lost.slice(0, 8);
  const menu = page.getByRole('menu', { name: `Lost commit ${sha}` });
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^Open changes/,
    'New branch here…',
    'Copy commit hash',
    'Compare main with what it was here',
    'Check out (detached)',
    `Reset main to ${sha}…`,
  ]);
  await expect(menu.locator('[aria-haspopup]')).toHaveCount(0);
  const before = git(repo, 'rev-parse', 'HEAD');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(sha);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  const details = page.getByRole('complementary', { name: 'Reflog entry' });
  await expect(details).toContainText('No branch or tag holds this commit');
  await details.getByRole('button', { name: 'New branch…' }).click();

  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /Branch name/ }).fill('rescued');
  await sheet.getByRole('button', { name: 'Create branch' }).click();
  const rescued = () => {
    try {
      return git(repo, 'rev-parse', '--verify', '-q', 'rescued');
    } catch {
      return '';
    }
  };
  await expect.poll(rescued).toBe(lost);
  // Held by a branch now: no longer lost.
  await expect(entry).not.toContainText('lost');
  // Checking the branch out added a reflog entry (every HEAD@{n} shifted): the selection stayed.
  await expect(list.getByRole('option').first()).toContainText(/rescued/);
  await expect(details.getByRole('heading', { level: 2 })).toHaveText('Work I am about to lose');
  await expect(list.getByRole('option', { selected: true })).toContainText('Work I am about to lose');
});

test('a branch’s menu opens its own reflog, and the view switches to any branch that has one', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'checkout', '-q', 'feature/login');
  writeFileSync(join(repo, 'README.md'), 'Remember me.\n');
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qam', 'Login: remember me');
  const first = git(repo, 'rev-parse', 'HEAD');
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '--amend', '-m', 'Login: remember me for a week');
  git(repo, 'checkout', '-q', 'main');

  await page.goto(harnessUrl({ repo }));
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  await tree.getByRole('treeitem', { name: 'login', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Reflog of this branch' }).click();

  // The branch's own moves, in words, numbered as git numbers them; none of HEAD's checkouts.
  const list = page.getByRole('listbox', { name: 'Reflog' });
  await expect(list).toBeFocused();
  const source = page.getByRole('button', { name: /^Reflog of / });
  await expect(source).toHaveText('feature/login');
  const entries = list.getByRole('option');
  await expect(entries.nth(0)).toContainText('Amended “Login: remember me for a week”');
  await expect(entries.nth(0)).toHaveAttribute(
    'title',
    'feature/login@{0}: commit (amend): Login: remember me for a week',
  );
  await expect(entries.nth(1)).toContainText('Committed “Login: remember me”');
  await expect(list.getByRole('option', { name: /Checked out/ })).toHaveCount(0);
  // The commit the amend replaced is lost, and recovered the same way as from HEAD's reflog.
  await expect(entries.nth(1)).toContainText('lost');
  await expect(entries.nth(0)).not.toContainText('lost');
  await entries.nth(1).click();
  const details = page.getByRole('complementary', { name: 'Reflog entry' });
  await expect(details).toContainText('feature/login@{1}');
  await expect(details).toContainText('No branch or tag holds this commit');
  await details.getByRole('button', { name: 'New branch…' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /Branch name/ }).fill('rescued');
  await sheet.getByRole('checkbox', { name: 'Switch to the new branch' }).uncheck();
  await sheet.getByRole('button', { name: 'Create branch' }).click();
  await expect.poll(() => git(repo, 'branch', '--list', 'rescued', '--format=%(objectname)')).toBe(first);
  await expect(entries.nth(1)).not.toContainText('lost');

  // Another branch's, from the list of those that have a reflog: a remote branch says what
  // each fetch and push made of it.
  await source.click();
  const picker = page.getByRole('dialog', { name: 'Reflog of' });
  await expect(picker.getByRole('option', { name: /^HEAD/ })).toBeVisible();
  await expect(picker.getByRole('option', { name: /^main/ })).toContainText('checked out');
  await picker.getByRole('option', { name: 'origin/main' }).click();
  await expect(source).toHaveText('origin/main');
  await expect(entries.first()).toContainText(/^Pushed [0-9a-f]{8} “Improve README”/);
  await expect(entries.first()).toHaveAttribute('title', 'origin/main@{0}: update by push');

  // The tab keeps the branch it shows; HEAD's reflog is one choice among them.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Reflog of origin/main' })).toBeVisible();
  await page.getByRole('button', { name: 'Reflog of origin/main' }).click();
  await page.getByRole('dialog', { name: 'Reflog of' }).getByRole('option', { name: /^HEAD/ }).click();
  await expect(page.getByRole('button', { name: 'Reflog of HEAD' })).toBeVisible();
  await expect(page.getByRole('listbox', { name: 'Reflog' }).getByRole('option').first()).toContainText(
    'Checked out main',
  );
});

test('compact lost commits keeps stash recovery in view above a long message', async ({ page }) => {
  const repo = copyDemo();
  const subject = 'Dashboard experiment with a saved location and a long list of weather filters';
  git(repo, 'stash', 'push', '-q', '-m', subject);
  const dropped = git(repo, 'rev-parse', 'refs/stash');
  git(repo, 'stash', 'drop', '-q');
  await page.setViewportSize({ width: 320, height: 300 });
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const find = page.getByRole('button', { name: 'Find lost commits…' });
  await expect(find).toBeInViewport({ ratio: 1 });
  await find.click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Lost commits' })).toBeFocused();
  const pane = page.getByRole('complementary', { name: 'Lost commit' });
  await expect(pane).toContainText(subject);
  await page.keyboard.press('Tab');
  await expect(pane.getByRole('button', { name: 'View details' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(pane.getByRole('heading', { name: subject })).toBeVisible();
  await pane.getByText('dashboard.css').scrollIntoViewIfNeeded();
  await expect(pane.getByText('dashboard.css')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  const restore = pane.getByRole('button', { name: 'Put back on the stash list' });
  await expect(restore).toBeFocused();
  await expect(restore).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Enter');
  await expect.poll(() => git(repo, 'stash', 'list', '--format=%H')).toBe(dropped);
});

test('finds a dropped stash no reflog remembers, and puts it back on the stash list', async ({ page }) => {
  const repo = copyDemo();
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  const dropped = git(repo, 'rev-parse', 'refs/stash');
  git(repo, 'stash', 'drop', '-q');
  // Read again when it fails: git cannot list the stashes while refs/stash is locked.
  const stashes = () => git(repo, 'stash', 'list', '--format=%H %gs');

  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  // The reflog itself has nothing of it.
  await expect(page.getByRole('listbox', { name: 'Reflog' })).not.toContainText('Dashboard experiment');
  await page.getByRole('button', { name: 'Find lost commits…' }).click();

  // On demand: nothing is read before it is asked for, and the cost is said first.
  const panel = page.getByRole('tabpanel', { name: 'Reflog' });
  await expect(panel).toContainText('Finding them reads the whole object store (git fsck)');
  await expect(panel.getByRole('listbox')).toHaveCount(0);
  const search = panel.getByRole('button', { name: 'Search', exact: true });
  await expect(search).toBeFocused();
  await page.keyboard.press('Enter');

  const list = panel.getByRole('listbox', { name: 'Lost commits' });
  await expect(list).toBeFocused();
  const stash = list.getByRole('option', { name: /Dashboard experiment/ });
  await expect(stash).toContainText('dropped stash');
  await expect(stash).toContainText(dropped.slice(0, 8));
  await expect(stash).toHaveAttribute('aria-selected', 'true');
  // Its changes are there to look at, file by file.
  const details = panel.getByRole('complementary', { name: 'Lost commit' });
  await expect(details).toContainText('Dropped stash');
  await expect(details).toContainText(/stashed .* on main/);
  await expect(details.getByText('dashboard.css')).toBeVisible();
  await expect(details.getByText('NOTES.md')).toBeVisible();

  await details.getByRole('button', { name: 'Put back on the stash list' }).click();
  await expect(() => expect(stashes()).toBe(`${dropped} On main: Dashboard experiment`)).toPass();
  await expect(page.getByRole('status')).toContainText('It is stash@{0} now.');
  // Listed again, it is lost no more.
  await expect(panel.getByRole('heading', { name: 'No lost commits' })).toBeVisible();
  await expect(page.getByRole('button', { name: '1 stash: show the list' })).toBeVisible();

  // Undo takes it off the list again, and a new search finds it.
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(() => expect(stashes()).toBe('')).toPass();
  await panel.getByRole('button', { name: 'Back to the reflog' }).first().click();
  await expect(page.getByRole('listbox', { name: 'Reflog' })).toBeVisible();
  await page.getByRole('button', { name: 'Find lost commits…' }).click();
  await panel.getByRole('button', { name: 'Search again' }).click();
  await expect(list.getByRole('option', { name: /Dashboard experiment/ })).toBeVisible();
});

test('finds the commits of a deleted branch no reflog remembers, and a branch brings them back', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  // A branch that was never checked out here, and is gone: only its tip is listed.
  const tree = git(repo, 'rev-parse', 'main^{tree}');
  const one = git(repo, 'commit-tree', '-p', 'main', '-m', 'Sketch the hourly view', tree);
  const tip = git(repo, 'commit-tree', '-p', one, '-m', 'Hourly view: wind and rain', tree);
  git(repo, 'branch', 'experiment/hourly', tip);
  git(repo, 'branch', '-q', '-D', 'experiment/hourly');

  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  await page.getByRole('button', { name: 'Find lost commits…' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Reflog' });
  await panel.getByRole('button', { name: 'Search', exact: true }).click();

  const list = panel.getByRole('listbox', { name: 'Lost commits' });
  await expect(list.getByRole('option')).toHaveCount(1);
  const commit = list.getByRole('option', { name: /Hourly view: wind and rain/ });
  await expect(commit).not.toContainText('dropped stash');
  const details = panel.getByRole('complementary', { name: 'Lost commit' });
  await expect(details).toContainText('Lost commit');
  await expect(details.getByRole('button', { name: 'Put back on the stash list' })).toHaveCount(0);

  // From the keyboard: its menu, then a branch there.
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'New branch here…' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /Branch name/ }).fill('experiment/hourly');
  await sheet.getByRole('button', { name: 'Create branch' }).click();
  await expect.poll(() => git(repo, 'branch', '--show-current')).toBe('experiment/hourly');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(tip);
  expect(subjects(repo, 2)).toEqual(['Hourly view: wind and rain', 'Sketch the hourly view']);
  await expect(panel.getByRole('heading', { name: 'No lost commits' })).toBeVisible();
});
