import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, subjects } from './support';

test.use({ reducedMotion: 'reduce' });

/**
 * main's own last commit, "Add dark mode toggle", sits on `lower` (two commits main shares with
 * no one else). Rebased onto feature/search, main has three commits to replay, or one: the one
 * after `lower`.
 */
function stacked(): string {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'lower', 'main~1');
  return repo;
}

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** The editor's rows with their actions, newest first ("Pick: Add dark mode toggle"). */
const arrangement = (editor: Locator) =>
  editor
    .getByRole('option')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')!.split(' · ')[0]));

/** The review of a plain rebase of main onto feature/search. */
async function review(page: Page): Promise<Locator> {
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Rebase main onto feature/search');
  return sheet;
}

test('changing the target in a rebase review keeps the selected branch distinct from a tag', async ({
  page,
}) => {
  const repo = stacked();
  // Give the new target its own commit so its pill cannot shorten the one review() clicks.
  git(repo, 'branch', 'release', 'feature/search~1');
  git(repo, 'tag', 'release', 'HEAD');
  await open(page, repo);
  const sheet = await review(page);
  await sheet.getByTitle('Rebase onto another branch or revision').click();
  const picker = page.getByRole('dialog', { name: 'Rebase onto', exact: true });
  await picker.getByRole('combobox').fill('release');
  await picker.getByRole('option', { name: /^release/ }).click();
  await expect(sheet).toContainText('Rebase main onto branch release');
  await expect(sheet).toContainText('refs/heads/release');
});

test('the review of a rebase chooses the branch it starts after, and Undo puts it back', async ({ page }) => {
  const repo = stacked();
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  const sheet = await review(page);

  // Every commit feature/search lacks, unless a branch main was built on says where to start.
  const choices = sheet.getByRole('radiogroup', { name: 'Commits' });
  await expect(choices.getByRole('radio', { name: 'All since feature/search · 3' })).toBeChecked();
  await expect(sheet).toContainText('Every commit feature/search lacks is replayed.');
  await choices.getByRole('radio', { name: 'After lower · 1' }).click();
  await expect(sheet).toContainText(
    'Only the 1 commit after lower is replayed: the 2 commits before it are left out.',
  );
  await expect(sheet).toContainText('--onto refs/heads/feature/search lower');
  // The commits, with the line where the rebase starts.
  const list = sheet.getByRole('listbox');
  await expect(list.getByRole('option', { selected: true })).toHaveAccessibleName('Add dark mode toggle');
  await expect(list.getByRole('option', { name: 'Improve README, left out' })).toBeVisible();
  await sheet.locator('[data-primary]').click();

  await expect(sheet).toBeHidden();
  await expect.poll(() => subjects(repo, 2)).toEqual(['Add dark mode toggle', 'Show recent searches']);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('any commit can be chosen as the oldest one to replay', async ({ page }) => {
  const repo = stacked();
  await open(page, repo);
  const sheet = await review(page);
  await sheet.getByRole('radio', { name: 'Choose…' }).click();
  const list = sheet.getByRole('listbox');
  await expect(list.getByRole('option')).toHaveCount(3);
  await list.getByRole('option', { name: 'Improve README' }).click();
  await expect(sheet).toContainText('Only the 2 commits after');
  await expect(list.getByRole('option', { name: 'Update dependencies, left out' })).toBeVisible();
  // The oldest of all: everything is replayed again, as git does on its own.
  await list.getByRole('option', { name: 'Update dependencies, left out' }).click();
  await expect(list.getByRole('option', { selected: true })).toHaveAccessibleName('Update dependencies');
  await expect(sheet).not.toContainText('--onto');
  // The list stays open to choose from, until all of them are asked for by name.
  await sheet.getByRole('radio', { name: 'All since feature/search · 3' }).click();
  await expect(list).toBeHidden();
});

test('arranging the commits keeps the start, which the editor can move too', async ({ page }) => {
  const repo = stacked();
  await open(page, repo);
  const sheet = await review(page);
  await sheet.getByRole('radio', { name: 'After lower · 1' }).click();
  await expect(sheet).toContainText('--onto refs/heads/feature/search lower');
  await sheet.getByRole('button', { name: 'Arrange commits first…' }).click();

  const editor = page.getByRole('region', { name: 'Rebase main onto feature/search' });
  await expect.poll(() => arrangement(editor)).toEqual(['Pick: Add dark mode toggle']);
  await expect(editor).toContainText('starts after lower: 2 older commits left out');
  // The older ones come back, and go again from a commit's own menu.
  await editor.getByRole('button', { name: 'Include them' }).click();
  await expect
    .poll(() => arrangement(editor))
    .toEqual(['Pick: Add dark mode toggle', 'Pick: Improve README', 'Pick: Update dependencies']);
  await editor
    .getByRole('option', { name: /^Pick: Update dependencies/ })
    .locator('[data-chip]')
    .click();
  await page.getByRole('menuitem', { name: 'Leave out this commit and older ones' }).click();
  await expect
    .poll(() => arrangement(editor))
    .toEqual(['Pick: Add dark mode toggle', 'Pick: Improve README']);
  await expect(editor).toContainText('1 older commit left out');
  await editor.getByRole('tab', { name: 'Git commands' }).click();
  await expect(editor).toContainText('--onto refs/heads/feature/search');
  await editor.getByRole('button', { name: /^Rebase/ }).click();

  await expect(editor).toBeHidden();
  expect(subjects(repo, 3)).toEqual(['Add dark mode toggle', 'Improve README', 'Show recent searches']);
});
