import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureDir, harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

function smallRepo(): string {
  const repo = fixtureDir('details-placement');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch=main');
  for (const n of [1, 2, 3]) {
    writeFileSync(join(repo, `file-${n}.txt`), `${n}\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', `Commit ${n}`);
  }
  return repo;
}

const box = async (locator: Locator) => (await locator.boundingBox())!;
const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });
const graph = (page: Page) => page.getByRole('tabpanel').getByRole('grid').first();

async function place(page: Page, label: RegExp): Promise<void> {
  await page.getByRole('button', { name: /(Hide|Show) details/ }).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: label }).click();
}

/** Every button in `pane` is inside the window: none is cut off at the right. */
async function expectButtonsInView(page: Page, pane: Locator): Promise<void> {
  const width = page.viewportSize()!.width;
  for (const button of await pane.getByRole('button').all()) {
    if (!(await button.isVisible())) continue;
    const { x, width: w } = await box(button);
    expect(x + w, (await button.getAttribute('aria-label')) ?? '').toBeLessThanOrEqual(width + 0.5);
  }
}

test('the details pane goes below the graph in a wide view when asked, and back beside it', async ({
  page,
}) => {
  // Wide enough for the pane beside the graph, and the branches pane too, and tall.
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(harnessUrl({ repo: smallRepo() }));
  await graphRow(page, 'Commit 2').click();
  await expect(details(page)).toBeVisible();

  const beside = async () =>
    (await box(details(page))).x >= (await box(graph(page))).x + (await box(graph(page))).width - 1;
  const below = async () =>
    (await box(details(page))).y >= (await box(graph(page))).y + (await box(graph(page))).height - 1;
  expect(await beside()).toBe(true);

  await place(page, /Below the graph/);
  await expect.poll(below).toBe(true);
  // The branches pane stays, beside the graph.
  await expect(page.getByRole('complementary', { name: 'Branches' })).toBeVisible();

  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByRole('menuitemcheckbox', { name: /Beside the graph/ }).click();
  await expect.poll(beside).toBe(true);
});

test('below the graph, a pane made as tall as it goes leaves the graph rows after the window shrinks', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 2000 });
  await page.goto(harnessUrl({ repo: smallRepo() }));
  await place(page, /Below the graph/);
  await graphRow(page, 'Commit 2').click();
  const divider = page.getByRole('separator', { name: 'Resize details' });
  await divider.focus();
  await page.keyboard.press('Home');
  // As tall as it goes, in a tall view: well past the 640 px of the automatic layout.
  await expect.poll(async () => (await box(details(page))).height).toBeGreaterThan(1500);
  const saved = Number(await divider.getAttribute('aria-valuenow'));

  for (const height of [900, 420]) {
    await page.setViewportSize({ width: 1100, height });
    await expect
      .poll(async () => (await box(details(page))).y - (await box(graph(page))).y, {
        message: `at ${height}`,
      })
      // The column headings and three rows.
      .toBeGreaterThanOrEqual(24 + 3 * 22);
    await expect(graphRow(page, 'Commit 3')).toBeInViewport();
    const pane = await box(details(page));
    expect(pane.y + pane.height).toBeLessThanOrEqual(height + 0.5);
  }

  // The size asked for comes back once there is room for it again.
  await page.setViewportSize({ width: 1100, height: 2000 });
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBe(saved);
});

test('beside the graph in a view too narrow for both, the pane goes under it and the graph stays', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 820 });
  await page.goto(harnessUrl({ repo: smallRepo() }));
  await place(page, /Beside the graph/);
  await graphRow(page, 'Commit 2').click();
  await expect(details(page)).toBeVisible();
  const [g, d] = [await box(graph(page)), await box(details(page))];
  expect(g.width).toBeGreaterThan(300);
  expect(d.y).toBeGreaterThanOrEqual(g.y + g.height - 1);
  await expect(graphRow(page, 'Commit 3')).toBeInViewport();
  await expectButtonsInView(page, details(page));

  // Wide enough for both, it goes beside; the graph keeps its room.
  await page.setViewportSize({ width: 560, height: 820 });
  await expect.poll(async () => (await box(details(page))).x).toBeGreaterThan(200);
  expect((await box(graph(page))).width).toBeGreaterThanOrEqual(240);
  await expectButtonsInView(page, details(page));
});

test('beside the list in a narrow reflog, the entry’s actions stay in view', async ({ page }) => {
  const repo = copyDemo();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'A commit for the reflog');
  await page.setViewportSize({ width: 550, height: 820 });
  await page.goto(harnessUrl({ repo }));
  await place(page, /Beside the graph/);
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const list = page.getByRole('listbox', { name: 'Reflog' });
  await list.getByRole('option').first().click();
  const entry = page.getByRole('complementary', { name: 'Reflog entry' });
  await expect(entry).toBeVisible();
  expect((await box(list)).width).toBeGreaterThanOrEqual(200);
  await expectButtonsInView(page, entry);
});

test('full details in a short view cover the divider of the branches pane too', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 300 });
  await page.goto(harnessUrl({ repo: smallRepo() }));
  await place(page, /Below the graph/);
  await graphRow(page, 'Commit 2').click();
  const divider = page.getByRole('separator', { name: 'Resize branches' });
  await expect(divider).toBeVisible();

  await page.getByRole('button', { name: 'View changes' }).click();
  await expect(details(page).getByText('file-2.txt')).toBeVisible();
  await expect(divider).toBeHidden();

  await page.getByRole('button', { name: 'Back to graph' }).click();
  await expect(divider).toBeVisible();
});
