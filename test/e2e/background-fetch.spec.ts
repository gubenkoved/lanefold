import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { debugUrl, git, graphRow } from './support';
import { copyDemoWithRemote, pushFromElsewhere } from './syncFixtures';

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/**
 * Sets `lanefold.fetch.interval` for the page's session: what was last fetched more than
 * `seconds` ago is fetched in the background (the setting itself counts in minutes, one at least).
 */
async function fetchEvery(page: Page, seconds: number): Promise<void> {
  const response = await page.request.get(
    debugUrl(page, 'settings', { set: JSON.stringify({ fetchInterval: seconds / 60 }) }),
  );
  expect(response.ok()).toBe(true);
}

const pullButton = (page: Page) =>
  page.getByRole('group', { name: 'Sync' }).getByRole('button', { name: 'Pull' });

test('fetches in the background at the interval set: the views update, and nothing is said', async ({
  page,
}) => {
  const fixture = copyDemoWithRemote({ stash: true });
  const { repo } = fixture;
  await open(page, repo);
  const theirs = pushFromElsewhere(fixture, 'Start a changelog');
  await expect(pullButton(page)).not.toContainText('1');

  await fetchEvery(page, 1);
  // What someone pushed shows up unasked: the count to pull, and the commit in the graph.
  await expect(pullButton(page)).toContainText('1');
  await expect(graphRow(page, 'Start a changelog')).toBeVisible();
  expect(git(repo, 'rev-parse', 'origin/main')).toBe(theirs);
  // No confirmation: a background fetch is not something the person did.
  await expect(page.getByText(/Fetched|up to date/)).toHaveCount(0);

  // The Git Console lists it, as a background command.
  await page.getByRole('tab', { name: 'Console' }).click();
  const fetched = page.locator('[data-background="true"]').filter({ hasText: /fetch\s+--no-tags\s+origin/ });
  await expect(fetched.first()).toContainText('Background fetch');
  await expect(fetched.first()).toContainText('core.askPass=');
});

test('a background fetch waits while an operation is being reviewed', async ({ page }) => {
  const fixture = copyDemoWithRemote({ stash: true });
  const { repo } = fixture;
  const before = git(repo, 'rev-parse', 'origin/main');
  await open(page, repo);
  // A review is open before the setting turns the fetch on.
  await graphRow(page, 'Add dark mode toggle').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /New branch here/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Create a branch' });
  await expect(sheet).toBeVisible();
  const theirs = pushFromElsewhere(fixture, 'Start a changelog');
  await fetchEvery(page, 1);

  // Several intervals pass: what the review shows of the remote stays as it was.
  await page.waitForTimeout(3000);
  expect(git(repo, 'rev-parse', 'origin/main')).toBe(before);

  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'rev-parse', 'origin/main')).toBe(theirs);
  await expect(pullButton(page)).toContainText('1');
});
