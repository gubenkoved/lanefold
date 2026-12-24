import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, graphRow, hoverCommit } from './support';

/*
 * The cards the graph shows on hover: only where the pointer rests on a commit's words, the graph or
 * a pill, one at a time (a pill's card, never a tooltip besides), and staying while the pointer
 * travels onto them.
 */

// Room for the whole demo history (rows out of view are not in the page).
test.use({ viewport: { width: 1440, height: 800 } });

async function open(page: Page): Promise<void> {
  await page.goto(harnessUrl({ repo: copyDemo() }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** The pill `name` on the row of `subject`. */
function pill(page: Page, subject: string, name: string): Locator {
  return graphRow(page, subject).locator('[class*="pill"]', { hasText: name }).first();
}

/** Where the words of a commit's message are, within the room its column gives them. */
function wordsOf(
  row: Locator,
  subject: string,
): Promise<{ left: number; right: number; top: number; bottom: number }> {
  return row.getByText(subject, { exact: true }).evaluate((element) => {
    const { document } = globalThis as unknown as {
      document: {
        createRange(): {
          selectNodeContents(node: unknown): void;
          getBoundingClientRect(): { left: number; right: number; top: number; bottom: number };
        };
      };
    };
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, right, top, bottom } = range.getBoundingClientRect();
    return { left, right, top, bottom };
  });
}

/** Takes the pointer off the graph, and waits for the card it showed to go. */
async function away(page: Page): Promise<void> {
  await page.mouse.move(2, 2, { steps: 4 });
  await expect(page.getByRole('tooltip')).toHaveCount(0);
}

/** Moves the pointer onto the middle of `target`, in steps, as a hand would. */
async function moveOnto(page: Page, target: Locator): Promise<void> {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
}

test('resizing the graph moves an open tag card with its pill and dismisses it when the row goes', async ({
  page,
}) => {
  await open(page);
  const tag = pill(page, 'Polish dashboard layout', 'v1.0.0');
  await tag.hover();
  const card = page.getByRole('tooltip');
  await expect(card).toContainText('v1.0.0');
  await page.setViewportSize({ width: 820, height: 330 });
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () => {
      const [label, popup] = await Promise.all([tag.boundingBox(), card.boundingBox()]);
      return label && popup && popup.y + popup.height <= label.y && Math.abs(label.x - popup.x) < 2;
    })
    .toBe(true);
  await page.setViewportSize({ width: 520, height: 280 });
  await expect(card).toBeHidden();
});

test('a branch’s pill shows the branch’s card, without a tooltip of its own', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');

  const main = pill(page, 'Add dark mode toggle', 'main');
  await expect(main).not.toHaveAttribute('title');
  await main.hover();
  await expect(card).toContainText('current branch');
  await expect(card).toContainText('Tracks origin/main');
  await expect(card).toContainText('1 commit to push');
  await expect(card).toHaveCount(1);

  await away(page);
  await pill(page, 'Show recent searches', 'feature/search').hover();
  await expect(card).toContainText('In sync with origin/feature/search');

  await away(page);
  await pill(page, 'Remember the last signed-in user', 'feature/login').hover();
  await expect(card).toContainText('Local only');

  // With one remote, its branches' pills leave off its name: the card says it.
  await away(page);
  await expect(pill(page, 'Improve README', 'main')).toHaveText('main');
  await pill(page, 'Improve README', 'main').hover();
  await expect(card).toContainText('origin/main');
  await expect(card).toContainText('remote-tracking branch');
  await expect(card).toContainText('Tracked by main');
});

test('a commit’s card opens on its words and on the graph, not on the rest of its row', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');
  const row = graphRow(page, 'Update dependencies');
  const box = (await row.boundingBox())!;
  const words = (await wordsOf(row, 'Update dependencies'))!;
  const y = box.y + box.height / 2;

  // The room beside the words, the author and the date.
  const author = (await row.locator('[class*="author"]').first().boundingBox())!;
  const date = (await row.locator('[class*="date"]').first().boundingBox())!;
  for (const x of [words.right + 30, author.x + author.width / 2, date.x + 20]) {
    await page.mouse.move(x, y, { steps: 3 });
    await page.waitForTimeout(900);
    await expect(card).toHaveCount(0);
  }

  await page.mouse.move(words.right - 5, y, { steps: 3 });
  await expect(card).toContainText('Update dependencies');
  // Off the words, it goes.
  await page.mouse.move(words.right + 30, box.y + 2);
  await expect(card).toHaveCount(0);

  await page.mouse.move(box.x + 6, y, { steps: 3 });
  await expect(card).toContainText('Update dependencies');
});

