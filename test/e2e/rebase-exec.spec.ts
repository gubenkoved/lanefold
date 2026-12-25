import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, subjects } from './support';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** Fails after "Improve README" only. */
const CHECK = 'test "$(git log -1 --format=%s)" != "Improve README"';

test('a rebase runs a command after each commit, stops where it fails, and goes on without it there', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rebase main onto feature/search' }).click();
  const sheet = page.getByRole('dialog');

  // Asked for, never ticked unasked; without a command yet there is nothing to run.
  const run = sheet.getByRole('checkbox', { name: 'Run a command after each commit' });
  await expect(run).not.toBeChecked();
  await run.check();
  await expect(sheet.locator('[data-primary]')).toBeDisabled();
  await sheet.getByRole('textbox', { name: 'Command' }).fill(CHECK);
  await expect(sheet).toContainText('--exec');
  await expect(sheet).toContainText('--reschedule-failed-exec');
  await expect(sheet.locator('[data-primary]')).toBeEnabled();
  await sheet.locator('[data-primary]').click();

  // It stopped after the second commit: the banner says what failed, and where.
  const banner = page.getByRole('region', { name: 'Operation in progress' });
  await expect(banner).toContainText('command failed');
  await expect(banner).toContainText('failed after');
  await expect(banner).toContainText('“Improve README”');
  await expect(banner.getByRole('button', { name: 'Run again' })).toBeVisible();
  expect(subjects(repo, 2)).toEqual(['Improve README', 'Update dependencies']);
  await banner.getByRole('button', { name: 'Go on without it' }).click();
  const review = page.getByRole('dialog');
  await expect(review).toContainText('Go on without');
  await expect(review).toContainText('rebase --edit-todo');
  await review.locator('[data-primary]').click();

  await expect(banner).toBeHidden();
  await expect
    .poll(() => subjects(repo, 4))
    .toEqual(['Add dark mode toggle', 'Improve README', 'Update dependencies', 'Show recent searches']);
  expect(git(repo, 'branch', '--show-current')).toBe('main');
});

test('the editor runs a command after each resulting commit', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  const args = JSON.stringify({ repoId: repo, onto: 'feature/search' });
  await page.request.get(debugUrl(page, 'command', { command: 'startRebaseOnto', args }));
  const editor = page.getByRole('region', { name: 'Rebase main onto feature/search' });
  await editor.getByRole('button', { name: 'Details' }).click();
  await editor.getByRole('checkbox', { name: 'Run a command after each commit' }).check();
  // Each run leaves the subject of the commit it ran after in the git folder.
  await editor
    .getByRole('textbox', { name: 'Command to run after each commit' })
    .fill('git log -1 --format=%s >> .git/ran.log');
  // Two of the three commits become one: the command runs after the result, not inside it.
  await editor.getByRole('option', { name: /^Pick: Improve README/ }).click();
  await page.keyboard.press('f');
  await editor.getByRole('tab', { name: 'Git commands' }).click();
  await expect(editor).toContainText('exec git log -1 --format=%s >> .git/ran.log');
  await editor.getByRole('button', { name: /^Rebase/ }).click();

  await expect(editor).toBeHidden();
  await expect.poll(() => subjects(repo, 2)).toEqual(['Add dark mode toggle', 'Update dependencies']);
  expect(git(repo, 'rev-parse', '--git-path', 'ran.log')).toContain('ran.log');
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  expect(
    readFileSync(join(repo, '.git', 'ran.log'), 'utf8')
      .trim()
      .split('\n'),
  ).toEqual(['Update dependencies', 'Add dark mode toggle']);
});
