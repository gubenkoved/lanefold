import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { StashEntry } from '../../src/shared/models';
import {
  checkoutRun,
  cherryPickRun,
  createTagRun,
  mergeRun,
  stashRun,
  uncommittedRowId,
  type CommandRun,
  type ViewCommand,
} from '../../src/shared/paletteCommands';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, gitRaw, graphRow, subjects } from './support';

/*
 * The commands of the Command Palette that merge, cherry-pick, tag, check out, commit, stage and
 * apply a stash. Their pickers are VS Code's: here the view gets what the extension sends it
 * once something is picked, built by the same functions.
 */

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, /Add dark mode toggle/)).toBeVisible();
}

/** Sends the view a command, as the extension does. */
async function send(page: Page, command: string, args?: unknown): Promise<void> {
  const response = await page.request.get(
    debugUrl(page, 'command', { command, args: JSON.stringify(args ?? null) }),
  );
  expect(response.status()).toBe(204);
}

/** An operation a command starts in the view, reviewed as the command says. */
const start = (page: Page, repo: string, run: CommandRun) =>
  send(page, 'runOperation', { repoId: repo, ...run });

/** One of the view's own commands, on a repository. */
const view = (page: Page, command: ViewCommand, repo: string, more: Record<string, string> = {}) =>
  send(page, command, { repoId: repo, ...more });

const toasts = (page: Page) => page.getByRole('status');
const undo = (page: Page) => toasts(page).getByRole('button', { name: 'Undo' }).click();
/** `git status --porcelain`, a line per file, exactly (a leading space says “not staged”). */
const status = (repo: string) => gitRaw(repo, 'status', '--porcelain').trimEnd();

test('the branch menu and a tag picked for merge keep their own revisions through review and Undo', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-qc', 'release');
  git(repo, 'commit', '-qm', 'New branch work', '--allow-empty');
  const branch = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', '--detach', head);
  git(repo, 'commit', '-qm', 'Tagged snapshot', '--allow-empty');
  const tag = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'tag', 'release');
  git(repo, 'switch', '-q', 'main');
  await open(page, repo);
  const sheet = page.getByRole('dialog');
  await graphRow(page, 'New branch work').getByText('release', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Merge release into main' }).click();
  await expect(sheet).toContainText('Merge branch release into main');
  await expect(sheet).toContainText('git merge --no-edit refs/heads/release');
  await sheet.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(branch);
  await undo(page);
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);

  await start(page, repo, mergeRun('refs/tags/release'));
  await expect(sheet).toContainText('Merge tag release into main');
  await expect(sheet).toContainText('git merge --no-edit refs/tags/release');
  await sheet.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(tag);
});

test('Merge Branch… opens the review of the merge, where how to merge is chosen; Undo takes it back', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  await start(page, repo, mergeRun('feature/search'));

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Merge feature/search into main');
  await expect(sheet).toContainText('merge --no-edit feature/search');
  await sheet.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => subjects(repo, 1)).toEqual(["Merge branch 'feature/search'"]);

  await undo(page);
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('Cherry-Pick… reviews the commits that were picked, oldest first, and Undo takes them back', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  // Ticked in the order the picker lists them: the newest first.
  const picked = [git(repo, 'rev-parse', 'feature/search'), git(repo, 'rev-parse', 'feature/search~2')];
  await open(page, repo);
  await start(page, repo, cherryPickRun(picked));

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Cherry-pick 2 commits onto main');
  await expect(sheet).toContainText(`cherry-pick ${picked[1]} ${picked[0]}`);
  await sheet.getByRole('button', { name: 'Cherry-pick', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect
    .poll(() => subjects(repo, 3))
    .toEqual(['Show recent searches', 'Add city search box', 'Add dark mode toggle']);

  await undo(page);
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('Create Tag… asks for the name and the message, and tags the commit checked out', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  await start(page, repo, createTagRun());

  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('textbox', { name: 'Tag name' })).toBeFocused();
  await page.keyboard.type('v2.0.0');
  await sheet.getByRole('textbox', { name: /Message/ }).fill('Second release');
  await expect(sheet).toContainText("tag -a -m 'Second release' v2.0.0");
  await sheet.getByRole('button', { name: 'Create tag' }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'tag', '--list', 'v2.0.0')).toBe('v2.0.0');
  expect(git(repo, 'rev-parse', 'v2.0.0^{commit}')).toBe(git(repo, 'rev-parse', 'HEAD'));

  await undo(page);
  await expect.poll(() => git(repo, 'tag', '--list', 'v2.0.0')).toBe('');
});

test('Check Out… checks a tag out on no branch, and switches to a branch that was typed', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  await start(page, repo, checkoutRun({ tag: 'v1.0.0' }));
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'v1.0.0^{commit}'));
  expect(git(repo, 'branch', '--show-current')).toBe('');
  // On no branch: the confirmation says what that means.
  await expect(toasts(page)).toContainText('not on a branch');
  await undo(page);
  await expect.poll(() => git(repo, 'branch', '--show-current')).toBe('main');

  await start(page, repo, checkoutRun({ typed: 'feature/search' }));
  await expect.poll(() => git(repo, 'branch', '--show-current')).toBe('feature/search');
  await expect(toasts(page)).not.toContainText('not on a branch');
});

