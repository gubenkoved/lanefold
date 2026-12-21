import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { debugUrl, git, graphRow, subjects } from './support';
import { copyDemoWithRemote, pushFromElsewhere } from './syncFixtures';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

const pullButton = (page: Page) =>
  page.getByRole('group', { name: 'Sync' }).getByRole('button', { name: 'Pull' });

test('a pull does as git is set to, names the setting, and can be changed in the review', async ({
  page,
}) => {
  // main has a commit of its own, and origin/main one it lacks: a rebase rewrites, so it is reviewed.
  const fixture = copyDemoWithRemote({ stash: true });
  const { repo } = fixture;
  git(repo, 'config', 'pull.rebase', 'true');
  const theirs = pushFromElsewhere(fixture, 'Start a changelog');
  git(repo, 'fetch', '-q', 'origin');
  await open(page, repo);
  await pullButton(page).click();

  const sheet = page.getByRole('dialog', { name: 'Pull main' });
  await expect(sheet.getByRole('radio', { name: 'Rebase' })).toBeChecked();
  await expect(sheet).toContainText('As git is set to: pull.rebase');
  await expect(sheet).toContainText('git pull --rebase --no-autostash origin refs/heads/main');

  // Chosen here instead: no setting chose it any more.
  await sheet.getByRole('radio', { name: 'Merge' }).click();
  await expect(sheet).toContainText('git pull --no-rebase --no-edit origin refs/heads/main');
  await expect(sheet).not.toContainText('As git is set to');
  await sheet.locator('[data-primary]').click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'rev-parse', '-q', '--verify', 'main^2')).toBe(theirs);
  expect(subjects(repo, 1)[0]).toMatch(/^Merge branch 'main' of /);
});

test('a pull set to rebase runs at once when it rewrites nothing that is known of', async ({ page }) => {
  // Someone pushed, but nothing was fetched since: as far as is known, main is only ahead.
  const fixture = copyDemoWithRemote({ stash: true });
  const { repo } = fixture;
  git(repo, 'config', 'branch.main.rebase', 'true');
  pushFromElsewhere(fixture, 'Start a changelog');
  await open(page, repo);
  await pullButton(page).click();
  await expect.poll(() => subjects(repo, 2)).toEqual(['Add dark mode toggle', 'Start a changelog']);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Rebased 1 local commit of main');
});

test('set to move forward only, a diverged branch is pulled once rebase or merge is chosen', async ({
  page,
}) => {
  const fixture = copyDemoWithRemote({ stash: true });
  const { repo } = fixture;
  git(repo, 'config', 'pull.ff', 'only');
  // Set to rebase as well: git lets pull.ff=only win, and so does the review.
  git(repo, 'config', 'pull.rebase', 'true');
  pushFromElsewhere(fixture, 'Start a changelog');
  git(repo, 'fetch', '-q', 'origin');
  await open(page, repo);
  // From the branch's menu: the same pull as the button's.
  await graphRow(page, 'Add dark mode toggle').getByText('main', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Pull from origin/main' }).click();

  const sheet = page.getByRole('dialog', { name: 'Pull main' });
  await expect(sheet.getByRole('radio', { name: 'Fast-forward only' })).toBeChecked();
  await expect(sheet).toContainText('As git is set to: pull.ff');
  await expect(sheet.locator('[data-level="danger"]')).toContainText(
    'main and origin/main have diverged (1 local, 1 incoming): choose rebase or merge.',
  );
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();

  await sheet.getByRole('radio', { name: 'Rebase' }).click();
  await expect(sheet).toContainText('git pull --rebase --no-autostash origin refs/heads/main');
  await expect(sheet).not.toContainText('As git is set to');
  await sheet.getByRole('button', { name: 'Pull', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => subjects(repo, 2)).toEqual(['Add dark mode toggle', 'Start a changelog']);
});

test('with nothing set, the Pull command reviews a rebase of a branch with commits of its own', async ({
  page,
}) => {
  // What Lanefold: Pull sends from the Command Palette: a pull that names no mode.
  const { repo } = copyDemoWithRemote({ stash: true });
  await open(page, repo);
  const args = JSON.stringify({ repoId: repo, operation: { kind: 'pull' }, review: false });
  await page.request.get(debugUrl(page, 'command', { command: 'runOperation', args }));

  const sheet = page.getByRole('dialog', { name: 'Pull main' });
  await expect(sheet.getByRole('radio', { name: 'Rebase' })).toBeChecked();
  // git has no setting for it: none is named.
  await expect(sheet).not.toContainText('As git is set to');
  await expect(sheet).toContainText('If new commits come in, your 1 local commit is replayed');
});
