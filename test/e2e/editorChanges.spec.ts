import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import {
  copyDemo,
  fileButton,
  git,
  graphRow,
  historyEditor,
  openedDiffs,
  pauseRpc,
  planRow,
} from './support';

test.use({ reducedMotion: 'reduce' });

/** Opens the history editor from a commit of the graph to the newest one. */
async function edit(page: Page, from: string): Promise<void> {
  // The current branch shows first: the other branches move its rows a moment later.
  await expect(graphRow(page, 'Show recent searches')).toBeVisible();
  await graphRow(page, from).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await expect(planRow(page, from)).toHaveAttribute('aria-selected', 'true');
}

const changes = (page: Page) =>
  historyEditor(page).getByRole('complementary', { name: 'Changes', exact: true });
const result = (page: Page) => historyEditor(page).getByRole('complementary', { name: 'Result' });
const tab = (page: Page, name: string | RegExp) => historyEditor(page).getByRole('tab', { name });

/** The names of the files a commit changed. */
const filesOf = (repo: string, rev: string) =>
  git(repo, 'show', '--format=', '--name-only', rev)
    .split('\n')
    .map((path) => path.slice(path.lastIndexOf('/') + 1));

async function expectFiles(list: Locator, names: readonly string[]): Promise<void> {
  await expect(list.locator('button[data-main]')).toHaveCount(names.length);
  for (const name of names) await expect(fileButton(list, name).first()).toBeVisible();
}

test('the pane of the history editor opens on the changes of the selected commit and follows it', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await edit(page, 'Polish dashboard layout');
  const pane = changes(page);
  await expect(tab(page, 'Changes')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, /^Result/)).toHaveText(/4$/);
  await expect(pane.getByText('Polish dashboard layout')).toBeVisible();
  await expectFiles(pane, filesOf(repo, 'HEAD~3'));

  // The arrow keys take it along, and two selected commits show both, in the list's order.
  await page.keyboard.press('ArrowUp');
  await expect(pane.getByText('Update dependencies')).toBeVisible();
  await expect(pane.getByText('Polish dashboard layout')).toHaveCount(0);
  await expectFiles(pane, filesOf(repo, 'HEAD~2'));
  await page.keyboard.press('Shift+ArrowUp');
  await expectFiles(pane, [...filesOf(repo, 'HEAD~1'), ...filesOf(repo, 'HEAD~2')]);
  const titles = await pane.locator('header').allInnerTexts();
  expect(titles.map((title) => title.split('\n')[0])).toEqual(['Improve README', 'Update dependencies']);

  // A file opens in the diff editor, or to its first lines in place.
  await planRow(page, 'Improve README').click();
  const [name] = filesOf(repo, 'HEAD~1');
  await fileButton(pane, name!).click();
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(1);
  await pane.getByRole('button', { name: `Show changes in ${name}` }).click();
  await expect(pane.getByRole('button', { name: 'Open the diff' })).toBeVisible();
});

test('O and the first entry of the menu open what a commit changed in the diff editor', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Trigger the build again');
  await page.goto(harnessUrl({ repo }));
  await edit(page, 'Polish dashboard layout');
  const opened = async () => (await openedDiffs(page)).map((diff) => diff.title);
  const title = (rev: string) => git(repo, 'log', '-1', '--format=%H %s', rev).replace(/^(.{8})\w+/, '$1');
  await page.keyboard.press('o');
  await expect.poll(opened).toEqual([title('HEAD~4')]);

  await planRow(page, 'Update dependencies').click({ button: 'right' });
  await expect(page.getByRole('menuitem').first()).toHaveText(/^Open all changes/);
  await page.keyboard.press('Escape');
  await expect(planRow(page, 'Update dependencies')).toHaveAttribute('data-action', 'pick');
  await planRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open all changes' }).click();
  await expect.poll(opened).toContain(title('HEAD~3'));

  // A commit without changes says so, in the pane and when it is asked for.
  await planRow(page, 'Trigger the build again').click();
  await expect(changes(page).getByText('This commit changes no files.')).toBeVisible();
  await page.keyboard.press('o');
  await expect(page.getByRole('status').filter({ hasText: 'This commit changes no files' })).toBeVisible();
  expect(await openedDiffs(page)).toHaveLength(2);
});

