import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { debugUrl, git, graphRow } from './support';
import { copyDemoWithRemote, pushFromElsewhere, type DemoWithRemote } from './syncFixtures';

const BRANCH = 'feature/search';

/** The demo on a branch that is on the remote, its last commit (“Show recent searches”) reworded since. */
function reworded(): DemoWithRemote {
  const demo = copyDemoWithRemote({ stash: true });
  git(demo.repo, 'switch', '-q', BRANCH);
  git(demo.repo, 'commit', '-q', '--amend', '-m', 'List recent searches');
  return demo;
}

async function open(page: Page, repo: string, options: { theme?: string } = {}) {
  await page.goto(harnessUrl({ repo, ...options }));
  await expect(graphRow(page, 'Add city search box')).toBeVisible();
  const sheet = page.getByRole('dialog');
  return {
    sheet,
    push: page.getByRole('group', { name: 'Sync' }).getByRole('button', { name: 'Push', exact: true }),
    ways: sheet.getByRole('radiogroup', { name: 'How' }),
    way: (name: string) => sheet.getByRole('radio', { name, exact: true }),
    button: (name: string) => sheet.getByRole('button', { name, exact: true }),
  };
}

test('after a pushed commit was reworded, Push offers to replace it and names it', async ({ page }) => {
  const { repo, remote } = reworded();
  const old = git(remote, 'rev-parse', BRANCH);
  const { sheet, push, way, button } = await open(page, repo);
  // Reviewed even where nothing else is.
  await page.request.get(debugUrl(page, 'settings', { set: JSON.stringify({ confirm: 'never' }) }));
  await push.click();
  await expect(sheet).toContainText('origin/feature/search still has 1 commit that you replaced here:');
  await expect(sheet.getByRole('listitem').filter({ hasText: 'Show recent searches' })).toBeVisible();
  await expect(way('Replace')).toBeChecked();
  await expect(way('Replace')).toHaveAccessibleDescription(/Git refuses if somebody pushed/);
  await expect(sheet).toContainText(`--force-with-lease=refs/heads/${BRANCH}:${old}`);
  await expect(sheet.getByRole('checkbox', { name: /^Force push/ })).toHaveCount(0);

  // It throws commits away: Enter does not go on by itself.
  await expect(button('Cancel')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  expect(git(remote, 'rev-parse', BRANCH)).toBe(old);

  await push.click();
  await button('Force push').click();
  await expect.poll(() => git(remote, 'rev-parse', BRANCH)).toBe(git(repo, 'rev-parse', BRANCH));
});

test('a commit somebody else pushed is pulled first, and then the push is reviewed again', async ({
  page,
}) => {
  const demo = copyDemoWithRemote({ stash: true });
  const { repo, remote } = demo;
  git(repo, 'switch', '-q', BRANCH);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Mine');
  pushFromElsewhere(demo, 'From somebody else', { branch: BRANCH });
  git(repo, 'fetch', '-q', 'origin');
  const { sheet, push, way, button } = await open(page, repo);
  await push.click();
  await expect(sheet).toContainText('origin/feature/search has 1 commit that was never in your branch:');
  await expect(sheet.getByRole('listitem').filter({ hasText: 'From somebody else' })).toBeVisible();
  await expect(way('Pull first')).toBeChecked();
  // The push as such would not run: no command, no red.
  await expect(sheet).not.toContainText('git push');
  await expect(sheet.locator('li[data-level="danger"]')).toHaveCount(0);
  await expect(button('Pull first…')).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: `Pull ${BRANCH}` })).toBeVisible();
  await way('Merge').click();
  await button('Pull').click();
  await expect(page.getByRole('dialog', { name: `Push ${BRANCH}` })).toBeVisible();
  await expect(way('Pull first')).toHaveCount(0);
  await button('Push').click();
  await expect.poll(() => git(remote, 'rev-parse', BRANCH)).toBe(git(repo, 'rev-parse', BRANCH));
  expect(git(remote, 'log', '--format=%s', BRANCH)).toContain('From somebody else');
});

