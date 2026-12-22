import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect as baseExpect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, subjects } from './support';

test.use({ reducedMotion: 'reduce' });
// A test changes a form several times (each change plans the operation anew), runs it, then
// concludes or undoes it: on a busy machine that takes more than the usual half minute.
test.describe.configure({ timeout: 90_000 });
const expect = baseExpect.configure({ timeout: 20_000 });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** Opens the review of merging `branch` (a branch label in the graph) into main. */
async function mergeSheet(page: Page, row: string, branch: string) {
  await graphRow(page, row).getByText(branch, { exact: true }).click();
  await page.getByRole('menuitem', { name: `Merge ${branch} into main` }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: `Merge ${branch} into main` })).toBeVisible();
  return sheet;
}

test('a merge stops before committing when asked under More options, and is concluded from the banner', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  const sheet = await mergeSheet(page, 'Show recent searches', 'feature/search');

  // The common path is as it was: nothing new until More options is opened.
  const stop = sheet.getByRole('checkbox', { name: 'Stop before committing' });
  await expect(stop).toHaveCount(0);
  await expect(sheet.getByRole('radiogroup', { name: 'On a conflict' })).toHaveCount(0);
  await expect(sheet.getByRole('checkbox', { name: 'Merge anyway' })).toHaveCount(0);
  const more = sheet.getByRole('button', { name: 'More options' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(stop).not.toBeChecked();
  await expect(stop).toHaveAccessibleDescription(/The merge is left in progress with its result staged/);
  // The sides are named by their branches.
  const conflict = sheet.getByRole('radiogroup', { name: 'On a conflict' });
  await expect(conflict.getByRole('radio', { name: 'Keep main’s lines' })).toBeVisible();
  await expect(conflict.getByRole('radio', { name: 'Keep feature/search’s lines' })).toBeVisible();

  await stop.check();
  await expect(sheet).toContainText('merge --no-ff --no-commit feature/search');
  await expect(sheet).toContainText('a fast-forward leaves nothing to stop before');
  await expect(sheet).toContainText('the merge stays in progress, its result staged');
  // A fast-forward has no commit to stop before: the options go with it, and come back unchosen.
  await sheet.getByRole('radio', { name: 'Fast-forward' }).click();
  await expect(more).toHaveCount(0);
  await expect(sheet).not.toContainText('--no-commit');
  await sheet.getByRole('radio', { name: 'Default' }).click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(stop).not.toBeChecked();
  await stop.check();
  await expect(sheet).toContainText('--no-commit');
  await sheet.getByRole('button', { name: 'Merge', exact: true }).click();

  const banner = page.getByRole('region', { name: 'Operation in progress' });
  await expect(banner).toContainText('Merging feature/search into main');
  await expect(banner).toContainText('ready to continue');
  await expect(page.getByRole('status')).toContainText('Stopped before committing');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'status', '--porcelain')).toBe('A  src/recent.ts\nA  src/search.tsx');
  expect(existsSync(join(repo, '.git', 'MERGE_HEAD'))).toBe(true);

  await banner.getByRole('button', { name: 'Continue' }).click();
  await expect(banner).toBeHidden();
  await expect.poll(() => subjects(repo, 1)).toEqual(["Merge branch 'feature/search'"]);
  expect(git(repo, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2);
  expect(git(repo, 'status', '--porcelain')).toBe('');

  // One Undo takes the whole merge back.
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('a merge keeps one side’s lines where both changed the same ones, named by its branch', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  // Both main (“Improve README”) and the branch changed the README’s last line.
  git(repo, 'checkout', '-q', '-b', 'readme-rewrite', 'HEAD~2');
  writeFileSync(join(repo, 'README.md'), '# Aurora\n\nA rewritten weather dashboard.\n');
  git(repo, 'commit', '-qam', 'Rewrite README intro');
  git(repo, 'checkout', '-q', 'main');
  await open(page, repo);
  const sheet = await mergeSheet(page, 'Rewrite README intro', 'readme-rewrite');
  await expect(sheet).toContainText('Predicted conflicts');

  await sheet.getByRole('button', { name: 'More options' }).click();
  const conflict = sheet.getByRole('radiogroup', { name: 'On a conflict' });
  await expect(conflict.getByRole('radio', { name: 'Stop to resolve it' })).toBeChecked();
  await conflict.getByRole('radio', { name: 'Keep readme-rewrite’s lines' }).click();
  await expect(conflict).toHaveAccessibleDescription(
    'Where main and readme-rewrite changed the same lines, readme-rewrite’s are kept and main’s dropped, without stopping (-X theirs).',
  );
  await expect(sheet).toContainText('merge -X theirs --no-edit readme-rewrite');
  // The prediction honours it, and the review warns that lines are dropped unseen.
  await expect(sheet).not.toContainText('Predicted conflicts');
  await expect(sheet.locator('[data-level="warning"]')).toContainText(
    'readme-rewrite’s are kept and main’s are dropped, without stopping to show it',
  );
  await sheet.getByRole('button', { name: 'Merge', exact: true }).click();

  await expect.poll(() => subjects(repo, 1)).toEqual(["Merge branch 'readme-rewrite'"]);
  await expect(page.getByRole('region', { name: 'Operation in progress' })).toBeHidden();
  expect(git(repo, 'show', 'HEAD:README.md')).toBe('# Aurora\n\nA rewritten weather dashboard.');
});

test('histories with no commit in common are merged only when told to', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'checkout', '-q', '--orphan', 'imported');
  git(repo, 'rm', '-rfq', '.');
  writeFileSync(join(repo, 'imported.txt'), 'from another project\n');
  git(repo, 'add', 'imported.txt');
  git(repo, 'commit', '-qm', 'Start of another project');
  git(repo, 'checkout', '-q', 'main');
  await open(page, repo);
  const sheet = await mergeSheet(page, 'Start of another project', 'imported');

  // Why it cannot run is said at the option that changes it: the button still names the action.
  const anyway = sheet.getByRole('checkbox', { name: 'Merge anyway' });
  await expect(anyway).not.toBeChecked();
  await expect(anyway).toHaveAccessibleDescription(
    /^main and imported have no commit in common: they are unrelated histories, which git merges only when told to\. The files of both histories end up side by side/,
  );
  await expect(sheet.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();
  await anyway.check();
  await expect(anyway).toHaveAccessibleDescription(/^The files of both histories end up side by side/);
  await expect(sheet).toContainText('merge --allow-unrelated-histories --no-edit imported');
  await expect(sheet.locator('[data-level="warning"]')).toContainText('have no commit in common');
  await sheet.getByRole('button', { name: 'Merge', exact: true }).click();

  await expect.poll(() => subjects(repo, 1)).toEqual(["Merge branch 'imported'"]);
  expect(git(repo, 'show', 'HEAD:imported.txt')).toBe('from another project');
});

