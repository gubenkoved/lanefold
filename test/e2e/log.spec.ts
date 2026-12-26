import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_REPO, fixtureDir, harnessUrl } from './paths';
import {
  copyDemo,
  debugUrl,
  fileButton,
  git,
  graphRow,
  graphRows,
  historyEditor,
  openedDiffs,
  pauseRpc,
} from './support';

async function open(page: Page): Promise<void> {
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('the graph shows history, details and opens diffs', async ({ page }) => {
  await open(page);
  // The uncommitted-changes row sits on top of HEAD.
  await expect(graphRow(page, 'Uncommitted changes')).toContainText('1 staged');

  await graphRow(page, 'Update dependencies').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('heading', { name: 'Update dependencies' })).toBeVisible();
  await expect(details).toContainText('Bob Builder');
  await fileButton(details, /package\.json/).click();
  await expect
    .poll(async () => (await openedDiffs(page)).map((d) => d.title))
    .toContainEqual(expect.stringContaining('package.json'));

  await details.getByRole('button', { name: /Open all/ }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).some((d) => d.files?.includes('package.json')))
    .toBe(true);
});

test('branch results leave Open all under the pointer, including after a return to the commit', async ({
  page,
}) => {
  const repo = copyDemo();
  for (let i = 1; i <= 11; i++) git(repo, 'branch', `release/2026.${i}`, 'HEAD');
  const pending = await pauseRpc(page, 'commit.containedIn');
  await page.goto(harnessUrl({ repo }));
  const pane = page.getByRole('complementary', { name: 'Commit details' });
  const button = pane.getByRole('button', { name: 'Open all', exact: true });
  const target = graphRow(page, 'Polish dashboard layout');
  await target.click();
  const counts = pane.getByRole('button', { name: '15 branches, 1 tag' });
  let before: Awaited<ReturnType<typeof button.boundingBox>> = null;
  await pending(async () => {
    await expect(button).toBeEnabled();
    await expect(pane.getByText('Finding branches and tags…')).toBeVisible();
    await expect(button).toBeInViewport({ ratio: 1 });
    before = await button.boundingBox();
    await button.hover();
  });
  await expect(counts).toHaveAttribute('aria-expanded', 'false');
  expect(await button.boundingBox()).toEqual(before);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await openedDiffs(page)).at(-1)?.files).toContain('src/dashboard.css');
  await counts.press('Enter');
  await pane.getByRole('button', { name: '9 more' }).click();
  await expect(pane.getByRole('button', { name: 'Go to release/2026.9' })).toBeVisible();
  await expect(button).toBeInViewport({ ratio: 1 });
  await graphRow(page, 'Improve README').click();
  await expect(pane.getByRole('heading', { name: 'Improve README' })).toBeVisible();
  await target.click();
  await expect(counts).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toBeEnabled();
  expect(await button.boundingBox()).toEqual(before);
  await expect(button).toBeInViewport({ ratio: 1 });
});

test('a short panel reveals branch names and full details without covering the file actions', async ({
  page,
}) => {
  const repo = copyDemo();
  const branch = 'release/' + 'long-name-'.repeat(10) + '1';
  git(repo, 'branch', branch, 'HEAD');
  await page.goto(harnessUrl({ repo, theme: 'light-modern' }));
  await graphRow(page, 'Polish dashboard layout').click();
  await page.setViewportSize({ width: 320, height: 240 });
  const pane = page.getByRole('complementary', { name: 'Commit details' });
  const button = (name: string) => pane.getByRole('button', { name, exact: true });
  await button('View changes').click();
  const counts = button('5 branches, 1 tag');
  await expect(counts).toBeInViewport({ ratio: 1 });
  await counts.click();
  await expect(button('Go to main')).toBeInViewport({ ratio: 1 });
  await expect(button(`Go to ${branch}`)).toHaveAttribute('title', `Go to ${branch}`);
  await expect(button('Open all')).toBeInViewport({ ratio: 1 });
  await counts.click();
  await button('Details').press('Enter');
  await expect(pane.getByRole('list', { name: 'Tags at this commit' })).toContainText('Aurora 1.0');
  await expect(pane.getByTitle('Go to parent')).toBeVisible();
  await expect(button('Open all')).toBeInViewport({ ratio: 1 });
  await button('Details').click();
  await expect(counts).toBeInViewport({ ratio: 1 });
});

