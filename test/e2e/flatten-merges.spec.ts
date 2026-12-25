import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { OWN_CHANGE as OWN, OWN_FILE as FILE, withMerge } from './mergeFixture';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, historyEditor, openedDiffs, planRow, subjects } from './support';

/*
 * Editing history past merges, and rebases that lay merges out in a straight line: what a merge
 * changed itself is a commit of its own there, and nothing gets lost unnoticed.
 */

// High enough for every note below the list (a short editor folds them into one line).
test.use({ viewport: { width: 1280, height: 640 }, reducedMotion: 'reduce' });

/** The commits of feature/search, newest first. */
const SEARCH = ['Show recent searches', 'Debounce search requests', 'Add city search box'];

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** Picks an entry of a commit's Edit history menu. */
async function edit(page: Page, commit: string, entry: string): Promise<void> {
  await graphRow(page, commit).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: entry }).click();
  await expect(historyEditor(page)).toBeVisible();
}

const files = (repo: string, rev = 'HEAD') => git(repo, 'rev-parse', `${rev}^{tree}`);
const merges = (repo: string, range: string) => git(repo, 'rev-list', '--count', '--merges', range);
const apply = (editor: Locator) => editor.getByRole('button', { name: /^Apply/ }).click();

/** The editor's rows with their actions, newest first. */
const arrangement = (editor: Locator) =>
  editor
    .getByRole('option')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')!.split(' · ')[0]));

test('editing past a merge lays it out in a straight line and keeps every file', async ({ page }) => {
  const { repo, head, merge } = withMerge();
  await open(page, repo);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: 'Edit main from here…' }).hover();
  await expect(page.getByText('Flattens the merge after it into a straight line')).toBeVisible();
  await page.getByRole('menuitem', { name: 'Edit main from here…' }).click();

  const editor = historyEditor(page);
  await expect
    .poll(() => arrangement(editor))
    .toEqual([
      'Pick: Limit the search results',
      `Pick: ${OWN}`,
      ...SEARCH.map((subject) => `Pick: ${subject}`),
      'Pick: Add dark mode toggle',
      'Pick: Improve README',
    ]);
  await expect(editor.getByTitle('6 commits and 1 merge become 7, in a straight line')).toHaveText(
    /^6 commits,\s*1 merge\s*7$/,
  );
  await expect(editor.getByText('Same files as now')).toBeVisible();
  // The row goes by the merge and the file it changed.
  const own = planRow(page, OWN);
  await expect(own).toContainText('session.ts');
  await expect(own).toContainText(merge.slice(0, 8));
  await expect(own).toHaveAccessibleName(
    new RegExp(`changed in the merge ${merge.slice(0, 8)}: session\\.ts`),
  );
  await expect(editor).toContainText(
    `What the merge itself changed in ${FILE} is kept as a commit of its own.`,
  );
  await editor.getByRole('tab', { name: /^Result/ }).click();
  await expect(editor).toContainText(`${FILE}+1−0`);

  await apply(editor);
  await expect(editor).toBeHidden();
  expect(subjects(repo, 7)).toEqual([
    'Limit the search results',
    OWN,
    ...SEARCH,
    'Add dark mode toggle',
    'Improve README',
  ]);
  expect(files(repo)).toBe(files(repo, head));
  expect(merges(repo, `${head}..HEAD`)).toBe('0');
  expect(git(repo, 'show', '--name-only', '--format=%an', 'HEAD~1')).toBe(`Test\n\n${FILE}`);
  const toast = page.getByRole('status').filter({ hasText: 'Edited history of main' });
  await expect(toast).toContainText('6 commits and 1 merge became 7.');
  await expect(toast).toContainText('Every file is the same as before.');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('leaving out what a merge changed is said, and taken back with Keep it', async ({ page }) => {
  const { repo, head, merge } = withMerge();
  await open(page, repo);
  await edit(page, 'Improve README', 'Edit main from here…');
  const editor = historyEditor(page);
  await expect(editor.getByText('Same files as now')).toBeVisible();
  await planRow(page, OWN).click();
  await page.keyboard.press('d');

  const left = editor.getByRole('button', { name: '1 change left out' });
  await expect(left).toBeVisible();
  await expect(editor).toContainText(`Left out: “${OWN}” (${FILE}). No other commit has that change.`);
  // The state selects the row it is about.
  await planRow(page, 'Improve README').click();
  await left.click();
  await expect(planRow(page, OWN)).toHaveAttribute('aria-selected', 'true');
  await editor.getByRole('button', { name: 'Show the change' }).click();
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(1);
  const [diff] = await openedDiffs(page);
  expect(diff).toMatchObject({ title: OWN, files: [FILE] });
  // From the merge as git makes it: its files are the merge's but for that one change.
  expect(git(repo, 'diff', '--name-only', diff!.target!, merge)).toBe('');
  expect(git(repo, 'diff', '--name-only', diff!.base!, merge)).toBe(FILE);

  await editor.getByRole('button', { name: 'Keep it' }).click();
  await expect(editor.getByText('Same files as now')).toBeVisible();
  await expect(editor.getByText('Left out:')).toBeHidden();
  // The keys are back on the list: dropped again, and applied like that.
  await page.keyboard.press('d');
  await expect(left).toBeVisible();
  await apply(editor);
  await expect(editor).toBeHidden();
  expect(git(repo, 'diff', '--name-only', head, 'HEAD')).toBe(FILE);
  await expect(page.getByRole('status').filter({ hasText: 'Edited history of main' })).toContainText(
    `${FILE} is not as before.`,
  );
});

