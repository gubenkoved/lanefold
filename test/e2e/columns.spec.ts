import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { signedDemo } from './signing';
import {
  copyDemo,
  git,
  graphRow,
  hoverCommit,
  pauseRpc,
  setAnimations,
  setSettings,
  tickOption,
} from './support';

// Wide enough for every column beside the branches and details panes.
test.use({ viewport: { width: 1600, height: 560 } });

async function open(page: Page): Promise<void> {
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

const grid = (page: Page) => page.getByRole('tabpanel').getByRole('grid');
const heading = (page: Page, name: string) => grid(page).getByRole('columnheader', { name, exact: true });

/** The headings on screen, in DOM order, after checking that it is their order on screen too. */
async function headings(page: Page): Promise<string[]> {
  return inScreenOrder(grid(page).locator(':scope > [role="row"] > [role="columnheader"]'));
}

/**
 * The texts of the cells on screen, in DOM order, once their left edges are seen to follow that
 * order. Which are on screen is read along with where, in one go: as a graph settles into its
 * width, a cell found showing can be gone by the time it is measured.
 */
async function inScreenOrder(cells: Locator): Promise<string[]> {
  // The test project has no DOM types: what is used of them, typed as far as needed.
  type Cell = {
    getBoundingClientRect(): { left: number; width: number; height: number };
    getAttribute(name: string): string | null;
    innerText: string;
  };
  const read = await cells.evaluateAll((elements) =>
    (elements as unknown as Cell[])
      .map((cell) => ({
        box: cell.getBoundingClientRect(),
        // A heading can be an icon at the same width in a wider font.
        text:
          cell.getAttribute('data-icon') !== null
            ? cell.getAttribute('aria-label')!.toUpperCase()
            : cell.innerText,
      }))
      // A cell left out takes no room.
      .filter(({ box }) => box.width > 0 && box.height > 0)
      .map(({ box, text }) => ({ left: box.left, text })),
  );
  const lefts = read.map((cell) => cell.left);
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  return read.map((cell) => cell.text.trim()).filter(Boolean);
}

async function dragHeading(page: Page, name: string, before: string): Promise<void> {
  const from = (await heading(page, name).boundingBox())!;
  const to = (await heading(page, before).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x - 10, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(to.x + 8, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
}

test('columns are switched off, moved from the menu, the keyboard or by dragging, in every graph', async ({
  page,
}) => {
  await open(page);
  expect(await headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT']);

  // Off from the headings' menu: the heading and the rows' cells go.
  await heading(page, 'Author').click({ button: 'right' });
  await expect(page.getByRole('menuitemcheckbox', { name: 'Commit message' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByRole('menuitemcheckbox', { name: 'Author', exact: true, checked: true }).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'DATE', 'COMMIT']);
  await expect(graphRow(page, 'Update dependencies').getByText('Bob Builder')).toBeHidden();

  // Moved from the menu: the rows' cells follow, in the DOM too.
  await heading(page, 'Date').click({ button: 'right' });
  const left = page.getByRole('menuitem', { name: 'Move Author date left' });
  await expect(left.locator('kbd .codicon-arrow-left')).toBeVisible();
  await expect(left).toHaveAccessibleName('Move Author date left Alt plus Left arrow');
  await expect(
    page.getByRole('menuitem', { name: 'Move Author date right' }).locator('kbd .codicon-arrow-right'),
  ).toBeVisible();
  await left.click();
  await expect.poll(() => headings(page)).toEqual(['DATE', 'COMMIT MESSAGE', 'COMMIT']);
  const cells = await inScreenOrder(graphRow(page, 'Update dependencies').getByRole('gridcell'));
  expect(cells).toEqual([
    expect.stringMatching(/2024/),
    'Update dependencies',
    expect.stringMatching(/^[0-9a-f]{8}$/),
  ]);

  // From the keyboard: Tab reaches the headings, the arrows move between them, Alt+arrows move one.
  await grid(page).focus();
  await page.keyboard.press('Tab');
  await expect(heading(page, 'Commit message')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(heading(page, 'Date')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(heading(page, 'Commit message')).toBeFocused();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'DATE', 'COMMIT']);
  await expect(heading(page, 'Commit message')).toBeFocused();
  // The menu from the keyboard, on the heading.
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Move Commit message right' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(heading(page, 'Commit message')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(grid(page)).toBeFocused();

  // Dragged: the hash goes first.
  await dragHeading(page, 'Commit', 'Commit message');
  await expect.poll(() => headings(page)).toEqual(['COMMIT', 'COMMIT MESSAGE', 'DATE']);

  // Every graph shows the same columns, and the view options switch them too.
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Local branches/ }).click();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  expect(await headings(page)).toEqual(['COMMIT', 'COMMIT MESSAGE', 'DATE']);
  await tickOption(page, 'Author', 'Columns');
  await expect.poll(() => headings(page)).toEqual(['COMMIT', 'COMMIT MESSAGE', 'DATE', 'AUTHOR']);

  // Kept for next time.
  await page.reload();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  expect(await headings(page)).toEqual(['COMMIT', 'COMMIT MESSAGE', 'DATE', 'AUTHOR']);

  // And back to the usual columns.
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reset columns' }).click();
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT']);
});

test('the graph shortens names before dropping the hash, then restores them', async ({ page }) => {
  await open(page);
  const row = graphRow(page, 'Add dark mode toggle');
  const author = heading(page, 'Author');
  const hash = heading(page, 'Commit');
  await page.setViewportSize({ width: 1180, height: 520 });
  await expect(author.locator('.codicon-person')).toBeVisible();
  await expect(row.getByText('CC', { exact: true })).toBeVisible();
  await expect(row.getByText('Carol Chen', { exact: true })).toBeHidden();
  await expect(hash).toBeVisible();
  await page.setViewportSize({ width: 1120, height: 520 });
  await expect(hash).toBeHidden();
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Commit hash', checked: true }).hover();
  await expect(page.getByText('Shown when the graph is wider')).toBeVisible();
  await page.getByRole('menuitemcheckbox', { name: 'Author', exact: true, checked: true }).hover();
  await expect(page.getByText('Shortened to fit the column')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1600, height: 520 });
  await expect(row.getByText('Carol Chen', { exact: true })).toBeVisible();
  await expect(hash).toBeVisible();
});

const widthOf = async (cell: Locator) => Math.round((await cell.boundingBox())!.width);

async function dragEdge(page: Page, name: string, dx: number, cancel = false) {
  const edge = grid(page).getByRole('separator', { name: 'Width of ' + name, exact: true });
  const box = (await edge.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
}

test('resizing folds a person, keeps the full identity, fits visible names and remembers only completed drags', async ({
  page,
}) => {
  await open(page);
  const author = heading(page, 'Author');
  const message = heading(page, 'Commit message');
  const row = graphRow(page, 'Add dark mode toggle');
  // The graph lanes on its left can still be settling. Its right edge follows the drag exactly.
  const end = async () => {
    const box = (await message.boundingBox())!;
    return box.x + box.width;
  };
  const initial = await end();
  await dragEdge(page, 'Author', 65);
  await expect.poll(() => widthOf(author)).toBe(103);
  await expect(row.getByText('Carol C.', { exact: true })).toBeVisible();
  await expect.poll(end).toBe(initial + 65);
  await dragEdge(page, 'Author', 55, true);
  await expect.poll(() => widthOf(author)).toBe(103);
  await dragEdge(page, 'Author', 55);
  await expect.poll(() => widthOf(author)).toBe(34);
  const person = row.getByRole('gridcell', { name: /Carol Chen/ });
  await expect(person).toHaveAttribute('title', /Carol Chen/);
  await expect(person).toHaveText('CC');
  await expect.poll(() => widthOf(person)).toBe(34);
  await page.reload();
  await expect(person).toBeVisible();
  await expect.poll(() => widthOf(author)).toBe(34);
  await grid(page).getByRole('separator', { name: 'Width of Author', exact: true }).dblclick();
  await expect(row.getByText('Carol Chen', { exact: true })).toBeVisible();
  expect(await widthOf(author)).toBeLessThan(168);
  await author.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Avatar only/ }).click();
  await expect.poll(() => widthOf(author)).toBe(34);
  await author.press('Shift+ArrowRight');
  await expect.poll(() => widthOf(author)).toBe(70);
  await author.press('Alt+ArrowLeft');
  await expect.poll(() => headings(page)).toEqual(['AUTHOR', 'COMMIT MESSAGE', 'DATE', 'COMMIT']);
  await dragEdge(page, 'Author', 115);
  await expect.poll(() => widthOf(author)).toBe(185);
  await page.setViewportSize({ width: 760, height: 520 });
  await expect.poll(() => widthOf(author)).toBeLessThan(185);
  await page.setViewportSize({ width: 1600, height: 520 });
  await expect.poll(() => widthOf(author)).toBe(185);
  await author.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reset widths' }).click();
  await expect.poll(() => widthOf(author)).toBe(168);
  expect(await headings(page)).toEqual(['AUTHOR', 'COMMIT MESSAGE', 'DATE', 'COMMIT']);
});

test('date and hash use their own widths, and a folded author still shows where a search matched', async ({
  page,
}) => {
  await open(page);
  const row = graphRow(page, 'Add dark mode toggle');
  const hash = row.getByRole('gridcell').last();
  await expect(hash).toHaveText(/^[0-9a-f]{8}$/);
  await dragEdge(page, 'Commit hash', -38);
  await expect(hash).toHaveText(/^[0-9a-f]{12,}$/);
  await dragEdge(page, 'Author date', 24);
  await expect(row.locator('[data-time]')).toHaveText('Jun 2024');
  await expect.poll(() => widthOf(heading(page, 'Date'))).toBe(80);
  await dragEdge(page, 'Author', 135);
  await grid(page).getByRole('separator', { name: 'Width of Author date', exact: true }).dblclick();
  await expect(row.locator('[data-time]')).toHaveText(/Jun \d+, 2024, \d+:\d\d [AP]M/);
  await page.getByRole('textbox', { name: 'Search commits' }).fill('author:Chen');
  await expect(row.locator('mark')).toHaveText('Chen');
});

test('dates follow the setting as it changes, and their columns fit them', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const now = new Date();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Made just now');
  await page.goto(harnessUrl({ repo }));
  const today = graphRow(page, 'Made just now');
  const old = graphRow(page, 'Update dependencies');
  const dateOf = (row: Locator) => row.locator('[data-time]').first();
  await expect(dateOf(today)).toHaveText(/^(just now|\d+m ago)$/);
  // The day can give way to the year in a wider system font.
  await expect(dateOf(old)).toHaveText(/^May (?:\d+, )?2024$/);
  const width = async (row: Locator) => (await dateOf(row).boundingBox())!.width;
  const usual = await width(today);

  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Commit date' }).click();
  await setSettings(page, { dateFormat: 'absolute' });
  const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(now);
  await expect(dateOf(today)).toHaveText(new RegExp(`^${day}, \\d+:\\d\\d [AP]M$`));
  await expect(today.locator('[data-time]').nth(1)).toHaveText(new RegExp(`^${day}, `));
  // The year takes the place of the time where it is another.
  await expect(dateOf(old)).toHaveText(/^\w{3} \d+, 2024$/);
  expect(await width(today)).toBeGreaterThan(usual);
  // The longest one fits: none is cut.
  const cut = () =>
    dateOf(today).evaluate((element) => {
      const cell = element as unknown as { textContent: string; scrollWidth: number; clientWidth: number };
      cell.textContent = 'Nov 28, 10:48 AM';
      return cell.scrollWidth > cell.clientWidth;
    });
  expect(await cut()).toBe(false);

  // In a narrow graph, the day alone.
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(dateOf(today)).toHaveText(day);
  await expect(dateOf(old)).toHaveText(/^(?:May )?2024$/);

  await setSettings(page, { dateFormat: 'relative' });
  await expect(dateOf(today)).toHaveText(/^(now|\d+m)$/);
  await page.setViewportSize({ width: 1600, height: 560 });
  await expect(dateOf(today)).toHaveText(/^(just now|\d+m ago)$/);
  await expect.poll(() => width(today)).toBe(usual);
});

