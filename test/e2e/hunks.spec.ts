import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, gitRaw, graphRow, openedDiffs } from './support';

const FORECAST = 'src/forecast.ts';
const BASE_URL = "const BASE_URL = 'https://api.aurora.dev/v2';";
const TEMPERATURE = 'return `${Math.round(value)}°`;';

/** Edits a file of the copy (replacing text exactly once); returns the new content. */
function edit(repo: string, file: string, ...replacements: [string, string][]): string {
  let text = readFileSync(join(repo, file), 'utf8');
  for (const [from, to] of replacements) {
    expect(text.split(from)).toHaveLength(2);
    text = text.replace(from, to);
  }
  writeFileSync(join(repo, file), text);
  return text;
}

/** Two changes far apart: two hunks (2 + 1 changed lines at the top, 2 at the bottom). */
function twoHunks(repo: string): string {
  return edit(
    repo,
    FORECAST,
    [BASE_URL, "const BASE_URL = 'https://api.aurora.dev/v3';\nconst TIMEOUT_MS = 8000;"],
    [TEMPERATURE, 'return `${Math.round(value)}°C`;'],
  );
}

const THREE_LINES = "const TIMEOUT_MS = 8000;\nconst RETRIES = 3;\nconst USER_AGENT = 'aurora';";

/** Opens the repository with the uncommitted changes selected. */
async function openChanges(page: Page, repo: string) {
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await expect(details.getByRole('heading', { name: 'Uncommitted changes' })).toBeVisible();
  return details;
}

/** A group of the uncommitted changes ("Staged", "Changes", "Untracked"). */
const group = (details: Locator, title: string) =>
  details.locator('section').filter({ has: details.page().locator(`header span:text-is("${title}")`) });

test('file controls keep a full hit area beside the splitter and the open-file action', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 530 });
  const details = await openChanges(page, copyDemo());
  const expand = details.getByRole('button', { name: 'Show changes in dashboard.css' });
  const stage = details.getByRole('button', { name: 'Stage src/dashboard.css', exact: true });
  const unstage = details.getByRole('button', { name: 'Unstage NOTES.md', exact: true });
  for (const button of [unstage, stage, expand]) {
    await button.focus();
    await expect(button).toBeInViewport({ ratio: 1 });
    const bounds = (await button.boundingBox())!;
    expect(bounds.width).toBeGreaterThanOrEqual(24);
    expect(bounds.height).toBeGreaterThanOrEqual(24);
    // The pane's resize grip reaches past its visible border. Both edges must receive clicks.
    for (const x of [0, bounds.width - 1]) {
      await button.click({ position: { x, y: 12 }, trial: true });
    }
  }
  await expand.click({ position: { x: 23, y: 12 } });
  const collapse = details.getByRole('button', { name: 'Hide changes in dashboard.css' });
  await collapse.click({ position: { x: 0, y: 12 } });
  await expect(expand).toBeVisible();
  expect(await openedDiffs(page)).toEqual([]);
  await expand
    .locator('..')
    .locator('[data-main]')
    .click({ position: { x: 80, y: 12 } });
  await expect.poll(async () => (await openedDiffs(page)).length).toBe(1);
});

test('rows go under the heading that stays in sight, with their expanders and line numbers', async ({
  page,
}) => {
  const repo = copyDemo();
  twoHunks(repo);
  // Tall enough that headings stay in sight with a file expanded, low enough to scroll.
  await page.setViewportSize({ width: 1280, height: 520 });
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  const expander = changes.getByRole('button', { name: 'Hide changes in forecast.ts' });
  const number = changes.getByRole('option').first().locator('span[aria-hidden]').first();
  // The expander is there at once: without the diff there is nothing to scroll yet.
  await expect(number).toBeVisible();
  for (const part of [expander, number]) {
    // Scrolled until the part is where the heading is.
    const covered = await part.evaluate((element) => {
      const header = element.closest('section')!.querySelector('header')!;
      const pane = header.closest('section')!.parentElement!;
      const middle = (of: typeof header) => {
        const { top, height } = of.getBoundingClientRect();
        return top + height / 2;
      };
      // More than once: the heading moves too, until it is at the top.
      for (let n = 0; n < 4; n++) pane.scrollTop += middle(element) - middle(header);
      const { left, width } = element.getBoundingClientRect();
      if (Math.abs(middle(element) - middle(header)) > 1) return 'not under the heading';
      return header.contains(element.ownerDocument.elementFromPoint(left + width / 2, middle(element)));
    });
    expect(covered).toBe(true);
  }
});