test('a commit’s details say which branches and tags contain it, and go to them', async ({ page }) => {
  await open(page);
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const containing = details.getByRole('definition');

  // Merged into main: in main (checked out, first), the branches made since, and the release.
  await graphRow(page, 'Validate credentials on submit').click();
  await details.getByRole('button', { name: '5 branches, 1 tag' }).click();
  await expect(details.getByRole('term').filter({ hasText: 'Branches' })).toContainText('5');
  await expect(containing.first().getByRole('button')).toHaveText([
    'main',
    'feature/login',
    'feature/search',
    'origin/main',
    'origin/feature/search',
  ]);
  await expect(containing.nth(1).getByRole('button')).toHaveText(['v1.0.0']);

  // An older commit (found by searching: it is far down) is in both tags, the oldest first;
  // choosing one selects its commit.
  await page.getByRole('textbox', { name: /Search commits/ }).fill('forecast API client');
  await expect(graphRow(page, 'Add forecast API client')).toHaveAttribute('aria-selected', 'true');
  await details.getByRole('button', { name: /branches, 2 tags/ }).click();
  await expect(containing.nth(1).getByRole('button')).toHaveText(['v0.1.0', 'v1.0.0']);
  await containing.nth(1).getByRole('button', { name: 'Go to v1.0.0' }).click();
  await expect(graphRow(page, 'Polish dashboard layout')).toHaveAttribute('aria-selected', 'true');
});

