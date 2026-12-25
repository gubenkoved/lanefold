import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, historyEditor, pauseRpc, planRow } from './support';

/*
 * The review sheets, their confirmations and the banner of a stopped operation: what they say,
 * and how they behave from the keyboard.
 */

test.use({ reducedMotion: 'reduce' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

const banner = (page: Page) => page.getByRole('region', { name: 'Operation in progress' });

test('Enter right after typing runs once the plan for what was typed is there', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Add dark mode toggle').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /New tag/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('textbox', { name: 'Tag name' })).toBeFocused();
  // Faster than the plan follows (it is made again shortly after each key): Enter comes while
  // the plan on screen is still the one for an earlier name.
  await page.keyboard.type('v7.0.0', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  expect(git(repo, 'tag', '--list', 'v7.0.0')).toBe('v7.0.0');
  await expect(page.getByRole('status')).toContainText('Created tag v7.0.0');
});

test('Enter right after typing a name that is taken runs nothing and says why at the field', async ({
  page,
}) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Add dark mode toggle').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /New branch here/ }).click();
  const sheet = page.getByRole('dialog');
  const name = sheet.getByRole('textbox', { name: 'Branch name' });
  await expect(name).toBeFocused();
  await page.keyboard.type('feature/login', { delay: 40 });
  await page.keyboard.press('Enter');
  // The fresh plan cannot run: the sheet stays, the field is marked and keeps focus.
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAccessibleDescription('A branch named feature/login already exists.');
  await expect(name).toBeFocused();
  await expect(sheet.getByRole('button', { name: 'Create branch' })).toBeDisabled();
  expect(git(repo, 'branch', '--show-current')).toBe('main');
});

const longBranch =
  'release/2026-12-21/feature-team-integration-keep-customer-configuration-and-shortcuts-synchronized';

async function openReset(page: Page, repo: string) {
  await open(page, repo);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /Reset .* to here/ }).click();
  const sheet = page.getByRole('dialog');
  const run = sheet.locator('[data-primary]');
  await expect(run).toBeEnabled();
  const hard = sheet.getByRole('radio', { name: 'Hard' });
  // Wait for the opening animation before comparing positions.
  await sheet.getByRole('button', { name: 'Cancel' }).hover();
  return { sheet, run, hard };
}