test('a commit’s card opens beside the pointer, at its height, and stays in the window', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');
  const at = async (x: number, y: number) => {
    await away(page);
    await page.mouse.move(x, y, { steps: 3 });
    await expect(card).toBeVisible();
    // Shown whole: what the repository tells of the commit has arrived.
    await expect(card).toContainText(/file/);
    await expect(card).toHaveCSS('opacity', '1');
    return (await card.boundingBox())!;
  };
  for (const [subject, dx] of [
    ['Update dependencies', 10],
    ['Improve README', 60],
  ] as const) {
    const words = await wordsOf(graphRow(page, subject), subject);
    const box = await at(words.left + dx, words.top + 4);
    expect(Math.abs(box.x - (words.left + dx + 16))).toBeLessThan(2);
    expect(Math.abs(box.y - (words.top + 4))).toBeLessThan(2);
  }

  // At the window's bottom edge it moves up, no further than it has to, and stays beside the pointer.
  await page.setViewportSize({ width: 1440, height: 330 });
  const last = await page.evaluate(() => {
    const { document, innerHeight } = globalThis as unknown as {
      innerHeight: number;
      document: {
        querySelectorAll(
          selector: string,
        ): Iterable<{ getBoundingClientRect(): { x: number; bottom: number } }>;
      };
    };
    const rows = [...document.querySelectorAll('[role="grid"] [role="row"][data-row]:not([hidden])')];
    const boxes = rows
      .map((row) => row.getBoundingClientRect())
      .filter(({ bottom }) => bottom <= innerHeight);
    return boxes.reduce((low, box) => (box.bottom > low.bottom ? box : low));
  });
  const low = { x: last.x + 6, y: last.bottom - 8 };
  const box = await at(low.x, low.y);
  expect(Math.abs(box.x - (low.x + 16))).toBeLessThan(2);
  expect(Math.abs(box.y + box.height - (330 - 8))).toBeLessThan(2);
  expect(box.y).toBeLessThan(low.y);

  // Too narrow for either side: below or above the pointer, never over it.
  await page.setViewportSize({ width: 380, height: 500 });
  const narrow = await wordsOf(graphRow(page, 'Update dependencies'), 'Update dependencies');
  const point = { x: narrow.left + 20, y: (narrow.top + narrow.bottom) / 2 };
  const under = await at(point.x, point.y);
  expect(under.y > point.y || under.y + under.height < point.y).toBe(true);
  expect(under.x).toBeGreaterThanOrEqual(7);
  expect(under.x + under.width).toBeLessThanOrEqual(373);
});

test('a commit’s card waits until the pointer is still', async ({ page }) => {
  await open(page);
  const row = graphRow(page, 'Update dependencies');
  const words = await wordsOf(row, 'Update dependencies');
  await page.mouse.move(words.left + 4, words.top + 4);
  // Moved in the page, so that a slow test runner makes no pauses.
  const shown = await row.evaluate(
    async (element, { x, y }) => {
      const { PointerEvent, document } = globalThis as unknown as {
        PointerEvent: new (type: string, init: object) => never;
        document: { querySelector(selector: string): unknown };
      };
      const target = element as unknown as { dispatchEvent(event: never): void };
      for (let i = 0; i < 14; i++) {
        target.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, clientX: x + i * 6, clientY: y }),
        );
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      return document.querySelector('[role="tooltip"]') !== null;
    },
    { x: words.left + 4, y: words.top + 4 },
  );
  expect(shown).toBe(false);
  // Still now, on the words.
  await expect(page.getByRole('tooltip')).toContainText('Update dependencies');
});

test('the pointer can travel onto a commit’s card, and it stays that commit’s', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');
  await hoverCommit(page, 'Improve README');
  await expect(card).toContainText('Improve README');

  // Onto the card, over the rows it covers, and resting there longer than a hover takes.
  await moveOnto(page, card);
  await page.waitForTimeout(1200);
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Improve README');
  // Its text can be selected.
  await expect(card).toHaveCSS('user-select', 'text');

  // Off the card, and off the graph: it goes.
  await page.mouse.move(2, 2, { steps: 4 });
  await expect(card).toHaveCount(0);
});

test('the pointer can travel onto a branch’s card, past the row under the pill', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');
  await pill(page, 'Add dark mode toggle', 'main').hover();
  await expect(card).toContainText('current branch');

  await moveOnto(page, card);
  await page.waitForTimeout(1200);
  // Still the branch's card: not the commit's, nor another row's.
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('current branch');

  // Off it, onto the rows beside it: it goes, and the rows it covered are within reach again. (The
  // row the pointer rests on soon shows its own card, so only the branch's is waited out.)
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x - 12, box.y + box.height / 2, { steps: 6 });
  await expect(card.filter({ hasText: 'current branch' })).toHaveCount(0);
  await hoverCommit(page, 'Improve README');
  await expect(card).toContainText('Improve README');
  await expect(card).not.toContainText('current branch');
});

test('a scroll, a click or a key takes the card away at once', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');

  await hoverCommit(page, 'Improve README');
  await expect(card).toBeVisible();
  await page.mouse.wheel(0, 40);
  await expect(card).toHaveCount(0);

  await page.mouse.move(2, 2);
  await hoverCommit(page, 'Improve README');
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  await page.mouse.move(2, 2);
  await pill(page, 'Add dark mode toggle', 'main').hover();
  await expect(card).toContainText('current branch');
  await pill(page, 'Add dark mode toggle', 'main').click({ button: 'right' });
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('menu')).toBeVisible();
});

test('a row’s full date is in the commit’s card, and on the date’s cell only once selected', async ({
  page,
}) => {
  await open(page);
  const row = graphRow(page, 'Improve README');
  const date = row.locator('[class*="date"]').first();
  await date.hover();
  await expect(date).not.toHaveAttribute('title');
  await hoverCommit(page, 'Improve README');
  await expect(page.getByRole('tooltip')).toContainText(/ago · /);

  await away(page);
  await row.click();
  await page.mouse.move(2, 2);
  await date.hover();
  await expect(date).toHaveAttribute('title', /\d{4}/);
});