test('walking the list with an arrow key held down reads only the commit it stops at', async ({ page }) => {
  // The graph shows every step, so that the first can be pointed at.
  await page.setViewportSize({ width: 1280, height: 1000 });
  const repo = copyDemo({ stash: true });
  for (const letter of 'ABCDEFGHIJKLMNOPQRST')
    git(repo, 'commit', '-q', '--allow-empty', '-m', `Step ${letter}`);
  const read: string[] = [];
  page.on('websocket', (socket) =>
    socket.on('framesent', ({ payload }) => {
      const message = JSON.parse(String(payload)) as { method?: string; params?: { sha: string } };
      if (message.method === 'commit.details') read.push(message.params!.sha);
    }),
  );
  await page.goto(harnessUrl({ repo }));
  await edit(page, 'Step A');
  await expect(changes(page).getByText('This commit changes no files.')).toBeVisible();
  read.length = 0;
  // All of them before anything else runs, as fast as a key can repeat.
  await historyEditor(page)
    .getByRole('listbox')
    .evaluate((list) => {
      const { KeyboardEvent } = globalThis as unknown as {
        KeyboardEvent: new (type: string, init: object) => unknown;
      };
      for (let n = 0; n < 18; n++)
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
  await expect(planRow(page, 'Step S')).toHaveAttribute('aria-selected', 'true');
  await expect(changes(page).getByText('Step S')).toBeVisible();
  await expect(changes(page).getByText('This commit changes no files.')).toBeVisible();
  expect([...new Set(read)]).toEqual([git(repo, 'rev-parse', 'HEAD~1')]);
});

test('files that come late never replace those of the commit selected since', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const late = await pauseRpc(page, 'commit.details', 1, git(repo, 'rev-parse', 'HEAD~2'));
  await page.goto(harnessUrl({ repo }));
  await edit(page, 'Polish dashboard layout');
  const pane = changes(page);
  await page.keyboard.press('ArrowUp');
  // Its title is there at once, and nothing of the last commit under it.
  await expect(pane.getByText('Update dependencies')).toBeVisible();
  await expect(pane.locator('button[data-main]')).toHaveCount(0);
  await late(async () => {
    await page.keyboard.press('ArrowUp');
    await expectFiles(pane, filesOf(repo, 'HEAD~1'));
  });
  await expect(pane.getByText('Improve README')).toBeVisible();
  await expectFiles(pane, filesOf(repo, 'HEAD~1'));
});

test('the result comes while a message is written and goes after, but not under the pointer', async ({
  page,
}) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await edit(page, 'Polish dashboard layout');
  const message = historyEditor(page).getByRole('textbox', { name: 'Commit message' });
  await planRow(page, 'Update dependencies').click();
  await page.keyboard.press('r');
  await expect(message).toBeFocused();
  await expect(tab(page, /^Result/)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(tab(page, 'Changes')).toHaveAttribute('aria-selected', 'true');

  // Done is pressed in the pane: it stays as it is until the pointer is elsewhere.
  await page.keyboard.press('Enter');
  await message.fill('Update every dependency');
  await historyEditor(page).getByRole('button', { name: 'Done' }).click();
  await expect(message).toBeHidden();
  await expect(tab(page, /^Result/)).toHaveAttribute('aria-selected', 'true');
  await expect(result(page).getByText('Update every dependency')).toBeVisible();
  await planRow(page, 'Update every dependency').hover();
  await expect(tab(page, 'Changes')).toHaveAttribute('aria-selected', 'true');
  // The commit goes by its new message there too.
  await expect(changes(page).getByText('Update every dependency')).toBeVisible();

  // Another tab picked while writing closes the message, as it was typed.
  await page.keyboard.press('Enter');
  await message.fill('Update them all');
  await tab(page, 'Changes').click();
  await expect(message).toBeHidden();
  await expect(changes(page).getByText('Update them all')).toBeVisible();
});

test('the tab picked in the history editor stays picked, and is there the next time', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await edit(page, 'Polish dashboard layout');
  await tab(page, 'Git commands').click();
  await planRow(page, 'Improve README').click();
  await page.keyboard.press('r');
  await expect(tab(page, /^Result/)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(tab(page, 'Git commands')).toHaveAttribute('aria-selected', 'true');
  await tab(page, /^Result/).click();
  await page.keyboard.press('Escape');
  await expect(historyEditor(page)).toBeHidden();
  await edit(page, 'Update dependencies');
  await expect(tab(page, /^Result/)).toHaveAttribute('aria-selected', 'true');
});

test('the changes say what becomes of a commit that is dropped, folded in or split', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await edit(page, 'Polish dashboard layout');
  const pane = changes(page);
  await planRow(page, 'Improve README').click();
  await page.keyboard.press('d');
  await expect(pane.getByText('Dropped: the result goes without these changes.')).toBeVisible();
  await planRow(page, 'Update dependencies').click();
  await page.keyboard.press('f');
  await expect(pane.getByText('These changes go into “Polish dashboard layout”.')).toBeVisible();
  await planRow(page, 'Polish dashboard layout').click();
  await expect(pane.getByText('Only its own changes: 1 more commit goes into it.')).toBeVisible();
  await planRow(page, 'Add dark mode toggle').click();
  await page.keyboard.press('i');
  await expect(pane.getByText('Git stops here with these changes uncommitted')).toBeVisible();
});