test('Reset opens on Cancel and a plain Enter leaves the branch alone', async ({ page }) => {
  const repo = copyDemo();
  const head = git(repo, 'rev-parse', 'HEAD');
  const { sheet } = await openReset(page, repo);
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('Reset keeps the mode and action still while the updated plan is pending and when it arrives', async ({
  page,
}) => {
  const repo = copyDemo();
  const during = await pauseRpc(page, 'op.plan', 2);
  await page.setViewportSize({ width: 1000, height: 600 });
  const { sheet, run, hard } = await openReset(page, repo);
  const position = async () => [await hard.boundingBox(), await run.boundingBox()];
  const mixed = await position();
  await hard.click();
  await during(async () => {
    await expect(run).toBeDisabled();
    expect(await position()).toEqual(mixed);
    await expect(sheet).toContainText('Checking the Hard reset');
    await expect(sheet).not.toContainText('will no longer be on any branch');
    await expect(sheet).not.toContainText('Undo restores');
    await expect(sheet).not.toContainText('git reset');
  });
  await expect(run).toBeEnabled();
  await expect(hard).toBeFocused();
  await expect(sheet.getByText(/1 staged.*1 modified/)).toBeInViewport({ ratio: 1 });
  // The colored band should only be as tall as its contents and equal padding.
  const warning = sheet.locator('[data-level="warning"]');
  const band = await warning.boundingBox();
  const text = await warning.locator(':scope > div').boundingBox();
  expect(text!.y - band!.y).toBeCloseTo(band!.y + band!.height - text!.y - text!.height);
  await expect(sheet.getByText('git reset --hard')).toBeInViewport({ ratio: 1 });
  // Both icons line up with the title above them.
  const left = async (selector: string) => (await sheet.locator(selector).boundingBox())!.x;
  expect(await left('[data-level="warning"] > .codicon')).toBeCloseTo(await left('header h2'), 0);
  expect(await left('[data-level="info"] > .codicon')).toBeCloseTo(await left('header h2'), 0);
  await expect(sheet.locator('[data-level="info"]')).toHaveText('Undo restores the files and branch tip.');
  expect(await position()).toEqual(mixed);
});

test('Reset previews the files in the way and lists them', async ({ page }) => {
  const repo = copyDemo({ stash: 'including untracked' });
  git(repo, 'checkout', '-q', '-b', 'layout');
  const files = ['chart.ts', 'layout.ts', 'theme.ts', 'widgets.ts', 'zoom.ts'];
  for (const file of files) writeFileSync(join(repo, file), 'target\n');
  git(repo, 'add', '--', ...files);
  git(repo, 'commit', '-qm', 'New dashboard layout');
  git(repo, 'checkout', '-q', 'main');
  for (const file of [...files, 'unrelated.txt']) writeFileSync(join(repo, file), 'local\n');
  await open(page, repo);
  await graphRow(page, 'New dashboard layout').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Reset main to here/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('radio', { name: 'Hard' }).click();
  await expect(sheet.getByText('Git replaces 5 untracked files.')).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByText('chart.ts, layout.ts and 3 more files.')).toBeInViewport({ ratio: 1 });
  const list = sheet
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Files to replace (5)' }) });
  await expect(list.getByRole('listitem')).toHaveText(files);
  // Another mode starts from the top again, without the files of the one before.
  await list.getByRole('listitem').last().scrollIntoViewIfNeeded();
  await sheet.getByRole('radio', { name: 'Mixed' }).click();
  await expect(sheet.getByRole('button', { name: 'Mixed reset' })).toBeEnabled();
  await expect(list).toBeHidden();
  await expect(sheet.getByText('Mode', { exact: true })).toBeInViewport({ ratio: 1 });
});

test('Reset says how far it moves, warns of published commits and shows the command', async ({ page }) => {
  const repo = copyDemo();
  await page.setViewportSize({ width: 1000, height: 600 });
  await open(page, repo);
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Reset main to here/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('header')).toContainText(/Move main back by 2 commits, to [0-9a-f]{8}\./);
  await sheet.getByRole('radio', { name: 'Hard' }).click();
  await expect(sheet.getByText(/Publishing requires a force push/)).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByText('git reset --hard')).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByText(/make the index and working tree match/)).toBeInViewport({ ratio: 1 });
});