test('a heading leaves out a zero, as the rows do', async ({ page }) => {
  const repo = copyDemo();
  const details = await openChanges(page, repo);
  // A new file of one line; and one line replaced by another.
  await expect(group(details, 'Staged').locator('header')).toContainText('+1');
  await expect(group(details, 'Staged').locator('header')).not.toContainText('−');
  await expect(group(details, 'Changes').locator('header')).toContainText('+1−1');
});

test('expands a file, stages one hunk, then the other: the file moves to Staged', async ({ page }) => {
  const repo = copyDemo();
  twoHunks(repo);
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  await expect(changes.getByRole('listbox')).toHaveCount(2);
  await expect(changes.getByRole('option', { name: 'Added line 5: const TIMEOUT_MS = 8000;' })).toBeVisible();

  await changes.getByRole('button', { name: 'Stage hunk' }).first().click();
  await expect
    .poll(() => gitRaw(repo, 'diff', '--cached', '--', FORECAST))
    .toContain('+const TIMEOUT_MS = 8000;');
  const cached = gitRaw(repo, 'diff', '--cached', '--', FORECAST);
  expect(cached).toContain("+const BASE_URL = 'https://api.aurora.dev/v3';");
  expect(cached).not.toContain('°C');
  // Still expanded, with the hunk left to stage.
  await expect(changes.getByRole('listbox')).toHaveCount(1);
  await expect(changes.getByRole('button', { name: 'Hide changes in forecast.ts' })).toBeVisible();
  await expect(group(details, 'Staged').getByText('forecast.ts')).toBeVisible();

  await changes.getByRole('button', { name: 'Stage hunk' }).click();
  await expect.poll(() => gitRaw(repo, 'diff', '--', FORECAST)).toBe('');
  await expect(changes.getByText('forecast.ts')).toBeHidden();
  await expect(group(details, 'Staged').getByText('forecast.ts')).toBeVisible();
});

test('stages the lines picked with the mouse', async ({ page }) => {
  const repo = copyDemo();
  const original = readFileSync(join(repo, FORECAST), 'utf8');
  edit(repo, FORECAST, [BASE_URL, `${BASE_URL}\n${THREE_LINES}`]);
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();

  await changes.getByRole('option', { name: /^Added line 5:/ }).click();
  await changes.getByRole('option', { name: /^Added line 6:/ }).click({ modifiers: ['Shift'] });
  await expect(changes.getByRole('option', { selected: true })).toHaveCount(2);
  // Context lines are not picked (they are disabled options: the click is forced).
  await changes.getByRole('option', { name: /^Line 3:/ }).click({ force: true });
  await expect(changes.getByRole('option', { selected: true })).toHaveCount(2);
  await changes.getByRole('button', { name: 'Stage 2 lines' }).click();

  const expected = original.replace(BASE_URL, `${BASE_URL}\nconst TIMEOUT_MS = 8000;\nconst RETRIES = 3;`);
  await expect.poll(() => gitRaw(repo, 'show', `:${FORECAST}`)).toBe(expected);
  expect(gitRaw(repo, 'diff', '--cached', '--', FORECAST)).not.toContain('USER_AGENT');
  // What is left to stage: the third line; nothing is picked any more.
  await expect(changes.getByRole('option', { name: /^Added line \d+: const USER_AGENT/ })).toBeVisible();
  await expect(changes.getByRole('option', { selected: true })).toHaveCount(0);
  await expect(changes.getByRole('button', { name: 'Stage hunk' })).toBeVisible();
});