test('a short editor keeps its notes in one line, with what blocks it and its way out', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 400 });
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await edit(page, 'Polish dashboard layout');
  const editor = historyEditor(page);
  // Nothing to say, nothing there.
  await expect(editor.locator('footer')).toHaveCount(0);
  await planRow(page, 'Update dependencies').click();
  await page.keyboard.press('d');
  await expect(editor.getByText('2 pushed commits. Publishing needs a force push.')).toBeVisible();
  expect((await editor.locator('footer').boundingBox())!.height).toBeLessThan(40);
  for (const row of await editor.getByRole('option').all()) await expect(row).toBeInViewport({ ratio: 1 });

  await editor.getByRole('button', { name: 'Details' }).press('Enter');
  await expect(editor.getByText(/Publishing the result needs a force push/)).toBeVisible();
  await expect(editor.getByRole('checkbox', { name: 'Run a command after each commit' })).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Fewer details' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editor.getByRole('button', { name: 'Details', exact: true })).toBeFocused();
  await expect(editor.getByText(/Publishing the result needs a force push/)).toHaveCount(0);

  await planRow(page, 'Polish dashboard layout').click();
  await page.keyboard.press('s');
  await expect(editor.locator('footer')).toContainText('The oldest remaining commit cannot be squashed');
  await editor.getByRole('button', { name: 'Pick it instead' }).click();
  await expect(planRow(page, 'Polish dashboard layout')).toHaveAttribute('data-action', 'pick');
});

test('the lane of the history editor ends in the dot of the commit it starts after', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await edit(page, 'Polish dashboard layout');
  const middle = async (circle: Locator) => {
    const box = (await circle.boundingBox())!;
    return box.x + box.width / 2;
  };
  const last = historyEditor(page).getByText('Starts after').locator('xpath=..').locator('circle');
  const above = planRow(page, 'Polish dashboard layout').locator('circle').first();
  expect(await middle(last)).toBeCloseTo(await middle(above), 0);
});