test('Reset explains every mode at once, and only the chosen one in a small panel', async ({ page }) => {
  const repo = copyDemo();
  await page.setViewportSize({ width: 1000, height: 600 });
  const { sheet, hard } = await openReset(page, repo);
  const mode = sheet.getByRole('radiogroup', { name: 'Mode' });
  const details = {
    Soft: 'Keep your files. Changes from the commits left behind become staged.',
    Mixed: 'Keep your files. Changes become unstaged.',
    Keep: 'Update files, stopping if local changes would be overwritten.',
    Hard: 'Match the target and discard local changes.',
  };
  for (const [name, detail] of Object.entries(details)) {
    const radio = mode.getByRole('radio', { name, exact: true });
    await expect(radio).toHaveAccessibleDescription(detail);
    await expect(radio.getByText(detail)).toBeInViewport({ ratio: 1 });
  }
  // One tab stop; the arrow keys go through the list, the action with them.
  await expect(mode.locator('[tabindex="0"]')).toHaveCount(1);
  await mode.getByRole('radio', { name: 'Mixed' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(mode.getByRole('radio', { name: 'Keep' })).toBeFocused();
  await expect(sheet.getByRole('button', { name: 'Keep reset' })).toBeEnabled();
  // Anywhere on a row chooses it.
  await mode.getByText(details.Hard).click();
  await expect(hard).toBeChecked();
  await expect(sheet.getByRole('button', { name: 'Hard reset' })).toBeEnabled();

  // What the mode risks has to stay in view: the list gives way, the choice stays.
  await page.setViewportSize({ width: 1000, height: 400 });
  await expect(mode.getByText(details.Soft)).toBeHidden();
  await expect(hard).toBeChecked();
  await expect(mode).toHaveAccessibleDescription(details.Hard);
  await expect(sheet.getByText('Undo restores the files and branch tip.')).toBeInViewport({ ratio: 1 });
});

test('Reset waits for explicit confirmation after a shortcut during review, even for the same risk', async ({
  page,
}) => {
  const repo = copyDemo();
  const head = git(repo, 'rev-parse', 'HEAD');
  const during = await pauseRpc(page, 'op.plan', 2);
  const { sheet, run } = await openReset(page, repo);
  // Like Mixed, Soft leaves one commit behind. No increase in risk would otherwise stop a queued run.
  await sheet.getByRole('radio', { name: 'Soft' }).click();
  await during(async () => {
    await expect(run).toBeDisabled();
    await page.keyboard.press('Control+Enter');
  });
  await expect(sheet.getByRole('note')).toContainText('Not run yet');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  await page.keyboard.press('Escape');
});

test('Reset fits a long branch without putting the Hard choice under the run button', async ({ page }) => {
  const repo = copyDemo();
  git(repo, 'branch', '-m', longBranch);
  const head = git(repo, 'rev-parse', 'HEAD');
  const index = git(repo, 'write-tree');
  await page.setViewportSize({ width: 590, height: 342 });
  const { sheet, run, hard } = await openReset(page, repo);
  const modeBox = await hard.boundingBox();
  await hard.click();
  await expect(sheet.getByText(/1 staged.*1 modified/)).toBeInViewport({ ratio: 1 });
  expect(await hard.boundingBox()).toEqual(modeBox);
  await expect(run).toHaveText('Hard reset');
  await expect(sheet.getByRole('heading', { name: `Reset ${longBranch} to origin/main` })).toBeInViewport({
    ratio: 1,
  });
  for (const [width, height] of [
    [420, 300],
    [360, 300],
    [320, 300],
    [320, 240],
  ] as const) {
    await page.setViewportSize({ width, height });
    await sheet.getByRole('radio', { name: 'Mixed' }).click();
    await expect(run).toBeEnabled();
    await expect(hard).toBeInViewport({ ratio: 1 });
    await hard.click();
    await expect(hard).toBeChecked();
    await expect(sheet.getByText(/1 staged.*1 modified/)).toBeInViewport({ ratio: 1 });
    await expect(sheet.getByText(/will no longer be on any branch/)).toBeInViewport({ ratio: 1 });
    await expect(run).toBeInViewport({ ratio: 1 });
    expect(await run.evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(0);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(repo, 'write-tree')).toBe(index);
  }
  // The title is cut there; the whole name and the command are a scroll away.
  const name = sheet.getByText(`Move ${longBranch} back by 1 commit`);
  await name.scrollIntoViewIfNeeded();
  await expect(name).toBeInViewport({ ratio: 1 });
  const command = sheet.getByText('git reset --hard');
  await command.scrollIntoViewIfNeeded();
  await expect(command).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('a run asked for before the plan caught up is held back when the plan turns riskier', async ({
  page,
}) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Reset main to here/ }).click();
  const sheet = page.getByRole('dialog');
  const mode = sheet.getByRole('radiogroup', { name: 'Mode' });
  await mode.getByRole('radio', { name: 'Keep' }).click();
  await expect(sheet.getByRole('button', { name: 'Keep reset' })).toBeEnabled();
  await expect(sheet).toContainText('will no longer be on any branch');
  // Hard, and Run before its plan is there: it would discard changes nobody was shown yet.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Control+Enter');
  await expect(sheet).toContainText('Not run yet: look over what changed, then run it.');
  await expect(sheet).toContainText('Discard local changes');
  await expect(sheet).toContainText('will no longer be on any branch');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Add dark mode toggle');
  // Asked again, with that on screen, it runs.
  await sheet.getByRole('button', { name: 'Hard reset' }).click();
  await expect(sheet).toBeHidden();
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Improve README');
});

test('what a form lacks is a hint until it is wrong: then an error at its field, read out', async ({
  page,
}) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Add dark mode toggle').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /New branch here/ }).click();
  const sheet = page.getByRole('dialog');
  const name = sheet.getByRole('textbox', { name: 'Branch name' });
  await expect(name).toHaveAccessibleDescription('Enter a name for the branch.');
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  await expect(sheet.locator('[aria-live="polite"]')).toHaveText('');

  await name.fill('feature/login');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(sheet.locator('[aria-live="polite"]')).toHaveText(
    'A branch named feature/login already exists.',
  );
  // The preview stays readable and copyable even while the operation is blocked.
  await expect(sheet).not.toContainText('What changes');
  const commands = sheet
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: /^Git commands/ }) });
  await expect(commands.getByRole('heading')).toHaveText('Git commands (blocked)');
  await expect(commands.getByRole('button', { name: 'Copy', exact: true })).toBeEnabled();
  expect(await lowContrast(commands)).toEqual([]);

  await name.fill('feature/dark-mode');
  await expect(commands.getByRole('heading')).toHaveText('Git commands');
  // The review fades back in once the plan has arrived.
  await expect.poll(() => lowContrast(commands)).toEqual([]);
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  await expect(sheet).toContainText('What changes');
  await expect(sheet.getByRole('button', { name: 'Create branch' })).toBeEnabled();
});