test('an adjacent pair includes the older change and can compare exactly the two snapshots', async ({
  page,
}) => {
  await open(page);
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const button = (name: string) => details.getByRole('button', { name, exact: true });
  const rev = (ref: string) => git(DEMO_REPO, 'rev-parse', ref);
  await graphRow(page, 'Debounce search requests').click();
  await graphRow(page, 'Add city search box').click({ modifiers: ['ControlOrMeta'] });
  const combined = details.getByRole('radio', { name: 'Combined' });
  const individual = details.getByRole('radio', { name: 'Individual edits' });
  const ancestor = details.getByRole('radio', { name: 'Since common ancestor' });
  await expect(button('Selected changes')).toHaveAttribute('aria-pressed', 'true');
  await expect(combined).toBeChecked();
  await expect(ancestor).toHaveCount(0);
  await expect(details).toContainText('Includes both commits');
  await button('Open all').click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({
      base: rev('feature/search~3'),
      target: rev('feature/search~1'),
      files: ['src/search.tsx'],
    });
  await button('Compare').click();
  await expect(combined).toHaveCount(0);
  await expect(individual).toHaveCount(0);
  await expect(details.getByRole('radio', { name: 'Direct difference' })).toBeChecked();
  await button('Open all').click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({
      base: rev('feature/search~2'),
      target: rev('feature/search~1'),
    });
  await button('Swap sides').click();
  await button('Open all').click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({
      base: rev('feature/search~1'),
      target: rev('feature/search~2'),
    });
  await details.getByRole('radio', { name: 'Since common ancestor' }).click();
  await expect(details).toContainText('No differences.');
  await button('Selected changes').click();
  await expect(combined).toBeChecked();
  await combined.press('ArrowRight');
  await expect(individual).toBeChecked();
  await button('Compare').click();
  await expect(ancestor).toBeChecked();
  await expect(details).toContainText('No differences.');
  await button('Selected changes').click();
  await expect(individual).toBeChecked();
  await button('Show changes in search.tsx').click();
  await expect(details).toContainText('2 edits');
  await expect(details).toContainText('Added line 1: export const Search = () => "debounced"');
  await expect(details).toContainText('Added line 1: export const Search = () => null');
  await details.locator('button[data-main]').filter({ hasText: 'search.tsx' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open changes' }).click();
  await page.getByRole('menuitem', { name: /Add city search box/ }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1)?.right)
    .toBe(rev('feature/search~2') + ':src/search.tsx');
  await details.getByRole('button', { name: /Debounce search requests/ }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({
      left: rev('feature/search~2') + ':src/search.tsx',
      right: rev('feature/search~1') + ':src/search.tsx',
    });
});

test('a gapped commit menu separates selected edits from the endpoint snapshots', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Add dark mode toggle').click();
  await graphRow(page, 'Update dependencies').click({ modifiers: ['Control'] });
  const oldest = graphRow(page, 'Polish dashboard layout');
  await oldest.click({ modifiers: ['Control'] });
  await page.getByRole('button', { name: 'Hide details' }).click();
  await oldest.click({ button: 'right' });
  const menu = page.getByRole('menu').first();
  await expect(menu).toContainText('3 commits selected, 1 skipped');
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Review selected changes',
    'Compare endpoints',
    /Copy 3 commit hashes/,
    'Cherry-pick 3 commits onto main',
    'Revert 3 commits',
    'Edit history',
    'Copy 3 commits as a patch',
    'Save as patch file…',
  ]);
  await menu.getByRole('menuitem', { name: 'Review selected changes' }).click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details).toContainText('Only selected edits are shown');
  await expect(details.getByRole('button', { name: 'Selected changes' })).toBeFocused();
  await expect(graphRow(page, 'Improve README')).toHaveAttribute('aria-selected', 'false');
  await oldest.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Compare endpoints' }).click();
  await expect(page.getByRole('tab', { name: /2514fb5b.*4b533950/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(
    page
      .getByRole('tabpanel')
      .getByRole('button', { name: /README\.md/ })
      .first(),
  ).toBeVisible();
});

test('Review selected changes opens a gapped pair in compact details and can be repeated', async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 340 });
  await open(page);
  const tip = graphRow(page, 'Add dark mode toggle');
  await tip.click();
  await graphRow(page, 'Update dependencies').click({ modifiers: ['Control'] });
  for (let attempt = 0; attempt < 2; attempt++) {
    await tip.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await expect(menu).toContainText('2 commits selected, 1 skipped');
    await expect(menu.getByRole('menuitem', { name: 'Compare in a new tab' })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Review selected changes' }).click();
    const details = page.getByRole('complementary', { name: 'Commit details' });
    await expect(details).toContainText('Only selected edits are shown');
    await details.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(details).toContainText('This comparison includes it');
    await details.getByRole('button', { name: 'Back to graph' }).click();
  }
});

test('a gapped pair compares and can fill the gap without switching branches', async ({ page }) => {
  await open(page);
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await graphRow(page, 'Add city search box').click();
  await graphRow(page, 'Show recent searches').click({ modifiers: ['ControlOrMeta'] });
  await expect(details.getByRole('button', { name: 'Compare', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(details).toContainText('skips 1 commit');
  await expect(details.locator('button[data-main]')).toHaveCount(2);
  await details.getByRole('button', { name: 'Selected changes' }).click();
  await expect(details.getByRole('radio', { name: 'Combined' })).toBeDisabled();
  const individual = details.getByRole('radio', { name: 'Individual edits' });
  await individual.press('ArrowLeft');
  await expect(individual).toBeChecked();
  await expect(details).toContainText('Only selected edits are shown');
  await details.getByRole('button', { name: 'Select all 3 and combine' }).click();
  await expect(details.getByRole('radio', { name: 'Combined' })).toBeChecked();
  await expect(graphRow(page, 'Debounce search requests')).toHaveAttribute('aria-selected', 'true');
  await expect(details).toContainText('3 commits selected');
  await expect(details).toContainText('Includes all 3 commits');
  await details.getByRole('button', { name: 'Compare', exact: true }).click();
  await details.getByRole('button', { name: 'Choose “From” commit' }).click();
  await page.getByRole('option', { name: /Debounce search requests/ }).click();
  await expect(details.locator('button[data-main]')).toHaveCount(1);
  await expect(details.locator('button[data-main]')).toContainText('recent.ts');
});

test('branch tips compare, scattered selections show paths and only first parents combine', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1150, height: 670 });
  await open(page);
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const combined = details.getByRole('radio', { name: 'Combined' });
  const changes = details.getByRole('button', { name: 'Selected changes' });
  const more = async (text: string) => graphRow(page, text).click({ modifiers: ['ControlOrMeta'] });
  await graphRow(page, 'Add dark mode toggle').click();
  await more('Show recent searches');
  await expect(combined).toHaveCount(0);
  await details.getByRole('radio', { name: 'Since common ancestor' }).click();
  await expect(details.locator('button[data-main]').filter({ hasText: 'theme.ts' })).toBeVisible();
  await expect(details.locator('button[data-main]').filter({ hasText: 'recent.ts' })).toHaveCount(0);
  await more('Debounce search requests');
  await expect(changes).toHaveAttribute('aria-pressed', 'true');
  await expect(combined).toBeDisabled();
  await expect(details.getByRole('radio', { name: 'Individual edits' })).toBeChecked();
  await expect(details.locator('button[data-main]')).toHaveCount(3);
  await graphRow(page, "Merge branch 'hotfix/timezone'").click();
  await more('Fix timezone offset in daily view');
  await changes.click();
  await expect(combined).toBeDisabled();
  await graphRow(page, "Merge branch 'hotfix/timezone'").click();
  await more("Merge branch 'feature/login'");
  await expect(combined).toBeChecked();
  await expect(details).toContainText('relative to the first parent');
});