test('what a merge changed can be folded into the commit below it', async ({ page }) => {
  const { repo, head } = withMerge();
  await open(page, repo);
  await edit(page, 'Improve README', 'Edit main from here…');
  const editor = historyEditor(page);
  await planRow(page, OWN).click();
  await page.keyboard.press('f');
  await expect(editor).toContainText(`What the merge itself changed in ${FILE} goes into “${SEARCH[0]}”.`);
  await expect(editor.getByText('Same files as now')).toBeVisible();
  await apply(editor);
  await expect(editor).toBeHidden();
  expect(subjects(repo, 6)).toEqual([
    'Limit the search results',
    ...SEARCH,
    'Add dark mode toggle',
    'Improve README',
  ]);
  expect(files(repo)).toBe(files(repo, head));
  expect(git(repo, 'show', '--name-only', '--format=', 'HEAD~1').split('\n')).toContain(FILE);
});

test('a commit that a merge brought in is reworded with F2', async ({ page }) => {
  const { repo, head } = withMerge();
  await open(page, repo);
  await graphRow(page, 'Debounce search requests').click();
  await page.keyboard.press('F2');
  const editor = historyEditor(page);
  const message = editor.getByRole('textbox', { name: 'Commit message' });
  await expect(message).toHaveValue('Debounce search requests');
  // It starts before the merge: what was on main by then stays as it is.
  await expect(editor).toContainText('4 commits, 1 merge');
  await expect(editor).toContainText('Add dark mode toggle — stays as it is');
  await message.fill('Wait before each search');
  await expect(editor.getByText('Same files as now')).toBeVisible();
  await apply(editor);
  await expect(editor).toBeHidden();
  expect(subjects(repo, 6)).toEqual([
    'Limit the search results',
    OWN,
    SEARCH[0],
    'Wait before each search',
    SEARCH[2],
    'Add dark mode toggle',
  ]);
  expect(files(repo)).toBe(files(repo, head));
});