test('choices in a sheet are radio groups: one tab stop, arrow keys move the choice', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Reset main to here/ }).click();
  const sheet = page.getByRole('dialog');
  const mode = sheet.getByRole('radiogroup', { name: 'Mode' });
  await expect(mode.getByRole('radio')).toHaveCount(4);
  await expect(mode.locator('[tabindex="0"]')).toHaveCount(1);
  await mode.getByRole('radio', { name: 'Mixed' }).click();
  await expect(mode).toHaveAccessibleDescription('Keep your files. Changes become unstaged.');
  await page.keyboard.press('ArrowRight');
  const keep = mode.getByRole('radio', { name: 'Keep' });
  await expect(keep).toBeFocused();
  await expect(keep).toHaveAttribute('aria-checked', 'true');
  await expect(keep).toHaveAttribute('tabindex', '0');
  await expect(sheet.getByRole('button', { name: 'Keep reset' })).toBeEnabled();
  await page.keyboard.press('End');
  await expect(mode.getByRole('radio', { name: 'Hard' })).toBeFocused();
  await expect(sheet.getByRole('button', { name: 'Hard reset' })).toBeEnabled();
  // Tab leaves the group: its other choices are no stops of their own.
  await page.keyboard.press('Tab');
  await expect(mode.getByRole('radio', { name: 'Hard' })).not.toBeFocused();
  await expect(mode.locator(':focus')).toHaveCount(0);
});

test('a squash with a staged draft offers manual review and Undo preserves the draft', async ({ page }) => {
  const repo = copyDemo({ stash: 'including untracked' });
  git(repo, 'switch', '-qc', 'search-v2');
  writeFileSync(join(repo, 'search.ts'), 'search');
  git(repo, 'add', 'search.ts');
  git(repo, 'commit', '-qm', 'New search feature');
  git(repo, 'switch', '-q', 'main');
  const head = git(repo, 'rev-parse', 'HEAD');
  const draft = join(repo, 'local-draft.md');
  writeFileSync(draft, 'private');
  git(repo, 'add', 'local-draft.md');
  const index = git(repo, 'write-tree');
  await open(page, repo);
  await graphRow(page, 'New search feature').getByText('search-v2', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Merge search-v2 into main' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByText('Squash', { exact: true }).click();
  await expect(sheet).toContainText('local-draft.md');
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await expect(sheet).not.toContainText('git commit');
  const stop = sheet.getByRole('checkbox', { name: 'Stop before committing' });
  const top = (await stop.boundingBox())!.y;
  await stop.check();
  const stage = sheet.getByRole('button', { name: 'Stage changes' });
  await expect(stage).toBeEnabled();
  expect((await stop.boundingBox())!.y).toBeCloseTo(top, 0);
  await expect(sheet).toContainText('staged alongside local-draft.md');
  await expect(sheet).not.toContainText('git commit');
  await stage.click();
  const undo = page.getByRole('status').getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('local-draft.md\nsearch.ts');
  await undo.click();
  await expect.poll(() => git(repo, 'write-tree')).toBe(index);
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'show', ':local-draft.md')).toBe('private');
  expect(readFileSync(draft, 'utf8')).toBe('private');
});

