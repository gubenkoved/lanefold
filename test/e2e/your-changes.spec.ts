import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, openReview } from './support';

/**
 * The demo with changes to three files: README.md, which `other` changes too, a staged file and
 * one git does not know. With `clash`, the change to README.md is in the same line.
 */
function changed(clash: boolean): string {
  const repo = copyDemo({ stash: 'including untracked' });
  const readme = join(repo, 'README.md');
  const lines = Array.from({ length: 9 }, (_, i) => `Line ${i + 1}`);
  const write = (edit: Record<number, string>) =>
    writeFileSync(readme, `${lines.map((line, i) => edit[i] ?? line).join('\n')}\n`);
  write({});
  git(repo, 'commit', '-qam', 'Number the lines');
  git(repo, 'switch', '-qc', 'other');
  write({ 8: 'Theirs' });
  git(repo, 'commit', '-qam', 'Change the last line');
  git(repo, 'switch', '-q', 'main');
  write({ [clash ? 8 : 0]: 'Mine' });
  writeFileSync(join(repo, 'staged.txt'), 'staged\n');
  git(repo, 'add', 'staged.txt');
  writeFileSync(join(repo, 'draft.txt'), 'draft\n');
  return repo;
}

const status = (repo: string) => git(repo, 'status', '--porcelain');

async function open(page: Page, repo: string, theme?: string) {
  await page.goto(harnessUrl({ repo, theme }));
  await expect(graphRow(page, 'Number the lines')).toBeVisible();
  const sheet = page.getByRole('dialog');
  return {
    sheet,
    ways: sheet.getByRole('radiogroup', { name: 'Your changes (3 files)' }),
    take: sheet.getByRole('radio', { name: 'Take them with me' }),
    leave: sheet.getByRole('radio', { name: 'Leave them on main' }),
    button: (name: string) => sheet.getByRole('button', { name, exact: true }),
    toast: page.getByRole('status'),
    row: (name: string) =>
      page
        .getByRole('complementary', { name: 'Branches' })
        .getByRole('treeitem', { name, exact: true })
        .first(),
  };
}

test('changes that fit are chosen to come along, and Enter does it', async ({ page }) => {
  const repo = changed(false);
  const before = status(repo);
  const { sheet, take, button, toast, row } = await open(page, repo);
  await row('other').dblclick();
  await expect(take).toBeChecked();
  await expect(sheet).toContainText('They fit: no conflicts.');
  await expect(button('Check out')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(toast).toContainText('Checked out other');
  expect(git(repo, 'branch', '--show-current')).toBe('other');
  expect(status(repo)).toBe(before);
  expect(readFileSync(join(repo, 'README.md'), 'utf8')).toMatch(/^Mine\n[^]*\nTheirs\n$/);
});

test('changes can be left on the branch, and Undo brings them back with it', async ({ page }) => {
  const repo = changed(true);
  const before = status(repo);
  const { sheet, take, leave, button, toast, row } = await open(page, repo);
  await row('other').dblclick();
  await expect(sheet).toContainText('1 of the 3 will conflict: README.md.');
  await expect(take).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(leave).toBeChecked();
  await expect(sheet).toContainText('git stash push --include-untracked');
  await button('Check out').click();
  await expect(toast).toContainText('Your changes to 3 files stay on main, in a stash.');
  expect(git(repo, 'branch', '--show-current')).toBe('other');
  expect(status(repo)).toBe('');

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toContainText('Back on main, files restored, stash removed');
  expect(status(repo)).toBe(before);
  expect(git(repo, 'stash', 'list')).not.toContain('left when switching');
});

test('changes left on a branch are offered on coming back to it', async ({ page }) => {
  const repo = changed(true);
  const before = status(repo);
  const { sheet, ways, leave, button, toast, row } = await open(page, repo);
  await row('other').dblclick();
  await expect(ways).toHaveAccessibleName('Your changes (3 files)');
  await leave.click();
  await expect(sheet).toContainText('When you come back, Lanefold offers them again.');
  await button('Check out').click();
  await expect(toast).toContainText('in a stash');
  await openReview(page, repo, { kind: 'checkout', target: 'main' });
  await button('Check out').click();
  await expect(toast).toContainText('Checked out main');
  await expect(toast).toContainText('Your changes to 3 files are waiting here.');
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await toast.getByRole('button', { name: 'Bring them back' }).click();
  // Nothing to look over first: they are where they were made.
  await expect(toast).toContainText('Changes restored; the stash is off the list.');
  expect(status(repo)).toBe(before);
  expect(git(repo, 'stash', 'list')).not.toContain('left when switching');
});

test('a new branch elsewhere asks the same, beside the name, and keeps what was typed', async ({ page }) => {
  const repo = changed(true);
  const { sheet, ways, take, leave, button, toast } = await open(page, repo);
  await openReview(page, repo, { kind: 'createBranch', name: '', at: 'other', checkout: true });
  const name = sheet.getByRole('textbox', { name: 'Branch name' });
  await expect(name).toBeFocused();
  await expect(ways.getByRole('radio', { checked: true })).toHaveCount(0);
  await name.fill('topic');
  await expect(button('Create branch')).toBeDisabled();
  // Enter in the name goes to what is still to be chosen, and chooses nothing.
  await name.press('Enter');
  await expect(take).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ways.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(name).toHaveValue('topic');
  // Nothing to choose when it does not switch.
  const switching = sheet.getByRole('checkbox', { name: 'Switch to the new branch' });
  await switching.uncheck();
  await expect(ways).toHaveCount(0);
  await switching.check();
  await leave.click();
  await button('Create branch').click();
  await expect(toast).toContainText('Your changes to 3 files stay on main, in a stash.');
  expect(git(repo, 'branch', '--show-current')).toBe('topic');
  expect(git(repo, 'rev-parse', 'topic')).toBe(git(repo, 'rev-parse', 'other'));
  expect(status(repo)).toBe('');
});

test('a new branch that git refuses can be reviewed again with the name typed', async ({ page }) => {
  const repo = changed(false);
  // Git cannot stash a file that was only announced to it.
  git(repo, 'add', '-N', 'draft.txt');
  const { sheet, button, toast } = await open(page, repo);
  await openReview(page, repo, { kind: 'createBranch', name: 'topic', at: 'other', checkout: true });
  await button('Create branch').click();
  const failed = page.getByRole('alert').or(toast).filter({ hasText: 'Failed: Create branch topic' });
  await failed.getByRole('button', { name: 'Review again…' }).click();
  await expect(sheet.getByRole('textbox', { name: 'Branch name' })).toHaveValue('topic');
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc'])
  test(`what becomes of the changes is readable, also in a low panel (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 860, height: 460 });
    const repo = changed(true);
    const { sheet, ways } = await open(page, repo, theme);
    await openReview(page, repo, { kind: 'checkout', target: 'other' });
    await expect(ways).toContainText('1 of the 3 will conflict: README.md.');
    await expect.poll(() => lowContrast(sheet)).toEqual([]);
    await page.setViewportSize({ width: 420, height: 360 });
    await expect(ways).not.toContainText('will conflict');
    await expect(sheet).toContainText('Take them with me: 1 of the 3 will conflict: README.md.');
    await expect.poll(() => lowContrast(sheet)).toEqual([]);
  });
