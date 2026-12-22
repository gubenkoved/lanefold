import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { debugUrl, git } from './support';
import { copyDemoWithRemote, pushFromElsewhere } from './syncFixtures';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string, confirm?: 'never' | 'always') {
  await page.goto(harnessUrl({ repo }));
  const sync = page.getByRole('group', { name: 'Sync', exact: true });
  await expect(sync).toBeVisible();
  if (confirm) {
    const response = await page.request.get(debugUrl(page, 'settings', { set: JSON.stringify({ confirm }) }));
    expect(response.ok()).toBe(true);
  }
  return {
    button: (name: string) => sync.getByRole('button', { name, exact: true }),
    item: (name: string) => page.getByRole('menuitem', { name, exact: true }),
    sheet: page.locator('[data-operation-sheet]'),
    cancel: async () => {
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-operation-sheet]')).toBeHidden();
    },
  };
}

test('Push updates the branch and leaves a same-named tag untouched', async ({ page }) => {
  const { repo, remote } = copyDemoWithRemote({ stash: 'including untracked' });
  git(repo, 'tag', '-a', 'main', '-m', 'Initial release', 'HEAD~1');
  git(repo, 'push', '-q', 'origin', 'refs/tags/main:refs/tags/main');
  const tip = git(repo, 'rev-parse', 'HEAD');
  const tag = git(remote, 'rev-parse', 'refs/tags/main');
  const { button, sheet } = await open(page, repo, 'always');
  await button('Push').click({ modifiers: ['Shift'] });
  await expect(sheet).toContainText('git push origin refs/heads/main:refs/heads/main');
  await sheet.getByRole('button', { name: 'Push', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(remote, 'rev-parse', 'refs/heads/main')).toBe(tip);
  expect(git(remote, 'rev-parse', 'refs/tags/main')).toBe(tag);
});

test('even with confirmation off, push shortcuts open an editable, one-time review', async ({ page }) => {
  const { repo, remote } = copyDemoWithRemote();
  const before = git(remote, 'rev-parse', 'main');
  const { button, item, sheet, cancel } = await open(page, repo, 'never');
  const push = button('Push');
  const skip = sheet.getByLabel('Skip local pre-push hook for this push');
  await push.click({ button: 'right' });
  const title = page
    .getByRole('menu', { name: 'main to origin/main', exact: true })
    .getByTitle('main to origin/main');
  await expect(title.locator('svg[aria-hidden="true"]')).toBeVisible();
  await expect(title).not.toContainText('→');
  await expect(item('Force push with lease…')).toHaveCount(0);
  await item('Skip local pre-push hook…').click();
  await expect(skip).toBeChecked();
  await expect(sheet).toContainText('git push --no-verify origin refs/heads/main:refs/heads/main');
  await expect(sheet).toContainText('Server checks still apply');
  await sheet.getByLabel(/Also push annotated tags/).check();
  await expect(sheet).toContainText(
    'git push --follow-tags --no-verify origin refs/heads/main:refs/heads/main',
  );
  await cancel();
  expect(git(remote, 'rev-parse', 'main')).toBe(before);
  await push.click({ modifiers: ['Shift'] });
  await expect(skip).not.toBeChecked();
  await expect(sheet).toContainText('git push origin refs/heads/main:refs/heads/main');
  await cancel();
  await push.press('Shift+F10');
  await expect(item('Include annotated tags…')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(push).toBeFocused();
  await push.press('Shift+Enter');
  await expect(sheet).toContainText('git push origin refs/heads/main:refs/heads/main');
  await cancel();
  expect(git(remote, 'rev-parse', 'main')).toBe(before);
});

test('skipping the hook waits for the updated command and resets if the reviewed plan expires', async ({
  page,
}) => {
  const { repo, remote } = copyDemoWithRemote();
  const before = git(remote, 'rev-parse', 'main');
  const { button, sheet } = await open(page, repo);
  await button('Push').click({ modifiers: ['Shift'] });
  await expect(sheet).toContainText('git push origin refs/heads/main:refs/heads/main');
  const skip = sheet.getByLabel(/Skip local/);
  await skip.press('Space');
  await page.keyboard.press('Control+Enter');
  await expect(sheet).toContainText('Not run yet');
  await expect(sheet).toContainText('git push --no-verify origin refs/heads/main:refs/heads/main');
  git(repo, 'branch', 'new-branch');
  await sheet.locator('[data-primary]').click();
  await expect(skip).not.toBeChecked();
  await expect(sheet).toContainText('git push origin refs/heads/main:refs/heads/main');
  expect(git(remote, 'rev-parse', 'main')).toBe(before);
});

test('a rejected push offers a fresh review with checks restored', async ({ page }) => {
  const { repo, remote } = copyDemoWithRemote();
  const before = git(remote, 'rev-parse', 'main');
  writeFileSync(join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { button, item, sheet } = await open(page, repo);
  await button('Push').click({ button: 'right' });
  await item('Skip local pre-push hook…').click();
  await expect(sheet).toContainText('git push --no-verify origin refs/heads/main:refs/heads/main');
  await sheet.locator('[data-primary]').click();
  const failure = page.getByRole('alert');
  await expect(failure.getByRole('button', { name: 'Git Console' })).toBeVisible();
  await failure.getByRole('button', { name: 'Review push…' }).click();
  await expect(sheet).toContainText('git push origin refs/heads/main:refs/heads/main');
  await expect(sheet.getByLabel(/Skip local/)).not.toBeChecked();
  expect(git(remote, 'rev-parse', 'main')).toBe(before);
});

test('fetch presets combine, select a remote and return to all remotes', async ({ page }) => {
  const { repo, remote } = copyDemoWithRemote();
  git(repo, 'remote', 'add', 'fork', remote);
  const { button, item, sheet, cancel } = await open(page, repo, 'never');
  const fetch = button('Fetch');
  await fetch.click({ button: 'right' });
  await item('Fetch and prune…').click();
  await expect(sheet).toContainText('git fetch --prune --all');
  await sheet.getByLabel('Fetch all tags').check();
  await expect(sheet).toContainText('git fetch --prune --tags --all');
  await sheet.getByRole('button', { name: 'All remotes' }).click();
  await page.getByRole('option', { name: 'fork' }).click();
  await expect(sheet).toContainText('git fetch --prune --tags fork');
  await sheet.getByRole('button', { name: 'fork' }).click();
  await expect(page.getByRole('option', { name: 'All remotes' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'fork' }).click();
  await page.getByRole('option', { name: 'All remotes' }).click();
  await expect(sheet).toContainText('git fetch --prune --tags --all');
  await cancel();
  await fetch.press('Shift+F10');
  await item('Fetch from…').click();
  await page.getByRole('option', { name: 'origin' }).click();
  await expect(sheet).toContainText('git fetch origin');
  await cancel();
  expect(git(repo, 'branch', '-r', '--list', 'fork/*')).toBe('');
});

test('pull choices override the configured mode for one review, with force offered only on divergence', async ({
  page,
}) => {
  const fixture = copyDemoWithRemote({ stash: true });
  const { repo, remote } = fixture;
  git(repo, 'config', 'pull.rebase', 'false');
  const theirs = pushFromElsewhere(fixture, 'Other work');
  git(repo, 'fetch', '-q', 'origin');
  const { button, item, sheet, cancel } = await open(page, repo, 'never');
  const pull = button('Pull');
  await pull.press('Shift+F10');
  await expect(
    page.getByText('Configured by pull.rebase (merge). Change it for this pull only.'),
  ).toBeVisible();
  await item('Pull with rebase…').click();
  await expect(sheet).toContainText('git pull --rebase --no-autostash origin refs/heads/main');
  await cancel();
  await pull.click({ button: 'right' });
  await item('Fast-forward only…').click();
  await expect(sheet.locator('[data-primary]')).toBeDisabled();
  await expect(sheet).toContainText('have diverged');
  await cancel();
  await pull.click({ modifiers: ['Shift'] });
  await expect(sheet).toContainText('As git is set to: pull.rebase');
  await expect(sheet.getByRole('radio', { name: 'Merge' })).toBeChecked();
  await cancel();
  await button('Push').click({ button: 'right' });
  await expect(item('Skip local pre-push hook…')).toBeDisabled();
  await item('Force push with lease…').click();
  await expect(sheet).toContainText('--force-with-lease=refs/heads/main:' + theirs);
  await expect(sheet).toContainText('Removes commits from the remote');
  await cancel();
  expect(git(remote, 'rev-parse', 'main')).toBe(theirs);
});

test('with no upstream, choose a pull source or review publication without changing tracking', async ({
  page,
}) => {
  const { repo } = copyDemoWithRemote({ stash: true });
  git(repo, 'switch', '-q', '-c', 'topic');
  const { button, item, sheet, cancel } = await open(page, repo);
  await button('Pull').click({ button: 'right' });
  await expect(item('Review pull…')).toBeDisabled();
  await item('Pull from another branch…').click();
  await page.getByRole('option', { name: 'origin/review/maps' }).click();
  await expect(sheet).toContainText('Pull origin/review/maps into topic');
  await cancel();
  await button('Publish branch').click({ button: 'right' });
  await item('Review publish…').click();
  await expect(sheet).toContainText('git push --set-upstream origin refs/heads/topic:refs/heads/topic');
  await cancel();
  await button('Publish branch').click({ button: 'right' });
  await item('Push to another branch…').click();
  const name = sheet.getByLabel('Branch on origin');
  await name.fill('staging');
  const skip = sheet.getByLabel(/Skip local/);
  const force = sheet.getByLabel(/Force push, with lease/);
  await skip.check();
  await force.check();
  await expect(sheet).toContainText('--no-verify');
  await name.fill('elsewhere');
  await expect(skip).not.toBeChecked();
  await expect(force).not.toBeChecked();
  await cancel();
  expect(git(repo, 'for-each-ref', '--format=%(upstream)', 'refs/heads/topic')).toBe('');
});

test('a single remote, detached HEAD and an ordinary fetch with confirmation on', async ({ page }) => {
  const { repo } = copyDemoWithRemote({ stash: true });
  git(repo, 'switch', '--detach', '-q');
  const { button, item, sheet, cancel } = await open(page, repo, 'always');
  await expect(button('Pull')).toBeDisabled();
  await expect(button('Push')).toBeDisabled();
  await button('Fetch').click({ button: 'right' });
  await expect(item('Fetch from…')).toHaveCount(0);
  await item('Fetch all tags…').click();
  await expect(sheet).toContainText('git fetch --tags origin');
  await cancel();
  await button('Fetch').click();
  await expect(sheet).toContainText('git fetch origin');
});

test('a long branch name fits in a narrow menu and a missing upstream still allows another source', async ({
  page,
}) => {
  const { repo } = copyDemoWithRemote({ stash: true });
  const branch = 'feature/very-long-branch-name-in-a-narrow-panel-for-a-sync-operation';
  git(repo, 'branch', '-m', branch);
  git(repo, 'branch', '-rd', 'origin/main');
  await page.setViewportSize({ width: 320, height: 500 });
  const { button, item } = await open(page, repo);
  await button('Pull').click();
  const menu = page.getByRole('menu', { name: `origin/main (gone) to ${branch}` });
  await expect(menu).toBeVisible();
  const title = menu.getByTitle(`origin/main (gone) to ${branch}`);
  const arrow = title.locator('svg');
  await expect(arrow).toBeInViewport({ ratio: 1 });
  await expect(title.getByText(branch, { exact: true })).toBeInViewport();
  const bounds = await menu.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  await expect(item('Review pull…')).toBeDisabled();
  await expect(item('Pull from another branch…')).toBeEnabled();
});

test('the sync menus, reviews and results name the server branch with custom tracking', async ({ page }) => {
  const demo = copyDemoWithRemote({ stash: 'including untracked' });
  const { repo, remote } = demo;
  git(repo, 'remote', 'rename', 'origin', 'team/ci');
  git(repo, 'config', 'remote.team/ci.fetch', '+refs/heads/*:refs/remotes/cache/branches/*');
  git(repo, 'fetch', '-q', 'team/ci');
  const { button, sheet, item, cancel } = await open(page, repo);
  await button('Push').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'main to team/ci/main' })).toBeVisible();
  await item('Review push…').click();
  await expect(sheet).toContainText('git push team/ci refs/heads/main:refs/heads/main');
  await expect(sheet).not.toContainText('cache/branches');
  await cancel();
  await button('Push').click();
  await expect(page.getByRole('status')).toContainText('Pushed main to team/ci (1 commit)');
  expect(git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
  const tip = pushFromElsewhere(demo, 'A clean fast-forward');
  await button('Pull').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'team/ci/main to main' })).toBeVisible();
  await item('Review pull…').click();
  await expect(sheet).toContainText('team/ci refs/heads/main');
  await cancel();
  await button('Pull').click();
  await expect(page.getByRole('status')).toContainText('Fast-forwarded main by 1 commit from team/ci/main');
  expect(git(repo, 'rev-parse', 'main')).toBe(tip);
});