test('a cherry-pick of several commits leaves their changes staged; Undo takes them out', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  await graphRow(page, 'Add city search box').click();
  await graphRow(page, 'Show recent searches').click({ modifiers: ['Control'] });
  await graphRow(page, 'Show recent searches').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Cherry-pick 2 commits onto main' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Cherry-pick 2 commits onto main' })).toBeVisible();

  const origin = sheet.getByRole('checkbox', { name: /cherry picked from commit/ });
  await origin.check();
  await expect(sheet).toContainText('cherry-pick -x');
  const stop = sheet.getByRole('checkbox', { name: 'Stop before committing' });
  await expect(stop).toHaveAccessibleDescription(
    'The changes of the 2 commits are left staged, to look over or adjust and commit yourself.',
  );
  await stop.check();
  // Nothing is committed: no message to add the origin to, and the option says so.
  await expect(origin).toBeDisabled();
  await expect(origin).not.toBeChecked();
  await expect(origin).toHaveAccessibleDescription(
    'Not without committing: there is no message to add it to.',
  );
  await expect(sheet.getByRole('heading', { level: 2 })).toHaveText(
    'Cherry-pick 2 commits onto main without committing',
  );
  await expect(sheet).toContainText('cherry-pick -n');
  await expect(sheet).not.toContainText('cherry-pick -x');
  await expect(sheet).toContainText('Nothing is committed, and nothing is left in progress');
  await sheet.getByRole('button', { name: 'Cherry-pick', exact: true }).click();

  const toast = page.getByRole('status');
  await expect(toast).toContainText('Cherry-picked 2 commits onto main without committing');
  await expect(toast).toContainText('The result is staged');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'status', '--porcelain')).toBe('A  src/recent.ts\nA  src/search.tsx');
  // Nothing is in progress: the changes are there to commit, like any others.
  await expect(page.getByRole('region', { name: 'Operation in progress' })).toBeHidden();
  await expect(graphRow(page, 'Uncommitted changes')).toBeVisible();

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'status', '--porcelain')).toBe('');
});

test('a revert of several commits leaves what undoes them staged, with nothing in progress', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  await graphRow(page, 'Add dark mode toggle').click();
  await graphRow(page, 'Improve README').click({ modifiers: ['Control'] });
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Revert 2 commits' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('revert --no-edit');

  const stop = sheet.getByRole('checkbox', { name: 'Stop before committing' });
  await expect(stop).toHaveAccessibleDescription(
    'What undoes the 2 commits is left staged, to look over or adjust and commit yourself.',
  );
  await stop.check();
  await expect(sheet.getByRole('heading', { level: 2 })).toHaveText('Revert 2 commits without committing');
  await expect(sheet).toContainText('revert -n');
  await expect(sheet).toContainText('revert --quit');
  await sheet.getByRole('button', { name: 'Revert', exact: true }).click();

  const toast = page.getByRole('status');
  await expect(toast).toContainText('Reverted 2 commits without committing');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'status', '--porcelain')).toBe('M  README.md\nD  src/theme.ts');
  expect(existsSync(join(repo, '.git', 'REVERT_HEAD'))).toBe(false);
  await expect(page.getByRole('region', { name: 'Operation in progress' })).toBeHidden();

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'status', '--porcelain')).toBe('');
});

test('an action chosen with Shift held is reviewed first, where one commit would be picked or reverted at once', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  const sheet = page.getByRole('dialog');

  // With the pointer.
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Revert this commit' }).click({ modifiers: ['Shift'] });
  await expect(sheet.getByRole('heading', { level: 2 })).toHaveText(/^Revert /);
  await expect(sheet.getByRole('checkbox', { name: 'Stop before committing' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // From the keyboard.
  await graphRow(page, 'Show recent searches').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Cherry-pick onto main' }).hover();
  await page.keyboard.press('Shift+Enter');
  await expect(sheet.getByRole('heading', { level: 2 })).toHaveText(/^Cherry-pick /);
  const stop = sheet.getByRole('checkbox', { name: 'Stop before committing' });
  await stop.check();
  await expect(sheet).toContainText('cherry-pick -n');
  await sheet.getByRole('button', { name: 'Cherry-pick', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('without committing');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'status', '--porcelain')).not.toBe('');
});