test('picks lines by dragging, adds and removes them with Ctrl+click, and Esc clears', async ({ page }) => {
  const repo = copyDemo();
  edit(repo, FORECAST, [BASE_URL, `${BASE_URL}\n${THREE_LINES}`]);
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  const line = (n: number) => changes.getByRole('option', { name: new RegExp(`^Added line ${n}:`) });

  // The mouse does not scroll: bring the lines into view first.
  await line(7).scrollIntoViewIfNeeded();
  await line(5).scrollIntoViewIfNeeded();
  const from = (await line(5).boundingBox())!;
  const to = (await line(7).boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(changes.getByRole('option', { selected: true })).toHaveCount(3);
  await expect(changes.getByText('3 lines selected')).toBeVisible();

  await line(6).click({ modifiers: ['ControlOrMeta'] });
  await expect(line(6)).toHaveAttribute('aria-selected', 'false');
  await expect(changes.getByRole('button', { name: 'Stage 2 lines' })).toBeVisible();
  await expect(changes.getByRole('button', { name: 'Discard 2 lines…' })).toBeVisible();
  await line(6).click({ modifiers: ['ControlOrMeta'] });
  await expect(changes.getByRole('option', { selected: true })).toHaveCount(3);

  await page.keyboard.press('Escape');
  await expect(changes.getByRole('option', { selected: true })).toHaveCount(0);
  await expect(changes.getByRole('button', { name: 'Stage hunk' })).toBeVisible();
  expect(gitRaw(repo, 'diff', '--cached', '--', FORECAST)).toBe('');
});

test('unstages a line from the Staged group with the keyboard', async ({ page }) => {
  const repo = copyDemo();
  const original = readFileSync(join(repo, FORECAST), 'utf8');
  const edited = edit(repo, FORECAST, [BASE_URL, `${BASE_URL}\n${THREE_LINES}`]);
  gitRaw(repo, 'add', FORECAST);
  const details = await openChanges(page, repo);
  const staged = group(details, 'Staged');

  // → on the file's row shows its diff.
  await staged.locator(`button[title="${FORECAST}"]`).focus();
  await page.keyboard.press('ArrowRight');
  const lines = staged.getByRole('listbox');
  await expect(lines).toHaveCount(1);
  await lines.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(staged.getByRole('option', { name: /^Added line 6: const RETRIES/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  // The hunk's actions come right before its lines.
  await page.keyboard.press('Shift+Tab');
  await expect(staged.getByRole('button', { name: 'Unstage 1 line' })).toBeFocused();
  await page.keyboard.press('Enter');

  const expected = original.replace(
    BASE_URL,
    `${BASE_URL}\nconst TIMEOUT_MS = 8000;\nconst USER_AGENT = 'aurora';`,
  );
  await expect.poll(() => gitRaw(repo, 'show', `:${FORECAST}`)).toBe(expected);
  expect(readFileSync(join(repo, FORECAST), 'utf8')).toBe(edited);
  expect(gitRaw(repo, 'diff', '--', FORECAST)).toContain('+const RETRIES = 3;');
  // Focus stays in the diff for the next line.
  await expect(staged.getByRole('listbox')).toBeFocused();
});

test('discards a hunk after review, and Undo brings it back exactly', async ({ page }) => {
  const repo = copyDemo();
  const edited = twoHunks(repo);
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  await changes.getByRole('button', { name: 'Discard hunk…' }).nth(1).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Discard 2 lines in forecast.ts' })).toBeVisible();
  await expect(sheet).toContainText('Take 2 changed lines out of src/forecast.ts on disk');
  await expect(sheet).toContainText('apply --reverse --whitespace=nowarn');
  await expect(sheet).toContainText('Lanefold builds the patch from the selected lines');
  await expect(sheet).toContainText('Undo brings them back');
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(sheet).toBeHidden();

  await expect.poll(() => readFileSync(join(repo, FORECAST), 'utf8')).not.toContain('°C');
  const now = readFileSync(join(repo, FORECAST), 'utf8');
  expect(now).toContain('const TIMEOUT_MS = 8000;');
  expect(now).toContain(TEMPERATURE);
  await expect(changes.getByRole('listbox')).toHaveCount(1);

  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => readFileSync(join(repo, FORECAST), 'utf8')).toBe(edited);
  await expect(changes.getByRole('listbox')).toHaveCount(2);
});

test('a permission change keeps both modes visible and content changes read-only', async ({ page }) => {
  test.skip(process.platform === 'win32', 'Requires POSIX file modes.');
  const repo = copyDemo({ stash: true });
  git(repo, 'config', 'core.filemode', 'true');
  // The index adds execute permission. The worktree removes it and edits the content.
  git(repo, 'update-index', '--chmod=+x', FORECAST);
  chmodSync(join(repo, FORECAST), 0o644);
  edit(repo, FORECAST, [BASE_URL, BASE_URL.replace('/v2', '/v3')]);
  const details = await openChanges(page, repo);
  const staged = group(details, 'Staged');
  const changes = group(details, 'Changes');
  await staged.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  await expect(staged.getByText('Now executable', { exact: true })).toBeVisible();
  await expect(staged).toContainText('Only the mode changed. Unstage the whole file.');
  expect(await staged.ariaSnapshot()).toContain('Mode changed from 100644 to 100755');
  await staged.getByRole('button', { name: 'Hide changes in forecast.ts' }).click();
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  const diff = changes.getByRole('group', { name: 'Changes in forecast.ts' });
  await expect(diff.getByText('No longer executable', { exact: true })).toBeVisible();
  await expect(diff).toContainText('Contents also changed. Stage or discard the whole file.');
  await expect(diff.getByRole('listbox')).toHaveAttribute('aria-readonly', 'true');
  await expect(diff.getByRole('button', { name: 'Stage hunk' })).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 720 });
  const modes = diff.locator('code');
  await expect(modes).toHaveText('100755100644');
  await expect(modes.locator('svg')).toBeVisible();
  expect(await modes.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await diff.getByRole('button', { name: 'Open in diff editor' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).map((item) => item.right))
    .toContain('WORKTREE:src/forecast.ts');
});

test('shows a note for a binary file, with the diff editor a click away', async ({ page }) => {
  const repo = copyDemo();
  writeFileSync(join(repo, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255]));
  const details = await openChanges(page, repo);
  const untracked = group(details, 'Untracked');
  await untracked.getByRole('button', { name: 'Show changes in logo.png' }).click();
  await expect(untracked).toContainText('A binary file: its changes cannot be shown here.');
  await expect(untracked).toContainText('It can only be staged or deleted as a whole.');
  await expect(untracked.getByRole('listbox')).toHaveCount(0);
  await untracked.getByRole('button', { name: 'Open in diff editor' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).map((diff) => diff.right))
    .toContain('WORKTREE:logo.png');
});

test('a double click stages one hunk, quietly: the buttons wait for the new diff', async ({ page }) => {
  const repo = copyDemo();
  twoHunks(repo);
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  await changes.getByRole('button', { name: 'Stage hunk' }).first().dblclick();
  await expect(changes.getByRole('listbox')).toHaveCount(1);
  const cached = gitRaw(repo, 'diff', '--cached', '--', FORECAST);
  expect(cached).toContain('+const TIMEOUT_MS = 8000;');
  expect(cached).not.toContain('°C');
  await expect(page.getByText('Could not stage')).toHaveCount(0);
});

test('shows the whitespace of lines that differ in whitespace only', async ({ page }) => {
  const repo = copyDemo();
  edit(
    repo,
    FORECAST,
    ['  if (cached) return cached;', '  if (cached) return cached;  '],
    [TEMPERATURE, 'return `${Math.round(value)}°C`;'],
  );
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  const added = changes.getByRole('option', { name: /^Added line 23:/ });
  const removed = changes.getByRole('option', { name: /^Removed line 23:/ });
  // Only the two new trailing spaces get dots. Both copies keep the original indentation.
  await expect(added.locator('[data-whitespace]')).toHaveCount(1);
  expect(await added.locator('[data-whitespace]').textContent()).toBe('  ');
  await expect(removed.locator('[data-whitespace]')).toHaveCount(0);
  await expect(
    changes.getByRole('option', { name: /^Added line 34:/ }).locator('[data-whitespace]'),
  ).toHaveCount(0);
});

test('inline markers preserve internal spaces, tabs and CRLF when staging', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'config', 'core.autocrlf', 'false');
  const file = join(repo, FORECAST);
  writeFileSync(file, '  const sum = a + b;\n    save(sum);\n  log(sum);\n');
  git(repo, 'add', FORECAST);
  const updated = '  const sum  = a + b;\n\tsave(sum);\n  log(sum);\r\n';
  writeFileSync(file, updated);
  const details = await openChanges(page, repo);
  const changes = group(details, 'Changes');
  await changes.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  const added = changes.getByRole('option', { name: /^Added line 1:/ });
  const old = changes.getByRole('option', { name: /^Removed line 1:/ });
  await expect(added.locator('[data-whitespace] svg')).toBeVisible();
  expect(await added.locator('[data-whitespace]').textContent()).toBe('  ');
  expect(await old.locator('[data-whitespace]').textContent()).toBe(' ');
  await expect(added).toHaveAccessibleName(/2 spaces/);
  const tab = changes.getByRole('option', { name: /^Added line 2:/ });
  await expect(tab.locator('[data-whitespace="tab"] svg')).toBeVisible();
  expect(await tab.locator('[data-whitespace]').textContent()).toBe('\t');
  const crlf = changes.getByRole('option', { name: /^Added line 3:/ });
  await expect(crlf.getByText('CRLF', { exact: true })).toBeVisible();
  await expect(crlf).toHaveAccessibleName(/CRLF/);
  await expect(crlf.locator('[data-whitespace]')).toHaveCount(0);
  await changes.getByRole('button', { name: 'Stage hunk' }).click();
  await expect.poll(() => gitRaw(repo, 'show', ':' + FORECAST)).toBe(updated);
});