test('a merge the branch already has reads as not possible, with nothing to choose', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  // The menus leave such merges disabled where the graph shows HEAD (menus.spec); a view of
  // origin/main alone does not hold it, so there the sheet is what says so.
  // origin/main's pill (with one remote, it leaves off its name).
  await graphRow(page, 'Improve README').getByText('main', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show only this branch' }).click();
  await graphRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Merge or rebase' }).click();
  await page.getByRole('menuitem', { name: 'Merge into main' }).click();
  const sheet = page.getByRole('dialog');
  // Named by the branch there, not by its hash.
  await expect(sheet.getByRole('heading', { name: 'Merge origin/main into main' })).toBeVisible();
  await expect(sheet.locator('[data-level="danger"]')).toContainText('main already contains origin/main');
  await expect(sheet.getByRole('radio', { name: 'Merge commit' })).toBeDisabled();
  await expect(sheet.getByRole('textbox', { name: 'Merge message' })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
});

test('a rebase pull with nothing incoming yet says what may happen, not what will', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  await page.getByRole('button', { name: 'Pull', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('If new commits come in, your 1 local commit is replayed on top of them');
  await expect(sheet).not.toContainText('Rewrites');
  await expect(sheet.getByRole('button', { name: 'Pull', exact: true })).toBeEnabled();
  await expect(sheet).toContainText('any new commits');
});

test('the notice of an operation appears where it stays, not above the closing review', async ({ page }) => {
  await open(page, copyDemo());
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Revert/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('checkbox', { name: /Carry my uncommitted changes over/ }).check();
  const status = page.getByRole('status');
  // Every place the notices are given, from the moment one shows.
  const places = status.evaluate(async (host) => {
    // The test project has no DOM types: what is used of them, typed as far as needed.
    const notices = host as unknown as { childElementCount: number; style: { bottom: string } };
    const seen = new Set<string>();
    const moment = () => new Promise((resolve) => setTimeout(resolve, 10));
    while (notices.childElementCount === 0) await moment();
    // Their place is checked every 400 ms.
    for (const end = Date.now() + 1000; Date.now() < end; await moment()) seen.add(notices.style.bottom);
    return [...seen];
  });
  await sheet.getByRole('button', { name: 'Revert', exact: true }).click();
  await expect(status.getByRole('button', { name: 'Undo' })).toBeVisible();
  expect(await places).toHaveLength(1);
});

test('a revert that a staged file is in the way of carries the changes over; Undo puts all back', async ({
  page,
}) => {
  const repo = copyDemo();
  const status = git(repo, 'status', '--porcelain');
  await open(page, repo);
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Revert/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('1 staged file is in the way');
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await sheet.getByRole('checkbox', { name: /Carry my uncommitted changes over/ }).check();
  await expect(sheet).toContainText("stash push -m 'lanefold: set aside for a revert'");
  await expect(sheet).toContainText('stash pop --index');
  await sheet.getByRole('button', { name: 'Revert', exact: true }).click();

  const toast = page.getByRole('status');
  await expect(toast).toContainText('Reverted “Update dependencies”');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Revert "Update dependencies"');
  expect(git(repo, 'status', '--porcelain')).toBe(status);
  expect(git(repo, 'stash', 'list')).toBe('');

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toContainText('Undid “Revert ‘Update dependencies’”');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Add dark mode toggle');
  expect(git(repo, 'status', '--porcelain')).toBe(status);
});

test('the checkout review separates detached guidance from safe local edits at narrow widths', async ({
  page,
}) => {
  const repo = copyDemo({ stash: 'including untracked' });
  writeFileSync(join(repo, 'notes-local.txt'), 'draft\n');
  await page.setViewportSize({ width: 360, height: 540 });
  await open(page, repo);
  const operation = { kind: 'checkout', target: git(repo, 'rev-parse', 'HEAD~1'), detach: true };
  await page.request.get(
    debugUrl(page, 'command', {
      command: 'runOperation',
      args: JSON.stringify({ repoId: repo, operation, review: true }),
    }),
  );
  const sheet = page.getByRole('dialog');
  const notes = sheet.locator('li[data-level="info"]');
  await expect(notes).toHaveText([/You won’t be on a branch/, 'Your changes to 1 file come with you.']);
  for (const note of await notes.all()) {
    await expect(note).toBeInViewport({ ratio: 1 });
    await expect(note).toHaveCSS('border-top-width', '0px');
    await expect(note).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
  await expect(sheet.getByRole('button', { name: 'Check out', exact: true })).toBeEnabled();
});

test('checking out a commit says what detached HEAD means, and offers a branch there', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Check out this commit/ }).click();
  const toast = page.getByRole('status');
  await expect(toast).toContainText('Checked out “Update dependencies”');
  await expect(toast).toContainText('You’re not on a branch now: new commits won’t belong to one.');
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await toast.getByRole('button', { name: 'New branch here…' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('textbox', { name: 'Branch name' })).toBeFocused();
  await page.keyboard.type('dependencies');
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  expect(git(repo, 'branch', '--show-current')).toBe('dependencies');
  expect(git(repo, 'log', '-1', '--format=%s')).toBe('Update dependencies');
});

test('a branch checked out in another worktree is opened there, not checked out or deleted here', async ({
  page,
}) => {
  const repo = copyDemo();
  const folder = join(dirname(repo), 'aurora-login');
  git(repo, 'worktree', 'add', '-q', folder, 'feature/login');
  await open(page, repo);
  const branches = page.getByRole('complementary', { name: 'Branches' });
  const sheet = page.getByRole('dialog');

  await branches.getByRole('treeitem', { name: 'login' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete branch', exact: true }).click();
  const deletion = sheet.locator('[data-level="danger"]').first();
  await expect(deletion.locator('strong')).toHaveText(
    'feature/login is already checked out in another worktree.',
  );
  await expect(deletion).toContainText(folder);
  await expect(deletion).toContainText('Switch that worktree to another branch or remove it first.');
  await expect(deletion).toHaveCSS('border-top-width', '0px');
  await expect(sheet.getByRole('button', { name: 'Open its worktree' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();

  await branches.getByRole('treeitem', { name: 'login' }).click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: /^Check out/ })
    .first()
    .click();
  const warning = sheet.locator('[data-level="danger"]');
  await expect(warning.locator('strong')).toHaveText(
    'feature/login is already checked out in another worktree.',
  );
  await expect(warning).toContainText(folder);
  await expect(warning).toHaveCSS('border-top-width', '0px');
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Open its worktree' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: /^aurora-login/ })).toBeVisible();
  expect(git(repo, 'branch', '--show-current')).toBe('main');
  expect(git(repo, 'branch', '--list', 'feature/login')).toBe('+ feature/login');
});

test('Undo pauses on focus and hover and keeps at least five seconds when resumed', async ({ page }) => {
  await page.clock.install();
  await open(page, copyDemo());
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Check out this commit/ }).click();
  const undo = page.getByRole('status').getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  await page.mouse.move(10, 10);
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500));

  // This confirmation lasts ten seconds. Early focus preserves the longer time left.
  await undo.focus();
  await page.clock.fastForward(11000);
  await expect(undo).toBeVisible();
  await undo.blur();
  await page.clock.runFor(50);
  await page.clock.fastForward(6500);
  await expect(undo).toBeVisible();

  // Hover near expiry. The countdown starts again only after leaving the notification.
  await undo.hover();
  await page.clock.fastForward(11000);
  await expect(undo).toBeVisible();
  await page.mouse.move(10, 10);
  await page.clock.fastForward(4900);
  await expect(undo).toBeVisible();
  await page.clock.runFor(500);
  await expect(undo).toBeHidden();
});