/** The pills on screen that run past their row's room, or whose badge runs past the pill. */
async function cutOffPills(page: Page): Promise<string[]> {
  // The test project has no DOM types: what is used of them, typed as far as needed.
  type Node = {
    getBoundingClientRect(): { right: number; width: number };
    textContent: string | null;
    children: ArrayLike<Node>;
    querySelectorAll(selector: string): ArrayLike<Node>;
  };
  return grid(page).evaluate((root) => {
    const cut: string[] = [];
    for (const refs of Array.from((root as unknown as Node).querySelectorAll('[class*="_refs_"]'))) {
      const room = refs.getBoundingClientRect();
      for (const pill of Array.from(refs.children)) {
        const box = pill.getBoundingClientRect();
        if (box.width === 0) continue;
        if (box.right > room.right + 0.5) cut.push(`${pill.textContent}: past its row`);
        for (const badge of Array.from(pill.querySelectorAll('[class*="_pillUpstream_"]')))
          if (badge.getBoundingClientRect().right > box.right + 0.5)
            cut.push(`${pill.textContent}: its badge`);
      }
    }
    return cut;
  });
}

test('in a narrow graph, pills show whole or with their names cut short, never cut off', async ({ page }) => {
  await open(page);
  const head = graphRow(page, 'Add dark mode toggle').locator('[class*="_pillHead_"]');
  for (const width of [1600, 1000, 760, 600, 480]) {
    await page.setViewportSize({ width, height: 520 });
    await expect.poll(() => cutOffPills(page)).toEqual([]);
    // The branch checked out, one commit ahead of its upstream, says so however narrow.
    await expect(head.locator('[class*="_pillUpstream_"]')).toBeVisible();
    await expect(head).toContainText('ma');
  }
  // Nor with descriptions after the subjects: they take only what is left over.
  await heading(page, 'Commit message').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Description after the subject' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  for (const width of [480, 600, 760, 1600]) {
    await page.setViewportSize({ width, height: 520 });
    await expect.poll(() => cutOffPills(page)).toEqual([]);
  }
});

