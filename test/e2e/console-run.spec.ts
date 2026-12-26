import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { branchButton, copyDemo, debugUrl, git, graphRow, subjects } from './support';

// A typed command that may change something is an operation, with a snapshot before it and a
// look at the files after it: some forty git processes, each of which takes its time on a busy
// machine.
test.describe.configure({ timeout: 90_000 });

/** The console's input line: what is typed there follows `git`. */
function input(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Git command to run' });
}

/** A button of the top bar (the console's rows name operations too: “lanefold: Undo: …”). */
function topBar(page: Page, name: string): Locator {
  return page.getByRole('banner').getByRole('button', { name, exact: true });
}

/** The console's row of a typed command (the snapshot taken before it names the command too). */
function row(page: Page, command: string): Locator {
  return page
    .getByRole('log')
    .getByRole('button', { name: command })
    .filter({ has: page.getByText('Typed', { exact: true }) });
}

/** Types a command and runs it; resolves once it ran to its end (the line is free again). */
async function run(page: Page, command: string): Promise<void> {
  await input(page).fill(command);
  await input(page).press('Enter');
  await expect(input(page)).toHaveValue('', { timeout: 30_000 });
}

async function openConsole(page: Page, repo: string, session?: string): Promise<void> {
  await page.goto(harnessUrl({ repo, session }));
  // The repository's tabs are in once its branch shows (a click before that is undone by them).
  await expect(branchButton(page)).toHaveText('main');
  // (Opened again, a session shows the tab it was left on: the console itself.)
  await page.getByRole('tab', { name: /Console/ }).click();
  await expect(input(page)).toBeVisible();
}

test('a narrow console keeps its filters and Clear in view', async ({ page }) => {
  await openConsole(page, copyDemo());
  await page.setViewportSize({ width: 320, height: 300 });
  await expect(page.getByRole('button', { name: /All commands/ })).toBeInViewport({ ratio: 1 });
  await expect(page.getByPlaceholder('Filter commands')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Clear console' })).toBeInViewport({ ratio: 1 });
});

test('a typed command runs, shows its output, and Undo and Redo take it back and forth', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const [top, second, third] = subjects(repo, 3);
  const head = git(repo, 'rev-parse', 'HEAD');
  const parent = git(repo, 'rev-parse', '--short', 'HEAD~1');
  await openConsole(page, repo);

  // Its output is its entry, opened.
  await run(page, 'log --format=%s -3');
  const log = row(page, 'git log --format=%s -3');
  await expect(log).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('log')).toContainText([top, second, third].join('\n'));
  // The line is free for the next one, and nothing is there to undo. A command that only reads
  // took no snapshot either: its entry is all there is.
  await expect(input(page)).toBeFocused();
  await expect(topBar(page, 'Nothing to undo')).toBeVisible();
  const snapshots = page.getByRole('log').getByRole('button', { name: /Safety snapshot/ });
  await expect(snapshots).toHaveCount(0);

  // A command that moves the branch is journaled like a button's operation (a whole command
  // pasted in starts with a `git` of its own).
  await run(page, 'git reset --hard HEAD~1');
  await expect(row(page, 'git reset --hard HEAD~1')).toHaveAttribute('aria-expanded', 'true');
  await expect(log).toHaveAttribute('aria-expanded', 'false');
  await expect(snapshots).not.toHaveCount(0);
  await expect(page.getByRole('log')).toContainText(`HEAD is now at ${parent} ${second}`);
  const toast = page.getByRole('status');
  await expect(toast).toContainText('git reset --hard HEAD~1');
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', `${head}~1`));

  // Undo from the top bar, then Redo.
  await topBar(page, 'Undo: git reset --hard HEAD~1').click();
  await expect(topBar(page, 'Redo: git reset --hard HEAD~1')).toBeVisible({ timeout: 20_000 });
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  await topBar(page, 'Redo: git reset --hard HEAD~1').click();
  await expect(topBar(page, 'Undo: git reset --hard HEAD~1')).toBeVisible({ timeout: 20_000 });
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', `${head}~1`));

  // The graph follows.
  await page.getByRole('tab', { name: 'All' }).click();
  await expect(graphRow(page, second!)).toContainText('main');
});

test('↑ and ↓ walk the commands typed before, which are remembered per repository', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const session = randomUUID();
  await openConsole(page, repo, session);
  await run(page, 'status --short');
  await run(page, 'branch --show-current');

  // The newest first; ↓ past the newest is the line as it was being typed.
  await input(page).fill('lo');
  await input(page).press('ArrowUp');
  await expect(input(page)).toHaveValue('branch --show-current');
  await input(page).press('ArrowUp');
  await expect(input(page)).toHaveValue('status --short');
  await input(page).press('ArrowUp');
  await expect(input(page)).toHaveValue('status --short');
  await input(page).press('ArrowDown');
  await expect(input(page)).toHaveValue('branch --show-current');
  await input(page).press('ArrowDown');
  await expect(input(page)).toHaveValue('lo');
  await input(page).press('ArrowDown');
  await expect(input(page)).toHaveValue('lo');
  // Offered, never run unasked: the console has the two runs and no more.
  await expect(page.getByRole('log').getByRole('button', { name: /Typed/ })).toHaveCount(2);

  // They are there again when Lanefold is opened again, and none of the entries opens itself.
  await openConsole(page, repo, session);
  await expect(page.getByRole('log').getByRole('button', { name: /Typed/ })).toHaveCount(2);
  await expect(page.getByRole('log').getByRole('button', { expanded: true })).toHaveCount(0);
  await input(page).press('ArrowUp');
  await expect(input(page)).toHaveValue('branch --show-current');
  await input(page).press('Enter');
  await expect(row(page, 'git branch --show-current').last()).toHaveAttribute('aria-expanded', 'true', {
    timeout: 30_000,
  });
  await expect(page.getByRole('log').getByRole('button', { name: /Typed/ })).toHaveCount(3);
});