test('a mixed menu separates working tree comparison from commit-only actions', async ({ page }) => {
  await open(page);
  const worktree = graphRow(page, 'Uncommitted changes');
  const older = graphRow(page, 'Improve README');
  const menu = page.getByRole('menu').first();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await worktree.click();
  await older.click({ modifiers: ['ControlOrMeta'] });
  await worktree.click({ button: 'right' });
  await expect(menu).toContainText('1 commit and working tree');
  await expect(menu.getByText('Commit only', { exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText(['Compare with working tree', 'Copy']);
  await menu.getByRole('menuitem', { name: 'Compare with working tree' }).click();
  const comparison = {
    base: git(DEMO_REPO, 'rev-parse', 'HEAD~1'),
    target: 'WORKTREE',
    files: expect.arrayContaining(['src/theme.ts', 'NOTES.md', 'src/dashboard.css']),
  };
  await expect.poll(async () => (await openedDiffs(page)).at(-1)).toMatchObject(comparison);
  await graphRow(page, 'Add dark mode toggle').click({ modifiers: ['ControlOrMeta'] });
  await older.click({ button: 'right' });
  await expect(menu).toContainText('2 commits and working tree');
  await expect(menu.getByText('Commits only', { exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Review selected changes',
    'Compare oldest with working tree',
    /Copy 2 commit hashes/,
    'Cherry-pick 2 commits onto main',
    'Revert 2 commits',
    'Edit history',
    'Copy 2 commits as a patch',
    'Save as patch file…',
  ]);
  await menu.getByRole('menuitem', { name: 'Edit history' }).hover();
  await expect(page.getByRole('menuitem', { name: 'Squash 2 commits…' })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Compare oldest with working tree' }).click();
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(2);
  await expect.poll(async () => (await openedDiffs(page)).at(-1)).toMatchObject(comparison);
  await page.setViewportSize({ width: 520, height: 340 });
  await expect(details).toContainText('Working tree, 2 commits');
  await worktree.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Review selected changes' }).click();
  await expect(details.getByRole('button', { name: 'Selected changes' })).toBeFocused();
  await expect(details).toContainText('Includes 2 commits and tracked working tree changes');
});

test('working tree stays on the right and a longer chain includes its edits', async ({ page }) => {
  await open(page);
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await graphRow(page, 'Uncommitted changes').click();
  await graphRow(page, 'Add dark mode toggle').click({ modifiers: ['Shift'] });
  await expect(details.getByRole('button', { name: 'Compare', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(details.getByRole('button', { name: 'Swap sides' })).toHaveCount(0);
  await expect(details.locator('button[data-main]')).toHaveCount(2);
  await expect(details.getByRole('radiogroup', { name: 'Comparison' })).toHaveCount(0);
  await details.getByRole('button', { name: 'Selected changes' }).click();
  await expect(details.getByRole('radio', { name: 'Combined' })).toBeChecked();
  await expect(details.locator('button[data-main]')).toHaveCount(3);
  await graphRow(page, 'Improve README').click({ modifiers: ['ControlOrMeta'] });
  await expect(details.getByRole('radio', { name: 'Combined' })).toBeChecked();
  await details.getByRole('button', { name: 'Open all' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({
      base: git(DEMO_REPO, 'rev-parse', 'HEAD~2'),
      target: 'WORKTREE',
      files: expect.arrayContaining(['src/theme.ts', 'README.md', 'NOTES.md', 'src/dashboard.css']),
    });
  await details.getByRole('radio', { name: 'Individual edits' }).click();
  await expect(details.locator('button[data-main]')).toHaveCount(4);
});

test('a filter cannot silently include a hidden commit in Combined', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Use regular expressions' }).click();
  await page.getByRole('textbox', { name: /Search commits/ }).fill('city|recent');
  await page.getByRole('radio', { name: /Filter/ }).click();
  await expect(graphRows(page)).toHaveCount(2);
  await graphRow(page, 'Add city search box').click();
  await graphRow(page, 'Show recent searches').click({ modifiers: ['Shift'] });
  await graphRow(page, 'Show recent searches').click({ button: 'right' });
  await expect(page.getByRole('menu')).toContainText('2 commits selected, hidden commits');
  await page.keyboard.press('Escape');
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('button', { name: 'Compare', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await details.getByRole('button', { name: 'Selected changes' }).click();
  await expect(details.getByRole('radio', { name: 'Combined' })).toBeDisabled();
  await expect(details.getByRole('button', { name: /and combine/ })).toHaveCount(0);
});

test('a revert leaves no net changes, and a range including the root starts empty', async ({ page }) => {
  const repo = fixtureDir('log');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  for (const [name, content] of [
    ['Initial import', 'hello'],
    ['Add greeting', 'hello there'],
    ['Undo greeting', 'hello'],
  ] as const) {
    writeFileSync(join(repo, 'message.txt'), content + '\n');
    git(repo, 'add', 'message.txt');
    git(repo, 'commit', '-m', name);
  }
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Undo greeting').click();
  await graphRow(page, 'Add greeting').click({ modifiers: ['Shift'] });
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details).toContainText('No net changes.');
  await details.getByRole('button', { name: 'See individual edits' }).click();
  await expect(details).toContainText('2 edits');
  await graphRow(page, 'Initial import').click({ modifiers: ['ControlOrMeta'] });
  await expect(details).toContainText('Empty tree');
  await details.getByRole('button', { name: 'Open all' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({
      target: git(repo, 'rev-parse', 'HEAD'),
      files: ['message.txt'],
    });
  expect((await openedDiffs(page)).at(-1)?.base).toBeUndefined();
});

test('a changed file opens as it is now, from a commit or a range; one not in the working tree says so', async ({
  page,
}) => {
  await open(page);
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const menu = page.getByRole('menu');
  const items = menu.getByRole('menuitem');

  await graphRow(page, 'Update dependencies').click();
  await fileButton(details, /forecast\.ts/).click({ button: 'right' });
  // Between the changes the row opens and the version of the commit.
  await expect(items.nth(0)).toHaveText('Open changes');
  await expect(items.nth(1)).toHaveText('Open file');
  await expect(items.nth(2)).toHaveText('Open this version');
  await items.nth(1).hover();
  await expect(page.getByText('As it is now, in the working tree', { exact: true })).toBeVisible();
  await items.nth(1).click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({ title: 'open src/forecast.ts', right: 'WORKTREE:src/forecast.ts' });

  // The range's file is on feature/search only: the checked-out branch has no such file.
  await graphRow(page, 'Show recent searches').click();
  await graphRow(page, 'Add city search box').click({ modifiers: ['Shift'] });
  await expect(details).toContainText('3 commits selected');
  await details.locator('button[data-main]').filter({ hasText: 'recent.ts' }).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Open file' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not open the file' })).toContainText(
    'src/recent.ts is not in the working tree',
  );
  expect((await openedDiffs(page)).at(-1)).toMatchObject({ title: 'open src/forecast.ts' });
});

test('search highlights matches and can filter the graph down to them', async ({ page }) => {
  await open(page);
  const search = page.getByRole('textbox', { name: /Search commits/ });
  await search.fill('search');
  await expect(page.getByText(/^3$/)).toBeVisible();

  await page.getByRole('radio', { name: /Filter/ }).click();
  await expect(graphRows(page)).toHaveCount(3);
  // The graph can shorten the words before the match to keep it in sight.
  const first = graphRows(page).and(page.locator('[data-row="0"]'));
  await expect(first.locator('[data-lf-key="refs/heads/feature/search"]')).toBeVisible();
  await expect(first.locator('[class*="subject"] mark')).toHaveText('search');

  // Author shorthand.
  await search.fill('@dubois');
  await expect(graphRows(page)).toHaveCount(3);
  await expect(graphRow(page, 'Try vector tiles')).toBeVisible();
});

test('a branch pill opens a comparison with the current branch', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: /Compare with main/ }).click();
  await expect(page.getByRole('tab', { name: /main compared with feature\/search/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const panel = page.getByRole('tabpanel', { name: /main compared with feature\/search/ });
  await expect(panel).toContainText('Only in feature/search');
  await expect(fileButton(panel, /recent\.ts/)).toBeVisible();

  // The graph inside a comparison uses the same menu, even after returning to the file list.
  await graphRow(page, 'Add city search box').click();
  const tip = graphRow(page, 'Show recent searches');
  await tip.click({ modifiers: ['Control'] });
  await panel.getByRole('button', { name: 'Back to the comparison' }).click();
  await tip.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Review selected changes' }).click();
  await expect(panel.getByRole('button', { name: 'Selected changes' })).toBeFocused();
  await expect(panel).toContainText('Only selected edits are shown');
});

test('the commit menu opens the history from a commit in a new tab', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Show history from here/ }).click();
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(4);
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Polish dashboard layout')).toBeVisible();
  // History from that commit: later commits are not in this view.
  await expect(page.getByRole('tabpanel')).not.toContainText('Add dark mode toggle');
});

test('menus work from the keyboard: arrows move, Escape closes and gives focus back', async ({ page }) => {
  await open(page);
  await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[data-active="true"]')).toHaveCount(1);

  // Escape closes only the menu: the graph keeps its selection and gets focus back.
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  const grid = page.getByRole('tabpanel').getByRole('grid');
  await expect(grid).toBeFocused();
  await expect(graphRow(page, 'Polish dashboard layout')).toHaveAttribute('aria-selected', 'true');

  // Shift+F10 (or the menu key) opens the same menu at the selected commit.
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
});

test('Ctrl+Z stays with text boxes and the history editor: only the graph lets it undo git', async ({
  page,
  request,
}) => {
  await open(page);
  const focus = async () => {
    const response = await request.get(debugUrl(page, 'focus'));
    return (await response.json()) as { focused: boolean; graphFocused: boolean } | null;
  };
  await graphRow(page, 'Update dependencies').click();
  await expect.poll(focus).toEqual({ focused: true, graphFocused: true });

  await page.getByRole('textbox', { name: /Search commits/ }).click();
  await expect.poll(focus).toEqual({ focused: true, graphFocused: false });

  // The history editor has an undo of its own.
  await graphRow(page, 'Update dependencies').click();
  await expect.poll(focus).toEqual({ focused: true, graphFocused: true });
  await graphRow(page, 'Improve README').click({ modifiers: ['ControlOrMeta'] });
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Squash 2 commits/ }).click();
  await historyEditor(page)
    .getByRole('listbox', { name: 'Commits, newest first' })
    .getByText('Add dark mode toggle')
    .click();
  await expect.poll(focus).toEqual({ focused: true, graphFocused: false });
});
