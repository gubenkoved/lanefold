import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('a plain rebase moves a branch in between along when asked, and Undo puts it back', async ({ page }) => {
  // `lower` points into the commits main replays onto feature/search.
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'lower', 'main~1');
  const lower = git(repo, 'rev-parse', 'lower');
  await open(page, repo);
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const sheet = page.getByRole('dialog');

  await expect(sheet).toContainText(
    'lower points at commits being rebased and will keep pointing at the old ones',
  );
  await expect(sheet).toContainText('--no-update-refs');
  const move = sheet.getByRole('checkbox', { name: 'Move lower along with its commit' });
  await expect(move).not.toBeChecked();
  await move.check();
  await expect(sheet).toContainText('lower moves along with its commit');
  await expect(sheet).not.toContainText('--no-update-refs');
  await expect(sheet).toContainText('--update-refs');
  // No merge among these commits: nothing to keep, nothing asked.
  await expect(sheet.getByRole('checkbox', { name: /merge commit/ })).toHaveCount(0);
  await sheet.locator('[data-primary]').click();

  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s', 'main~1')).toBe('Improve README');
  expect(git(repo, 'rev-parse', 'lower')).toBe(git(repo, 'rev-parse', 'main~1'));
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'lower')).toBe(lower);
});

test('a plain rebase keeps its merge commits when asked', async ({ page }) => {
  // A side branch merged into main after feature/search left it.
  const repo = copyDemo({ stash: true });
  git(repo, 'checkout', '-q', '-b', 'side', 'main~2');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Side work');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  await open(page, repo);
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const sheet = page.getByRole('dialog');

  await expect(sheet).toContainText('1 merge commit is among the commits to replay');
  const keep = sheet.getByRole('checkbox', { name: /^Keep the merge commit/ });
  await expect(keep).not.toBeChecked();
  await keep.check();
  await expect(sheet).toContainText('--rebase-merges');
  await expect(sheet).not.toContainText('1 merge commit is among the commits to replay');
  await sheet.locator('[data-primary]').click();

  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'rev-list', '--count', '--merges', 'feature/search..HEAD')).toBe('1');
  expect(git(repo, 'merge-base', 'feature/search', 'HEAD')).toBe(git(repo, 'rev-parse', 'feature/search'));
});