test('multiple push URLs require the finished review even with confirmation off', async ({ page }) => {
  const { repo, remote, dir } = copyDemoWithRemote();
  const mirror = join(dir, 'backup.git');
  cpSync(remote, mirror, { recursive: true });
  git(repo, 'remote', 'set-url', '--add', '--push', 'origin', remote);
  git(repo, 'remote', 'set-url', '--add', '--push', 'origin', mirror);
  const old = git(remote, 'rev-parse', 'main');
  const tip = git(repo, 'rev-parse', 'main');
  const { button, sheet } = await open(page, repo, 'never');
  await button('Push').click();
  await expect(sheet).toContainText('2 push destinations');
  await expect(sheet).toContainText(remote);
  await expect(sheet).toContainText(mirror);
  await sheet.getByLabel(/Also push annotated tags/).check();
  await page.keyboard.press('Control+Enter');
  await expect(sheet).toContainText('Not run yet');
  for (const path of [remote, mirror]) expect(git(path, 'rev-parse', 'main')).toBe(old);
  await page.setViewportSize({ width: 416, height: 600 });
  await expect(sheet.getByRole('note')).toBeInViewport({ ratio: 1 });
  const confirm = sheet.getByRole('button', { name: 'Push to both' });
  await expect(confirm).toBeInViewport();
  expect(await confirm.evaluate((button) => button.scrollHeight <= button.clientHeight)).toBe(true);
  await confirm.click();
  for (const path of [remote, mirror]) await expect.poll(() => git(path, 'rev-parse', 'main')).toBe(tip);
});

test('a separate push URL requires review and a change refreshes it without sending', async ({ page }) => {
  const { repo, remote, dir } = copyDemoWithRemote();
  const mirror = join(dir, 'mirror.git');
  cpSync(remote, mirror, { recursive: true });
  git(repo, 'remote', 'set-url', '--push', 'origin', mirror);
  const old = git(remote, 'rev-parse', 'main');
  const { button, sheet } = await open(page, repo, 'never');
  await button('Push').click();
  await expect(sheet).toContainText(mirror);
  await expect(sheet).toContainText('differs from the fetch URL');
  git(repo, 'remote', 'set-url', '--push', 'origin', remote);
  await sheet.locator('[data-primary]').click();
  await expect(sheet.getByRole('alert')).toContainText('Push stopped');
  await expect(sheet.getByRole('alert')).toHaveAttribute('data-variant', 'band');
  await expect(sheet).toContainText(remote);
  await expect(sheet).not.toContainText(mirror);
  for (const path of [remote, mirror]) expect(git(path, 'rev-parse', 'main')).toBe(old);
  await sheet.locator('[data-primary]').click();
  await expect.poll(() => git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
  expect(git(mirror, 'rev-parse', 'main')).toBe(old);
});