test('confirmations say what was done; after Undo, Redo', async ({ page }) => {
  const repo = copyDemo();
  await open(page, repo);
  const branches = page.getByRole('complementary', { name: 'Branches' });
  await branches.getByRole('treeitem', { name: 'timezone' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete branch', exact: true }).click();
  const toast = page.getByRole('status');
  await expect(toast).toContainText('Deleted branch hotfix/timezone');
  await expect(toast).toContainText('hotfix/timezone was at');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toContainText('Undid “Delete branch hotfix/timezone”');
  expect(git(repo, 'branch', '--list', 'hotfix/timezone')).toBe('hotfix/timezone');
  await toast.getByRole('button', { name: 'Redo' }).click();
  await expect(toast).toContainText('Redid “Delete branch hotfix/timezone”');
  expect(git(repo, 'branch', '--list', 'hotfix/timezone')).toBe('');
});

test('a history edit stopped on a conflict: sides named, focus on the file, its abort named too', async ({
  page,
}) => {
  const repo = copyDemo({ stash: 'including untracked' });
  for (const [content, message] of [
    ['one', 'Add conf'],
    ['two', 'Change conf to two'],
    ['three', 'Change conf to three'],
  ] as const) {
    writeFileSync(join(repo, 'conf.txt'), `${content}\n`);
    git(repo, 'add', 'conf.txt');
    git(repo, 'commit', '-qm', message);
  }
  const head = git(repo, 'rev-parse', 'HEAD');
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Change conf to two').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  // Dropping “two” leaves “three” to change a line it never had: a conflict.
  await planRow(page, 'Change conf to two').click();
  await page.keyboard.press('d');
  await historyEditor(page)
    .getByRole('button', { name: /^Apply/ })
    .click();

  await expect(banner(page)).toContainText('1 conflict');
  // The editor that started it is gone: focus goes to the file to resolve, not to the page.
  await expect(banner(page).getByRole('button', { name: 'conf.txt', exact: true })).toBeFocused();
  await expect(banner(page).getByRole('button', { name: 'Keep main' })).toBeVisible();
  await expect(banner(page).getByRole('button', { name: 'Use “Change conf to three”' })).toBeVisible();

  await banner(page).getByRole('button', { name: 'Abort' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Stop editing history' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Stop editing' }).click();
  await expect(banner(page)).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Stopped editing history');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('a commit taken apart puts committing a part first', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await open(page, repo);
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Split commit/ }).click();
  await historyEditor(page)
    .getByRole('button', { name: /^Apply/ })
    .click();
  await expect(banner(page)).toContainText('no part committed yet');
  // Continue would keep it whole: the first part comes first, and Continue is the quieter way.
  const commitPart = banner(page).getByRole('button', { name: 'Commit part 1…' });
  await expect(commitPart).toBeVisible();
  await commitPart.click();
  await expect(
    page.getByRole('form', { name: 'Commit' }).getByRole('textbox', { name: 'Commit message' }),
  ).toBeFocused();
});