test('what needs a shell is refused where it was typed, with the reason', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await openConsole(page, repo);
  await input(page).fill('log --oneline | head -3');
  await input(page).press('Enter');
  const refusal = page.getByRole('alert');
  await expect(refusal).toContainText('There is no shell here');
  await expect(refusal).toContainText('“|” cannot pass git’s output on to another program');
  await expect(input(page)).toHaveAttribute('aria-invalid', 'true');
  // Nothing ran, the line is still there, and the part it is about is selected.
  await expect(input(page)).toHaveValue('log --oneline | head -3');
  const selected = await input(page).evaluate((element) => {
    const field = element as unknown as { value: string; selectionStart: number; selectionEnd: number };
    return field.value.slice(field.selectionStart, field.selectionEnd);
  });
  expect(selected).toBe('|');
  await expect(page.getByRole('log').getByRole('button', { name: /Typed/ })).toHaveCount(0);

  // Typing takes the refusal away; quoted, the same text is git's to read.
  await input(page).fill("log --oneline -1 --grep='a|b'");
  await expect(refusal).toBeHidden();
  await input(page).press('Enter');
  await expect(row(page, "git log --oneline -1 '--grep=a|b'")).toHaveAttribute('aria-expanded', 'true', {
    timeout: 30_000,
  });
});

test('a command that needs an editor stops and says what to do instead', async ({ page }) => {
  const repo = copyDemo();
  await openConsole(page, repo);
  await run(page, 'commit');
  await expect(row(page, 'git commit')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('log')).toContainText('The Git Console has no editor to open');
  await expect(page.getByRole('log')).toContainText('exit 1');
  // Nothing was committed: what was staged still is.
  expect(git(repo, 'status', '--porcelain')).toBe('A  NOTES.md\n M src/dashboard.css');
  await expect(topBar(page, 'Nothing to undo')).toBeVisible();
});

test('a command that stops on a conflict hands over to the banner', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'checkout', '-q', '-b', 'clash');
  writeFileSync(join(repo, 'clash.txt'), 'theirs\n');
  git(repo, 'add', 'clash.txt');
  git(repo, 'commit', '-qm', 'Clash on a branch');
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(join(repo, 'clash.txt'), 'ours\n');
  git(repo, 'add', 'clash.txt');
  git(repo, 'commit', '-qm', 'Clash on main');
  const head = git(repo, 'rev-parse', 'HEAD');
  await openConsole(page, repo);

  await run(page, 'merge clash');
  const banner = page.getByRole('region', { name: 'Operation in progress' });
  await expect(banner).toContainText('Merging clash into main', { timeout: 20_000 });
  await expect(banner).toContainText('1 file to resolve');
  await expect(page.getByRole('log')).toContainText('CONFLICT (add/add): Merge conflict in clash.txt');
  await expect(page.getByRole('status')).toContainText('Stopped on 1 conflicted file');

  // In the middle of it, a command is a step of it: resolving by hand, then the banner goes on.
  await run(page, 'checkout --theirs clash.txt');
  await run(page, 'add clash.txt');
  await expect(banner).toContainText('all resolved', { timeout: 20_000 });
  await banner.getByRole('button', { name: 'Conclude merge' }).click();
  await expect(banner).toBeHidden({ timeout: 20_000 });
  expect(git(repo, 'show', 'HEAD:clash.txt')).toBe('theirs');

  // The merge is undone whole, by the command that started it.
  await topBar(page, 'Undo: git merge clash').click();
  await expect(topBar(page, 'Redo: git merge clash')).toBeVisible({ timeout: 20_000 });
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('a long command is cancelled from its row', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'config', 'alias.wait', '!sleep 60');
  await openConsole(page, repo);
  await input(page).fill('wait');
  await input(page).press('Enter');
  await expect(row(page, 'git wait')).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
  // While it runs the line waits, and says so.
  await expect(page.getByRole('button', { name: 'Running…' })).toBeDisabled();
  await expect(input(page)).toHaveAttribute('readonly', '');
  const cancel = page.getByRole('log').getByRole('button', { name: 'Cancel' });
  await cancel.click();
  await expect(page.getByRole('log').getByTitle('Cancelled')).toBeVisible({ timeout: 20_000 });
  await expect(cancel).toBeHidden();
  // The line is free again.
  await expect(input(page)).toHaveValue('', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeDisabled();
  await expect(input(page)).not.toHaveAttribute('readonly', '');
});

test('Run Git Command… opens the console with the cursor in its input', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, /./)).toBeVisible();
  await page.request.get(debugUrl(page, 'command', { command: 'runGitCommand' }));
  await expect(page.getByRole('tab', { name: /Console/ })).toHaveAttribute('aria-selected', 'true');
  await expect(input(page)).toBeFocused();
  await page.keyboard.type('rev-parse --abbrev-ref HEAD');
  await page.keyboard.press('Enter');
  await expect(row(page, 'git rev-parse --abbrev-ref HEAD')).toHaveAttribute('aria-expanded', 'true', {
    timeout: 30_000,
  });
  await expect(page.getByRole('log')).toContainText('main');
});