test('a compact inline diff reveals its actions and preserves the draft and selection', async ({ page }) => {
  const repo = copyDemo();
  const details = await openChanges(page, repo);
  await page.setViewportSize({ width: 520, height: 300 });
  const button = (name: string) => details.getByRole('button', { name, exact: true });
  await button('View changes').click();
  const message = details.getByRole('textbox', { name: 'Commit message' });
  await message.fill('Save the current layout');
  const signoff = details.getByRole('checkbox', { name: 'Sign off' });
  await signoff.check();
  await button('Show changes in dashboard.css').click();
  await expect(button('Stage hunk')).toBeInViewport({ ratio: 1 });
  await expect(message).toBeHidden();
  const removal = details.getByRole('option', { name: /^Removed line 1:/ });
  await expect(removal).toBeInViewport({ ratio: 1 });
  await removal.click();
  await expect(button('Stage 1 line')).toBeInViewport({ ratio: 1 });
  // At this height shortening the header would push the file area over the
  // folding threshold. The action must stay still long enough to click.
  await page.setViewportSize({ width: 520, height: 374 });
  await button('Commit message').click();
  await expect(message).toBeFocused();
  await expect(message).toHaveValue('Save the current layout');
  await expect(signoff).toBeChecked();
  await button('Fold commit message').click();
  await expect(button('Commit message')).toBeFocused();
  await expect(removal).toHaveAttribute('aria-selected', 'true');
  await button('Stage 1 line').click();
  await expect.poll(() => gitRaw(repo, 'show', ':src/dashboard.css')).toEqual('');
  await expect(button('Stage hunk')).toBeVisible();
  await button('Hide changes in dashboard.css').click();
  await expect(message).toHaveValue('Save the current layout');
  await expect(message).toBeVisible();
});

test('the current hunk action follows a long diff in a short panel', async ({ page }) => {
  const repo = copyDemo();
  const lines = Array.from({ length: 48 }, (_, i) => 'const item' + i + ' = ' + i + ';').join('\n');
  edit(repo, FORECAST, [BASE_URL, BASE_URL + '\n' + lines]);
  const details = await openChanges(page, repo);
  await page.setViewportSize({ width: 320, height: 240 });
  await details.getByRole('button', { name: 'View changes' }).click();
  await details.getByRole('button', { name: 'Show changes in forecast.ts' }).click();
  const list = details.getByRole('listbox');
  await list.press('End');
  await list.press('Space');
  const picked = list.getByRole('option', { selected: true });
  await expect(picked).toContainText('item47');
  await expect(picked).toBeInViewport({ ratio: 1 });
  const stage = details.getByRole('button', { name: 'Stage 1 line' });
  await expect(stage).toBeInViewport({ ratio: 1 });
  await stage.click();
  await expect.poll(() => gitRaw(repo, 'diff', '--cached', '--', FORECAST)).toContain('+const item47 = 47;');
  expect(gitRaw(repo, 'diff', '--cached', '--', FORECAST)).not.toContain('item46');
});
