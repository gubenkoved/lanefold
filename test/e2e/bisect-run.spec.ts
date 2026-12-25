import { execFileSync } from 'node:child_process';
import { expect as baseExpect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

test.use({ reducedMotion: 'reduce' });
// A command decides a bisect on commit after commit, each checked out first, and a test goes
// through two bisects: on a busy machine one alone can take 10 seconds.
test.describe.configure({ timeout: 90_000 });
const expect = baseExpect.configure({ timeout: 20_000 });

/**
 * Tells the commits of the demo with the problem from those without: “Update dependencies” gave
 * package.json a version. Says which commit it looked at; quotes, spaces and a pipe, as typed.
 */
const CHECK = 'echo "checked $(git log -1 --format=%s)"; ! grep "version" package.json | grep -q "1.0.1"';

/** Opens the form that starts a bisect between “Add dark mode toggle” (bad) and v1.0.0 (good). */
async function startForm(page: Page): Promise<Locator> {
  await graphRow(page, 'Add dark mode toggle').click();
  await graphRow(page, 'Polish dashboard layout').click({ modifiers: ['Control'] });
  await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Find the commit that broke it/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('git bisect start');
  return sheet;
}

const banner = (page: Page) => page.getByRole('region', { name: 'Operation in progress' });

test('a command decides a bisect in progress, to its result; the next bisect is offered it from the start', async ({
  page,
}) => {
  const repo = copyDemo({ stash: 'including untracked' });
  await page.goto(harnessUrl({ repo }));
  let sheet = await startForm(page);
  // Nothing is run unasked: the command field is empty, and the bisect is marked by hand.
  await expect(sheet.getByLabel('Command to decide with')).toHaveValue('');
  await expect(sheet).not.toContainText('git bisect run sh');
  await sheet.getByRole('button', { name: 'Start bisecting' }).click();
  await expect(banner(page)).toContainText('3 suspects');

  await banner(page).getByRole('button', { name: 'Run a command to decide…' }).click();
  sheet = page.getByRole('dialog', { name: 'Run a command to decide' });
  const command = sheet.getByLabel('Command', { exact: true });
  await expect(command).toBeFocused();
  await expect(command).toHaveAccessibleDescription(/0 good, 125 skipped \(it cannot be tested\)/);
  // Nothing typed yet: what is missing reads as a hint, and nothing can run.
  await expect(sheet.locator('[data-primary]')).toBeDisabled();
  await command.fill(CHECK);
  // The line as typed is one word for a shell to read.
  await expect(sheet).toContainText(
    `git bisect run sh -c 'echo "checked $(git log -1 --format=%s)"; ! grep "version" package.json | grep -q "1.0.1"'`,
  );
  await expect(sheet).toContainText('anything else up to 127 is bad');
  await sheet.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(sheet).toBeHidden();

  // It ran to the end: the first commit with the problem, as when marked by hand.
  await expect(banner(page)).toContainText('Found the first bad commit');
  await expect(banner(page)).toContainText('Update dependencies');
  const toast = page.getByRole('status');
  await expect(toast).toContainText(`Ran “${CHECK}”`);
  await expect(toast).toContainText('“Update dependencies” is the first bad commit');
  // git 2.55 and later write it as "# first 'bad' commit".
  expect(git(repo, 'bisect', 'log')).toMatch(/# first '?bad'? commit/);

  // What the command printed is in the Git Console.
  await page.getByRole('tab', { name: /Console/ }).click();
  await page.getByRole('button', { name: /bisect run sh -c/ }).click();
  await expect(page.getByRole('tabpanel')).toContainText('checked Improve README');
  await page.getByRole('tab', { name: 'All', exact: true }).click();

  await banner(page).getByRole('button', { name: 'Stop bisecting' }).click();
  await expect(banner(page)).toBeHidden();
  expect(git(repo, 'branch', '--show-current')).toBe('main');

  // The next bisect: the command is offered where one is typed, and decides from the start.
  sheet = await startForm(page);
  const run = sheet.getByLabel('Command to decide with');
  await expect(run).toHaveValue('');
  await expect(sheet.locator('datalist option')).toHaveCount(1);
  await expect(sheet.locator('datalist option')).toHaveAttribute('value', CHECK);
  await run.fill(CHECK);
  await expect(sheet).toContainText('git bisect run sh -c');
  await sheet.getByRole('button', { name: 'Start bisecting' }).click();
  await expect(sheet).toBeHidden();
  await expect(banner(page)).toContainText('Found the first bad commit');
  await expect(banner(page)).toContainText('Update dependencies');
});

test('a command that takes long shows as running and is stopped; one that cannot run says so', async ({
  page,
}) => {
  const repo = copyDemo({ stash: 'including untracked' });
  await page.goto(harnessUrl({ repo }));
  await (await startForm(page)).getByRole('button', { name: 'Start bisecting' }).click();
  await expect(banner(page)).toContainText('3 suspects');
  const tested = git(repo, 'rev-parse', 'HEAD');

  const decide = async (command: string) => {
    await banner(page).getByRole('button', { name: 'Run a command to decide…' }).click();
    const sheet = page.getByRole('dialog', { name: 'Run a command to decide' });
    await sheet.getByLabel('Command', { exact: true }).fill(command);
    await sheet.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(sheet).toBeHidden();
  };

  await decide('sleep 300');
  // The banner says that it runs and how far it is; marking by hand waits.
  await expect(banner(page)).toContainText('Bisecting with “sleep 300”');
  await expect(banner(page)).toContainText('running');
  await expect(banner(page)).toContainText('3 suspects');
  await expect(banner(page).getByRole('button', { name: 'Good' })).toHaveCount(0);
  await expect(banner(page).getByRole('button', { name: 'Stop bisecting' })).toHaveCount(0);
  // From the graph too: nothing else starts while the command decides, and it says why.
  const toast = page.getByRole('status');
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Mark as good' }).click();
  await expect(toast).toContainText('A command is deciding the bisect');
  await expect(toast).toContainText('Stop the command first');
  await banner(page).getByRole('button', { name: 'Stop the command' }).click();

  // Stopped: the bisect is where it was, to go on by hand or with another command.
  await expect(toast).toContainText('Stopped “sleep 300”. The bisect is still in progress');
  await expect(banner(page).getByRole('button', { name: 'Good' })).toBeEnabled();
  await expect(banner(page)).toContainText('3 suspects');
  await expect(banner(page)).not.toContainText('running');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(tested);
  expect(git(repo, 'status', '--porcelain')).toBe('');

  // (git older than 2.36 cannot tell a command it cannot find from a bad commit.)
  const [, major, minor] = /(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' }))!;
  if (Number(major) === 2 && Number(minor) < 36) return;
  await decide('no-such-command-anywhere');
  const failure = page.getByRole('alert').filter({ hasText: 'Failed: Run a command to decide' });
  await expect(failure).toContainText('cannot be run: the shell did not find the command');
  await expect(failure).toContainText('The bisect is still in progress');
  await expect(banner(page).getByRole('button', { name: 'Good' })).toBeEnabled();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(tested);
});
