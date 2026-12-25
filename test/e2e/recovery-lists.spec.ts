import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, fileButton, git, gitRaw, openedDiffs } from './support';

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

/** Where the parts of the view in front are (px from the top), and how its rows look. */
async function layoutOf(page: Page) {
  return page.getByRole('tabpanel').evaluate((view) => {
    const top = (selector: string) => {
      const element = view.querySelector(selector);
      return element ? Math.round(element.getBoundingClientRect().top) : undefined;
    };
    const row = view.querySelector('[role="option"]')!.getBoundingClientRect();
    const time = view.querySelector('[role="option"] > span:last-child')!.getBoundingClientRect();
    return {
      row: { top: row.top, height: row.height, afterTime: row.right - time.right },
      order: {
        title: top('aside h2'),
        facts: top('aside h2 + div'),
        warning: top('aside [role="note"]'),
        buttons: top('aside header button[aria-label^="New branch"]'),
        heading: top('aside section'),
        files: top('aside [role="listitem"]'),
      },
    };
  });
}

test('the three lists look alike, and the files of an entry are in sight in a low panel', async ({
  page,
}) => {
  const repo = copyDemo();
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  git(repo, 'stash', 'drop', '-q');
  writeFileSync(join(repo, 'README.md'), 'Second thoughts\n');
  git(repo, 'stash', 'push', '-q', '-m', 'Second thoughts');
  writeFileSync(join(repo, 'sketch.txt'), 'Only here\n');
  git(repo, 'add', 'sketch.txt');
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Sketch the hourly view');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  await page.setViewportSize({ width: 1000, height: 360 });
  await page.goto(harnessUrl({ repo }));

  await openList(page, 'Stashes');
  const file = page.getByRole('tabpanel').getByRole('complementary').getByRole('listitem').first();
  await expect(file).toBeInViewport({ ratio: 1 });
  const stash = await layoutOf(page);

  const reflog = await openList(page, 'Reflog');
  await reflog.getByRole('option', { name: /^Committed “Sketch the hourly view”/ }).click();
  await expect(page.getByRole('note')).toBeVisible();
  await expect(file).toBeInViewport({ ratio: 1 });
  const lostEntry = await layoutOf(page);

  await page.getByRole('button', { name: 'Find lost commits…' }).click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Lost commits' })).toBeFocused();
  await expect(file).toBeInViewport({ ratio: 1 });
  const lost = await layoutOf(page);

  expect(lostEntry.row).toEqual(stash.row);
  expect(lost.row).toEqual(stash.row);
  for (const { order } of [stash, lostEntry, lost]) {
    const tops = Object.values(order).filter((top) => top !== undefined);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  }
  // With a warning the same everywhere, and none for what is safe.
  expect(lost.order).toEqual(lostEntry.order);
  expect(stash.order.warning).toBeUndefined();
  expect(stash.order.title).toBe(lost.order.title);
});

test('a stash in a small panel is a line under the list, which opens to its files', async ({ page }) => {
  const repo = copyDemo();
  writeFileSync(join(repo, 'sketch.txt'), 'Only here\n');
  git(repo, 'stash', 'push', '-q', '--include-untracked', '-m', 'Dashboard experiment');
  await page.setViewportSize({ width: 480, height: 360 });
  await page.goto(harnessUrl({ repo }));
  await openList(page, 'Stashes');
  const pane = page.getByRole('complementary', { name: 'Stash details' });
  await expect(pane).toContainText('stash@{0}');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(pane.getByRole('button', { name: 'Back to list' })).toBeFocused();

  // What was staged, and what was never tracked, open to the same short preview.
  await pane.getByRole('button', { name: 'Show changes in sketch.txt' }).click();
  await expect(pane.getByRole('group', { name: 'Preview of the changes in sketch.txt' })).toContainText(
    'Only here',
  );
  await fileButton(pane, 'NOTES.md').click();
  await expect.poll(async () => (await lastDiff(page))?.title).toBe('NOTES.md (stash@{0})');

  // The bar has the buttons; the choice for what Apply does stays with it.
  const restore = pane.getByRole('checkbox', { name: 'Restore staged state' });
  await expect(restore).toBeChecked();
  await restore.uncheck();
  await pane.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: /^Pop/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Apply/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await pane.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect
    .poll(() => gitRaw(repo, 'status', '--porcelain'))
    .toBe('A  NOTES.md\n M src/dashboard.css\n?? sketch.txt\n');
});

test('a reflog of thousands of entries draws those in sight, and keys reach all of them', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const [head, parent] = ['HEAD', 'HEAD~1'].map((rev) => git(repo, 'rev-parse', rev));
  const line = (from: string, to: string, index: number) =>
    `${from} ${to} Test <test@example.com> ${1_700_000_000 + index} +0000\tcheckout: moving ${index}\n`;
  let log = '';
  for (let index = 0; index < 2000; index++)
    log += index % 2 ? line(parent!, head!, index) : line(head!, parent!, index);
  appendFileSync(join(repo, '.git/logs/HEAD'), log);
  await page.goto(harnessUrl({ repo }));
  const list = await openList(page, 'Reflog');
  const selected = list.getByRole('option', { selected: true });
  await page.getByRole('button', { name: 'Show older entries' }).click();
  await expect(selected).toHaveAttribute('aria-setsize', '700');

  await list.focus();
  await page.keyboard.press('End');
  await expect(selected).toContainText('HEAD@{699}');
  await expect(selected).toBeInViewport({ ratio: 1 });
  await expect(selected).toHaveAttribute('aria-posinset', '700');
  await expect(list).toHaveAttribute('aria-activedescendant', 'reflog-699');
  expect(await list.getByRole('option').count()).toBeLessThan(60);
  await page.keyboard.press('PageUp');
  await page.keyboard.press('ArrowUp');
  await expect(selected).not.toContainText('HEAD@{699}');
  await expect(selected).toBeInViewport({ ratio: 1 });

  // Scrolled away from, it stays selected, and the next key goes on from it.
  const at = Number(await selected.getAttribute('aria-posinset'));
  await list.evaluate((element) => (element.parentElement!.scrollTop = 0));
  await expect(list.getByRole('option').first()).toBeInViewport({ ratio: 1 });
  await expect(selected).toHaveAttribute('aria-posinset', String(at));
  await page.keyboard.press('ArrowUp');
  await expect(selected).toHaveAttribute('aria-posinset', String(at - 1));
  await expect(selected).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Home');
  await expect(list.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await expect(selected).toBeInViewport({ ratio: 1 });
});
