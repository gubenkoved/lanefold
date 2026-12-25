import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, openedDiffs } from './support';

/*
 * The rarer choices of a commit (More options in the commit box), a hook that refuses one, and
 * the menu of an uncommitted file.
 */

/** Opens the repository with the uncommitted changes selected. */
async function openChanges(page: Page, repo: string): Promise<Locator> {
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('heading', { name: 'Uncommitted changes' })).toBeVisible();
  return details;
}

/** A file's row in the details pane: its menu opens on a right click, or from the keyboard. */
function fileRow(details: Locator, name: string): Locator {
  return details.getByRole('listitem').filter({ hasText: name }).first().locator('[data-main]');
}

/** Installs a pre-commit hook that prints `lines` and refuses. */
function refusingHook(repo: string, lines: readonly string[]): void {
  const file = join(repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(file, `#!/bin/sh\n${lines.map((line) => `echo '${line}' >&2`).join('\n')}\nexit 1\n`);
  chmodSync(file, 0o755);
}

test('resizing an open co-author picker keeps the selection and Credit in view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  const box = (await openChanges(page, copyDemo())).getByRole('form', { name: 'Commit' });
  await box.getByRole('button', { name: 'More options' }).click();
  const add = box.getByRole('button', { name: 'Add…' });
  await add.click();
  const picker = page.getByRole('dialog', { name: 'Co-authors' });
  const bob = picker.getByRole('option', { name: /Bob Builder/ });
  await bob.click();
  await page.setViewportSize({ width: 820, height: 330 });
  await expect(picker).toBeInViewport({ ratio: 1 });
  await expect(bob).toHaveAttribute('aria-selected', 'true');
  const search = picker.getByRole('combobox');
  await expect(search).toBeFocused();
  await search.fill('Bob');
  await page.setViewportSize({ width: 760, height: 260 });
  await expect(search).toHaveValue('Bob');
  await page.keyboard.press('Tab');
  const credit = picker.getByRole('button', { name: 'Credit' });
  await expect(credit).toBeFocused();
  await expect(credit).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Enter');
  await expect(box.getByRole('group', { name: 'Co-authors' })).toContainText('Bob Builder');
  await expect(box.getByRole('button', { name: 'Change…' })).toBeFocused();
});

test('resizing away the commit form cancels pending co-author choices', async ({ page }) => {
  const details = await openChanges(page, copyDemo());
  await details.getByRole('button', { name: 'More options' }).click();
  await details.getByRole('button', { name: 'Add…' }).click();
  const picker = page.getByRole('dialog', { name: 'Co-authors' });
  await picker.getByRole('option', { name: /Bob Builder/ }).click();
  await page.setViewportSize({ width: 520, height: 280 });
  await expect(picker).toBeHidden();
  const view = details.getByRole('button', { name: 'View changes' });
  await expect(view).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(details.getByRole('button', { name: 'Add…' })).toBeVisible();
  await expect(details.getByRole('group', { name: 'Co-authors' })).not.toContainText('Bob Builder');
});

