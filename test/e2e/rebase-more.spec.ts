import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, subjects } from './support';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('the rarer choices of a rebase are folded away, and say what they do when chosen', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const sheet = page.getByRole('dialog');

  // Folded away: none of them is asked for, none of their flags is passed.
  const more = sheet.getByRole('button', { name: 'More options' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(sheet.getByRole('checkbox', { name: 'Sign off each commit' })).toHaveCount(0);
  await expect(sheet).not.toContainText('--signoff');
  await more.click();
  // What the command is given; what a choice would add stands beside it all the time.
  const flag = (name: string) => sheet.getByRole('term').filter({ hasText: name });

  // The sides of a conflict are named by their branches, not as "ours" and "theirs".
  const conflict = sheet.getByRole('radiogroup', { name: 'On a conflict' });
  await expect(conflict.getByRole('radio', { name: 'Stop to resolve it' })).toBeChecked();
  await conflict.getByRole('radio', { name: 'Keep main’s lines' }).click();
  await expect(flag('-X theirs')).toBeVisible();
  await expect(sheet).toContainText('main’s are kept and the other side’s are dropped, without stopping');
  await conflict.getByRole('radio', { name: 'Stop to resolve it' }).click();
  await expect(flag('-X theirs')).toHaveCount(0);

  await sheet
    .getByRole('radiogroup', { name: 'Dates' })
    .getByRole('radio', { name: 'Committed when written' })
    .click();
  await expect(flag('--committer-date-is-author-date')).toBeVisible();
  await sheet.getByRole('checkbox', { name: 'Sign off each commit' }).check();
  await expect(flag('--signoff')).toBeVisible();
  await sheet.locator('[data-primary]').click();

  await expect(sheet).toBeHidden();
  await expect
    .poll(() => subjects(repo, 4))
    .toEqual(['Add dark mode toggle', 'Improve README', 'Update dependencies', 'Show recent searches']);
  // Signed off, and committed when they were written.
  expect(git(repo, 'log', '-1', '--format=%B')).toMatch(/^Signed-off-by: /m);
  expect(
    git(repo, 'log', '-3', '--format=%at %ct')
      .split('\n')
      .every((line) => line.split(' ')[0] === line.split(' ')[1]),
  ).toBe(true);
});