for (const policy of ['false', 'only', 'custom'] as const) {
  test(`Default merge reviews the Git policy (${policy}) and allows an explicit choice`, async ({ page }) => {
    const repo = copyDemo({ stash: 'including untracked' });
    git(repo, 'switch', '-qc', 'search-v2');
    git(repo, 'commit', '--allow-empty', '-qm', 'New search feature');
    const tip = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'switch', '-q', 'main');
    if (policy === 'only') git(repo, 'commit', '--allow-empty', '-qm', 'Work on main');
    if (policy === 'custom') git(repo, 'config', 'branch.main.mergeOptions', '-s ours');
    else git(repo, 'config', 'merge.ff', policy);
    const head = git(repo, 'rev-parse', 'HEAD');
    await open(page, repo);
    await graphRow(page, 'New search feature').getByText('search-v2', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Merge search-v2 into main' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('radiogroup', { name: 'How' })).toHaveAccessibleDescription(
      'Use Git’s merge settings for the current branch.',
    );
    await expect(sheet).not.toContainText('simply move forward');
    if (policy === 'only') {
      await expect(sheet).toContainText('merge.ff allows only fast-forwards');
      await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
      await sheet.getByRole('radio', { name: 'Merge commit' }).click();
      await expect(sheet).toContainText('--no-ff');
    } else if (policy === 'custom') {
      await expect(sheet).toContainText('Git will apply branch.main.mergeOptions');
      await expect(sheet).not.toContainText('What changes');
    } else {
      await expect(sheet).toContainText('merge.ff requires a merge commit');
      await expect(sheet.getByText('a merge commit', { exact: true })).toBeVisible();
    }
    await sheet.getByRole('button', { name: 'Merge', exact: true }).click();
    await expect.poll(() => git(repo, 'show', '-s', '--format=%P', 'HEAD')).toBe(head + ' ' + tip);
  });
}