test('Commit… brings the uncommitted changes forward, with the cursor in the message box', async ({
  page,
}) => {
  const repo = copyDemo();
  await open(page, repo);
  // From any tab, with the details closed or on another commit.
  await send(page, 'showStatistics');
  await expect(page.getByRole('tab', { name: 'Statistics', selected: true })).toBeVisible();
  await view(page, 'commitChanges', repo, { sha: uncommittedRowId('sha1') });

  await expect(graphRow(page, 'Uncommitted changes')).toHaveAttribute('aria-selected', 'true');
  const message = page.getByRole('form', { name: 'Commit' }).getByRole('textbox').first();
  await expect(message).toBeFocused();
  await page.keyboard.type('Write the notes');
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => subjects(repo, 1)).toEqual(['Write the notes']);
});

test('Commit… says so when there is nothing to commit', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  await view(page, 'commitChanges', repo, { sha: uncommittedRowId('sha1') });
  await expect(toasts(page)).toContainText('There are no changes to commit');
});

test('Stage All Changes and Unstage All Changes stage and unstage every file, and say how many', async ({
  page,
}) => {
  const repo = copyDemo();
  writeFileSync(join(repo, 'TODO.md'), 'Later\n');
  expect(status(repo)).toBe('A  NOTES.md\n M src/dashboard.css\n?? TODO.md');
  await open(page, repo);

  await view(page, 'stageAll', repo);
  await expect(toasts(page)).toContainText('Staged 2 files');
  expect(status(repo)).toBe('A  NOTES.md\nA  TODO.md\nM  src/dashboard.css');
  await view(page, 'stageAll', repo);
  await expect(toasts(page)).toContainText('There are no changes to stage');

  await view(page, 'unstageAll', repo);
  await expect(toasts(page)).toContainText('Unstaged 3 files');
  expect(status(repo)).toBe(' M src/dashboard.css\n?? NOTES.md\n?? TODO.md');
  await view(page, 'unstageAll', repo);
  await expect(toasts(page)).toContainText('Nothing is staged');
});

test('Discard All Changes… reviews throwing the unstaged changes away, and Undo brings them back', async ({
  page,
}) => {
  const repo = copyDemo();
  const before = status(repo);
  await open(page, repo);
  await view(page, 'discardAll', repo);

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Discard changes to dashboard.css');
  await expect(sheet).toContainText('restore --worktree -- src/dashboard.css');
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(sheet).toBeHidden();
  // What is staged stays.
  await expect.poll(() => status(repo)).toBe('A  NOTES.md');

  await undo(page);
  await expect.poll(() => status(repo)).toBe(before);
  // With nothing left to discard, it says so and what stays.
  git(repo, 'add', '-A');
  await view(page, 'discardAll', repo);
  await expect(toasts(page)).toContainText('There are no unstaged changes to discard');
  await expect(sheet).toBeHidden();
});

test('Apply Stash… and Pop Stash… bring a stash back, staged as it was, and Undo takes it back', async ({
  page,
}) => {
  const repo = copyDemo();
  const before = status(repo);
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  const head = git(repo, 'rev-parse', 'HEAD');
  const entry = { sha: git(repo, 'rev-parse', 'stash@{0}'), base: head } as StashEntry;
  await open(page, repo);

  await start(page, repo, stashRun(entry, head, false));
  await expect.poll(() => status(repo)).toBe(before);
  expect(git(repo, 'stash', 'list', '--format=%gs')).toBe('On main: Dashboard experiment');
  await undo(page);
  await expect.poll(() => status(repo)).toBe('');

  await start(page, repo, stashRun(entry, head, true));
  await expect.poll(() => status(repo)).toBe(before);
  await expect(() => expect(git(repo, 'stash', 'list')).toBe('')).toPass();
  await undo(page);
  await expect.poll(() => status(repo)).toBe('');
  await expect.poll(() => git(repo, 'stash', 'list', '--format=%gs')).toBe('On main: Dashboard experiment');
});

test('Show Stashes and Show Reflog open those views, their lists ready for the keyboard', async ({
  page,
}) => {
  const repo = copyDemo();
  git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
  await open(page, repo);

  await send(page, 'showStashes' satisfies ViewCommand);
  await expect(page.getByRole('tab', { name: 'Stashes', selected: true })).toBeVisible();
  await expect(page.getByRole('listbox', { name: 'Stashes' })).toBeFocused();

  await send(page, 'showReflog' satisfies ViewCommand);
  await expect(page.getByRole('tab', { name: 'Reflog', selected: true })).toBeVisible();
  // Asked for again, the tabs that are open come forward: no second one opens.
  await send(page, 'showStashes' satisfies ViewCommand);
  await expect(page.getByRole('tab', { name: 'Stashes', selected: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Stashes' })).toHaveCount(1);
  await expect(page.getByRole('tab', { name: 'Reflog' })).toHaveCount(1);
});