test('on main nothing is chosen: Enter does nothing, and Space and the arrows choose', async ({ page }) => {
  const demo = copyDemoWithRemote({ stash: true });
  const { repo, remote } = demo;
  const theirs = pushFromElsewhere(demo, 'From somebody else');
  git(repo, 'fetch', '-q', 'origin');
  const { sheet, push, way, button } = await open(page, repo);
  await push.click();
  await expect(sheet).toContainText('Nothing is chosen for you, because others may build on main.');
  await expect(sheet.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(button('Push')).toBeDisabled();
  await expect(way('Replace')).toBeFocused();
  // Both are explained, also in this low panel.
  await expect(sheet).toContainText('Replace: Your branch takes the place of origin/main.');
  await expect(sheet).toContainText('Pull first: Bring that commit into your branch, then push.');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+Enter');
  await expect(sheet.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(sheet).toBeVisible();

  await page.keyboard.press('Space');
  await expect(way('Replace')).toBeChecked();
  await expect(button('Force push')).toBeEnabled();
  await expect(sheet).toContainText('It never was in your main');
  await page.keyboard.press('ArrowDown');
  await expect(way('Pull first')).toBeChecked();
  await expect(button('Pull first…')).toBeEnabled();
  await expect(sheet).not.toContainText('It never was in your main');
  expect(git(remote, 'rev-parse', 'main')).toBe(theirs);
});

test('a push refused because of a commit not fetched yet fetches it, and then says whose it is', async ({
  page,
}) => {
  const demo = reworded();
  const { sheet, push, way, button } = await open(page, demo.repo);
  const theirs = pushFromElsewhere(demo, 'From somebody else', { branch: BRANCH });
  await push.click();
  await expect(way('Replace')).toBeChecked();
  await button('Force push').click();
  // The lease holds.
  const failed = page.getByRole('alert').filter({ hasText: 'changed since your last fetch' });
  await expect(failed).toBeVisible();
  expect(git(demo.remote, 'rev-parse', BRANCH)).toBe(theirs);

  await failed.getByRole('button', { name: 'Review push…' }).click();
  await expect(sheet).toContainText(
    'origin/feature/search has 2 commits that your branch lacks. 1 of them was never in it:',
  );
  await expect(sheet.getByRole('listitem').filter({ hasText: 'From somebody else' })).toContainText(
    'never in your branch',
  );
  await expect(sheet.getByRole('listitem').filter({ hasText: 'Show recent searches' })).toContainText(
    'replaced here',
  );
  await expect(way('Pull first')).toBeChecked();
});

test('Amend & Push goes on to the same choice', async ({ page }) => {
  const { repo, remote } = copyDemoWithRemote({ stash: true });
  git(repo, 'switch', '-q', BRANCH);
  writeFileSync(join(repo, 'NOTES.md'), 'A note\n');
  git(repo, 'add', 'NOTES.md');
  const { sheet, way, button } = await open(page, repo);
  await graphRow(page, 'Uncommitted changes').click();
  await page.getByRole('checkbox', { name: 'Amend', exact: true }).check();
  const message = page.getByRole('textbox', { name: 'Commit message' });
  await expect(message).toHaveValue('Show recent searches');
  await message.fill('List recent searches');
  await page.getByRole('button', { name: 'Amend & Push' }).click();
  // The amend is reviewed for itself: it rewrites a pushed commit.
  await button('Amend').click();
  await expect(sheet).toContainText('origin/feature/search still has 1 commit that you replaced here:');
  await expect(way('Replace')).toBeChecked();
  await button('Force push').click();
  await expect.poll(() => git(remote, 'log', '-1', '--format=%s', BRANCH)).toBe('List recent searches');
});

test('from the menu of a branch that is not checked out, Pull first checks it out', async ({ page }) => {
  const demo = copyDemoWithRemote({ stash: true });
  const { repo } = demo;
  git(repo, 'switch', '-q', BRANCH);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Mine');
  git(repo, 'switch', '-q', 'main');
  pushFromElsewhere(demo, 'From somebody else', { branch: BRANCH });
  git(repo, 'fetch', '-q', 'origin');
  const { way, button } = await open(page, repo);
  await page
    .getByRole('complementary', { name: 'Branches' })
    .getByRole('treeitem', { name: 'search' })
    .first()
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Push/ }).first().click();
  await expect(way('Pull first')).toBeChecked();
  await expect(way('Pull first')).toHaveAccessibleDescription(
    'Check out feature/search, bring that commit into it, then push.',
  );
  await button('Pull first…').click();
  await expect(page.getByRole('dialog', { name: `Pull ${BRANCH}` })).toBeVisible();
  expect(git(repo, 'branch', '--show-current')).toBe(BRANCH);
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc'])
  test(`the ways to push are readable, also in a low panel (${theme})`, async ({ page }) => {
    const { repo } = reworded();
    await page.setViewportSize({ width: 860, height: 460 });
    const { sheet, push, ways, way } = await open(page, repo, { theme });
    await push.click();
    await expect(way('Replace')).toBeChecked();
    await expect(ways).toContainText('takes the place of');
    await expect.poll(() => lowContrast(sheet)).toEqual([]);
    // A row of buttons there, with the chosen one explained below.
    await page.setViewportSize({ width: 860, height: 320 });
    await expect(ways).not.toContainText('takes the place of');
    await expect(sheet).toContainText('Your branch takes the place of origin/feature/search.');
    await expect(sheet).not.toContainText('Bring that commit into your branch');
    await expect.poll(() => lowContrast(sheet)).toEqual([]);
  });
