import { chmodSync, cpSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow } from './support';
import { copyDemoWithRemote } from './syncFixtures';

/** Opens the repository with the uncommitted changes selected. */
async function openChanges(page: Page, repo: string) {
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('heading', { name: 'Uncommitted changes' })).toBeVisible();
  return details;
}

/** A file's row in the details pane (its actions appear on hover). */
function fileRow(details: Locator, name: string) {
  return details.getByRole('listitem').filter({ hasText: name }).first();
}

test('stages a file, commits from the details pane, and Undo puts the changes back', async ({ page }) => {
  const repo = copyDemo();
  const before = git(repo, 'rev-parse', 'HEAD');
  const details = await openChanges(page, repo);

  const css = fileRow(details, 'dashboard.css');
  await css.hover();
  await css.getByRole('button', { name: 'Stage' }).click();
  await expect.poll(() => git(repo, 'diff', '--cached', '--name-only')).toContain('src/dashboard.css');

  const commit = details.getByRole('form', { name: 'Commit' });
  await expect(commit.getByRole('button', { name: 'Commit 2 files' })).toBeDisabled();
  await commit.getByRole('textbox', { name: 'Commit message' }).fill('Write notes and tweak the dashboard');
  await commit.getByRole('textbox', { name: 'Commit message' }).press('Control+Enter');

  await expect(graphRow(page, 'Write notes and tweak the dashboard')).toBeVisible();
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Write notes and tweak the dashboard');
  expect(git(repo, 'rev-parse', 'HEAD~1')).toBe(before);
  expect(git(repo, 'status', '--porcelain')).toBe('');

  // Undo takes the commit back; its changes stay staged.
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(graphRow(page, 'Write notes and tweak the dashboard')).toBeHidden();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  expect(git(repo, 'diff', '--cached', '--name-only').split('\n').sort()).toEqual([
    'NOTES.md',
    'src/dashboard.css',
  ]);
});

test('discards a file’s changes after review, and Undo brings them back', async ({ page }) => {
  const repo = copyDemo();
  const edited = readFileSync(join(repo, 'src/dashboard.css'), 'utf8');
  const details = await openChanges(page, repo);

  const css = fileRow(details, 'dashboard.css');
  await css.locator('[data-main]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Discard changes…' }).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('restore --worktree -- src/dashboard.css');
  await expect(sheet).toContainText('Undo brings them back');
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'status', '--porcelain', '--', 'src/dashboard.css')).toBe('');
  // The staged file is untouched.
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('NOTES.md');

  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => readFileSync(join(repo, 'src/dashboard.css'), 'utf8')).toBe(edited);
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('NOTES.md');
});

test('Undo protects a later executable change and can be retried from the toolbar', async ({ page }) => {
  test.skip(process.platform === 'win32', 'Requires POSIX file modes.');
  const repo = copyDemo();
  const file = join(repo, 'src/dashboard.css');
  const edited = readFileSync(file, 'utf8');
  const details = await openChanges(page, repo);
  const css = fileRow(details, 'dashboard.css');
  await css.locator('[data-main]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Discard changes…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard', exact: true }).click();
  const undo = page.getByRole('status').getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  const mode = statSync(file).mode;
  const discarded = readFileSync(file, 'utf8');
  chmodSync(file, mode ^ 0o100);
  await undo.click();
  await expect(page.getByRole('alert')).toContainText('executable');
  expect(statSync(file).mode).toBe(mode ^ 0o100);
  expect(readFileSync(file, 'utf8')).toBe(discarded);
  chmodSync(file, mode);
  await page.getByRole('button', { name: /^Undo:/ }).click();
  await expect.poll(() => readFileSync(file, 'utf8')).toBe(edited);
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('NOTES.md');
});

