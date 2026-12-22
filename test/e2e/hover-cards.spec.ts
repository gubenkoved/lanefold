import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, graphRow } from './support';

/*
 * The cards the graph shows on hover: one at a time (a pill's card, never a tooltip besides),
 * and staying while the pointer travels onto them.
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

test('the pointer can travel onto a commit’s card, and it stays that commit’s', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');
  const row = graphRow(page, 'Improve README');
  await row.getByText('Improve README', { exact: true }).hover();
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
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(box.x - 12, middle.y, { steps: 6 });
  await expect(card.filter({ hasText: 'current branch' })).toHaveCount(0);
  await page.mouse.move(middle.x, middle.y, { steps: 6 });
  await expect(card).toBeVisible();
  await expect(card).not.toContainText('current branch');
});

test('a scroll, a click or a key takes the card away at once', async ({ page }) => {
  await open(page);
  const card = page.getByRole('tooltip');
  const subject = graphRow(page, 'Improve README').getByText('Improve README', { exact: true });

  await subject.hover();
  await expect(card).toBeVisible();
  await page.mouse.wheel(0, 40);
  await expect(card).toHaveCount(0);

  await page.mouse.move(2, 2);
  await subject.hover();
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

test('a row’s date says its full date in the card, and on the cell only once selected', async ({ page }) => {
  await open(page);
  const row = graphRow(page, 'Improve README');
  const date = row.locator('[class*="date"]').first();
  await date.hover();
  await expect(page.getByRole('tooltip')).toContainText(/ago · /);
  await expect(date).not.toHaveAttribute('title');

  await row.click();
  await page.mouse.move(2, 2);
  await date.hover();
  await expect(date).toHaveAttribute('title', /\d{4}/);
});
