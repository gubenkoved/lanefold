import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import {
  conflictList,
  conflictRow,
  copyDemo,
  debugUrl,
  git,
  graphRow,
  openedDiffs,
  resolveFile,
} from './support';

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('creates a branch from a commit through the review sheet, then undoes it', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /New branch here/ }).click();

  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /Branch name/ }).fill('release/1.0');
  // The plan follows the input: the command preview names the branch.
  await expect(sheet).toContainText('switch --no-overwrite-ignore -c release/1.0');
  // It says where the branch starts, and that the changes made here come along.
  const start = `${git(repo, 'rev-parse', 'HEAD~3').slice(0, 8)} “Polish dashboard layout”`;
  await expect(sheet.locator('header p')).toHaveText(`Create release/1.0 from ${start} and switch to it.`);
  await expect(sheet.locator('li[data-level="info"]')).toHaveText('Your changes to 2 files come with you.');
  await sheet.getByRole('button', { name: 'Create branch' }).click();
  await expect(sheet).toBeHidden();

  // The tag beside it can leave room for only part of the branch name.
  const branch = graphRow(page, 'Polish dashboard layout').locator('[data-lf-key="refs/heads/release/1.0"]');
  await expect(branch).toBeVisible();
  expect(git(repo, 'branch', '--show-current')).toBe('release/1.0');

  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(branch).toHaveCount(0);
  expect(git(repo, 'branch', '--show-current')).toBe('main');
  expect(git(repo, 'branch', '--list', 'release/1.0')).toBe('');
});

function localSettingsRepo() {
  const repo = copyDemo({ stash: true });
  const file = join(repo, '.env');
  writeFileSync(file, 'shared\n');
  git(repo, 'add', '-f', '.env');
  git(repo, 'commit', '-qm', 'Track the environment');
  const target = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'rm', '-q', '.env');
  writeFileSync(join(repo, '.gitignore'), '\n.env\n', { flag: 'a' });
  git(repo, 'add', '.gitignore');
  git(repo, 'commit', '-qm', 'Use local settings');
  return { repo, file, target };
}

test('Undo names a new ignored file and stays available after refusing the switch', async ({ page }) => {
  const { repo, file } = localSettingsRepo();
  git(repo, 'branch', 'local-settings');
  git(repo, 'switch', '-q', '-c', 'legacy', 'HEAD~1');
  await page.goto(harnessUrl({ repo }));
  await page
    .getByRole('complementary', { name: 'Branches' })
    .getByRole('treeitem', { name: 'local-settings' })
    .dblclick();
  const undo = page.getByRole('status').getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  writeFileSync(file, 'private\n');
  await undo.click();
  await expect(page.getByRole('alert')).toContainText('Undo would overwrite the ignored file .env');
  expect(git(repo, 'branch', '--show-current')).toBe('local-settings');
  expect(readFileSync(file, 'utf8')).toBe('private\n');
  renameSync(file, file + '.saved');
  await page.getByRole('button', { name: /^Undo:/ }).click();
  await expect.poll(() => git(repo, 'branch', '--show-current')).toBe('legacy');
  expect(readFileSync(file, 'utf8')).toBe('shared\n');
  expect(readFileSync(file + '.saved', 'utf8')).toBe('private\n');
});

test('a branch can be created without replacing an ignored local file', async ({ page }) => {
  const { repo, file, target } = localSettingsRepo();
  writeFileSync(file, 'personal\n');
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Track the environment').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /New branch here/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Branch name' }).fill('legacy');
  const switchBranch = sheet.getByRole('checkbox', { name: 'Switch to the new branch' });
  await expect(switchBranch).toBeChecked();
  await expect(sheet).toContainText('ignored file .env');
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await page.keyboard.press('Control+Enter');
  await expect(sheet).toBeVisible();
  expect(git(repo, 'branch', '--list', 'legacy')).toBe('');
  await switchBranch.uncheck();
  await expect(sheet).toContainText('git branch legacy');
  await sheet.getByRole('button', { name: 'Create branch' }).click();
  await expect(sheet).toBeHidden();
  expect(git(repo, 'rev-parse', 'legacy')).toBe(target);
  expect(git(repo, 'branch', '--show-current')).toBe('main');
  expect(readFileSync(file, 'utf8')).toBe('personal\n');
});