test('commits fold into one another across a merge', async ({ page }) => {
  const { repo, head } = withMerge();
  await open(page, repo);
  // Its parent is the merge: nothing to fold into.
  await graphRow(page, 'Limit the search results').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  const parent = page.getByRole('menuitem', { name: 'Squash into parent…' });
  await expect(parent).toBeDisabled();
  await parent.hover();
  await expect(page.getByText(/^Its parent \w{8} is a merge: a commit folds into a commit$/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // A commit of the merged branch goes into its own parent, wherever that ends up.
  await edit(page, 'Show recent searches', 'Fixup into parent…');
  const editor = historyEditor(page);
  await expect(editor.getByText('Same files as now')).toBeVisible();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await editor.getByRole('button', { name: 'Discard' }).click();
  await expect(editor).toBeHidden();

  // Two commits on either side of the merge.
  await graphRow(page, 'Limit the search results').click();
  await graphRow(page, 'Improve README').click({ modifiers: ['Control'] });
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  const squash = page.getByRole('menuitem', { name: /^Fixup 1 into the oldest/ });
  await squash.hover();
  await expect(page.getByText('Flattens the merge after them into a straight line')).toBeVisible();
  await squash.click();
  await expect(planRow(page, 'Limit the search results')).toContainText('Fixup');
  await expect(editor.getByText('Same files as now')).toBeVisible();
  await apply(editor);
  await expect(editor).toBeHidden();
  expect(subjects(repo, 6)).toEqual([OWN, ...SEARCH, 'Add dark mode toggle', 'Improve README']);
  expect(files(repo)).toBe(files(repo, head));
});

test('an edit after a merge can take the merge in', async ({ page }) => {
  const { repo, merge } = withMerge();
  await open(page, repo);
  await edit(page, 'Limit the search results', 'Edit main from here…');
  const editor = historyEditor(page);
  await expect(editor).toContainText("Merge branch 'feature/search' — stays as it is");
  await expect(editor.getByText('Same files as now')).toBeHidden();
  await editor.getByRole('button', { name: `Include the merge ${merge.slice(0, 8)}` }).click();
  await expect(editor).toContainText('4 commits, 1 merge');
  await expect
    .poll(() => arrangement(editor))
    .toEqual(['Pick: Limit the search results', `Pick: ${OWN}`, ...SEARCH.map((s) => `Pick: ${s}`)]);
  await expect(editor.getByText('Same files as now')).toBeVisible();
  // It can be applied as it is, but nothing was arranged: Cancel does not ask.
  await expect(editor.getByRole('button', { name: /^Apply/ })).toBeEnabled();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor).toBeHidden();
});

test('a merge that changed no file itself is flattened without a warning', async ({ page }) => {
  const { repo, head } = withMerge({ own: false });
  await open(page, repo);
  await edit(page, 'Improve README', 'Edit main from here…');
  const editor = historyEditor(page);
  await expect(editor).toContainText('6 commits, 1 merge');
  await expect(editor.getByText('Same files as now')).toBeVisible();
  await expect(editor).toContainText('It changed no file itself.');
  await expect(planRow(page, OWN)).toHaveCount(0);
  // (Its commits are pushed already, which is worth a warning; the merge is not.)
  await expect(editor.locator('[data-level="warning"]').filter({ hasText: /merge|Left out/ })).toHaveCount(0);
  await apply(editor);
  await expect(editor).toBeHidden();
  expect(files(repo)).toBe(files(repo, head));
});

test('conflicts resolved in a merge are predicted when it is flattened', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  // feature/search and main both change the same line; the merge takes both.
  const file = join(repo, 'README.md');
  const readme = readFileSync(file, 'utf8');
  git(repo, 'checkout', '-q', 'feature/search');
  writeFileSync(file, 'Search first\n');
  git(repo, 'commit', '-qam', 'Describe the search');
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(file, 'Forecasts first\n');
  git(repo, 'commit', '-qam', 'Describe the forecasts');
  expect(() => git(repo, 'merge', '-q', 'feature/search')).toThrow();
  writeFileSync(file, `Search and forecasts\n${readme}`);
  git(repo, 'commit', '-qam', "Merge branch 'feature/search'");
  await open(page, repo);
  await edit(page, 'Describe the forecasts', 'Edit main from here…');
  const editor = historyEditor(page);
  await expect(editor.getByRole('button', { name: /^Conflict at / })).toBeVisible();
  await expect(editor).toContainText('is expected to conflict in README.md');
  // Now that it is known which: not also that they might.
  await expect(editor.getByText('They can come back')).toBeHidden();
});

/** Opens the review of a rebase onto a commit from before the merge. */
async function quickRebase(page: Page) {
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Rebase main onto here' }).click();
  const sheet = page.getByRole('dialog');
  const keep = sheet.getByRole('checkbox', {
    name: 'Keep what the merge itself changed, as a commit of its own',
  });
  return { sheet, keep };
}