for (const theme of ['dark-modern', 'light-modern'] as const) {
  test(`smart checkout compares the saved files and undoes both choices with the switch in ${theme}`, async ({
    page,
  }) => {
    const repo = copyDemo({ stash: 'including untracked' });
    git(repo, 'checkout', '-qb', 'layout');
    for (const path of ['colors.txt', 'layout.txt']) writeFileSync(join(repo, path), 'branch\n');
    git(repo, 'add', 'colors.txt', 'layout.txt');
    git(repo, 'commit', '-qm', 'New layout');
    git(repo, 'checkout', '-q', 'main');
    for (const path of ['colors.txt', 'layout.txt']) writeFileSync(join(repo, path), 'mine\n');
    await page.setViewportSize({ width: 360, height: 540 });
    await page.goto(harnessUrl({ repo, theme }));
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    await page.request.get(
      debugUrl(page, 'command', {
        command: 'runOperation',
        args: JSON.stringify({
          repoId: repo,
          operation: { kind: 'checkout', target: 'layout' },
          review: true,
        }),
      }),
    );
    const sheet = page.getByRole('dialog');
    const ways = sheet.getByRole('radiogroup', { name: /^Your changes/ });
    await expect(ways.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(sheet).toContainText('colors.txt and layout.txt are there too: your copies go in a stash');
    await ways.getByRole('radio', { name: 'Take them with me' }).click();
    await expect(sheet).toContainText('layout already tracks 2 of your untracked files.');
    const details = sheet.getByRole('button', { name: 'Git commands' });
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await details.click();
    await expect(sheet).toContainText('stash push --include-untracked');
    await expect(sheet.getByRole('heading', { name: 'What changes' })).toHaveCount(1);
    await details.click();
    await sheet.getByRole('button', { name: 'Check out', exact: true }).click();
    const comparison = page.getByRole('dialog', { name: 'Compare saved files' });
    await expect(comparison).toContainText('Compare saved files');
    await expect(comparison.getByRole('button', { name: 'Review later' })).toBeFocused();
    await page.mouse.move(1, 1);
    expect(await lowContrast(comparison)).toEqual([]);
    await expect(comparison.getByRole('button', { name: /layout\.txt/ })).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    await expect(comparison.getByRole('button', { name: /Combine manually/ })).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    await comparison.getByRole('button', { name: 'Use local copy' }).click();
    await comparison.getByRole('button', { name: 'Next file' }).click();
    await comparison.getByRole('button', { name: /Combine manually/ }).click();
    await comparison.getByRole('textbox', { name: 'Combined result' }).fill('merged\n');
    expect(await lowContrast(comparison)).toEqual([]);
    for (const button of await comparison.getByRole('button', { name: /Start from/ }).all())
      await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await comparison.getByRole('button', { name: 'Apply choices' }).click();
    await expect(comparison).toBeHidden();
    expect(readFileSync(join(repo, 'colors.txt'), 'utf8')).toBe('mine\n');
    expect(readFileSync(join(repo, 'layout.txt'), 'utf8')).toBe('merged\n');
    await page
      .getByRole('status')
      .filter({ hasText: 'Applied saved file choices' })
      .getByRole('button', { name: 'Undo' })
      .click();
    await expect(page.getByRole('status')).toContainText('Undid');
    expect(git(repo, 'branch', '--show-current')).toBe('main');
    expect(readFileSync(join(repo, 'layout.txt'), 'utf8')).toBe('mine\n');
  });
}
