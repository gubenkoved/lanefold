import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** The review of a plain rebase of main onto feature/search. */
async function review(page: Page): Promise<Locator> {
  const rebase = page.getByRole('menuitem', { name: 'Rebase main onto feature/search' });
  // After an Undo the graph takes a moment to show main where it was: until then main holds
  // feature/search, and there is nothing to rebase.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
    await expect(rebase).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await rebase.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Rebase main onto feature/search');
  return sheet;
}

test('a rebase starts with the options chosen last time, says so, and forgets them when asked', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  let sheet = await review(page);
  await sheet.getByRole('button', { name: 'More options' }).click();
  await sheet.getByRole('checkbox', { name: 'Sign off each commit' }).check();
  await sheet.getByRole('checkbox', { name: 'Run a command after each commit' }).check();
  await sheet.getByRole('textbox', { name: 'Command' }).fill('true');
  await expect(sheet).toContainText('--signoff');
  await sheet.locator('[data-primary]').click();
  await expect(sheet).toBeHidden();
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);

  // The next rebase: signed off again, and saying why; the command is offered, never run unasked.
  sheet = await review(page);
  await expect(sheet.getByRole('checkbox', { name: 'Sign off each commit' })).toBeChecked();
  await expect(sheet).toContainText('--signoff');
  await expect(sheet).toContainText('As last time: signing off.');
  const run = sheet.getByRole('checkbox', { name: 'Run a command after each commit' });
  await expect(run).not.toBeChecked();
  await expect(sheet).not.toContainText('--exec');
  await run.check();
  await expect(sheet.locator('datalist option[value="true"]')).toHaveCount(1);
  await run.uncheck();

  // Where it was rebased onto last time comes first among the targets, and another can be taken.
  await sheet.getByRole('button', { name: 'feature/search' }).click();
  const picker = page.locator('[data-lf-picker]');
  await expect(picker).toContainText('Suggested');
  await expect(picker).toContainText('rebased onto last time');
  await picker.getByText('experiment/maps', { exact: true }).click();
  await expect(sheet).toContainText('Rebase main onto experiment/maps');
  await expect(sheet.getByRole('button', { name: 'experiment/maps' })).toBeVisible();

  // Forgotten: as git is set to again.
  await sheet.getByRole('button', { name: 'Forget' }).click();
  await expect(sheet).not.toContainText('--signoff');
  await expect(sheet).not.toContainText('As last time');
  await expect(sheet.getByRole('checkbox', { name: 'Sign off each commit' })).not.toBeChecked();
});

test('the rebase command reviews the rebase it was asked for, whatever it would do', async ({ page }) => {
  // Rebase…, its target picked in VS Code: the review opens, to set the rebase up.
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  const { debugUrl } = await import('./support');
  const args = JSON.stringify({
    repoId: repo,
    operation: { kind: 'rebase', onto: 'feature/search' },
    review: true,
  });
  await page.request.get(debugUrl(page, 'command', { command: 'runOperation', args }));
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Rebase main onto feature/search');
  await expect(sheet.getByRole('radiogroup', { name: 'Commits' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'feature/search' })).toBeVisible();
});
