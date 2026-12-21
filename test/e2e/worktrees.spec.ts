import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git } from './support';

test.use({ viewport: { width: 1440, height: 520 } });

test('opens a branch in a new worktree from the branches pane', async ({ page, request }) => {
  const repo = copyDemo();
  await page.goto(harnessUrl({ repo }));

  const pane = page.getByRole('complementary', { name: 'Branches' });
  await pane.getByRole('treeitem', { name: 'login' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open in a new worktree…' }).click();
  const sheet = page.getByRole('dialog');
  const folder = join(dirname(repo), 'aurora-feature-login');
  await expect(sheet.getByRole('textbox', { name: 'Folder' })).toHaveValue(folder);
  await expect(sheet).toContainText('git worktree add --');
  await sheet.getByRole('button', { name: 'Create worktree' }).click();
  await expect.poll(() => existsSync(join(folder, 'src/login.tsx'))).toBe(true);

  // The pane lists both worktrees and marks the branch as checked out elsewhere.
  const worktrees = pane.getByRole('group', { name: 'Worktrees' });
  await expect(worktrees).toContainText('aurora-feature-login');
  await expect(
    pane.getByRole('treeitem', { name: 'login' }).locator('[title^="Checked out in"]'),
  ).toBeVisible();

  await page.getByRole('status').getByRole('button', { name: 'Open in New Window' }).click();
  await expect
    .poll(async () => {
      const response = await request.get(debugUrl(page, 'host-commands'));
      return response.json() as Promise<unknown[]>;
    })
    .toEqual([{ command: 'openFolder', args: { path: folder } }]);
});

test('worktree removal shows untracked files hidden by status before asking for deletion', async ({
  page,
}) => {
  const repo = copyDemo();
  const folder = join(dirname(repo), 'aurora-drafts');
  git(repo, 'worktree', 'add', '-q', '-b', 'drafts', folder);
  git(repo, 'config', 'status.showUntrackedFiles', 'no');
  const file = join(folder, 'notes.txt');
  writeFileSync(file, 'Only copy.\n');
  expect(git(folder, 'status', '--porcelain')).toBe('');
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('group', { name: 'Worktrees' }).getByText('aurora-drafts').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove worktree…' }).click();
  const sheet = page.getByRole('dialog');
  const consent = sheet.getByRole('checkbox', { name: /^Delete its uncommitted changes/ });
  const files = sheet.getByRole('list', { name: 'What is deleted' }).getByRole('listitem');
  await expect(consent).not.toBeChecked();
  await expect(files).toHaveText(['notes.txtuntracked']);
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await page.keyboard.press('Control+Enter');
  await expect(sheet).toBeVisible();
  await consent.check();
  await expect(sheet.getByRole('button', { name: 'Force remove' })).toBeEnabled();
  await expect(files).toHaveText(['notes.txtuntracked']);
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
  expect(readFileSync(file, 'utf8')).toBe('Only copy.\n');
  expect(git(repo, 'config', 'status.showUntrackedFiles')).toBe('no');
});

for (const timing of ['before consent', 'after consent'] as const) {
  test(`worktree deletion requires fresh consent for a change ${timing}`, async ({ page }) => {
    const repo = copyDemo();
    const folder = join(dirname(repo), 'aurora-drafts');
    git(repo, 'worktree', 'add', '-q', '-b', 'drafts', folder);
    const file = join(folder, 'notes.txt');
    const extra = join(folder, 'new-draft.txt');
    writeFileSync(file, 'draft v1');
    await page.goto(harnessUrl({ repo }));
    await page
      .getByRole('group', { name: 'Worktrees' })
      .getByText('aurora-drafts')
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove worktree…' }).click();
    const sheet = page.getByRole('dialog');
    const consent = sheet.getByRole('checkbox', { name: /^Delete its uncommitted changes/ });
    const files = sheet.getByRole('list', { name: 'What is deleted' });
    const remove = sheet.getByRole('button', { name: 'Force remove' });
    await expect(files).toContainText('notes.txt');

    if (timing === 'before consent') {
      // The visible names are identical, but the file changed before the checkbox replanned.
      writeFileSync(file, 'draft v2');
      await consent.check();
      await page.keyboard.press('Control+Enter');
    } else {
      await consent.check();
      await expect(remove).toBeEnabled();
      writeFileSync(extra, 'another draft');
      await remove.click();
      await expect(files).toContainText('new-draft.txt');
      expect(readFileSync(extra, 'utf8')).toBe('another draft');
    }
    await expect(page.getByRole('status')).toContainText('The worktree changed');
    await expect(consent).not.toBeChecked();
    await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
    expect(readFileSync(file, 'utf8')).toBe(timing === 'before consent' ? 'draft v2' : 'draft v1');
    await consent.check();
    await remove.click();
    await expect.poll(() => existsSync(folder)).toBe(false);
  });
}

test('removes a worktree with changes only once told to delete them too', async ({ page }) => {
  const repo = copyDemo();
  const folder = join(dirname(repo), 'aurora-ui-refresh');
  git(repo, 'worktree', 'add', '-q', '-b', 'design/ui-refresh', folder);
  appendFileSync(join(folder, 'README.md'), 'A draft line.\n');
  writeFileSync(join(folder, 'notes.txt'), 'To do.\n');
  await page.goto(harnessUrl({ repo }));

  const pane = page.getByRole('complementary', { name: 'Branches' });
  await pane
    .getByRole('group', { name: 'Worktrees' })
    .getByText('aurora-ui-refresh')
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove worktree…' }).click();
  const sheet = page.getByRole('dialog');
  // The list is visible before consent and stays visible when deletion is selected.
  await expect(sheet.locator('[data-level="danger"]').first()).toHaveText(
    'It has uncommitted changes to README.md, and 1 untracked file. Move or save them elsewhere before removing the worktree.',
  );
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  const lost = sheet.getByRole('list', { name: 'What is deleted' });
  await expect(lost.getByRole('listitem')).toHaveText(['README.mdchanged', 'notes.txtuntracked']);

  await sheet
    .getByRole('checkbox', { name: /^Delete its uncommitted changes and untracked files too/ })
    .check();
  await expect(sheet).toContainText('git worktree remove --force --');
  await expect(lost.getByRole('listitem')).toHaveText(['README.mdchanged', 'notes.txtuntracked']);
  await sheet.getByRole('button', { name: 'Force remove' }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => existsSync(folder)).toBe(false);
  // The main worktree alone: the pane lists no worktrees.
  await expect(pane.getByRole('group', { name: 'Worktrees' })).toBeHidden();
  expect(git(repo, 'branch', '--list', 'design/ui-refresh')).toContain('design/ui-refresh');
});