test('blocked checkout discloses every ignored path and keeps the action disabled', async ({ page }) => {
  const repo = copyDemo({ stash: 'including untracked' });
  const paths = ['a.env', 'b.env', 'c a.env', 'd.env', 'long-name-'.repeat(7) + '.env'];
  git(repo, 'checkout', '-qb', 'layout');
  for (const path of paths) writeFileSync(join(repo, path), 'shared\n');
  git(repo, 'add', '-f', '--', ...paths);
  git(repo, 'commit', '-qm', 'Track settings');
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(join(repo, '.git', 'info', 'exclude'), '\n*.env\n', { flag: 'a' });
  for (const path of paths) writeFileSync(join(repo, path), 'personal\n');
  await open(page, repo);
  await page
    .getByRole('complementary', { name: 'Branches' })
    .getByRole('treeitem', { name: 'layout', exact: true })
    .dblclick();
  const sheet = page.getByRole('dialog');
  const risk = sheet.locator('li[data-level="danger"]');
  await expect(risk.locator('strong')).toHaveText('Switching would overwrite 5 ignored files.');
  await expect(risk).toHaveCSS('border-top-width', '0px');
  await expect(risk).toContainText('a.env, b.env and 3 more files.');
  const toggle = risk.getByRole('button', { name: 'Show all 5 files' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(risk.getByRole('list')).toHaveCount(0);
  // Under the pointer, the words are underlined, never the icon.
  await toggle.hover();
  await expect(toggle.getByText('Show all 5 files')).toHaveCSS('text-decoration-line', 'underline');
  await expect(toggle.locator('.codicon')).toHaveCSS('text-decoration-line', 'none');
  await page.setViewportSize({ width: 360, height: 360 });
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveCSS('outline-offset', '2px');
  await expect(risk.getByRole('listitem')).toHaveText(paths);
  expect(await lowContrast(risk)).toEqual([]);
  expect(await risk.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Control+Enter');
  await expect(sheet).toBeVisible();
  expect(git(repo, 'branch', '--show-current')).toBe('main');
  for (const path of paths) expect(readFileSync(join(repo, path), 'utf8')).toBe('personal\n');
});

test('checking out a branch asks what becomes of changes that would conflict there', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  // src/dashboard.css is changed here, and feature/login has no such file.
  await page
    .getByRole('complementary', { name: 'Branches' })
    .getByRole('treeitem', { name: 'login' })
    .dblclick();
  const sheet = page.getByRole('dialog');
  const ways = sheet.getByRole('radiogroup', { name: 'Your changes (2 files)' });
  const take = ways.getByRole('radio', { name: 'Take them with me' });
  const summary = sheet.locator('header p');
  await expect(summary).toHaveText('Switch to the branch feature/login.');
  await expect(sheet).toContainText('1 of the 2 will conflict: dashboard.css.');
  // It is a question, not a refusal: nothing is chosen, nothing is red, and no command shows yet.
  await expect(ways.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(sheet.locator('li[data-level]')).toHaveCount(0);
  await expect(sheet).not.toContainText('git switch');
  await expect(sheet.getByRole('button', { name: 'Check out', exact: true })).toBeDisabled();
  await expect(take).toBeFocused();
  await page.keyboard.press('Space');
  await expect(take).toBeChecked();
  await expect(sheet.locator('li[data-level="info"]')).toContainText('the stash stays available');
  await expect(summary).toHaveText('Switch to the branch feature/login.');
  await expect(take).toBeFocused();
  await expect(sheet).toContainText('stash push');
  await expect(sheet).toContainText('stash pop --index');
  await sheet.getByRole('button', { name: 'Check out' }).click();
  await expect(sheet).toBeHidden();
  expect(git(repo, 'branch', '--show-current')).toBe('feature/login');
  // The edit conflicts there, and is kept on the stash list too.
  // The graph can also have a loading status while it refreshes after checkout.
  const status = page.getByRole('status').and(page.locator('[aria-live="polite"]'));
  await expect(status).toContainText('your changes conflict with the new branch in 1 file');
  expect(git(repo, 'stash', 'list')).toContain('lanefold: carried to feature/login');

  // Undo goes back with the changes exactly as they were. HEAD moves first and the files come
  // back after, so wait for Undo to say it is done.
  await status.getByRole('button', { name: 'Undo' }).click();
  await expect(status).toContainText('Back on main, files restored');
  expect(git(repo, 'branch', '--show-current')).toBe('main');
  expect(git(repo, 'status', '--porcelain')).toBe('A  NOTES.md\n M src/dashboard.css');
});

test('default reset Undo and Redo restore staging while keeping later edits', async ({ page }) => {
  const repo = copyDemo();
  const file = join(repo, 'README.md');
  writeFileSync(file, 'staged\n');
  git(repo, 'add', 'README.md');
  writeFileSync(file, 'unstaged\n');
  const before = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Reset main to here/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('reset --mixed');
  await sheet.getByRole('button', { name: 'Mixed reset' }).click();
  const toast = page.getByRole('status');
  const undo = toast.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  const reset = git(repo, 'rev-parse', 'HEAD');
  expect(reset).not.toBe(before);
  writeFileSync(file, 'later edit\n');
  await undo.click();
  await expect(toast).toContainText('Staging area restored');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  expect(git(repo, 'show', ':README.md')).toBe('staged');
  expect(readFileSync(file, 'utf8')).toBe('later edit\n');
  await toast.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(undo).toBeVisible();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(reset);
  expect(git(repo, 'write-tree')).toBe(git(repo, 'rev-parse', 'HEAD^{tree}'));
  expect(readFileSync(file, 'utf8')).toBe('later edit\n');
});

test('a hard reset is reviewed with its consequences before running', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Reset main to here/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('radio', { name: 'Hard' }).click();
  await expect(sheet.getByRole('button', { name: 'Hard reset' })).toBeEnabled();
  await expect(sheet).toContainText('will no longer be on any branch');
  const warning = sheet.locator('[data-level="warning"]');
  await expect(warning.locator('strong')).toHaveText('Discard local changes (1 staged, 1 modified).');
  await expect(warning).not.toContainText('Undo');
  const guidance = sheet.locator('[data-level="info"]');
  await expect(guidance).toHaveText('Undo restores the files and branch tip.');
  await expect(guidance).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(sheet).toContainText('reset --hard');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Add dark mode toggle');
});

test('short reviews keep the actions visible and blocked summaries readable in high contrast', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo, theme: 'light-hc' }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await page.setViewportSize({ width: 360, height: 240 });
  const sheet = page.getByRole('dialog');
  for (const operation of [
    { kind: 'bisectStart', bad: 'main', good: ['HEAD~2'], run: 'npm test' },
    { kind: 'moveBranch', name: 'main', to: 'HEAD~1' },
  ]) {
    await page.request.get(
      debugUrl(page, 'command', {
        command: 'runOperation',
        args: JSON.stringify({ repoId: repo, operation, review: true }),
      }),
    );
    await expect(sheet.locator('[data-busy="false"]')).toBeVisible();
    await expect(sheet.locator('header p')).toHaveCount(0);
    await expect(sheet.locator('[data-busy] > p').first()).toBeVisible();
    const cancel = sheet.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(sheet.locator('[data-primary]')).toBeInViewport({ ratio: 1 });
    await expect.poll(() => lowContrast(sheet)).toEqual([]);
    await cancel.click();
    await expect(sheet).toBeHidden();
  }
});

