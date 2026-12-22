import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, subjects } from './support';

test.use({ reducedMotion: 'reduce' });

/**
 * main's last commit sits on `lower` (two commits), and feature/search has taken what `lower`
 * did as one squashed commit: of the three commits feature/search lacks, only one is new to it.
 */
function landed(): string {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'lower', 'main~1');
  git(repo, 'checkout', '-q', 'feature/search');
  git(repo, 'merge', '-q', '--squash', 'lower');
  git(repo, 'commit', '-q', '-m', 'Take lower, squashed');
  git(repo, 'checkout', '-q', 'main');
  return repo;
}

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

const arrangement = (editor: Locator) =>
  editor
    .getByRole('option')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')!.split(' · ')[0]));

test('a rebase starts after a branch whose changes the target has, says why, and can take all', async ({
  page,
}) => {
  const repo = landed();
  await open(page, repo);
  await graphRow(page, 'Take lower, squashed').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const sheet = page.getByRole('dialog');

  await expect(sheet.getByRole('radio', { name: 'After lower · 1' })).toBeChecked();
  await expect(sheet).toContainText('lower’s changes are in feature/search already.');
  await expect(sheet).toContainText('--onto refs/heads/feature/search lower');
  // Every commit, as git would on its own: one click.
  await sheet.getByRole('radio', { name: 'All since feature/search · 3' }).click();
  await expect(sheet).not.toContainText('--onto');
  await expect(sheet).toContainText('After lower: lower’s changes are in feature/search already.');
  await sheet.getByRole('radio', { name: 'After lower · 1' }).click();
  await expect(sheet).toContainText('--onto refs/heads/feature/search lower');
  await sheet.locator('[data-primary]').click();

  await expect(sheet).toBeHidden();
  await expect.poll(() => subjects(repo, 2)).toEqual(['Add dark mode toggle', 'Take lower, squashed']);
});

test('the editor opens on the branch’s own commits then, with the way back to all of them', async ({
  page,
}) => {
  const repo = landed();
  await open(page, repo);
  const args = JSON.stringify({ repoId: repo, onto: 'feature/search' });
  await page.request.get(debugUrl(page, 'command', { command: 'startRebaseOnto', args }));
  const editor = page.getByRole('region', { name: 'Rebase main onto feature/search' });
  await expect.poll(() => arrangement(editor)).toEqual(['Pick: Add dark mode toggle']);
  await expect(editor).toContainText('starts after lower: 2 older commits left out');
  // Why, and the way back, are said as it opens.
  const note = page.getByRole('status').filter({ hasText: 'The rebase starts after lower' });
  await expect(note).toContainText('lower’s changes are in feature/search already.');
  await note.getByRole('button', { name: 'Include them' }).click();
  await expect
    .poll(() => arrangement(editor))
    .toEqual(['Pick: Add dark mode toggle', 'Pick: Improve README', 'Pick: Update dependencies']);
});