test('a quick rebase keeps what a merge changed', async ({ page }) => {
  const { repo, head } = withMerge();
  await open(page, repo);
  const { sheet, keep } = await quickRebase(page);
  await expect(keep).toBeChecked();
  await expect(sheet).toContainText(FILE);
  await expect(sheet).toContainText('Every file ends up as it is now.');
  await sheet.getByRole('button', { name: `Show the change: ${OWN}` }).click();
  await expect.poll(async () => (await openedDiffs(page)).map((diff) => diff.files)).toEqual([[FILE]]);

  // With the merge kept there is nothing to choose.
  const keepMerge = sheet.getByRole('checkbox', { name: /^Keep the merge commit/ });
  await keepMerge.check();
  await expect(keep).toHaveCount(0);
  await keepMerge.uncheck();
  await expect(keep).toBeChecked();
  await expect(sheet).toContainText('Every file ends up as it is now.');
  await sheet.locator('[data-primary]').click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => subjects(repo, 2)).toEqual(['Limit the search results', OWN]);
  expect(files(repo)).toBe(files(repo, head));
  expect(merges(repo, `${head}..HEAD`)).toBe('0');
  await expect(page.getByRole('status').filter({ hasText: 'Rebased main' })).toContainText(
    'Every file is the same as before.',
  );
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('a quick rebase leaves out what a merge changed when told to, and says so', async ({ page }) => {
  const { repo, head } = withMerge();
  await open(page, repo);
  const { sheet, keep } = await quickRebase(page);
  await keep.uncheck();
  await expect(sheet).toContainText(`Left out: “${OWN}” (${FILE}). No other commit has that change.`);
  await expect(sheet.getByText('Every file ends up as it is now.')).toBeHidden();
  await keep.check();
  await expect(sheet).toContainText('Every file ends up as it is now.');
  await keep.uncheck();
  await expect(sheet).toContainText('Left out:');
  await sheet.locator('[data-primary]').click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'diff', '--name-only', head, 'HEAD')).toBe(FILE);
});

test('in a narrow editor the count, the state and the file still show', async ({ page }) => {
  const { repo } = withMerge();
  await page.setViewportSize({ width: 1000, height: 700 });
  await open(page, repo);
  await edit(page, 'Improve README', 'Edit main from here…');
  const editor = historyEditor(page);
  await expect(editor.getByText('Same files as now')).toBeVisible();
  for (const width of [620, 400]) {
    await page.setViewportSize({ width, height: 700 });
    // "6 1 7", with icons between the numbers; the words are in the tooltip.
    const count = editor.getByTitle('6 commits and 1 merge become 7, in a straight line');
    await expect(count.getByText('commits')).toBeHidden();
    await expect(count.locator('.codicon-git-merge')).toBeVisible();
    const tag = planRow(page, OWN).getByText('session.ts', { exact: true });
    await expect(tag).toBeVisible();
    expect(await tag.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
});

test('a commit folded into one that it undoes: the stop is predicted, and says how to go on', async ({
  page,
}) => {
  // The last commit is taken back by one after it.
  const { repo } = withMerge();
  git(repo, 'revert', '--no-edit', 'HEAD');
  const undo = git(repo, 'rev-parse', '--short=8', 'HEAD');
  const before = files(repo);
  await open(page, repo);
  await edit(page, 'Improve README', 'Edit main from here…');
  const editor = historyEditor(page);
  await planRow(page, 'Revert').click();
  await page.keyboard.press('f');
  await expect(editor.getByRole('button', { name: `Stops at ${undo}` })).toBeVisible();
  await expect(editor.getByRole('option', { name: /Revert.*git stops here/ })).toBeVisible();
  await apply(editor);

  await expect(page.getByText(`Stopped at ${undo}`).first()).toBeVisible();
  await expect(page.getByText(/undoes all of the commit below it/).first()).toBeVisible();
  // Continue leaves an empty commit there; Skip, offered beside it, leaves this one out.
  await expect(page.getByRole('button', { name: 'Skip', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).first().click();
  await expect.poll(() => git(repo, 'status', '--short', '--branch')).not.toContain('no branch');
  // Every file is as before: the two that undo each other are one empty commit.
  expect(files(repo)).toBe(before);
  expect(git(repo, 'diff', '--name-only', 'HEAD~1', 'HEAD')).toBe('');
});

test('Skip at such a stop leaves the commit out, and the one below it as it was', async ({ page }) => {
  const { repo, head } = withMerge();
  git(repo, 'revert', '--no-edit', 'HEAD');
  await open(page, repo);
  await edit(page, 'Improve README', 'Edit main from here…');
  await planRow(page, 'Revert').click();
  await page.keyboard.press('f');
  await expect(historyEditor(page).getByRole('button', { name: /^Stops at/ })).toBeVisible();
  await apply(historyEditor(page));
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  // Leaving a commit out is reviewed first.
  const review = page.getByRole('dialog');
  await expect(review).toContainText('Leaves out a commit');
  await review.locator('[data-primary]').click();
  await expect.poll(() => git(repo, 'status', '--short', '--branch')).not.toContain('no branch');
  expect(files(repo)).toBe(files(repo, head));
  expect(subjects(repo, 1)).toEqual(['Limit the search results']);
});