test('pending file counts shimmer only with full motion and no OS reduction', async ({ page }) => {
  const pending = await pauseRpc(page, 'log.stats');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Files changed' }).click();
  const cell = graphRow(page, 'Add dark mode toggle').getByRole('gridcell').last();
  const animation = () =>
    cell.evaluate((element) => {
      const { getComputedStyle } = globalThis as unknown as {
        getComputedStyle(node: unknown, pseudo: string): { animationName: string };
      };
      return getComputedStyle(element, '::after').animationName;
    });
  await pending(async () => {
    await expect.poll(animation).toContain('shimmer');
    for (const level of ['reduced', 'off'] as const) {
      await setAnimations(page, level);
      await expect.poll(animation).toBe('none');
      await expect(cell).toBeVisible();
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setAnimations(page, 'full');
    await expect.poll(animation).toBe('none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(animation).toContain('shimmer');
  });
  await expect(cell).toHaveText('1');
});

test('the counts of files and lines are off, and read from git only once switched on', async ({ page }) => {
  // What the page asks the host about commits' counts.
  const asked: { lines: boolean }[] = [];
  page.on('websocket', (socket) =>
    socket.on('framesent', (frame) => {
      const text = String(frame.payload);
      if (text.includes('"log.stats"')) asked.push({ lines: /"lines":true/.test(text) });
    }),
  );
  await open(page);
  const row = graphRow(page, 'Add dark mode toggle');
  const cellsOf = (text: string) => inScreenOrder(graphRow(page, text).getByRole('gridcell'));

  // Off as they come: no heading, and nothing read.
  expect(await headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT']);
  await heading(page, 'Date').click({ button: 'right' });
  await expect(page.getByRole('menuitemcheckbox', { name: 'Lines changed', checked: false })).toBeVisible();
  expect(asked).toEqual([]);

  // The files: their counts come in, and no lines are read for them.
  await page.getByRole('menuitemcheckbox', { name: 'Files changed', checked: false }).click();
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT', 'FILES']);
  await expect(row.getByRole('gridcell').last()).toHaveText('1');
  expect((await cellsOf('Update dependencies')).at(-1)).toBe('2');
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((request) => !request.lines)).toBe(true);
  // The exact counts, in words, on the cell of a selected row (another's card says them).
  await row.click();
  await row.getByRole('gridcell').last().hover();
  await expect(row.getByRole('gridcell').last()).toHaveAttribute('title', '1 file: 1 added');

  // The lines too.
  await tickOption(page, 'Lines changed', 'Columns');
  await expect
    .poll(() => headings(page))
    .toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT', 'FILES', 'LINES']);
  await expect(row.getByRole('gridcell').last()).toHaveText('+1');
  await row.getByRole('gridcell').last().hover();
  await expect(row.getByRole('gridcell').last()).toHaveAttribute('title', '1 line added');
  expect(asked.some((request) => request.lines)).toBe(true);
  // Added and removed side by side, each over a bar as long as its count is large.
  const lines = graphRow(page, 'Update dependencies').getByRole('gridcell').last();
  await expect(lines).toHaveText('+2\u22122');
  const bars = (cell: Locator) =>
    cell.evaluate((el) => {
      const { getComputedStyle } = globalThis as unknown as {
        getComputedStyle(node: unknown, pseudo: string): { width: string };
      };
      return [...el.children].map((count) => getComputedStyle(count, '::after').width);
    });
  expect(await bars(lines)).toEqual(['5px', '5px']);
  expect(await bars(row.getByRole('gridcell').last())).toEqual(['3px', '0px']);
  // A merge's counts are against its first parent, as its file list is.
  const merge = graphRow(page, "Merge branch 'feature/login'");
  await expect(merge.getByRole('gridcell').nth(-2)).toHaveText('2');
  await merge.click();
  await merge.getByRole('gridcell').nth(-2).hover();
  await expect(merge.getByRole('gridcell').nth(-2)).toHaveAttribute(
    'title',
    '2 files: 2 added (against the first parent)',
  );
  // The uncommitted changes are no commit: they have none.
  expect((await cellsOf('Uncommitted changes')).at(-1)).toBe('now');

  // Kept for next time, and the usual columns leave them out again.
  await page.reload();
  await expect(row.getByRole('gridcell').last()).toHaveText('+1');
  await heading(page, 'Lines').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reset columns' }).click();
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT']);
});

test('View options says which of the columns switched on have no room', async ({ page }) => {
  // Both panes are open beside the graph.
  await page.setViewportSize({ width: 1280, height: 560 });
  await open(page);
  const options = async () => {
    await page.getByRole('button', { name: 'View options' }).click();
    await page.getByRole('menuitem', { name: /^Columns/ }).click();
  };
  const files = page.getByRole('menuitemcheckbox', { name: /^Files changed/ });
  await options();
  await expect(files).toHaveAccessibleName('Files changed');
  await files.click();
  await expect.poll(() => headings(page)).not.toContain('FILES');
  // Said at once, in the menu that is still open.
  await expect(files).toBeChecked();
  await expect(files).toHaveAccessibleName(/No room$/);
  await files.hover();
  await expect(page.getByText('Shown when the graph is wider')).toBeVisible();
  // What shows, and what is off, says nothing.
  await expect(page.getByRole('menuitemcheckbox', { name: 'Author date', exact: true })).toBeChecked();
  await expect(
    page.getByRole('menuitemcheckbox', { name: 'Lines changed', exact: true, checked: false }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // The headings' own menu says it in the same words.
  await heading(page, 'Date').click({ button: 'right' });
  await expect(files).toHaveAccessibleName(/No room$/);
  await page.keyboard.press('Escape');

  // Once there is room, the column shows and the words go.
  await page.setViewportSize({ width: 1600, height: 560 });
  await expect.poll(() => headings(page)).toContain('FILES');
  await options();
  await expect(files).toHaveAccessibleName('Files changed');
});

test('a narrow graph leaves out the counts first, and reads none of them', async ({ page }) => {
  const asked: string[] = [];
  page.on('websocket', (socket) =>
    socket.on('framesent', (frame) => {
      const text = String(frame.payload);
      if (text.includes('"log.stats"')) asked.push(text);
    }),
  );
  await open(page);
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Lines changed', checked: false }).click();
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT', 'LINES']);
  await expect(graphRow(page, 'Add dark mode toggle').getByRole('gridcell').last()).toHaveText('+1');

  // Too narrow for them: the column goes, and a reloaded graph asks git nothing for it.
  await page.setViewportSize({ width: 760, height: 520 });
  await expect(heading(page, 'Lines')).toBeHidden();
  await expect(heading(page, 'Date')).toBeVisible();
  asked.length = 0;
  await page.reload();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await expect(heading(page, 'Lines')).toBeHidden();
  await expect(heading(page, 'Date')).toBeVisible();
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Lines changed', checked: true }).hover();
  await expect(page.getByText('Shown when the graph is wider')).toBeVisible();
  expect(asked).toEqual([]);
});

test('the committer and the commit date are off, and show who made a commit where the author did not', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  git(
    repo,
    '-c',
    'user.name=Bob Builder',
    '-c',
    'user.email=bob@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '--author=Dan Dubois <dan@example.com>',
    '--date=2021-03-04T05:06:07Z',
    '-m',
    'Apply the patch from Dan',
  );
  await page.goto(harnessUrl({ repo }));
  const row = graphRow(page, 'Apply the patch from Dan');
  await expect(row).toBeVisible();
  const cells = () => inScreenOrder(row.getByRole('gridcell'));
  expect(await headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE', 'COMMIT']);

  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Committer', checked: false }).click();
  await page.keyboard.press('Escape');
  await expect
    .poll(() => headings(page))
    .toEqual(['COMMIT MESSAGE', 'AUTHOR', 'COMMITTER', 'DATE', 'COMMIT']);
  // The heading says which date it is once both show.
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Commit date', checked: false }).click();
  await page.keyboard.press('Escape');
  await expect
    .poll(() => headings(page))
    .toEqual(['COMMIT MESSAGE', 'AUTHOR', 'COMMITTER', 'AUTHOR DATE', 'COMMIT DATE', 'COMMIT']);
  const read = (await cells()).map((text) => text.replace(/\s+/g, ' '));
  expect(read.slice(1, 5)).toEqual([
    'DD Dan Dubois',
    'BB Bob Builder',
    expect.stringMatching(/2021/),
    expect.stringMatching(/just now|ago/),
  ]);
  // Blank where the author made the commit too.
  await expect(graphRow(page, 'Update dependencies').getByText('Bob Builder')).toHaveCount(1);

  // The commit's card says both in full.
  await hoverCommit(page, 'Apply the patch from Dan');
  await expect(page.getByRole('tooltip')).toContainText('committed by Bob Builder');

  // Kept for next time; without the author's date, the commit's own is still named.
  await page.reload();
  await expect(row).toBeVisible();
  await heading(page, 'Author date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Author date', checked: true }).click();
  await expect
    .poll(() => headings(page))
    .toEqual(['COMMIT MESSAGE', 'AUTHOR', 'COMMITTER', 'COMMIT DATE', 'COMMIT']);
});

test('the signature column checks the signed commits in view once it is switched on', async ({ page }) => {
  const demo = signedDemo();
  test.skip(!demo, 'no SSH key can be made here to sign with (ssh-keygen, git 2.34)');
  const { repo, allowSigner } = demo!;
  allowSigner('releases@aurora.dev');
  const asked: string[] = [];
  page.on('websocket', (socket) =>
    socket.on('framesent', (frame) => {
      const text = String(frame.payload);
      if (text.includes('"log.signatures"')) asked.push(text);
    }),
  );
  await page.goto(harnessUrl({ repo }));
  const cell = (subject: string, name: string | RegExp) =>
    graphRow(page, subject).getByRole('gridcell', { name, exact: true });
  await expect(graphRow(page, 'Sign the release notes')).toBeVisible();
  await heading(page, 'Date').click({ button: 'right' });
  expect(asked).toEqual([]);

  await page.getByRole('menuitemcheckbox', { name: 'Signature', checked: false }).click();
  await expect(heading(page, 'Signature')).toBeVisible();
  const good = cell('Sign the release notes', 'Signed by releases@aurora.dev');
  await expect(good).toBeVisible();
  await expect(good.locator('.codicon-verified-filled')).toBeVisible();
  const bad = cell('Rewrite the notes after signing', 'Bad signature: the commit does not match it');
  await expect(bad.locator('.codicon-error')).toBeVisible();
  // Nothing of a commit that is not signed, and no check of it.
  await expect(graphRow(page, 'Add dark mode toggle').locator('.codicon-verified')).toHaveCount(0);
  const unsigned = git(repo, 'log', '--format=%H', '--grep=Add dark mode toggle', '-1').trim();
  expect(asked.join()).not.toContain(unsigned);

  // In words: on the selected row's cell, and on another row's card.
  await graphRow(page, 'Sign the release notes').click();
  await good.hover();
  await expect(good).toHaveAttribute('title', /^Signed by releases@aurora\.dev\. The signature is good\./);
  await hoverCommit(page, 'Rewrite the notes after signing');
  await expect(page.getByRole('tooltip')).toContainText('Bad signature: the commit does not match it');

  // Another key in the settings: the verdicts are asked for again.
  allowSigner('someone@else.example', { otherKey: true });
  await expect(cell('Sign the release notes', 'Signed, with a key that is not trusted here')).toBeVisible();
});

test('the message can show how the description starts, where the subject leaves room', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Keep drafts', '-m', 'A draft stays until it is sent.');
  await page.goto(harnessUrl({ repo }));
  const text = graphRow(page, 'Keep drafts').getByText('A draft stays until it is sent.');
  await expect(graphRow(page, 'Keep drafts')).toBeVisible();
  await expect(text).toHaveCount(0);

  // From the message's own heading.
  await heading(page, 'Commit message').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Description after the subject', checked: false }).click();
  await expect(text).toBeVisible();
  await page.reload();
  await expect(text).toBeVisible();

  // A narrow graph keeps the subject whole and has no room for the rest.
  await page.setViewportSize({ width: 480, height: 520 });
  await expect(graphRow(page, 'Keep drafts').getByText('Keep drafts', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 560 });

  // And from the view options.
  await tickOption(page, 'Description after the subject', 'Columns');
  await expect(text).toBeHidden();
});
