import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { fixtureDir, harnessUrl } from './paths';
import { conflictList, conflictRow, git, graphRow, openedDiffs, resolveFile } from './support';

const SIDE = 'docs/onboarding';
const [INDEX, TYPES, SPACED] = ['src/api/index.ts', 'src/api/types.ts', 'src/ünï code/my store.ts'];
const FILES = [INDEX, TYPES, SPACED];

function write(repo: string, file: string, text: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
}

/** Two branches that change the same files; `gone.md` is deleted on the side, `both.md` new on both. */
function twoSides(files: readonly string[] = FILES, more = false): string {
  const repo = join(fixtureDir('conflicts'), 'fabric');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (who: string) => {
    for (const file of files) write(repo, file, `${who}\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', `Write as ${who}`);
  };
  if (more) {
    write(repo, 'gone.md', 'base\n');
    write(repo, 'logo.png', 'a\0base');
  }
  commit('base');
  git(repo, 'checkout', '-q', '-b', SIDE);
  if (more) {
    git(repo, 'rm', '-q', 'gone.md');
    write(repo, 'logo.png', 'a\0side');
    write(repo, 'both.md', 'side\n');
  }
  commit('side');
  git(repo, 'checkout', '-q', 'main');
  if (more) {
    write(repo, 'gone.md', 'main\n');
    write(repo, 'logo.png', 'a\0main');
    write(repo, 'both.md', 'main\n');
  }
  commit('main');
  return repo;
}

function stoppedMerge(files?: readonly string[], more?: boolean): string {
  const repo = twoSides(files, more);
  expect(() => git(repo, 'merge', SIDE)).toThrow();
  return repo;
}

const unmerged = (repo: string) =>
  git(repo, '-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=U')
    .split('\n')
    .filter(Boolean);
const read = (repo: string, file: string) => readFileSync(join(repo, file), 'utf8');

async function open(page: Page, repo: string, theme?: string) {
  await page.goto(harnessUrl({ repo, theme }));
  const banner = page.getByRole('region', { name: 'Operation in progress' });
  // The files come into view without a click, with the focus on the first one to settle.
  await expect(conflictList(page).getByRole('listitem').first()).toBeVisible();
  const row = (file: string) => conflictRow(page, file);
  const button = (file: string, name: 'Resolve' | 'Reopen' = 'Resolve') =>
    row(file).getByRole('button', { name, exact: true });
  const settle = (file: string, how: string | RegExp) => resolveFile(page, file, how);
  const conclude = page.getByRole('form').getByRole('button', { name: /^(Conclude|Continue)/ });
  return { banner, row, button, settle, conclude };
}

test('each file has one button, whose menu settles it, and its row says how until the merge is over', async ({
  page,
}) => {
  const repo = stoppedMerge();
  const { banner, row, button, settle } = await open(page, repo);
  await expect(banner).toContainText('3 files to resolve');
  await expect(row(INDEX)).toContainText('1 conflict');
  await expect(button(INDEX)).toBeFocused();
  await expect(conflictList(page).getByRole('button')).toHaveCount(6);
  const marked = read(repo, SPACED);

  await button(INDEX).click();
  await expect(page.getByRole('menu')).toContainText(INDEX);
  await expect(page.getByRole('menuitem')).toHaveText([
    'Open the merge editor',
    'Open the file',
    'Keep main',
    `Use ${SIDE}`,
    'Mark resolved as it is now',
  ]);
  // What a side leaves out is said before it is taken.
  await page.getByRole('menuitem', { name: `Use ${SIDE}` }).hover();
  await expect(page.locator('[data-lf-menu]')).toContainText('Leaves out all that main changed in it');
  await page.getByRole('menuitem', { name: `Use ${SIDE}` }).click();
  await expect(row(INDEX)).toContainText(`${SIDE}’s version`);
  await settle(SPACED, 'Keep main');
  await expect(row(SPACED)).toContainText('main’s version');
  await expect(banner).toContainText('2 of 3 resolved');
  expect(unmerged(repo)).toEqual([TYPES]);
  expect([read(repo, INDEX), read(repo, SPACED)]).toEqual(['side\n', 'main\n']);

  // Git's index is what is shown: the rows are there again after a reload.
  await page.reload();
  await expect(row(INDEX)).toContainText(`${SIDE}’s version`);
  await button(SPACED, 'Reopen').click();
  await expect(row(SPACED)).toContainText('1 conflict');
  expect(unmerged(repo)).toEqual([TYPES, SPACED]);
  expect(read(repo, SPACED)).toBe(marked);

  // Staged elsewhere, as `Complete Merge` in the merge editor does.
  await row(TYPES).getByRole('button', { name: TYPES, exact: true }).click();
  await expect.poll(async () => JSON.stringify(await openedDiffs(page))).toContain(`merge ${TYPES}`);
  write(repo, TYPES, 'both\n');
  git(repo, 'add', TYPES);
  await expect(row(TYPES)).toContainText('merged by hand');
  // Changed again, what is staged lacks it: the row says so, and stages it.
  write(repo, TYPES, 'both, better\n');
  await expect(row(TYPES)).toContainText('merged by hand, changed since');
  await button(TYPES).press('Enter');
  await page.getByRole('menuitem', { name: 'Stage it as it is now' }).press('Enter');
  await expect(row(TYPES)).not.toContainText('changed since');
  await expect(button(TYPES, 'Reopen')).toBeFocused();

  await banner.getByRole('button', { name: 'Abort' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Abort', exact: true }).click();
  await expect(banner).toBeHidden();
  await expect(conflictList(page)).toHaveCount(0);
});

test('Enter goes on from file to file, then to the merge itself, and once for each press', async ({
  page,
}) => {
  const repo = stoppedMerge();
  const { row, button, conclude } = await open(page, repo);
  const menu = page.getByRole('menu');
  await button(TYPES).focus();
  await page.keyboard.down('Enter');
  await expect(menu).toBeVisible();
  // The key is held down still: the menu it opened does not choose as well.
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(menu).toBeVisible();
  const keepMain = async () => {
    await page.getByRole('menuitem', { name: 'Keep main' }).focus();
    await page.keyboard.down('Enter');
  };
  await keepMain();
  await expect(row(TYPES)).toContainText('main’s version');
  // Past the last file it starts from the top.
  await expect(button(SPACED)).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(menu).toBeHidden();
  expect(unmerged(repo)).toEqual([INDEX, SPACED]);

  await page.keyboard.press('Enter');
  await keepMain();
  await page.keyboard.up('Enter');
  await expect(button(INDEX)).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Mark resolved as it is now' }).press('Enter');
  await row(INDEX).getByRole('button', { name: 'Mark as resolved' }).press('Enter');
  await expect(row(INDEX)).toContainText('resolved with 1 conflict marked');
  await expect(conclude).toBeFocused();
  // A file opened again keeps the focus.
  await button(TYPES, 'Reopen').press('Enter');
  await expect(button(TYPES)).toBeFocused();
});

test('a double click on Reopen opens a file again once, and settles nothing', async ({ page }) => {
  const repo = stoppedMerge();
  const { row, button, settle } = await open(page, repo);
  await settle(INDEX, 'Keep main');
  await expect(row(INDEX)).toContainText('main’s version');
  await button(INDEX, 'Reopen').dblclick({ delay: 60 });
  await expect(row(INDEX)).toContainText('1 conflict');
  await expect(page.getByRole('menu')).toBeHidden();
  expect(unmerged(repo)).toEqual(FILES);
});

test('files without conflicts left only wait for a yes, one for all of them', async ({ page }) => {
  const repo = stoppedMerge();
  for (const file of [INDEX, TYPES]) write(repo, file, 'by hand\n');
  const { banner, row, button } = await open(page, repo);
  await expect(row(TYPES)).toContainText('no conflicts left');
  await expect(banner).toContainText('3 files to resolve');
  // With one still to resolve, the others are the first choice of the button for all.
  await banner.getByRole('button', { name: 'Resolve all' }).click();
  await expect(page.getByRole('menuitem').first()).toHaveText('Mark the 2 without conflicts resolved');
  await page.keyboard.press('Escape');

  write(repo, SPACED, 'by hand\n');
  await expect(banner).toContainText('3 to confirm');
  await button(INDEX).click();
  await expect(page.getByRole('menuitem').first()).toHaveText('Mark resolved as it is now');
  await page.keyboard.press('Escape');
  await banner.getByRole('button', { name: 'Mark all 3 resolved' }).click();
  await expect(banner).toContainText('all resolved');
  for (const file of FILES) await expect(row(file)).toContainText('merged by hand');
  expect(unmerged(repo)).toEqual([]);
});

test('one side for all settles the open files only, and can be taken back', async ({ page }) => {
  const repo = stoppedMerge(FILES, true);
  const { banner, row, button, settle } = await open(page, repo);
  await expect(row('gone.md')).toContainText(`removed in ${SIDE}`);
  await expect(row('logo.png')).toContainText('binary file');
  // A side without the file says what taking it does; there is nothing to merge line by line.
  await button('gone.md').click();
  await expect(page.getByRole('menuitem')).toHaveText([
    'Open the file',
    'Keep main',
    `Use ${SIDE}: delete the file`,
    'Mark resolved as it is now',
  ]);
  await page.keyboard.press('Escape');
  await expect(button('gone.md')).toBeFocused();

  await settle(INDEX, 'Keep main');
  await expect(row(INDEX)).toContainText('main’s version');
  await banner.getByRole('button', { name: 'Resolve all' }).click();
  const item = page.getByRole('menuitem', { name: `Use ${SIDE} in the 5 files left` });
  await item.hover();
  await expect(page.locator('[data-lf-menu]')).toContainText('The resolved one stays as it is.');
  await item.click();
  await expect(page.getByRole('status')).toContainText(`5 files resolved with ${SIDE}’s version`);
  await expect(row('gone.md')).toContainText(`removed, as in ${SIDE}`);
  await expect(row('both.md')).toContainText(`${SIDE}’s version`);
  await expect(row(INDEX)).toContainText('main’s version');
  await expect(banner).toContainText('all resolved');
  expect(git(repo, 'status', '--porcelain', '--', 'gone.md')).toBe('D  gone.md');

  await page.getByRole('status').getByRole('button', { name: 'Reopen them' }).click();
  await expect(banner).toContainText('1 of 6 resolved');
  await expect(row(INDEX)).toContainText('main’s version');
  expect(read(repo, 'gone.md')).toBe('main\n');
});

test('it asks before one side for all replaces what was edited by hand', async ({ page }) => {
  const repo = stoppedMerge();
  write(repo, TYPES, 'my careful work\n');
  const { banner, row, settle } = await open(page, repo);
  const all = async () => {
    await banner.getByRole('button', { name: 'Resolve all' }).click();
    await page.getByRole('menuitem', { name: 'Keep main in all 3 files' }).click();
  };
  const question = banner.getByRole('group', { name: '1 of the 3 files was edited since git stopped' });
  await all();
  await expect(question).toContainText(`${TYPES} was edited since git stopped.`);
  await expect(question.getByRole('button', { name: 'Only the other 2 files' })).toBeFocused();
  expect(unmerged(repo)).toEqual(FILES);
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  expect(unmerged(repo)).toEqual(FILES);

  await all();
  await question.getByRole('button', { name: 'Only the other 2 files' }).press('Enter');
  await expect(row(INDEX)).toContainText('main’s version');
  await expect(question).toBeHidden();
  expect(unmerged(repo)).toEqual([TYPES]);
  expect(read(repo, TYPES)).toBe('my careful work\n');

  // Chosen for the file itself, the copy is what is left of it.
  await settle(TYPES, 'Keep main');
  await expect(page.getByRole('status').first()).toContainText(`kept as ${TYPES}.orig`);
  expect(read(repo, `${TYPES}.orig`)).toBe('my careful work\n');
});

test('the files stay in reach when every one keeps what the branch had', async ({ page }) => {
  const repo = stoppedMerge();
  const { banner, row, button, conclude } = await open(page, repo);
  await banner.getByRole('button', { name: 'Resolve all' }).click();
  await page.getByRole('menuitem', { name: 'Keep main in all 3 files' }).click();
  await expect(banner).toContainText('all resolved');
  // Nothing differs from main any more, but the merge is not over.
  expect(git(repo, 'status', '--porcelain')).toBe('');
  await expect(graphRow(page, 'Uncommitted changes')).toContainText('3 resolved');
  await expect(row(INDEX)).toContainText('main’s version');
  await page.reload();
  await expect(row(INDEX)).toContainText('main’s version');
  await button(INDEX, 'Reopen').click();
  await expect(row(INDEX)).toContainText('1 conflict');
  await expect(graphRow(page, 'Uncommitted changes')).toContainText('1 conflicted');
  await resolveFile(page, INDEX, 'Keep main');
  await conclude.click();
  await expect(banner).toBeHidden();
  await expect(graphRow(page, 'Uncommitted changes')).toHaveCount(0);
  expect(git(repo, 'log', '-1', '--format=%s %p').split(' ')).toHaveLength(5);
});

test('the banner leads back to the files, and concludes the merge with the message written there', async ({
  page,
}) => {
  const repo = stoppedMerge([INDEX, TYPES]);
  const { banner, row, button, settle } = await open(page, repo);
  const show = banner.getByRole('button', { name: 'Show conflicts' });
  await expect(show).toBeHidden();
  await graphRow(page, 'Write as base').click();
  await expect(conflictList(page)).toHaveCount(0);
  await show.click();
  await expect(button(INDEX)).toBeFocused();
  await expect(show).toBeHidden();

  // From another tab as well. It is not left when git stops, only when asked.
  await page.getByRole('tab', { name: /Console/ }).click();
  await show.press('Enter');
  await expect(button(INDEX)).toBeFocused();
  await page.getByRole('textbox', { name: 'Merge commit message' }).fill('Bring the guide in\n\nBoth sides.');
  await settle(INDEX, 'Keep main');
  await settle(TYPES, `Use ${SIDE}`);
  await expect(row(TYPES)).toContainText(`${SIDE}’s version`);
  // One button concludes it, not two: beside the message while that is in view.
  await expect(page.getByRole('button', { name: 'Conclude merge' })).toHaveCount(1);
  await expect(banner.getByRole('button', { name: 'Conclude merge' })).toBeHidden();
  await graphRow(page, 'Write as base').click();
  const conclude = banner.getByRole('button', { name: 'Conclude merge' });
  await expect(conclude).toHaveAttribute('title', 'Commit the merge: “Bring the guide in”');
  await conclude.click();
  await expect(banner).toBeHidden();
  expect(git(repo, 'log', '-1', '--format=%B').trim()).toBe('Bring the guide in\n\nBoth sides.');
});

test('a right click has the same choices, and what else there is for a file', async ({ page }) => {
  const repo = stoppedMerge();
  const { row, button } = await open(page, repo);
  await row(INDEX).click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText([
    'Open the merge editor',
    'Open the file',
    'Keep main',
    `Use ${SIDE}`,
    'Mark resolved as it is now',
    'Open changes',
    'History of this file',
    'Copy path',
  ]);
  await page.getByRole('menuitem', { name: 'Keep main' }).click();
  await expect(button(INDEX, 'Reopen')).toBeVisible();
  await row(INDEX).click({ button: 'right' });
  await expect(page.getByRole('menuitem').first()).toHaveText('Bring back the conflicts');
});

test('in a rebase the names go with the contents, step by step', async ({ page }) => {
  const repo = twoSides();
  git(repo, 'checkout', '-q', SIDE);
  write(repo, INDEX, 'side again\n');
  git(repo, 'commit', '-q', '-am', 'Write once more');
  expect(() => git(repo, 'rebase', 'main')).toThrow();
  const { banner, row, button, settle, conclude } = await open(page, repo);
  await settle(INDEX, 'Keep main');
  await expect(row(INDEX)).toContainText('main’s version');
  await settle(TYPES, 'Use “Write as side”');
  await expect(row(TYPES)).toContainText('the version of “Write as side”');
  await settle(SPACED, 'Keep main');
  await expect(row(SPACED)).toContainText('main’s version');
  expect([read(repo, INDEX), read(repo, TYPES)]).toEqual(['main\n', 'side\n']);
  await conclude.click();
  // The next step has its own file, and nothing of the step before.
  await expect(banner).toContainText('step 2 of 2');
  await expect(conflictList(page).getByRole('listitem')).toHaveCount(1);
  await expect(row(INDEX)).toContainText('1 conflict');
  await button(INDEX).click();
  await expect(page.getByRole('menuitem', { name: 'Use “Write once more”' })).toBeVisible();
});

test('a stash applied with conflicts has its list too, until it is done with', async ({ page }) => {
  const repo = twoSides([INDEX, TYPES]);
  for (const file of [INDEX, TYPES]) write(repo, file, 'stashed\n');
  git(repo, 'stash', '-q');
  for (const file of [INDEX, TYPES]) write(repo, file, 'newer\n');
  git(repo, 'commit', '-q', '-am', 'Newer');
  expect(() => git(repo, 'stash', 'apply')).toThrow();
  const { banner, row, settle } = await open(page, repo);
  await expect(banner).toContainText('2 files to resolve');
  await expect(banner.getByRole('button', { name: 'Done' })).toBeDisabled();
  await expect(banner.getByRole('button', { name: 'Abort' })).toHaveCount(0);
  await settle(INDEX, 'Use incoming');
  await expect(row(INDEX)).toContainText('the incoming version');
  await settle(TYPES, 'Keep main');
  await expect(banner).toContainText('all resolved');
  await expect(banner.getByRole('button', { name: 'Done' })).toBeFocused();
  expect([read(repo, INDEX), read(repo, TYPES)]).toEqual(['stashed\n', 'newer\n']);
  await banner.getByRole('button', { name: 'Done' }).click();
  await expect(banner).toBeHidden();
  expect(git(repo, 'status', '--porcelain')).toBe(`M  ${INDEX}`);
});

test('hundreds of conflicts stay quick, and take nothing from the history', async ({ page }) => {
  const names = Array.from(
    { length: 300 },
    (_, i) => `src/part ${i % 12}/file-${String(i).padStart(3, '0')}.ts`,
  );
  const repo = stoppedMerge(names);
  await page.setViewportSize({ width: 1280, height: 360 });
  const { banner, row, settle } = await open(page, repo);
  await expect(banner).toContainText('300 files to resolve');
  expect((await banner.boundingBox())!.height).toBeLessThan(48);
  // (As text: the entry type is the browser's, which the tests' types do not know.)
  await page.evaluate(`
    globalThis.longest = 0;
    new PerformanceObserver((list) => {
      for (const { duration } of list.getEntries()) longest = Math.max(longest, duration);
    }).observe({ type: 'longtask' });
  `);
  for (const at of [0, 150]) {
    await settle(names[at]!, 'Keep main');
    await expect(row(names[at]!)).toContainText('main’s version');
  }
  await banner.getByRole('button', { name: 'Resolve all' }).click();
  await page.getByRole('menuitem', { name: `Use ${SIDE} in the 298 files left` }).click();
  await expect(banner).toContainText('all resolved');
  const longest = await page.evaluate<number>('longest');
  test.info().annotations.push({ type: 'longest task', description: `${longest} ms` });
  expect(longest).toBeLessThan(600);
  expect(git(repo, 'diff', '--cached', '--name-only').split('\n')).toHaveLength(298);
});

/** What sticks out of the list at its sides, lies on something else in its row, or has no room. */
const misplaced = (list: Locator) =>
  list.evaluate((root) => {
    const edge = root.getBoundingClientRect();
    const wrong: string[] = [];
    for (const row of root.querySelectorAll('li')) {
      row.scrollIntoView({ block: 'center' });
      const boxes = [...row.querySelectorAll('button, [class*="state"], [class*="attention"]')].map(
        (element) => ({
          name: element.textContent || element.getAttribute('aria-label'),
          box: element.getBoundingClientRect(),
        }),
      );
      if (row.getBoundingClientRect().height > 28) wrong.push(`${row.dataset.path} takes two lines`);
      const cut = (part: string) => {
        const element = row.querySelector(`[class*="${part}"]`);
        return !!element && element.scrollWidth > element.clientWidth + 1;
      };
      // The folder gives way before what is said of the file, and that before its name.
      const folder = row.querySelector('[class*="dir"]')?.getBoundingClientRect().width ?? 0;
      if (cut('state') && folder > 1) wrong.push(`${row.dataset.path}: its folder takes room from its state`);
      if (cut('file')) wrong.push(`${row.dataset.path} is cut short`);
      for (const [index, { name, box }] of boxes.entries()) {
        if (box.left < edge.left || box.right > edge.right + 0.5) wrong.push(`${name} sticks out`);
        for (const other of boxes.slice(index + 1))
          if (box.left < other.box.right - 0.5 && other.box.left < box.right - 0.5)
            wrong.push(`${name} lies on ${other.name}`);
      }
    }
    return wrong;
  });

for (const theme of ['dark-2026', 'dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the rows fit from 320 to 1900 px, and read well in ${theme}`, async ({ page }) => {
    const repo = stoppedMerge(FILES, true);
    write(repo, INDEX, 'edited\n');
    await page.setViewportSize({ width: 1600, height: 700 });
    const { banner, row, settle } = await open(page, repo, theme);
    await settle('gone.md', `Use ${SIDE}: delete the file`);
    await expect(row('gone.md')).toContainText(`removed, as in ${SIDE}`);
    await settle(TYPES, 'Mark resolved as it is now');
    await row(TYPES).getByRole('button', { name: 'Mark as resolved' }).click();
    await expect(row(TYPES)).toContainText('resolved with 1 conflict marked');
    await banner.getByRole('button', { name: 'Resolve all' }).click();
    await page.getByRole('menuitem', { name: `Use ${SIDE} in the 4 files left` }).click();
    const question = banner.getByRole('group', { name: /edited since git stopped/ });
    await expect(question).toBeVisible();
    for (const width of [1900, 1240, 1000, 760, 560, 420, 320]) {
      await page.setViewportSize({ width, height: 700 });
      await expect(conflictList(page)).toBeVisible();
      expect({ width, wrong: await misplaced(conflictList(page)) }).toEqual({ width, wrong: [] });
      for (const name of ['Only the other 3 files', 'All 4 files', 'Cancel'])
        await expect(question.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize({ width: 1240, height: 700 });
    expect(await lowContrast(banner)).toEqual([]);
    expect(await lowContrast(conflictList(page))).toEqual([]);
  });
