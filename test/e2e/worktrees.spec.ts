import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git } from './support';

test.use({ viewport: { width: 1440, height: 520 } });

test('opens a branch in a new worktree from the branches pane', async ({ page, request }) => {
  const repo = copyDemo();
  await page.goto(harnessUrl({ repo }));

  const pane = page.getByRole('complementary', { name: 'Branches' });
  await pane.getByRole('treeitem', { name: 'login' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit branch' }).click();
  await page.getByRole('menuitem', { name: 'Open in a new worktree…' }).click();
  const sheet = page.getByRole('dialog');
  const folder = join(dirname(repo), 'aurora-feature-login');
  await expect(sheet.getByRole('textbox', { name: 'Folder' })).toHaveValue(folder);
  const guidance = sheet.locator('li[data-level="info"]');
  await expect(guidance).toHaveText('Worktrees share commits and branches. Each folder has its own files.');
  await expect(guidance).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(guidance).toHaveCSS('border-top-width', '0px');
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

test('a branch already open elsewhere offers its worktree directly after the warning', async ({ page }) => {
  const repo = copyDemo();
  const linked = join(dirname(repo), 'aurora-login');
  git(repo, 'worktree', 'add', '-q', linked, 'feature/login');
  await page.goto(harnessUrl({ repo }));
  await expect(page.getByRole('group', { name: 'Worktrees' })).toContainText('aurora-login');
  const operation = { kind: 'addWorktree', path: '../another', branch: 'feature/login' };
  await page.request.get(
    debugUrl(page, 'command', {
      command: 'runOperation',
      args: JSON.stringify({ repoId: repo, operation, review: true }),
    }),
  );
  const sheet = page.getByRole('dialog');
  const warning = sheet.locator('li[data-level="danger"]');
  await expect(warning.locator('strong')).toHaveText('feature/login is already checked out.');
  await expect(warning).toContainText('aurora-login');
  await expect(warning).toHaveCSS('border-top-width', '0px');
  await expect(sheet.locator('li[data-level="info"]')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Open its worktree' })).toBeEnabled();
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
});

test('clean worktree removal starts on Cancel and keeps deliberate keyboard confirmation', async ({
  page,
}) => {
  const repo = copyDemo();
  const folder = join(dirname(repo), 'aurora-clean');
  git(repo, 'worktree', 'add', '-q', '-b', 'clean', folder);
  await page.goto(harnessUrl({ repo }));
  const row = page.getByRole('group', { name: 'Worktrees' }).getByText('aurora-clean');
  const sheet = page.getByRole('dialog');
  const cancel = sheet.getByRole('button', { name: 'Cancel' });
  const remove = sheet.getByRole('button', { name: 'Remove worktree', exact: true });
  const review = async () => {
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove worktree…' }).click();
    await expect(remove).toBeEnabled();
    await expect(cancel).toBeFocused();
  };

  await review();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  expect(existsSync(folder)).toBe(true);

  await review();
  await page.keyboard.press('Tab');
  await expect(remove).toBeFocused();
  await expect(remove).toHaveCSS('outline-offset', '2px');
  await expect(remove).toHaveCSS(
    'outline-color',
    await sheet.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).color),
  );
  await page.keyboard.press('Shift+Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => existsSync(folder)).toBe(false);
});

async function missingReview(page: Page, unique: boolean) {
  const repo = copyDemo({ stash: true });
  const folder = join(dirname(repo), 'charts');
  const sibling = join(dirname(repo), 'calendar');
  for (const path of [folder, sibling]) {
    git(repo, 'worktree', 'add', '-q', '--detach', path, 'HEAD');
    if (unique || path === sibling) git(path, 'commit', '--allow-empty', '-qm', 'New work');
    renameSync(path, path + '-moved');
  }
  await page.goto(harnessUrl({ repo }));
  const row = page.getByRole('group', { name: 'Worktrees' }).getByText('charts', { exact: true });
  await expect(row).toBeVisible();
  const response = await page.request.get(
    debugUrl(page, 'settings', { set: JSON.stringify({ confirm: 'never' }) }),
  );
  expect(response.ok()).toBe(true);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Forget this worktree…' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Forget missing worktree');
  await expect(sheet).toContainText(folder);
  await expect(sheet).not.toContainText('worktree prune');
  const forget = sheet.getByRole('button', { name: 'Forget worktree', exact: true });
  return { repo, folder, sibling, sheet, forget };
}

test('forgetting a missing worktree keeps the saved branch and all other registrations', async ({ page }) => {
  const { repo, folder, sibling, sheet, forget } = await missingReview(page, true);
  const tip = git(folder + '-moved', 'rev-parse', 'HEAD');
  const discard = sheet.getByRole('checkbox', { name: /Forget without keeping this commit/ });
  const messages = sheet.locator('li[data-level]');
  const loss = 'Forgetting this worktree could lose 1 commit.';
  await expect(discard).not.toBeChecked();
  await expect(messages.first().locator('strong')).toHaveText(loss);
  await expect(messages.nth(1)).toContainText('Save on a branch without switching.');
  await expect(messages.nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await discard.check();
  await expect(forget).toBeEnabled();
  await expect(messages.first()).toHaveAttribute('data-level', 'danger');
  await expect(messages.locator('strong')).toHaveText([loss, 'Undo cannot restore this worktree.']);
  await expect(messages.nth(1)).toContainText('reconnect it instead.');
  await discard.uncheck();
  await sheet.getByRole('textbox', { name: 'Branch name' }).fill('save/charts');
  await sheet.getByRole('button', { name: 'Create branch first' }).click();
  await expect(forget).toBeEnabled();
  await expect(messages.first().locator('strong')).toHaveText('Undo cannot restore this worktree.');
  await expect(messages.first()).toContainText('reconnect it instead.');
  await expect(messages.first()).toHaveCSS('border-top-width', '0px');
  await expect(messages.nth(1)).toHaveText(`A branch or tag already contains ${tip.slice(0, 8)}.`);
  await expect(messages.nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(git(repo, 'rev-parse', 'save/charts')).toBe(tip);
  expect(git(repo, 'worktree', 'list')).toContain(folder);
  await forget.click();
  await expect.poll(() => git(repo, 'worktree', 'list')).not.toContain(folder);
  expect(git(repo, 'worktree', 'list')).toContain(sibling);
  expect(git(repo, 'rev-parse', 'save/charts')).toBe(tip);
});

test('with confirmations off, still review and stop if a missing folder returns', async ({ page }) => {
  const { repo, folder, sheet, forget } = await missingReview(page, false);
  await expect(forget).toBeEnabled();
  renameSync(folder + '-moved', folder);
  await forget.click();
  await expect(sheet).toContainText('The folder changed');
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  expect(existsSync(join(folder, '.git'))).toBe(true);
  expect(git(repo, 'worktree', 'list')).toContain(folder);
});

async function detachedReview(page: Page, dirty = false) {
  const repo = copyDemo({ stash: true });
  const folder = join(dirname(repo), 'aurora-prototype');
  git(repo, 'worktree', 'add', '-q', '--detach', folder, 'HEAD');
  git(folder, 'commit', '--allow-empty', '-qm', 'Try a chart');
  const tip = git(folder, 'rev-parse', 'HEAD');
  if (dirty) writeFileSync(join(folder, 'notes.txt'), 'only copy');
  await page.goto(harnessUrl({ repo }));
  await page
    .getByRole('group', { name: 'Worktrees' })
    .getByText('aurora-prototype')
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove worktree…' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('could lose 1 commit.');
  await expect(sheet).toContainText(tip.slice(0, 8));
  await expect(sheet).not.toContainText('worktree remove');
  const discard = sheet.getByRole('checkbox', { name: /Remove without keeping this commit/ });
  await expect(discard).not.toBeChecked();
  const create = sheet.getByRole('button', { name: 'Create branch first' });
  await expect(create).toBeDisabled();
  return { repo, folder, tip, sheet, discard, create };
}

test('the detached worktree review emphasizes the loss and keeps branch guidance separate', async ({
  page,
}) => {
  const { sheet, discard, tip } = await detachedReview(page);
  const risk = sheet.getByRole('listitem').filter({ hasText: 'could lose 1 commit.' });
  const advice = sheet.getByRole('listitem').filter({ hasText: 'Creating a branch keeps' });
  await expect(risk.locator('strong')).toHaveText('Removing this worktree could lose 1 commit.');
  await expect(risk).toContainText(`No branch or tag contains the latest commit (${tip.slice(0, 8)}).`);
  await expect(risk).toHaveAttribute('data-level', 'warning');
  await expect(advice).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.setViewportSize({ width: 360, height: 520 });
  await expect(risk).toHaveCSS('border-top-width', '0px');
  await expect(risk.locator('.codicon')).toBeInViewport({ ratio: 1 });
  expect(await risk.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await discard.check();
  await expect(risk).toHaveAttribute('data-level', 'danger');
  await expect(risk.locator('strong')).toHaveText('Removing this worktree could lose 1 commit.');
  await expect(advice).toHaveCount(0);
  await discard.uncheck();
  await expect(advice).toBeVisible();
  await expect(risk).toHaveAttribute('data-level', 'warning');
});

test('narrow reviews keep the actions readable and both keyboard shortcuts working', async ({ page }) => {
  const { repo, folder, tip, sheet, create } = await detachedReview(page);
  const reminder = sheet.locator('footer kbd').first();
  const cancel = sheet.getByRole('button', { name: 'Cancel' });
  await expect(reminder).toBeVisible();
  for (const width of [360, 320, 480]) {
    await page.setViewportSize({ width, height: 300 });
    await expect(create).toBeInViewport({ ratio: 1 });
    expect(await create.evaluate((button) => button.scrollHeight - button.clientHeight)).toBe(0);
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(reminder).toBeHidden();
  }
  await page.setViewportSize({ width: 720, height: 480 });
  await expect(reminder).toBeVisible();
  await page.setViewportSize({ width: 360, height: 480 });
  await sheet.getByRole('textbox', { name: 'Branch name' }).fill('save/compact');
  await expect(create).toBeEnabled();
  await page.keyboard.press('Control+Enter');
  await expect(sheet.getByRole('button', { name: 'Remove worktree', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect(git(repo, 'rev-parse', 'save/compact')).toBe(tip);
  expect(existsSync(folder)).toBe(true);
});

test('saving detached work creates the branch first and requires a separate removal click', async ({
  page,
}) => {
  const { repo, folder, tip, sheet, discard, create } = await detachedReview(page);
  const field = sheet.getByRole('textbox', { name: 'Branch name' });
  const position = async () => (await discard.boundingBox())!.y;
  await expect(field).toBeFocused();
  // Let the sheet's entrance finish before measuring.
  await page.waitForTimeout(350);
  const top = await position();
  await field.fill('feature/charts');
  await expect(create).toBeEnabled();
  expect(await position()).toBeCloseTo(top, 0);
  await discard.check();
  const remove = sheet.getByRole('button', { name: 'Remove worktree', exact: true });
  await expect(remove).toBeEnabled();
  expect(await position()).toBeCloseTo(top, 0);
  await discard.uncheck();
  await expect(field).toHaveValue('feature/charts');
  await expect(create).toBeEnabled();
  await create.click();
  await expect(remove).toBeEnabled();
  const warning = sheet.locator('li[data-level="warning"]');
  await expect(warning.locator('strong')).toHaveText('The folder is deleted.');
  await expect(warning).toContainText(`A branch or tag already contains ${tip.slice(0, 8)}.`);
  await expect(warning).toHaveCSS('border-top-width', '0px');
  expect(existsSync(folder)).toBe(true);
  expect(git(repo, 'branch', '--show-current')).toBe('main');
  expect(git(repo, 'rev-parse', 'refs/heads/feature/charts')).toBe(tip);
  await remove.click();
  await expect.poll(() => existsSync(folder)).toBe(false);
  expect(git(repo, 'rev-parse', 'refs/heads/feature/charts')).toBe(tip);
});

test('discarding a detached commit is separate from deleting drafts and expires on a new commit', async ({
  page,
}) => {
  const { repo, folder, sheet, discard } = await detachedReview(page, true);
  await discard.check();
  const files = sheet.getByRole('checkbox', { name: /Delete its uncommitted changes/ });
  await expect(files).not.toBeChecked();
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await files.check();
  const force = sheet.getByRole('button', { name: 'Force remove' });
  await expect(force).toBeEnabled();
  await expect(sheet.locator('li[data-level] strong')).toHaveText([
    'Removing this worktree could lose 1 commit.',
    'Undo cannot restore local changes.',
  ]);
  git(folder, 'commit', '--allow-empty', '-qm', 'A later change');
  await force.click();
  await expect(sheet).toContainText('could lose 2 commits.');
  const updated = sheet.getByRole('checkbox', { name: /Remove without keeping these commits/ });
  await expect(updated).not.toBeChecked();
  await expect(files).toBeHidden();
  expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('only copy');
  await updated.check();
  await expect(files).not.toBeChecked();
  await files.check();
  await force.click();
  await expect.poll(() => existsSync(folder)).toBe(false);
  expect(git(repo, 'branch', '--show-current')).toBe('main');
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
  await expect(consent).toBeFocused();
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
  const risks = sheet.locator('li[data-level] strong');
  await expect(risks).toHaveText(['The folder contains unsaved work.', 'The folder is deleted.']);
  await expect(sheet).toContainText(
    'Save the edits to README.md and 1 untracked file elsewhere before removing it.',
  );
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  const lost = sheet.getByRole('list', { name: 'What is deleted' });
  await expect(lost.getByRole('listitem')).toHaveText(['README.mdchanged', 'notes.txtuntracked']);

  await sheet
    .getByRole('checkbox', { name: /^Delete its uncommitted changes and untracked files too/ })
    .check();
  await expect(sheet).toContainText('git worktree remove --force --');
  await expect(risks).toHaveText(['Undo cannot restore local changes.', 'The folder is deleted.']);
  await expect(lost.getByRole('listitem')).toHaveText(['README.mdchanged', 'notes.txtuntracked']);
  await sheet.getByRole('button', { name: 'Force remove' }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => existsSync(folder)).toBe(false);
  // The main worktree alone: the pane lists no worktrees.
  await expect(pane.getByRole('group', { name: 'Worktrees' })).toBeHidden();
  expect(git(repo, 'branch', '--list', 'design/ui-refresh')).toContain('design/ui-refresh');
});

test('mixed deletion names submodules even beyond the displayed file list', async ({ page }) => {
  const repo = copyDemo();
  const folder = join(dirname(repo), 'aurora-mixed');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/mixed', folder);
  git(folder, 'submodule', 'add', '-q', '--', repo, 'libs/charts');
  git(folder, 'commit', '-qm', 'Add charts');
  appendFileSync(join(repo, '.git', 'info', 'exclude'), '\nlocal.tmp\n');
  writeFileSync(join(folder, 'local.tmp'), 'ignored');
  appendFileSync(join(folder, 'README.md'), 'editing');
  for (let i = 0; i < 51; i++) writeFileSync(join(folder, `note-${i}.txt`), 'draft');
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('group', { name: 'Worktrees' }).getByText('aurora-mixed').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove worktree…' }).click();
  const sheet = page.getByRole('dialog');
  const consent = sheet.getByRole('checkbox', { name: /untracked files and checked-out submodules/ });
  const risks = sheet.locator('li[data-level] strong');
  await expect(consent).not.toBeChecked();
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await expect(risks).toHaveText([
    'The folder contains unsaved work.',
    'A submodule is checked out.',
    'Undo cannot restore ignored files.',
    'The folder is deleted.',
  ]);
  await expect(sheet.getByRole('list', { name: 'What is deleted' })).not.toContainText('libs/charts');
  await consent.check();
  await expect(sheet.getByRole('button', { name: 'Force remove' })).toBeEnabled();
  await expect(risks).toHaveText([
    'Undo cannot restore local changes.',
    'Unpushed submodule commits will be lost.',
    'Undo cannot restore ignored files.',
    'The folder is deleted.',
  ]);
  await expect(sheet.locator('li[data-level]')).toHaveCount(4);
  await expect(sheet).toContainText('the repository at libs/charts');
  await expect(sheet).toContainText('also deletes local.tmp');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect(existsSync(join(folder, 'libs/charts/.git'))).toBe(true);
});

test('narrow worktree reviews pin the title and risk while the folder scrolls', async ({ page }) => {
  const repo = copyDemo();
  const folder = join(dirname(repo), 'aurora-mixed');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/mixed', folder);
  writeFileSync(join(folder, 'draft.txt'), 'only copy');
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('group', { name: 'Worktrees' }).getByText('aurora-mixed').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove worktree…' }).click();
  const sheet = page.getByRole('dialog');
  const header = sheet.locator('header');
  const body = sheet.locator('[data-busy]');
  const consent = sheet.getByRole('checkbox', { name: /^Delete its/ });
  await consent.check();
  const force = sheet.getByRole('button', { name: 'Force remove' });
  await expect(force).toBeEnabled();
  await expect(header).toContainText(folder);

  await page.setViewportSize({ width: 360, height: 620 });
  await expect(header).not.toContainText(folder);
  await expect(body.locator('p').first()).toContainText(folder);
  const title = header.getByRole('heading', { name: 'Remove the worktree of feature/mixed' });
  const badge = header.getByText('Deletes a folder · Discards changes');
  await expect(badge).toBeInViewport({ ratio: 1 });
  // The title has the row to itself, however many lines the font takes.
  const [titleBox, badgeBox] = [(await title.boundingBox())!, (await badge.boundingBox())!];
  expect(badgeBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);

  await page.setViewportSize({ width: 320, height: 240 });
  await expect(force).toBeInViewport({ ratio: 1 });
  await body.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await expect(body.locator('p').first()).not.toBeInViewport();
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(badge).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 720, height: 480 });
  await expect(header).toContainText(folder);
  await expect(consent).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect(existsSync(join(folder, 'draft.txt'))).toBe(true);
});
