import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, subjects } from './support';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** The editor's rows with their actions, newest first ("Pick: Add dark mode toggle"). */
const arrangement = (editor: Locator) =>
  editor
    .getByRole('option')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')!.split(' · ')[0]));

const merges = (repo: string, range: string) => git(repo, 'rev-list', '--count', '--merges', range);

test('a branch with merges is rebased in a straight line, its commits arranged first', async ({ page }) => {
  // main has merged feature/login and hotfix/timezone since experiment/maps left it.
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  expect(merges(repo, 'experiment/maps..main')).toBe('2');
  await open(page, repo);
  const args = JSON.stringify({ repoId: repo, onto: 'experiment/maps' });
  await page.request.get(debugUrl(page, 'command', { command: 'startRebaseOnto', args }));

  // The merges are no reason to stop: their commits are listed where git replays them.
  const editor = page.getByRole('region', { name: 'Rebase main onto experiment/maps' });
  await expect
    .poll(() => arrangement(editor))
    .toEqual([
      'Pick: Add dark mode toggle',
      'Pick: Improve README',
      'Pick: Update dependencies',
      'Pick: Polish dashboard layout',
      'Pick: Fix timezone offset in daily view',
      'Pick: Remember the last signed-in user',
      'Pick: Validate credentials on submit',
      'Pick: Add login form component',
      'Pick: Cache forecast responses',
    ]);
  await expect(
    editor.getByRole('option', { name: /^Pick: Fix timezone offset/ }).getByText('merged in'),
  ).toBeVisible();
  await expect(
    editor.getByRole('option', { name: /^Pick: Polish dashboard layout/ }).getByText('merged in'),
  ).toBeHidden();
  // Nothing is lost: neither merge changed a file itself.
  await expect(editor).toContainText('9 commits, 2 merges');
  await editor.getByRole('button', { name: 'Details' }).click();
  await expect(editor).toContainText(
    'The 2 merges are flattened: their commits follow one another in a straight line. They changed no file themselves.',
  );
  await expect(editor.getByText('Applies cleanly')).toBeVisible();
  await editor.getByRole('button', { name: /^Rebase/ }).click();

  await expect(editor).toBeHidden();
  expect(merges(repo, 'experiment/maps..HEAD')).toBe('0');
  expect(subjects(repo, 10)).toEqual([
    'Add dark mode toggle',
    'Improve README',
    'Update dependencies',
    'Polish dashboard layout',
    'Fix timezone offset in daily view',
    'Remember the last signed-in user',
    'Validate credentials on submit',
    'Add login form component',
    'Cache forecast responses',
    'Try vector tiles',
  ]);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('a branch that merged its target is rebased onto it, into a straight line', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'merge', '-q', '--no-edit', 'feature/search');
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  // main holds feature/search, but not in a straight line: there is something to rebase.
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Rebase main onto feature/search');
  await expect(sheet).toContainText(
    'The merge is flattened: its commits follow one another in a straight line. It changed no file itself.',
  );
  await expect(sheet).toContainText('Every file ends up as it is now.');
  await expect(sheet.getByRole('checkbox', { name: /^Keep what/ })).toHaveCount(0);
  await sheet.locator('[data-primary]').click();

  await expect(sheet).toBeHidden();
  await expect.poll(() => merges(repo, 'feature/search..HEAD')).toBe('0');
  expect(subjects(repo, 4)).toEqual([
    'Add dark mode toggle',
    'Improve README',
    'Update dependencies',
    'Show recent searches',
  ]);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});
