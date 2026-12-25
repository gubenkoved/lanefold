import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { fixtureDir, harnessUrl } from './paths';
import { git, openedDiffs } from './support';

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
  await expect(banner.getByRole('listitem').first()).toBeVisible();
  const row = (file: string) => banner.getByRole('listitem').filter({ hasText: file });
  const button = (file: string, name: string) => row(file).getByRole('button', { name });
  return { banner, row, button };
}

test('one click settles a file, and its row says how until the merge is over', async ({ page }) => {
  const repo = stoppedMerge();
  const { banner, row, button } = await open(page, repo);
  await expect(banner).toContainText('3 conflicts');
  await expect(row(INDEX)).toContainText('1 place left');
  const marked = read(repo, SPACED);

  await button(INDEX, `Use ${SIDE}`).click();
  await expect(row(INDEX)).toContainText(`${SIDE}’s version`);
  await button(SPACED, 'Keep main').click();
  await expect(row(SPACED)).toContainText('main’s version');
  await expect(banner).toContainText('1 of 3 conflicts left');
  expect(unmerged(repo)).toEqual([TYPES]);
  expect([read(repo, INDEX), read(repo, SPACED)]).toEqual(['side\n', 'main\n']);

  // Git's index is what is shown: the rows are there again after a reload.
  await page.reload();
  await expect(row(INDEX)).toContainText(`${SIDE}’s version`);
  await button(SPACED, 'Reopen').click();
  await expect(row(SPACED)).toContainText('1 place left');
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
  await button(TYPES, 'Stage it again').press('Enter');
  await expect(row(TYPES)).not.toContainText('changed since');
  await expect(button(TYPES, 'Reopen')).toBeFocused();

  await banner.getByRole('button', { name: 'Abort' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Abort', exact: true }).click();
  await expect(banner).toBeHidden();
});

test('Enter goes on from file to file, then to Continue, and once for each press', async ({ page }) => {
  const repo = stoppedMerge();
  const { banner, row, button } = await open(page, repo);
  await button(TYPES, 'Keep main').focus();
  await page.keyboard.down('Enter');
  await expect(row(TYPES)).toContainText('main’s version');
  // Past the last file it starts from the top.
  await expect(button(SPACED, 'Keep main')).toBeFocused();
  // The key is held down still: nothing more happens.
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(unmerged(repo)).toEqual([INDEX, SPACED]);
  await page.keyboard.press('Enter');
  await expect(button(INDEX, 'Keep main')).toBeFocused();
  await button(INDEX, 'Mark resolved').press('Enter');
  await row(INDEX).getByRole('button', { name: 'Mark as resolved' }).press('Enter');
  await expect(row(INDEX)).toContainText('resolved with 1 conflict marked');
  await expect(banner.getByRole('button', { name: 'Continue' })).toBeFocused();
  // A file opened again has the focus on its first side.
  await button(TYPES, 'Reopen').press('Enter');
  await expect(button(TYPES, 'Keep main')).toBeFocused();
});

test('a double click settles one file, and does not open it again', async ({ page }) => {
  const repo = stoppedMerge();
  write(repo, TYPES, 'by hand\n');
  const { row, button } = await open(page, repo);
  await expect(row(TYPES)).toContainText('no places left');
  await button(TYPES, 'Mark resolved').dblclick({ delay: 60 });
  await expect(row(TYPES)).toContainText('merged by hand');
  await button(INDEX, 'Keep main').dblclick();
  await expect(row(INDEX)).toContainText('main’s version');
  expect(unmerged(repo)).toEqual([SPACED]);
});

test('one side for all settles the open files only, and can be taken back', async ({ page }) => {
  const repo = stoppedMerge(FILES, true);
  const { banner, row, button } = await open(page, repo);
  await expect(row('gone.md')).toContainText(`removed in ${SIDE}`);
  await expect(row('logo.png')).toContainText('binary file');
  await button(INDEX, 'Keep main').click();
  await expect(row(INDEX)).toContainText('main’s version');
  await banner.getByRole('button', { name: 'Take one side for all' }).click();
  const item = page.getByRole('menuitem', { name: `Use ${SIDE} in the 5 files left` });
  await item.hover();
  await expect(page.getByText('leaves the settled one as it is')).toBeVisible();
  await item.click();
  await expect(page.getByRole('status')).toContainText(`5 files settled with ${SIDE}’s version`);
  await expect(row('gone.md')).toContainText(`removed, as in ${SIDE}`);
  await expect(row('both.md')).toContainText(`${SIDE}’s version`);
  await expect(row(INDEX)).toContainText('main’s version');
  await expect(banner).toContainText('ready to continue');
  expect(git(repo, 'status', '--porcelain', '--', 'gone.md')).toBe('D  gone.md');

  await page.getByRole('status').getByRole('button', { name: 'Reopen them' }).click();
  await expect(banner).toContainText('5 of 6 conflicts left');
  await expect(row(INDEX)).toContainText('main’s version');
  expect(read(repo, 'gone.md')).toBe('main\n');
});

test('it asks before one side for all replaces what was edited by hand', async ({ page }) => {
  const repo = stoppedMerge();
  write(repo, TYPES, 'my careful work\n');
  const { banner, row } = await open(page, repo);
  const all = async () => {
    await banner.getByRole('button', { name: 'Take one side for all' }).click();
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

  // With one click on the file itself, the copy is what is left of it.
  await row(TYPES).getByRole('button', { name: 'Keep main' }).click();
  await expect(page.getByRole('status').first()).toContainText(`kept as ${TYPES}.orig`);
  expect(read(repo, `${TYPES}.orig`)).toBe('my careful work\n');
});

test('in a rebase the names go with the contents, step by step', async ({ page }) => {
  const repo = twoSides();
  git(repo, 'checkout', '-q', SIDE);
  write(repo, INDEX, 'side again\n');
  git(repo, 'commit', '-q', '-am', 'Write once more');
  expect(() => git(repo, 'rebase', 'main')).toThrow();
  const { banner, row, button } = await open(page, repo);
  await button(INDEX, 'Keep main').click();
  await expect(row(INDEX)).toContainText('main’s version');
  await button(TYPES, 'Use “Write as side”').click();
  await expect(row(TYPES)).toContainText('the version of “Write as side”');
  await button(SPACED, 'Keep main').click();
  await expect(row(SPACED)).toContainText('main’s version');
  expect([read(repo, INDEX), read(repo, TYPES)]).toEqual(['main\n', 'side\n']);
  await banner.getByRole('button', { name: 'Continue' }).click();
  // The next step has its own file, and nothing of the step before.
  await expect(banner).toContainText('step 2 of 2');
  await expect(banner.getByRole('listitem')).toHaveCount(1);
  await expect(button(INDEX, 'Use “Write once more”')).toBeVisible();
  await expect(row(INDEX)).toContainText('1 place left');
});

test('a stash applied with conflicts has its list too, until it is done with', async ({ page }) => {
  const repo = twoSides([INDEX, TYPES]);
  for (const file of [INDEX, TYPES]) write(repo, file, 'stashed\n');
  git(repo, 'stash', '-q');
  for (const file of [INDEX, TYPES]) write(repo, file, 'newer\n');
  git(repo, 'commit', '-q', '-am', 'Newer');
  expect(() => git(repo, 'stash', 'apply')).toThrow();
  const { banner, row, button } = await open(page, repo);
  await expect(banner).toContainText('2 conflicts');
  await expect(banner.getByRole('button', { name: 'Done' })).toBeDisabled();
  await expect(banner.getByRole('button', { name: 'Abort' })).toHaveCount(0);
  await button(INDEX, 'Use incoming').click();
  await expect(row(INDEX)).toContainText('the incoming version');
  await button(TYPES, 'Keep main').press('Enter');
  await expect(banner).toContainText('all settled');
  await expect(banner.getByRole('button', { name: 'Done' })).toBeFocused();
  expect([read(repo, INDEX), read(repo, TYPES)]).toEqual(['stashed\n', 'newer\n']);
  await banner.getByRole('button', { name: 'Done' }).click();
  await expect(banner).toBeHidden();
  expect(git(repo, 'status', '--porcelain')).toBe(`M  ${INDEX}`);
});

test('hundreds of conflicts stay quick, and leave the history its room', async ({ page }) => {
  const names = Array.from(
    { length: 300 },
    (_, i) => `src/part ${i % 12}/file-${String(i).padStart(3, '0')}.ts`,
  );
  const repo = stoppedMerge(names);
  await page.setViewportSize({ width: 1280, height: 360 });
  const { banner, row, button } = await open(page, repo);
  await expect(banner).toContainText('300 conflicts');
  await expect.poll(async () => (await banner.boundingBox())!.height).toBeLessThan(180);
  // (As text: the entry type is the browser's, which the tests' types do not know.)
  await page.evaluate(`
    globalThis.longest = 0;
    new PerformanceObserver((list) => {
      for (const { duration } of list.getEntries()) longest = Math.max(longest, duration);
    }).observe({ type: 'longtask' });
  `);
  const first = banner.getByRole('listitem').first();
  await first.getByRole('button', { name: 'Keep main' }).click();
  await expect(first).toContainText('main’s version');
  await button('file-150', 'Keep main').click();
  await expect(row('file-150')).toContainText('main’s version');
  await banner.getByRole('button', { name: 'Take one side for all' }).click();
  await page.getByRole('menuitem', { name: `Use ${SIDE} in the 298 files left` }).click();
  await expect(banner).toContainText('ready to continue');
  const longest = await page.evaluate<number>('longest');
  test.info().annotations.push({ type: 'longest task', description: `${longest} ms` });
  expect(longest).toBeLessThan(600);
  expect(git(repo, 'diff', '--cached', '--name-only').split('\n')).toHaveLength(298);
});

for (const left of ['1 place left', 'no places left'])
  test(`files stand side by side only where a whole row fits, and settling one moves no other (${left})`, async ({
    page,
  }) => {
    const files = ['actions/api.py', 'actions/base.py', 'app.py', 'rules/evaluate.py', 'web/schema.d.ts'];
    const long = 'worktree-agent-a63aed7d0bf25c88d';
    const repo = twoSides(files.map((file) => `library/${file}`));
    git(repo, 'branch', '-m', SIDE, long);
    expect(() => git(repo, 'merge', long)).toThrow();
    if (left === 'no places left') for (const file of files) write(repo, `library/${file}`, 'merged\n');
    await page.setViewportSize({ width: 1900, height: 700 });
    const { banner, button } = await open(page, repo);
    await expect(banner).toContainText(left);
    const places = async () => {
      const rows = await banner.getByRole('listitem').all();
      return Promise.all(rows.map(async (row) => (await row.boundingBox())!));
    };
    for (const [width, columns] of [
      [2560, undefined],
      [1900, 2],
      [1600, undefined],
      [1400, 1],
      [1240, 1],
      [1000, 1],
    ] as const) {
      await page.setViewportSize({ width, height: 700 });
      const rows = await places();
      expect({ width, wrapped: rows.filter(({ height }) => height > 32).length }).toEqual({
        width,
        wrapped: 0,
      });
      if (columns)
        expect({ width, columns: new Set(rows.map(({ x }) => x)).size }).toEqual({ width, columns });
    }

    await page.setViewportSize({ width: 1900, height: 700 });
    const before = await places();
    for (const file of files.slice(0, 4)) await button(file, 'Keep main').click();
    await expect(banner).toContainText('1 of 5 conflicts left');
    expect(await places()).toEqual(before);
  });

/** What sticks out of the banner at its sides, or lies on something else in its row. */
const misplaced = (banner: Locator) =>
  banner.evaluate((root) => {
    const edge = root.getBoundingClientRect();
    const wrong: string[] = [];
    for (const row of root.querySelectorAll('li')) {
      const boxes = [...row.querySelectorAll('button, [class*="state"]')].map((element) => ({
        name: element.textContent || element.getAttribute('aria-label'),
        box: element.getBoundingClientRect(),
      }));
      for (const [index, { name, box }] of boxes.entries()) {
        if (box.left < edge.left || box.right > edge.right + 0.5) wrong.push(`${name} sticks out`);
        for (const other of boxes.slice(index + 1))
          if (
            box.left < other.box.right - 0.5 &&
            other.box.left < box.right - 0.5 &&
            box.top < other.box.bottom - 0.5 &&
            other.box.top < box.bottom - 0.5
          )
            wrong.push(`${name} lies on ${other.name}`);
      }
    }
    return wrong;
  });

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the rows fit from 320 to 1600 px, and read well in ${theme}`, async ({ page }) => {
    const repo = stoppedMerge(FILES, true);
    write(repo, INDEX, 'edited\n');
    await page.setViewportSize({ width: 1600, height: 600 });
    const { banner, row, button } = await open(page, repo, theme);
    await button('gone.md', `Use ${SIDE}`).click();
    await expect(row('gone.md')).toContainText(`removed, as in ${SIDE}`);
    await button(TYPES, 'Mark resolved').click();
    await row(TYPES).getByRole('button', { name: 'Mark as resolved' }).click();
    await expect(row(TYPES)).toContainText('resolved with 1 conflict marked');
    await banner.getByRole('button', { name: 'Take one side for all' }).click();
    await page.getByRole('menuitem', { name: `Use ${SIDE} in the 4 files left` }).click();
    const question = banner.getByRole('group', { name: /edited since git stopped/ });
    await expect(question).toBeVisible();
    for (const width of [1600, 1240, 1000, 760, 560, 420, 320]) {
      await page.setViewportSize({ width, height: 600 });
      expect({ width, wrong: await misplaced(banner) }).toEqual({ width, wrong: [] });
      for (const name of ['Only the other 3 files', 'All 4 files', 'Cancel'])
        await expect(question.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    }
    expect(await lowContrast(banner)).toEqual([]);
  });
