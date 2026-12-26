import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { fixtureDir, harnessUrl } from './paths';
import { git, graphRow } from './support';

/*
 * The lists of uncommitted changes and their headings: no header above them says it all again, and
 * what acts on a whole list is on its heading.
 */

const TRACKED = ['app/a.ts', 'app/b.ts', 'app/c.ts', 'app/d.ts', 'lib/e.ts', 'lib/f.ts', 'lib/g.ts'];
const NEW = ['new/h.ts', 'new/i.ts', 'new/j.ts'];

/** A repository with the first `staged` of the tracked files staged, the others changed, and new files. */
function changedRepo(staged = 3): string {
  const repo = fixtureDir('change-headings');
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch=main');
  for (const path of TRACKED) write(path, 'before\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Add the files');
  for (const path of TRACKED) write(path, 'after\n');
  if (staged > 0) git(repo, 'add', ...TRACKED.slice(0, staged));
  for (const path of NEW) write(path, 'new\n');
  return repo;
}

/**
 * A repository with conflicts in these files, left there while bisecting: those of a merge or a
 * rebase have a list of their own (see conflicts.spec.ts).
 */
function conflictedRepo(files: readonly string[]): string {
  const repo = changedRepo(0);
  git(repo, 'reset', '-q', '--hard');
  git(repo, 'clean', '-fdq');
  for (const branch of ['side', 'main']) {
    git(repo, 'checkout', '-q', ...(branch === 'main' ? [branch] : ['-b', branch]));
    for (const file of files) writeFileSync(join(repo, file), `${branch}\n`);
    git(repo, 'commit', '-q', '-am', `Rewrite on ${branch}`);
  }
  expect(() => git(repo, 'merge', '--squash', 'side')).toThrow();
  git(repo, 'bisect', 'start');
  return repo;
}

async function openChanges(page: Page, repo: string, theme?: string) {
  await page.goto(harnessUrl({ repo, theme }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const list = (group: string) => details.locator(`[data-group="${group}"]`);
  await expect(details.locator('[data-group]').first()).toBeAttached();
  return { details, list, heading: (group: string) => list(group).locator('header') };
}

const names = (buttons: Locator) =>
  buttons.evaluateAll((all) =>
    (all as unknown as { getAttribute(name: string): string | null }[]).map((button) =>
      button.getAttribute('aria-label'),
    ),
  );

test('a low panel shows five of ten files, and every action of a list on its heading', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 360 });
  const { details, list, heading } = await openChanges(page, changedRepo());
  await expect(details.getByRole('heading', { name: 'Uncommitted changes' })).toBeAttached();
  for (const path of TRACKED.slice(0, 5))
    await expect(details.locator(`button[data-main][title="${path}"]`)).toBeInViewport({ ratio: 1 });

  expect(await names(heading('staged').getByRole('button'))).toEqual(['Open all', 'Unstage all']);
  expect(await names(heading('changes').getByRole('button'))).toEqual([
    'Discard all…',
    'Open all',
    'Stage all',
  ]);
  expect(await names(heading('untracked').getByRole('button'))).toEqual(['Clean…', 'Open all', 'Stage all']);
  // Icons in a narrow pane, words where there is room for them.
  const discard = heading('changes').getByRole('button', { name: 'Discard all…' });
  await expect(discard).toBeInViewport({ ratio: 1 });
  await expect(discard.getByText('Discard all…')).toBeHidden();
  await page.setViewportSize({ width: 620, height: 700 });
  await expect(discard.getByText('Discard all…')).toBeVisible();
  await expect(list('untracked').getByText('Clean…')).toBeVisible();
});

test('the narrowest pane keeps the list actions, both commit actions and Stash in view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 780 });
  const { details, heading } = await openChanges(page, changedRepo());
  const divider = page.getByRole('separator', { name: 'Resize details' });
  const stage = heading('changes').getByRole('button', { name: 'Stage all' });
  const commit = details.getByRole('button', { name: 'Commit 3 files' });
  await expect(stage.getByText('Stage all')).toBeVisible();
  await divider.press('End');
  await expect(divider).toHaveAttribute('aria-valuenow', '260');
  await expect(stage.getByText('Stage all')).toBeHidden();
  await expect(stage).toHaveAttribute('title', 'Stage all');
  for (const group of ['staged', 'changes', 'untracked']) {
    for (const action of await heading(group).getByRole('button').all())
      await expect(action).toBeInViewport({ ratio: 1 });
  }
  const stash = details.getByRole('button', { name: 'Stash…' });
  await expect(commit).toHaveText('Commit', { useInnerText: true });
  await expect(commit).toBeInViewport({ ratio: 1 });
  await expect(details.getByRole('button', { name: 'Commit & Push' })).toBeInViewport({ ratio: 1 });
  await expect(stash).toBeInViewport({ ratio: 1 });
  await details.getByRole('checkbox', { name: 'Amend', exact: true }).check();
  await expect(details.getByRole('button', { name: 'Amend last commit' })).toHaveText('Amend', {
    useInnerText: true,
  });
  await expect(details.getByRole('button', { name: 'Amend & Push' })).toBeInViewport({ ratio: 1 });
  await expect(stash).toBeInViewport({ ratio: 1 });
  await divider.dblclick();
  await expect(stage.getByText('Stage all')).toBeVisible();
  await expect(details.getByRole('button', { name: 'Amend last commit' })).toHaveText('Amend last commit', {
    useInnerText: true,
  });
});