for (const andPush of [false, true]) {
  test(`staging changes during ${andPush ? 'Commit & Push' : 'Commit'} require review even with confirmations off`, async ({
    page,
  }) => {
    const { repo, remote } = copyDemoWithRemote();
    const head = git(repo, 'rev-parse', 'HEAD');
    const remoteHead = git(remote, 'rev-parse', 'main');
    // Another client replaces a staged blob just after planning and before execution.
    let changed = false;
    await page.routeWebSocket(/\/rpc/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        if (!changed && typeof message === 'string' && JSON.parse(message).method === 'op.execute') {
          changed = true;
          writeFileSync(join(repo, 'NOTES.md'), 'later');
          git(repo, 'add', 'NOTES.md');
        }
        server.send(message);
      });
    });
    const details = await openChanges(page, repo);
    await page.request.get(debugUrl(page, 'settings', { set: JSON.stringify({ confirm: 'never' }) }));
    const message = details.getByRole('textbox', { name: 'Commit message' });
    await message.fill('Notes draft');
    await message.press(andPush ? 'Control+Shift+Enter' : 'Control+Enter');
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('alert')).toHaveAttribute('data-variant', 'band');
    await expect(sheet.getByRole('alert')).toContainText('Staging changed');
    await expect(sheet).toContainText('NOTES.md');
    await expect(sheet).toContainText('Notes draft');
    const confirm = sheet.getByRole('button', { name: andPush ? 'Commit & Push' : 'Commit', exact: true });
    await expect(confirm).toBeDisabled();
    await page.keyboard.press('Control+Enter');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(remote, 'rev-parse', 'main')).toBe(remoteHead);
    if (!andPush) {
      await sheet.getByRole('button', { name: 'Cancel' }).click();
      await expect(sheet).toBeHidden();
      await expect(message).toHaveValue('Notes draft');
      expect(git(repo, 'show', ':NOTES.md')).toBe('later');
      return;
    }
    await sheet.getByRole('checkbox', { name: 'I reviewed the updated staged changes' }).check();
    await confirm.click();
    await expect.poll(() => git(remote, 'log', '-1', '--format=%s', 'main')).toBe('Notes draft');
    expect(git(remote, 'show', 'main:NOTES.md')).toBe('later');
  });
}

test('replacing a reviewed blob again resets consent before an older commit can be amended', async ({
  page,
}) => {
  const repo = copyDemo();
  const head = git(repo, 'rev-parse', 'HEAD');
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: 'Amend with the staged changes…' }).click();
  const sheet = page.getByRole('dialog');
  const amend = sheet.getByRole('button', { name: 'Amend', exact: true });
  await expect(amend).toBeEnabled();
  const check = sheet.getByRole('checkbox', { name: 'I reviewed the updated staged changes' });
  for (const text of ['replacement', 'another replacement']) {
    writeFileSync(join(repo, 'NOTES.md'), text);
    git(repo, 'add', 'NOTES.md');
    await amend.click();
    await expect(sheet).toContainText('Staging changed');
    await expect(check).not.toBeChecked();
    await expect(amend).toBeDisabled();
    await page.keyboard.press('Control+Enter');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    await check.check();
    await expect(amend).toBeEnabled();
  }
  await amend.click();
  await expect(sheet).toBeHidden();
  expect(git(repo, 'show', 'HEAD~2:NOTES.md')).toBe('another replacement');
});

test('Commit & Push commits locally and waits for review before pushing to a separate URL', async ({
  page,
}) => {
  const { repo, remote, dir } = copyDemoWithRemote();
  const mirror = join(dir, 'mirror.git');
  cpSync(remote, mirror, { recursive: true });
  git(repo, 'remote', 'set-url', '--push', 'origin', mirror);
  const old = git(remote, 'rev-parse', 'main');
  const details = await openChanges(page, repo);
  await page.request.get(debugUrl(page, 'settings', { set: JSON.stringify({ confirm: 'never' }) }));
  const message = details.getByRole('textbox', { name: 'Commit message' });
  await message.fill('Ready for review');
  await message.press('Control+Shift+Enter');
  const sheet = page.locator('[data-operation-sheet]');
  await expect(sheet).toContainText(mirror);
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Ready for review');
  expect(git(mirror, 'rev-parse', 'main')).toBe(old);
  await sheet.locator('[data-primary]').click();
  await expect.poll(() => git(mirror, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
  expect(git(remote, 'rev-parse', 'main')).toBe(old);
});
