import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, openedDiffs } from './support';

/*
 * The three lists to get work back from: Stashes, Reflog and Lost commits. What they have in
 * common is tested here, what each does by itself in stash.spec and reflog.spec.
 */

/** Opens the view from the New view menu, its list ready for the keyboard. */
async function openList(page: Page, view: 'Stashes' | 'Reflog') {
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: view }).click();
  const list = page.getByRole('listbox', { name: view });
  await expect(list).toBeFocused();
  return list;
}

/** What the last diff opened shows: its title, the two sides and the files. */
async function lastDiff(page: Page) {
  const last = (await openedDiffs(page)).at(-1);
  return last && { title: last.title, base: last.base, target: last.target, files: last.files };
}

test('opening a stash shows its changes and never applies them', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  writeFileSync(join(repo, 'sketch.txt'), 'Only here\n');
  git(repo, 'stash', 'push', '-q', '--include-untracked', '-m', 'A new file');
  const [head, tracked, untracked] = ['HEAD', 'stash@{1}', 'stash@{0}^3'].map((rev) =>
    git(repo, 'rev-parse', rev),
  );
  await page.goto(harnessUrl({ repo }));
  const list = await openList(page, 'Stashes');
  const inWip = {
    title: 'stash@{1} WIP on main',
    base: head,
    target: tracked,
    files: ['NOTES.md', 'src/dashboard.css'],
  };

  await list.getByRole('option', { name: /WIP on main/ }).dblclick();
  await expect.poll(() => lastDiff(page)).toEqual(inWip);
  await list.getByRole('option', { name: /WIP on main/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open changes' }).click();
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(2);
  expect(await lastDiff(page)).toEqual(inWip);

  // Nothing but new files in it: those open.
  await page.keyboard.press('Home');
  await expect(list.getByRole('option', { selected: true })).toContainText('A new file');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => lastDiff(page))
    .toEqual({
      title: 'stash@{0} A new file',
      base: undefined,
      target: untracked,
      files: ['sketch.txt'],
    });

  // Nothing ran, and nothing was asked.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nothing to undo' })).toBeVisible();
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(git(repo, 'stash', 'list').split('\n')).toHaveLength(2);
});

test('opening an entry of the reflog shows its changes, whether or not a branch holds it', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  writeFileSync(join(repo, 'sketch.txt'), 'Only here\n');
  git(repo, 'add', 'sketch.txt');
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Sketch the hourly view');
  const lost = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  const kept = git(repo, 'rev-parse', 'HEAD');
  await page.goto(harnessUrl({ repo }));
  const list = await openList(page, 'Reflog');
  const inLost = {
    title: `${lost.slice(0, 8)} Sketch the hourly view`,
    base: kept,
    target: lost,
    files: ['sketch.txt'],
  };

  await list.getByRole('option', { name: /^Committed “Sketch the hourly view”/ }).dblclick();
  await expect.poll(() => lastDiff(page)).toEqual(inLost);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(2);
  expect(await lastDiff(page)).toEqual(inLost);

  await page.keyboard.press('Home');
  await expect(list.getByRole('option', { selected: true })).toContainText('Reset main to');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await lastDiff(page))?.target).toBe(kept);
  // It stays where it was; the graph has its button.
  await expect(page.getByRole('tab', { name: 'Reflog' })).toHaveAttribute('aria-selected', 'true');
  await page
    .getByRole('complementary', { name: 'Reflog entry' })
    .getByRole('button', { name: 'Show in the graph' })
    .click();
  await expect(page.getByRole('tab', { name: 'Reflog' })).toHaveAttribute('aria-selected', 'false');
});

test('opening a lost commit or a dropped stash shows its changes', async ({ page }) => {
  const repo = copyDemo();
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  const dropped = git(repo, 'rev-parse', 'refs/stash');
  git(repo, 'stash', 'drop', '-q');
  const main = git(repo, 'rev-parse', 'main');
  const tip = git(repo, 'commit-tree', '-p', 'main~1', '-m', 'Sketch the hourly view', 'main^{tree}');
  await page.goto(harnessUrl({ repo }));
  await openList(page, 'Reflog');
  await page.getByRole('button', { name: 'Find lost commits…' }).click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const list = page.getByRole('listbox', { name: 'Lost commits' });

  await list.getByRole('option', { name: /Sketch the hourly view/ }).dblclick();
  await expect
    .poll(async () => (await lastDiff(page))?.title)
    .toBe(`${tip.slice(0, 8)} Sketch the hourly view`);
  await list.getByRole('option', { name: /Dashboard experiment/ }).click();
  await page.keyboard.press('Enter');
  await expect
    .poll(() => lastDiff(page))
    .toEqual({
      title: `${dropped.slice(0, 8)} Dashboard experiment`,
      base: main,
      target: dropped,
      files: ['NOTES.md', 'src/dashboard.css'],
    });
  expect(git(repo, 'stash', 'list')).toBe('');
});
