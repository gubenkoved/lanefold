import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { git, graphRow, subjects } from './support';
import { copyDemoWithRemote, pushFromElsewhere } from './syncFixtures';

test.use({ reducedMotion: 'reduce', viewport: { width: 1440, height: 760 } });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** Opens the menu of a remote branch in the branches pane, found by filtering for it. */
async function remoteBranchMenu(page: Page, name: string): Promise<void> {
  const pane = page.getByRole('complementary', { name: 'Branches' });
  // The remotes are known: its heading says where it is.
  await expect(pane.getByTitle(/^origin · /)).toBeVisible();
  await pane.getByRole('textbox', { name: 'Filter branches and tags' }).fill(name);
  await pane.getByRole('tree').getByRole('treeitem', { name }).click({ button: 'right' });
}

/** Opens “Push to another branch…” from the menu of main, the branch checked out. */
async function pushMainElsewhere(page: Page) {
  await graphRow(page, 'Add dark mode toggle').getByText('main', { exact: true }).click();
  await page
    .getByRole('menu', { name: 'Branch main' })
    .getByRole('menuitem', { name: 'Push to another branch…' })
    .click();
  return page.getByRole('dialog');
}

test('pulls another remote branch into the current one, after a review; Undo takes it back', async ({
  page,
}) => {
  const fixture = copyDemoWithRemote({ stash: true });
  const { repo } = fixture;
  // Pushed since the last fetch: a pull fetches the branch first.
  const newest = pushFromElsewhere(fixture, 'Add a map legend', { branch: 'review/maps', file: 'legend.md' });
  const before = git(repo, 'rev-parse', 'main');
  await open(page, repo);
  await remoteBranchMenu(page, 'review/maps');
  await page
    .getByRole('menu', { name: 'Remote branch origin/review/maps' })
    .getByRole('menuitem', { name: 'Pull origin/review/maps into main…' })
    .click();

  const sheet = page.getByRole('dialog', { name: 'Pull origin/review/maps into main' });
  await expect(sheet).toContainText('Fetch origin/review/maps and bring its new commits into main.');
  // Nothing says how, and main has commits of its own: another branch is merged in, which
  // rewrites nothing. A rebase would move commits origin/main has, and says so.
  await expect(sheet.getByRole('radio', { name: 'Merge' })).toBeChecked();
  await expect(sheet).toContainText('git pull --no-rebase --no-edit origin refs/heads/review/maps');
  await expect(sheet).not.toContainText('Rewrites commits');
  await sheet.getByRole('radio', { name: 'Rebase' }).click();
  await expect(sheet).toContainText('Rewrites commits');
  await expect(sheet).toContainText('already on origin/main. Publishing the result will need a force push');

  await sheet.getByRole('radio', { name: 'Merge' }).click();
  await expect(sheet).toContainText('git pull --no-rebase --no-edit origin refs/heads/review/maps');
  await expect(sheet).not.toContainText('Rewrites commits');
  await sheet.getByRole('button', { name: 'Pull', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'rev-parse', '-q', '--verify', 'main^2')).toBe(newest);
  await expect(page.getByRole('status')).toContainText('Merged 3 commits from origin/review/maps into main');
  // Its upstream is the one it had.
  expect(git(repo, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');

  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'main')).toBe(before);
});