test('narrow merge reviews show every strategy and disclose all predicted paths', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const paths = Array.from({ length: 8 }, (_, i) => `shared-${i}.txt`);
  git(repo, 'checkout', '-qb', 'parallel');
  for (const branch of ['parallel', 'main']) {
    git(repo, 'checkout', '-q', branch);
    for (const path of paths) writeFileSync(join(repo, path), branch + '\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', `Review ${branch}`);
  }
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Review parallel').getByText('parallel', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Merge parallel into main' }).click();
  const sheet = page.getByRole('dialog');
  const more = sheet.getByRole('button', { name: 'Show all 8 files' });
  await expect(more).toBeVisible();
  await page.setViewportSize({ width: 360, height: 520 });
  await expect(sheet.getByRole('radio', { name: 'Squash' })).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() => sheet.locator('[data-busy]').evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBe(0);
  await more.press('Enter');
  await expect(sheet.locator('[data-level="warning"] li')).toHaveText(paths);
  await more.press('Space');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
});

test('a conflicting merge stops with a banner and can be aborted', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'checkout', '-q', '-b', 'readme-rewrite', 'HEAD~2');
  execFileSync('sh', ['-c', `printf '# Aurora\\nRewritten.\\n' > '${join(repo, 'README.md')}'`]);
  git(repo, 'commit', '-qam', 'Rewrite README intro');
  git(repo, 'checkout', '-q', 'main');
  execFileSync('sh', ['-c', `printf '# Aurora\\nShorter.\\n' > '${join(repo, 'README.md')}'`]);
  git(repo, 'commit', '-qam', 'Shorten README');
  const head = git(repo, 'rev-parse', 'HEAD');

  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Shorten README')).toBeVisible();
  await graphRow(page, 'Rewrite README intro').getByText('readme-rewrite', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Merge readme-rewrite into main' }).click();

  const sheet = page.getByRole('dialog');
  const conflict = sheet.locator('[data-level="warning"]').filter({ hasText: 'Predicted conflicts' });
  await expect(conflict).toHaveAttribute('data-variant', 'band');
  await expect(conflict).toContainText('README.md');
  await expect(sheet.getByText(/Predicted conflicts/)).toHaveCount(1);
  await sheet.getByRole('button', { name: 'Merge', exact: true }).click();

  const banner = page.getByRole('region', { name: 'Operation in progress' });
  // The sides are named by branch, never "ours/theirs".
  await expect(banner).toContainText('Merging readme-rewrite into main');
  await expect(banner).toContainText('1 file to resolve');
  const file = conflictRow(page, 'README.md');
  await file.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Keep main' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Use readme-rewrite' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The file opens in the 3-way merge editor, its sides titled by branch.
  await file.getByRole('button', { name: 'README.md', exact: true }).click();
  await expect
    .poll(async () => JSON.stringify(await openedDiffs(page)))
    .toContain('merge README.md: main ↔ readme-rewrite');

  // The uncommitted changes are in view already. They conclude the merge once the file is resolved.
  const card = page.getByRole('form', { name: 'Conclude merge' });
  await expect(card.getByRole('textbox', { name: 'Merge commit message' })).toHaveValue(
    "Merge branch 'readme-rewrite'",
  );
  await expect(card.getByRole('button', { name: /Conclude merge/ })).toBeDisabled();
  await expect(card).toContainText('Resolve 1 file first');

  await banner.getByRole('button', { name: 'Abort' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Abort', exact: true }).click();
  await expect(banner).toBeHidden();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('a short panel opens the conflicts, and keeps every file and the way back in reach', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const files = ['README.md', 'src/dashboard.css', 'src/forecast.ts'];
  for (const branch of ['feature/layout', 'main']) {
    if (branch === 'main') git(repo, 'checkout', '-q', branch);
    else git(repo, 'checkout', '-qb', branch);
    for (const file of files) writeFileSync(join(repo, file), branch + '\n');
    git(repo, 'commit', '-qam', 'Refresh layout');
  }
  expect(() => git(repo, 'merge', 'feature/layout')).toThrow();
  await page.setViewportSize({ width: 320, height: 240 });
  await page.goto(harnessUrl({ repo }));
  const banner = page.getByRole('region', { name: 'Operation in progress' });
  const button = (name: string) => banner.getByRole('button', { name, exact: true });
  const resolve = (file: string) =>
    conflictRow(page, file).getByRole('button', { name: 'Resolve', exact: true });
  const last = conflictRow(page, 'src/forecast.ts').getByRole('button', {
    name: 'src/forecast.ts',
    exact: true,
  });
  await expect(banner).toContainText('3 files to resolve');
  await expect(resolve('README.md')).toBeInViewport({ ratio: 1 });
  await expect(resolve('README.md')).toBeFocused();
  // (Once the banner has slid open, which takes room from the list.)
  await expect(async () => {
    await last.blur();
    await last.focus();
    await expect(last).toBeInViewport({ ratio: 0.95, timeout: 200 });
  }).toPass({ timeout: 5000 });
  await last.click();
  await expect.poll(async () => JSON.stringify(await openedDiffs(page))).toContain('merge src/forecast.ts');
  await expect(button('Abort')).toBeInViewport({ ratio: 1 });
  await expect(button('Show conflicts')).toBeHidden();

  const back = page.getByRole('button', { name: 'Back to graph' });
  await back.click();
  await expect(last).toBeHidden();
  await expect(graphRow(page, 'Uncommitted changes')).toBeInViewport({ ratio: 1 });
  await expect(button('Show conflicts')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 520, height: 300 });
  await button('Show conflicts').press('Enter');
  await expect(resolve('README.md')).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 420 });
  await expect(back).toBeHidden();
  await expect(last).toBeInViewport();
  await expect(graphRow(page, 'Uncommitted changes')).toBeInViewport();

  await page.setViewportSize({ width: 320, height: 240 });
  await page.getByRole('tab', { name: /Console/ }).click();
  await expect(page.getByRole('tabpanel')).toBeVisible();
  await button('Show conflicts').click();
  // The button for all files is here as well, above them.
  await button('Resolve all').click();
  await expect(page.getByRole('menuitem', { name: 'Keep main in all 3 files' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  for (const file of [...files].reverse()) {
    await resolveFile(page, file, 'Keep main');
    // The row says so. Nothing was edited: there is no copy to tell of.
    await expect(conflictRow(page, file)).toContainText('main’s version');
    await expect(page.getByRole('status')).toBeHidden();
    await expect(conflictList(page).getByRole('listitem')).toHaveCount(3);
  }
  const conclude = page.getByRole('form', { name: 'Conclude merge' }).getByRole('button', {
    name: 'Conclude merge',
  });
  await expect(conclude).toBeFocused();
  await expect(conclude).toBeInViewport({ ratio: 1 });
  expect(git(repo, 'diff', '--name-only', '--diff-filter=U')).toBe('');
});

async function dragTo(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 12, from.y + 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

async function center(locator: ReturnType<Page['locator']>): Promise<{ x: number; y: number }> {
  // Rows and pills are re-rendered as metadata streams in: measure once it is there.
  for (let attempt = 0; ; attempt++) {
    await locator.waitFor();
    const box = await locator.boundingBox();
    if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (attempt > 20) throw new Error('Element has no box');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('dragging a branch onto HEAD offers merge, rebase and move', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  const pill = graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true });
  const head = graphRow(page, 'Add dark mode toggle');
  await dragTo(page, await center(pill), await center(head));
  await expect(page.getByRole('menuitem', { name: /Merge feature\/search into main/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Rebase main onto feature\/search/ })).toBeVisible();
  await page.getByRole('menuitem', { name: /Move feature\/search here/ }).click();
  // Its commits stay on origin/feature/search, so this is not destructive: it runs right away.
  await expect.poll(() => git(repo, 'rev-parse', 'feature/search')).toBe(git(repo, 'rev-parse', 'main'));
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect
    .poll(() => git(repo, 'log', '-1', '--format=%s', 'feature/search'))
    .toBe('Show recent searches');
});

test('dragging a selected commit onto HEAD cherry-picks it', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  // Adds a new file, so it applies cleanly (no conflict review needed).
  const commit = graphRow(page, 'Add city search box');
  await commit.click();
  await dragTo(page, await center(commit), await center(graphRow(page, 'Add dark mode toggle')));
  await page.getByRole('menuitem', { name: /Cherry-pick onto main/ }).click();
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s', 'main')).toBe('Add city search box');
});

test('a cherry-pick that staged changes are in the way of says so instead of failing', async ({ page }) => {
  const repo = copyDemo();
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Add city search box').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Cherry-pick onto main/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText(
    '1 staged file is in the way: git cherry-picks only when nothing is staged',
  );
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  expect(git(repo, 'log', '-1', '--format=%s', 'main')).toBe('Add dark mode toggle');
});