test('a heading has the menu of its files, for all of them at once', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  const repo = changedRepo();
  const { heading } = await openChanges(page, repo);
  const items = page.getByRole('menu').getByRole('menuitem');
  const open = async (group: string, title: string) => {
    await heading(group).click({ button: 'right', position: { x: 60, y: 12 } });
    await expect(page.getByRole('menu')).toContainText(title);
  };

  await open('staged', 'Staged (3)');
  await expect(items).toHaveText(['Unstage all', 'Open all changes', 'Stash what is staged…']);
  await items.filter({ hasText: 'Stash' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('stash push --staged');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // From the keyboard, on any button of the heading: what throws work away comes last.
  await heading('changes').getByRole('button', { name: 'Stage all' }).focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu')).toContainText('Changes (4)');
  await expect(items).toHaveText(['Stage all', 'Open all changes', 'Stash these 4 files…', 'Discard all…']);
  await page.keyboard.press('Escape');
  await expect(heading('changes').getByRole('button', { name: 'Stage all' })).toBeFocused();
  await page.keyboard.press('ContextMenu');
  await items.filter({ hasText: 'Stash' }).click();
  await expect(sheet).toContainText(`stash push -- ${TRACKED.slice(3).join(' ')}`);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  await open('untracked', 'Untracked (3)');
  await expect(items).toHaveText(['Stage all', 'Open all changes', 'Stash these 3 files…', 'Clean…']);
  await items.filter({ hasText: 'Stage all' }).click();
  await expect(heading('untracked')).toHaveCount(0);
  expect(git(repo, 'diff', '--cached', '--name-only').split('\n')).toEqual([...TRACKED.slice(0, 3), ...NEW]);

  await open('changes', 'Changes (4)');
  await items.filter({ hasText: 'Discard all…' }).click();
  await expect(sheet).toContainText('Discard changes to 4 files');
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(heading('changes')).toHaveCount(0);
  expect(git(repo, 'diff', '--name-only')).toBe('');
});

test('the row in the graph discards and cleans too, each only when there is something', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  const repo = changedRepo(6);
  await openChanges(page, repo);
  const row = graphRow(page, 'Uncommitted changes');
  const items = page.getByRole('menu').getByRole('menuitem');
  await row.click({ button: 'right' });
  await expect(items).toHaveText([
    /^Open all changes/,
    'Stash changes…',
    'Show stashes',
    'Discard 1 unstaged change…',
    'Clean 3 untracked files…',
  ]);
  await items.filter({ hasText: 'Discard' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('restore --worktree -- lib/g.ts');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  await row.click({ button: 'right' });
  await items.filter({ hasText: 'Clean' }).click();
  await expect(sheet).toContainText('new');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // Nothing untracked and nothing unstaged is left: neither is offered.
  rmSync(join(repo, 'new'), { recursive: true });
  git(repo, 'add', '-A');
  await expect(row).toContainText('7 staged');
  await expect(row).not.toContainText('untracked');
  await row.click({ button: 'right' });
  await expect(items).toHaveText([/^Open all changes/, 'Stash changes…', 'Show stashes']);
});

test('conflicts are resolved one by one, and nothing is stashed until they are', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  const files = TRACKED.slice(0, 3);
  const repo = conflictedRepo(files);
  const { details, heading } = await openChanges(page, repo);
  await heading('conflicts').click({ button: 'right', position: { x: 60, y: 12 } });
  await expect(page.getByRole('menu')).toContainText('Conflicts (3)');
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText(['Open all changes']);
  await page.keyboard.press('Escape');
  const stash = details.getByRole('button', { name: 'Stash…' });
  await expect(stash).toBeDisabled();
  await expect(stash).toHaveAttribute('title', 'Resolve the conflicts first');

  // Marked as resolved from the keyboard, each goes on with the next one, after its question.
  const mark = (path: string) =>
    details.getByRole('button', { name: `Mark ${path} resolved (stage)`, exact: true });
  await mark(files[0]!).focus();
  for (const [at, path] of files.entries()) {
    await expect(mark(path)).toBeFocused();
    await page.keyboard.press('Enter');
    const question = details.getByRole('group', { name: `${path} still has 1 conflict marked` });
    await expect(question.getByRole('button', { name: 'Open the file' })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(question).toBeHidden();
    expect(git(repo, 'diff', '--name-only', '--diff-filter=U')).toBe(files.slice(at + 1).join('\n'));
  }
  await expect(heading('staged').getByText('Staged', { exact: true })).toBeFocused();
  await expect(stash).toBeEnabled();
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the headings read well (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 620, height: 900 });
    const { details, heading } = await openChanges(page, changedRepo(), theme);
    await heading('changes').getByRole('button', { name: 'Discard all…' }).hover();
    // Once its colors have come.
    await page.evaluate('Promise.allSettled(document.getAnimations().map((one) => one.finished))');
    expect(await lowContrast(details.locator('[data-group]').first())).toEqual([]);
    expect(await lowContrast(details.locator('[data-group]').nth(1))).toEqual([]);
  });
