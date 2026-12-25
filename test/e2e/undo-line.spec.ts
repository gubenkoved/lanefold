import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Operation } from '../../src/shared/operations';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, openReview } from './support';

const TAKES = 'Undo takes this back';
const FINAL = 'Undo cannot take this back';
/** On its remote as well; the other has a commit that no other branch has. */
const MINE = 'feature/search';
const ALONE = 'mine';

/** What each review says of Undo, and whether it is red: only where that is no, or not all. */
const REVIEWS: readonly [string, Operation, { line: string; red?: true; badge?: string }][] = [
  [
    'pull over commits of its own',
    { kind: 'pull', mode: 'rebase' },
    { line: TAKES, badge: 'Rewrites commits' },
  ],
  ['rebase', { kind: 'rebase', onto: MINE }, { line: TAKES, badge: 'Rewrites commits' }],
  ['discard', { kind: 'discard', paths: ['README.md'] }, { line: TAKES, badge: 'Discards changes' }],
  [
    'delete a branch',
    { kind: 'deleteBranch', name: ALONE, force: true },
    { line: TAKES, badge: 'Leaves commits behind' },
  ],
  ['push', { kind: 'push', branch: ALONE }, { line: FINAL }],
  ['fetch', { kind: 'fetch' }, { line: FINAL }],
  [
    'delete it on the remote too',
    { kind: 'deleteBranch', name: MINE, force: true, remote: true },
    {
      line: `Undo brings ${MINE} back here, not on origin`,
      red: true,
      badge: 'Leaves commits behind · Deletes it from the remote',
    },
  ],
  [
    'delete it on the remote',
    { kind: 'deleteRemoteBranch', name: `origin/${MINE}` },
    { line: FINAL, red: true, badge: 'Deletes it from the remote' },
  ],
];

const line = (sheet: Locator) => sheet.locator('footer').getByText(/^Undo /);
/** The button that runs it, by the keys it says it has. */
const run = (sheet: Locator) => sheet.locator('[data-primary]');
const isRed = (target: Locator) =>
  target.evaluate((el) => {
    const [r, , b] = el.ownerDocument
      .defaultView!.getComputedStyle(el)
      .backgroundColor.match(/[\d.]+/g)!
      .map(Number);
    return r! > b!;
  });

function changed(): string {
  const repo = copyDemo({ stash: true });
  // Someone else pushed to main: a pull puts the commits here on top of theirs.
  const theirs = git(repo, 'commit-tree', '-p', 'origin/main', '-m', 'Theirs', 'origin/main^{tree}');
  git(repo, 'update-ref', 'refs/remotes/origin/main', theirs);
  git(repo, 'branch', ALONE, git(repo, 'commit-tree', '-p', 'HEAD', '-m', 'Only here', 'HEAD^{tree}'));
  writeFileSync(join(repo, 'README.md'), 'Mine\n');
  return repo;
}

async function open(page: Page, repo: string, theme?: string): Promise<void> {
  await page.goto(harnessUrl(theme ? { repo, theme } : { repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('beside the buttons it says whether Undo takes it back, and only what is final is red', async ({
  page,
}) => {
  const repo = changed();
  await open(page, repo);
  for (const [name, operation, { line: text, red = false, badge }] of REVIEWS)
    await test.step(name, async () => {
      const sheet = await openReview(page, repo, operation);
      await expect(line(sheet)).toHaveText(text);
      await expect(run(sheet)).toHaveAccessibleDescription(text);
      await expect.poll(() => isRed(run(sheet))).toBe(red);
      if (badge) expect(await isRed(sheet.getByText(badge, { exact: true }))).toBe(red);
      else await expect(sheet.locator('header [class*="badge"]')).toHaveCount(0);
      // Said once: no note speaks of it as well.
      await expect(sheet.locator('li[data-level]').getByText(/\bUndo\b/)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    });
});

test('what discards something still starts on Cancel, though it is not red', async ({ page }) => {
  const repo = changed();
  await open(page, repo);
  const stash = git(repo, 'rev-parse', 'stash@{0}');
  for (const operation of [
    { kind: 'discard', paths: ['README.md'] },
    { kind: 'stashDrop', stash },
    { kind: 'deleteBranch', name: ALONE, force: true },
  ] satisfies Operation[]) {
    const sheet = await openReview(page, repo, operation);
    await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(line(sheet)).toHaveText(TAKES);
    expect(await isRed(run(sheet))).toBe(false);
    // Enter does not run it.
    await page.keyboard.press('Enter');
    await expect(sheet).toBeHidden();
  }
  expect(git(repo, 'rev-parse', 'stash@{0}')).toBe(stash);
  expect(git(repo, 'branch', '--list', ALONE)).not.toBe('');
  expect(git(repo, 'status', '--porcelain', '--', 'README.md')).not.toBe('');
});

test('the line follows what is chosen, and gives way to a reason to look again', async ({ page }) => {
  const repo = changed();
  await open(page, repo);
  const sheet = await openReview(page, repo, { kind: 'deleteBranch', name: MINE, force: true });
  await expect(line(sheet)).toHaveText(TAKES);
  await sheet.getByRole('checkbox', { name: /origin/ }).check();
  await expect(line(sheet)).toHaveText(`Undo brings ${MINE} back here, not on origin`);
  await expect.poll(() => isRed(run(sheet))).toBe(true);
  await sheet.getByRole('checkbox', { name: /origin/ }).uncheck();
  await expect(line(sheet)).toHaveText(TAKES);
  await expect.poll(() => isRed(run(sheet))).toBe(false);
});

test('the keys are in the tips of the buttons, and one sentence is said once', async ({ page }) => {
  const repo = changed();
  await open(page, repo);
  const sheet = await openReview(page, repo, { kind: 'deleteRemoteBranch', name: `origin/${MINE}` });
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toHaveAttribute('title', 'Cancel (Esc)');
  await expect(run(sheet)).toHaveAttribute('title', 'Delete from remote (Ctrl+Enter)');
  await expect(sheet.locator('kbd')).toHaveCount(0);
  const summary = (await sheet.locator('header p').first().textContent())!;
  await expect(sheet.getByText(summary, { exact: true })).toHaveCount(1);
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the line is readable and whole in a narrow and in a low panel (${theme})`, async ({ page }) => {
    const repo = changed();
    await open(page, repo, theme);
    for (const operation of [REVIEWS[0]![1], REVIEWS[6]![1]]) {
      const sheet = await openReview(page, repo, operation);
      for (const size of [
        { width: 1280, height: 420 },
        { width: 420, height: 700 },
        { width: 900, height: 360 },
      ]) {
        await page.setViewportSize(size);
        await expect(line(sheet)).toBeInViewport({ ratio: 1 });
        await expect(run(sheet)).toBeInViewport({ ratio: 1 });
        expect(await lowContrast(sheet.locator('footer'))).toEqual([]);
        expect(await lowContrast(sheet.locator('header'))).toEqual([]);
        const cut = await sheet
          .locator('footer')
          .evaluate((el) =>
            [el, ...el.querySelectorAll('*')].some(
              (n) => n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0,
            ),
          );
        expect(cut).toBe(false);
      }
      await page.setViewportSize({ width: 1280, height: 420 });
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    }
  });