test('commits for another author with co-authors; the options are for that commit only', async ({ page }) => {
  const repo = copyDemo();
  const details = await openChanges(page, repo);
  const box = details.getByRole('form', { name: 'Commit' });
  // Folded until asked for.
  await expect(box.getByRole('checkbox', { name: 'Skip hooks' })).toHaveCount(0);
  await box.getByRole('textbox', { name: 'Commit message' }).fill('Write the notes\n\nA first draft.');
  await box.getByRole('button', { name: 'More options' }).click();

  // The authors of recent commits are offered once the field is used.
  const author = box.getByLabel('Author', { exact: true });
  await author.focus();
  await expect(box.locator('datalist option[value="Bob Builder <bob@aurora.dev>"]')).toBeAttached();
  await author.fill('Ada Lovelace');
  await expect(author).toHaveAttribute('aria-invalid', 'true');
  await expect(author).toHaveAccessibleDescription('Write the author as “Name <email>”.');
  await expect(box.getByRole('button', { name: 'Commit 1 file' })).toBeDisabled();
  await author.fill('Ada Lovelace <ada@example.com>');
  await expect(author).not.toHaveAttribute('aria-invalid', 'true');
  // Enter in the field is not a commit (the co-authors are still to come).
  await author.press('Enter');

  // Co-authors: picked from the same people, or typed.
  await box.getByRole('button', { name: 'Add…' }).click();
  const picker = page.getByRole('dialog', { name: 'Co-authors' });
  await picker.getByRole('option', { name: /Bob Builder/ }).click();
  await picker.getByRole('combobox').fill('Eve Example <eve@example.com>');
  await picker.getByRole('option', { name: /Eve Example/ }).click();
  await picker.getByRole('button', { name: 'Credit' }).click();
  const coAuthors = box.getByRole('group', { name: 'Co-authors' });
  await expect(coAuthors).toContainText('Bob Builder');
  await expect(coAuthors).toContainText('Eve Example');
  // One too many: taken off again.
  await coAuthors.getByRole('button', { name: 'Remove Eve Example' }).click();
  await expect(coAuthors).not.toContainText('Eve Example');

  // Folded, the form says that choices are made.
  await box.getByRole('button', { name: 'More options' }).click();
  await expect(box.getByRole('button', { name: 'More options 2 chosen' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await box.getByRole('button', { name: 'Commit 1 file' }).click();
  await expect(graphRow(page, 'Write the notes')).toBeVisible();
  expect(git(repo, 'log', '-1', '--format=%an <%ae>|%cn')).toBe(
    'Ada Lovelace <ada@example.com>|Lanefold E2E',
  );
  expect(git(repo, 'log', '-1', '--format=%B')).toBe(
    'Write the notes\n\nA first draft.\n\nCo-authored-by: Bob Builder <bob@aurora.dev>',
  );

  // The next commit starts without them.
  const more = box.getByRole('button', { name: 'More options', exact: true });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(box.getByLabel('Author', { exact: true })).toHaveValue('');
  await expect(box.getByRole('group', { name: 'Co-authors' })).not.toContainText('Bob Builder');
});

test('an empty commit is made only when allowed', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  writeFileSync(join(repo, 'scratch.txt'), 'scratch\n');
  const details = await openChanges(page, repo);
  const box = details.getByRole('form', { name: 'Commit' });
  await box.getByRole('textbox', { name: 'Commit message' }).fill('Trigger the pipeline');
  const commit = box.getByRole('button', { name: 'Commit', exact: true });
  await expect(commit).toBeDisabled();
  await expect(commit).toHaveAttribute('title', 'Stage the changes to commit first');
  await box.getByRole('button', { name: 'More options' }).click();
  await box.getByRole('checkbox', { name: 'Allow an empty commit' }).check();
  await expect(commit).toBeEnabled();
  await commit.click();
  await expect(graphRow(page, 'Trigger the pipeline')).toBeVisible();
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Trigger the pipeline');
  expect(git(repo, 'diff', '--name-only', 'HEAD~1', 'HEAD')).toBe('');
  // The untracked file is still there, and still not committed.
  expect(git(repo, 'status', '--porcelain')).toBe('?? scratch.txt');
});

test('an amend can make the commit one’s own, and its review explains the flag', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  expect(git(repo, 'log', '-1', '--format=%an')).toBe('Carol Chen');
  writeFileSync(join(repo, 'scratch.txt'), 'scratch\n');
  const details = await openChanges(page, repo);
  const box = details.getByRole('form', { name: 'Commit' });
  await box.getByRole('button', { name: 'More options' }).click();
  // Only an amend has an author to replace.
  await expect(box.getByRole('checkbox', { name: 'Make me the author' })).toHaveCount(0);
  await box.getByRole('checkbox', { name: 'Amend' }).check();
  await box.getByRole('checkbox', { name: 'Make me the author' }).check();
  // The author is oneself then: there is no one else to name.
  await expect(box.getByLabel('Author', { exact: true })).toBeDisabled();
  await box.getByRole('button', { name: 'Amend last commit' }).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('--reset-author');
  await expect(sheet).toContainText('make you the author, as of now');
  await sheet.getByRole('button', { name: 'Amend', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect
    .poll(() => git(repo, 'log', '-1', '--format=%an|%s'))
    .toBe('Lanefold E2E|Add dark mode toggle');
});

test('a hook that refuses the commit: what it printed stays in view, next to the way past it', async ({
  page,
}) => {
  const repo = copyDemo();
  refusingHook(repo, ['src/dashboard.css', '  12:3  error  Unexpected !important', '', '1 problem']);
  const before = git(repo, 'rev-parse', 'HEAD');
  const details = await openChanges(page, repo);
  const box = details.getByRole('form', { name: 'Commit' });
  await box.getByRole('textbox', { name: 'Commit message' }).fill('Write the notes');
  await box.getByRole('button', { name: 'Commit 1 file' }).click();

  const toast = page.getByRole('alert');
  await expect(toast).toContainText('Failed: Commit to main');
  await expect(toast).toContainText(
    'The pre-commit hook refused the commit. To commit anyway, tick “Skip hooks” under More options.',
  );
  // All of what the hook printed, as it printed it, and the option it names in view.
  const refusal = box.getByRole('group', { name: 'The hook’s refusal' });
  await expect(refusal).toContainText('The pre-commit hook refused the commit.');
  await expect(refusal.locator('[data-level="danger"]')).toHaveCSS('border-top-width', '0px');
  await expect(refusal.getByLabel('What the hook printed')).toHaveText(
    'src/dashboard.css\n  12:3  error  Unexpected !important\n\n1 problem',
  );
  const skip = box.getByRole('checkbox', { name: 'Skip hooks' });
  await expect(skip).toBeVisible();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  // The message is still there to commit with.
  await expect(box.getByRole('textbox', { name: 'Commit message' })).toHaveValue('Write the notes');

  await skip.check();
  await box.getByRole('button', { name: 'Commit 1 file' }).click();
  await expect(graphRow(page, 'Write the notes')).toBeVisible();
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Write the notes');
  await expect(refusal).toHaveCount(0);
  // Skipping was for that commit: it is off again.
  await box.getByRole('button', { name: 'More options', exact: true }).click();
  await expect(box.getByRole('checkbox', { name: 'Skip hooks' })).not.toBeChecked();
});

test('the uncommitted file menu names its target and puts staging first and discard last', async ({
  page,
}) => {
  const repo = copyDemo();
  mkdirSync(join(repo, 'logs'));
  writeFileSync(join(repo, 'logs', 'debug.log'), 'debug\n');
  const details = await openChanges(page, repo);
  const menu = page.getByRole('menu');
  const items = menu.getByRole('menuitem');
  const navigation = ['Open changes', 'Open file', 'History of this file', 'Copy path'];

  await fileRow(details, 'dashboard.css').click({ button: 'right' });
  await expect(menu).toHaveAccessibleName('src/dashboard.css');
  await expect(items).toHaveText([
    'Stage',
    ...navigation,
    'Stash this file…',
    'Stop tracking…',
    'Discard changes…',
  ]);
  await page.getByRole('menuitem', { name: 'Open file' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).map((diff) => diff.title))
    .toContain('open src/dashboard.css');

  await fileRow(details, 'NOTES.md').click({ button: 'right' });
  await expect(menu).toHaveAccessibleName('NOTES.md');
  await expect(items).toHaveText(['Unstage', ...navigation, 'Stash this file…', 'Stop tracking…']);
  await page.keyboard.press('Escape');
  await fileRow(details, 'debug.log').hover();
  await expect(details.getByRole('button', { name: 'Stage logs/debug.log' })).toBeVisible();
  await expect(details.getByRole('button', { name: 'Delete logs/debug.log…' })).toHaveCount(0);
  await fileRow(details, 'debug.log').click({ button: 'right' });
  await expect(menu).toHaveAccessibleName('logs/debug.log');
  await expect(items).toHaveText(['Stage', ...navigation, 'Stash this file…', 'Ignore', 'Delete file…']);
  await page.keyboard.press('Escape');

  // The menu key on a row opens its menu; the arrows and Enter choose from it.
  await fileRow(details, 'dashboard.css').focus();
  await page.keyboard.press('ContextMenu');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menu').locator('[data-active="true"]')).toHaveText('Stage');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => git(repo, 'diff', '--cached', '--name-only').split('\n'))
    .toEqual(['NOTES.md', 'src/dashboard.css']);

  // Shift+F10 does the same: unstage it again.
  await expect(details.getByRole('button', { name: 'Unstage src/dashboard.css' })).toBeAttached();
  await fileRow(details, 'dashboard.css').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Unstage' }).click();
  await expect.poll(() => git(repo, 'diff', '--cached', '--name-only')).toBe('NOTES.md');

  // The menu still opens the review before discarding.
  await expect(details.getByRole('button', { name: 'Stage src/dashboard.css', exact: true })).toBeAttached();
  await fileRow(details, 'dashboard.css').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Discard changes…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Discard changes to dashboard.css' });
  await expect(sheet).toContainText('restore --worktree -- src/dashboard.css');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // An untracked file is deleted after the same review.
  await fileRow(details, 'debug.log').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete file…' }).click();
  const deletion = page.getByRole('dialog', { name: 'Discard changes to debug.log' });
  await expect(deletion).toContainText('clean -f -q -- logs/debug.log');
  await deletion.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect.poll(() => existsSync(join(repo, 'logs', 'debug.log'))).toBe(false);
});

test('a conflicted file’s menu opens it and marks it resolved', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(repo, 'README.md'), 'side\n');
  git(repo, 'commit', '-q', '-am', 'Side README');
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(join(repo, 'README.md'), 'main\n');
  git(repo, 'commit', '-q', '-am', 'Main README');
  expect(() => git(repo, 'merge', 'side')).toThrow();
  const details = await openChanges(page, repo);
  await fileRow(details, 'README.md').click({ button: 'right' });
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Open changes',
    'Open file',
    'Mark resolved (stage)',
    'History of this file',
    'Copy path',
  ]);
  // It still has the conflict marked: asked above the list first, with the focus on the safe answer.
  await page.getByRole('menuitem', { name: 'Mark resolved (stage)' }).click();
  const question = details.getByRole('group', { name: 'README.md still has 1 conflict marked' });
  await expect(question).toContainText('README.md still has 1 conflict marked. Mark it as resolved anyway?');
  await expect(question.getByRole('button', { name: 'Open the file' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  expect(git(repo, 'diff', '--name-only', '--diff-filter=U')).toBe('README.md');

  await fileRow(details, 'README.md').hover();
  await details.getByRole('button', { name: 'Mark README.md resolved (stage)' }).click();
  await question.getByRole('button', { name: 'Mark as resolved' }).click();
  await expect.poll(() => git(repo, 'diff', '--name-only', '--diff-filter=U')).toBe('');
  await expect(question).toBeHidden();
});

test('options keep the repository, counts and commit controls in place and name active overrides', async ({
  page,
}) => {
  const details = await openChanges(page, copyDemo());
  const message = details.getByRole('textbox', { name: 'Commit message' });
  await message.fill('Improve dashboard spacing');
  const more = details.getByRole('button', { name: 'More options' });
  const commit = details.getByRole('button', { name: 'Commit 1 file' });
  const header = details.getByText('on main', { exact: true });
  const counts = details.getByText('1 staged, 1 modified', { exact: true });
  await expect(counts).toBeInViewport({ ratio: 1 });
  const positions = async () =>
    Promise.all([header, counts, message, commit].map((item) => item.boundingBox()));
  const initial = await positions();
  await more.click();
  await expect(details.getByText('aurora', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(header).toBeInViewport({ ratio: 1 });
  await expect(counts).toBeInViewport({ ratio: 1 });
  expect(await positions()).toEqual(initial);
  const skip = details.getByRole('checkbox', { name: 'Skip hooks' });
  await expect(skip).not.toBeChecked();
  await skip.check();
  const author = details.getByLabel('Author', { exact: true });
  await author.fill('Alice Archer <alice@example.com>');
  await author.press('Escape');
  await expect(more).toBeFocused();
  await expect(details.getByText('Skip hooks', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(details.getByText('Author: Alice Archer')).toBeInViewport({ ratio: 1 });
  await more.click();
  await expect(skip).toBeChecked();
  await details.getByRole('button', { name: 'Done' }).click();
  await expect(more).toBeFocused();
  await expect(message).toHaveValue('Improve dashboard spacing');
});

test('a long file list scrolls without moving the message, counts or actions', async ({ page }) => {
  const repo = copyDemo();
  for (let n = 0; n < 18; n++) writeFileSync(join(repo, 'src', 'card-' + n + '.css'), 'demo');
  const details = await openChanges(page, repo);
  const message = details.getByRole('textbox', { name: 'Commit message' });
  const counts = details.getByText('1 staged, 1 modified, 18 untracked');
  await expect(counts).toBeInViewport({ ratio: 1 });
  await expect(message).toBeInViewport({ ratio: 1 });
  const initial = await message.boundingBox();
  await message.fill('Dashboard changes');
  const last = fileRow(details, 'card-9.css');
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(counts).toBeInViewport({ ratio: 1 });
  await expect(details.getByRole('button', { name: 'Commit 1 file' })).toBeInViewport({ ratio: 1 });
  expect(await message.boundingBox()).toEqual(initial);
  await details.getByRole('button', { name: 'More options' }).click();
  await page.keyboard.press('Escape');
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(message).toHaveValue('Dashboard changes');
});

test('the shortest full changes pane still fits a file, draft and both commit actions', async ({ page }) => {
  const details = await openChanges(page, copyDemo());
  await page.setViewportSize({ width: 320, height: 240 });
  await details.getByRole('button', { name: 'View changes' }).click();
  const message = details.getByRole('textbox', { name: 'Commit message' });
  await message.fill('Keep controls visible');
  await expect(fileRow(details, 'NOTES.md')).toBeInViewport({ ratio: 1 });
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect(details.getByRole('button', { name: 'Commit 1 file' })).toBeInViewport({ ratio: 1 });
  await expect(details.getByRole('button', { name: 'Commit & Push' })).toBeInViewport({ ratio: 1 });
});
