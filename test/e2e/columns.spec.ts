import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { graphRow, pauseRpc, setAnimations } from './support';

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
  type Cell = { getBoundingClientRect(): { left: number; width: number; height: number }; innerText: string };
  const read = await cells.evaluateAll((elements) =>
    (elements as unknown as Cell[])
      .map((cell) => ({ box: cell.getBoundingClientRect(), text: cell.innerText }))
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
  await page.getByRole('menuitemcheckbox', { name: 'Author', checked: true }).click();
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'DATE', 'COMMIT']);
  await expect(graphRow(page, 'Update dependencies').getByText('Bob Builder')).toBeHidden();

  // Moved from the menu: the rows' cells follow, in the DOM too.
  await heading(page, 'Date').click({ button: 'right' });
  const left = page.getByRole('menuitem', { name: 'Move Date left' });
  await expect(left.locator('kbd .codicon-arrow-left')).toBeVisible();
  await expect(left).toHaveAccessibleName('Move Date left Alt plus Left arrow');
  await expect(
    page.getByRole('menuitem', { name: 'Move Date right' }).locator('kbd .codicon-arrow-right'),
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
  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Author', checked: false }).click();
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

test('a narrow graph leaves out the hash, shortens the author and the date, and its menu says so', async ({
  page,
}) => {
  await open(page);
  const row = graphRow(page, 'Add dark mode toggle');
  const author = row.getByText('Carol Chen', { exact: true });
  const cellsOf = () => inScreenOrder(row.getByRole('gridcell'));
  // Beside the branches and details panes, the graph has room for the author's avatar alone.
  await page.setViewportSize({ width: 1180, height: 520 });
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR', 'DATE']);
  await expect(author).toBeHidden();
  await expect.poll(async () => (await cellsOf()).at(-2)).toBe('CC');
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Commit hash', checked: true }).hover();
  await expect(page.getByText('Shown when the graph is wider')).toBeVisible();
  await page.getByRole('menuitemcheckbox', { name: 'Author', checked: true }).hover();
  await expect(page.getByText('Shortened while the graph is narrow')).toBeVisible();
  // Without the date, the author's name fits.
  await page.getByRole('menuitemcheckbox', { name: 'Date' }).click();
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'AUTHOR']);
  await expect(author).toBeVisible();

  // Narrower: the author goes, and the date is written short ("3h", "Mar 4", "Mar 2025").
  await heading(page, 'Author').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Date' }).click();
  await page.setViewportSize({ width: 760, height: 520 });
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'DATE']);
  await expect.poll(async () => (await cellsOf()).at(-1)).toMatch(/^(now|\d+[mhd]|\S+ \d{1,2}|\S+ \d{4})$/);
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
  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Lines changed', checked: false }).click();
  await page.keyboard.press('Escape');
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
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'DATE']);
  asked.length = 0;
  await page.reload();
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await expect.poll(() => headings(page)).toEqual(['COMMIT MESSAGE', 'DATE']);
  await heading(page, 'Date').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Lines changed', checked: true }).hover();
  await expect(page.getByText('Shown when the graph is wider')).toBeVisible();
  expect(asked).toEqual([]);
});