test('pushes a branch to another branch: the review says whether that creates one or moves one', async ({
  page,
}) => {
  const { repo, remote } = copyDemoWithRemote({ stash: true });
  // A branch on the remote that main is one commit ahead of.
  git(repo, 'push', '-q', 'origin', 'origin/main:refs/heads/staging');
  await open(page, repo);
  const sheet = await pushMainElsewhere(page);

  await expect(sheet.getByRole('heading', { name: 'Push main to another branch' })).toBeVisible();
  // (A combobox while the remote has branches to offer, a plain text box otherwise.)
  const name = sheet.getByLabel('Branch on origin');
  await expect(name).toBeFocused();
  // Nothing typed yet: what it needs is a hint, and nothing can run.
  await expect(sheet).toContainText('Name the branch on origin to push main to.');
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  await expect(sheet.locator('[data-primary]')).toBeDisabled();

  await name.fill('release/1.0');
  await expect(sheet.getByRole('heading', { name: 'Push main to origin/release/1.0' })).toBeVisible();
  await expect(sheet).toContainText('Create the branch release/1.0 on origin from main (1 new commit).');
  await expect(sheet).toContainText(
    'git push --force-with-lease=refs/heads/release/1.0: origin refs/heads/main:refs/heads/release/1.0',
  );
  await expect(sheet).toContainText('main keeps its upstream, origin/main');

  // A name that will not do is said at the field.
  await name.fill('release..1');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(sheet).toContainText('Name cannot contain “..”.');

  // A branch the remote has, with commits main lacks: only a force push, with its lease.
  await name.fill('review/maps');
  await expect(sheet.locator('[data-level="danger"]')).toContainText(
    'origin/review/maps has 2 commits that main lacks, so the push would be rejected. A force push (with lease) replaces them.',
  );
  await sheet.getByRole('checkbox', { name: /^Force push, with lease/ }).check();
  await expect(sheet).toContainText('Removes commits from the remote');
  await expect(sheet).toContainText(
    `--force-with-lease=refs/heads/review/maps:${git(repo, 'rev-parse', 'origin/review/maps')}`,
  );
  await sheet.getByRole('checkbox', { name: /^Force push, with lease/ }).uncheck();

  // A branch the remote has that main is ahead of: it moves forward.
  await name.fill('staging');
  await expect(sheet).toContainText('Move the branch staging on origin to where main is (1 new commit).');
  await expect(sheet).toContainText('origin/staging exists: it moves forward by 1 commit.');
  await expect(sheet).toContainText('git push origin refs/heads/main:refs/heads/staging');
  await sheet.getByRole('button', { name: 'Push', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Pushed main to origin/staging (1 commit)');
  expect(git(remote, 'rev-parse', 'staging')).toBe(git(repo, 'rev-parse', 'main'));
  // The remote's main and the upstream of main are as they were.
  expect(git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main~1'));
  expect(git(repo, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');
});

test('creates a branch on another remote and tracks it when asked', async ({ page }) => {
  const { repo, dir } = copyDemoWithRemote({ stash: true });
  const fork = join(dir, 'fork.git');
  execFileSync('git', ['init', '-q', '--bare', fork]);
  git(repo, 'remote', 'add', 'fork', fork);
  await open(page, repo);
  const sheet = await pushMainElsewhere(page);

  // With several remotes, the remote is chosen in the review.
  await sheet.getByRole('button', { name: 'origin' }).click();
  await page.getByRole('option', { name: 'fork' }).click();
  const name = sheet.getByLabel('Branch on fork');
  await name.fill('proposal');
  await expect(sheet.getByRole('heading', { name: 'Push main to fork/proposal' })).toBeVisible();
  await sheet.getByRole('checkbox', { name: /^Make it the upstream of main/ }).check();
  await expect(sheet).toContainText('--set-upstream');
  await expect(sheet).not.toContainText('main keeps its upstream');
  await sheet.getByRole('button', { name: 'Push', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(fork, 'rev-parse', 'proposal')).toBe(git(repo, 'rev-parse', 'main'));
  expect(git(repo, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('fork/proposal');
});

test('pushes the commits up to one, and keeps the newer ones local', async ({ page }) => {
  const { repo, remote } = copyDemoWithRemote({ stash: true });
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Tune the toggle');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Half-done experiment');
  const upTo = git(repo, 'rev-parse', 'main~1');
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Half-done experiment')).toBeVisible();

  // Offered on the branch's commits that its upstream lacks, short of the newest (a plain push).
  for (const subject of ['Half-done experiment', 'Improve README']) {
    await graphRow(page, subject).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Revert this commit' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Push main up to here/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  await graphRow(page, 'Tune the toggle').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Push main up to here…' }).click();

  const sheet = page.getByRole('dialog', { name: 'Push main up to “Tune the toggle”' });
  await expect(sheet).toContainText(
    `Send 2 commits of main, up to ${upTo.slice(0, 8)}, to origin/main. 1 newer commit stays local.`,
  );
  await expect(sheet).toContainText(`git push origin ${upTo}:refs/heads/main`);
  await sheet.getByRole('button', { name: 'Push', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status')).toContainText('1 newer commit stays local');
  expect(git(remote, 'rev-parse', 'main')).toBe(upTo);
  expect(subjects(repo, 1)).toEqual(['Half-done experiment']);
  // One commit is left to push.
  await expect(page.getByRole('group', { name: 'Sync' }).getByRole('button', { name: 'Push' })).toContainText(
    '1',
  );
});
