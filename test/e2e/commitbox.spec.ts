import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, pauseRpc } from './support';

/** A private copy of the demo repository with nothing staged (src/dashboard.css modified). */
function unstagedCopy(): string {
  const repo = copyDemo();
  git(repo, 'reset', '-q');
  return repo;
}

/**
 * Holds back the answers to `repo.worktreeChanges` (the file lists of the details pane), as a
 * slow disk or a large repository would: the lists then trail what git did for a while.
 */
async function slowFileLists(page: Page, delayMs: number): Promise<void> {
  await page.routeWebSocket(/\/rpc/, (socket) => {
    const server = socket.connectToServer();
    const held = new Set<number>();
    socket.onMessage((message) => {
      if (typeof message === 'string' && message.includes('"repo.worktreeChanges"')) {
        const request = JSON.parse(message) as { kind: string; id: number; method: string };
        if (request.kind === 'req' && request.method === 'repo.worktreeChanges') held.add(request.id);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === 'string' && message.startsWith('{"kind":"res"')) {
        const { id } = JSON.parse(message) as { id: number };
        if (held.delete(id)) {
          setTimeout(() => socket.send(message), delayMs);
          return;
        }
      }
      socket.send(message);
    });
  });
}

test('commits right after staging, before the file lists catch up', async ({ page }) => {
  const repo = unstagedCopy();
  const before = git(repo, 'rev-parse', 'HEAD');
  await slowFileLists(page, 1500);
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const css = details.getByRole('listitem').filter({ hasText: 'dashboard.css' }).first();
  await css.hover();
  await css.getByRole('button', { name: 'Stage' }).click();
  // No waiting for the lists: the message and Ctrl+Enter right away.
  const message = details
    .getByRole('form', { name: 'Commit' })
    .getByRole('textbox', { name: 'Commit message' });
  await message.fill('Tweak the grid gap');
  await message.press('Control+Enter');

  await expect.poll(() => git(repo, 'log', '-1', '--format=%s')).toBe('Tweak the grid gap');
  expect(git(repo, 'rev-parse', 'HEAD~1')).toBe(before);
  expect(git(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('src/dashboard.css');
  await expect(page.getByRole('status')).not.toContainText('Stage the changes to commit first');
});

test('says what is missing once the lists caught up, when nothing is staged', async ({ page }) => {
  const repo = unstagedCopy();
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const box = details.getByRole('form', { name: 'Commit' });
  await box.getByRole('textbox', { name: 'Commit message' }).fill('Nothing staged');
  await expect(box.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled();
  await box.getByRole('textbox', { name: 'Commit message' }).press('Control+Enter');
  await expect(page.getByRole('status')).toContainText('Stage the changes to commit first');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Add dark mode toggle');
});

for (const action of ['type', 'cancel'] as const) {
  test(`a late Amend reply respects a later edit (${action})`, async ({ page }) => {
    const repo = copyDemo();
    git(repo, 'commit', '-qm', 'Earlier commit', '-m', 'Body loaded from Git');
    const whileWaiting = await pauseRpc(page, 'commit.details');
    await page.goto(harnessUrl({ repo }));
    await graphRow(page, 'Uncommitted changes').click();
    const form = page.getByRole('form', { name: 'Commit' });
    const message = form.getByRole('textbox', { name: 'Commit message' });
    const amend = form.getByRole('checkbox', { name: 'Amend' });
    await amend.check();
    await whileWaiting(() => (action === 'type' ? message.fill('An amended message') : amend.uncheck()));
    // Opening the same commit reads the same cached promise. Wait for the body to confirm it resolved.
    await graphRow(page, 'Earlier commit').click();
    await expect(page.getByText('Body loaded from Git', { exact: true })).toBeVisible();
    await graphRow(page, 'Uncommitted changes').click();
    await expect(message).toBeVisible();
    expect(await message.inputValue()).toBe(action === 'type' ? 'An amended message' : '');
  });
}

test('unticking Amend takes back the message it brought in, unless it was edited', async ({ page }) => {
  const repo = copyDemo();
  git(repo, 'commit', '-qm', 'Earlier commit', '-m', 'Its body');
  git(repo, 'add', 'src/dashboard.css');
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const form = page.getByRole('form', { name: 'Commit' });
  const message = form.getByRole('textbox', { name: 'Commit message' });
  const amend = form.getByRole('checkbox', { name: 'Amend' });
  // As often as it is ticked.
  for (let time = 0; time < 2; time++) {
    await amend.check();
    await expect(message).toHaveValue('Earlier commit\n\nIts body');
    await amend.uncheck();
    await expect(message).toHaveValue('');
    await expect(form.getByRole('button', { name: 'Commit 1 file' })).toBeDisabled();
  }

  await amend.check();
  await expect(message).toHaveValue('Earlier commit\n\nIts body');
  await message.fill('Earlier commit, in better words');
  await amend.uncheck();
  await expect(message).toHaveValue('Earlier commit, in better words');

  // A message written first is the one that amends, and stays.
  await message.fill('Written before');
  await amend.check();
  await expect(message).toHaveValue('Written before');
  await amend.uncheck();
  await expect(message).toHaveValue('Written before');
});

for (const next of ['A new draft', 'Submitted message', ''] as const) {
  test(`success respects a new draft (${next || 'unchanged'})`, async ({ page }) => {
    const repo = copyDemo();
    const duringCommit = await pauseRpc(page, 'op.execute');
    await page.goto(harnessUrl({ repo }));
    await graphRow(page, 'Uncommitted changes').click();
    const form = page.getByRole('form', { name: 'Commit' });
    const message = form.getByRole('textbox', { name: 'Commit message' });
    await message.fill('Submitted message');
    await form.getByRole('checkbox', { name: 'Sign off' }).check();
    await message.press('Control+Enter');
    await duringCommit(async () => {
      if (next) {
        await message.clear();
        await message.fill(next);
        await message.press('Control+Enter');
      }
    });
    await expect(page.getByRole('status').getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    expect(await message.inputValue()).toBe(next);
    await expect(form.getByRole('checkbox', { name: 'Sign off' })).toBeChecked();
    expect(git(repo, 'log', '-2', '--format=%s')).toBe('Submitted message\nAdd dark mode toggle');
    expect(git(repo, 'show', '--format=', '--name-only', 'HEAD')).toBe('NOTES.md');
  });
}

test('success keeps an option edited after submission and resets other one-time choices', async ({
  page,
}) => {
  const repo = copyDemo();
  const duringCommit = await pauseRpc(page, 'op.execute');
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const form = page.getByRole('form', { name: 'Commit' });
  const message = form.getByRole('textbox', { name: 'Commit message' });
  const more = form.getByRole('button', { name: 'More options' });
  const author = form.getByLabel('Author', { exact: true });
  const skip = form.getByRole('checkbox', { name: 'Skip hooks' });
  await message.fill('Submitted message');
  await more.click();
  await skip.check();
  await author.fill('First Author <first@example.com>');
  await message.press('Control+Enter');
  await duringCommit(() => author.fill('Next Author <next@example.com>'));
  await expect(page.getByRole('status').getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  expect(git(repo, 'log', '-1', '--format=%an')).toBe('First Author');
  expect(await message.inputValue()).toBe('');
  await expect(more).toHaveAttribute('aria-expanded', 'true', { timeout: 1000 });
  await expect(author).toHaveValue('Next Author <next@example.com>');
  await expect(skip).not.toBeChecked();
});
