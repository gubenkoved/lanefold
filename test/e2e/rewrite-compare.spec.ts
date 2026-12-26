import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { rewriteSearchBranch } from './rewriteFixture';
import { copyDemo, git, graphRow, historyEditor, openedDiffs, planRow } from './support';

/** The pairs of a rewrite comparison, as a screen reader hears them, newest first. */
const pairs = (page: Page) =>
  page
    .getByRole('listbox', { name: /what became of them/ })
    .getByRole('option')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')));

test('after a history edit, the toast compares the branch with what it was before', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const before = git(repo, 'rev-parse', 'HEAD');
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Add dark mode toggle').click();
  await page.keyboard.press('F2');
  const message = historyEditor(page).getByRole('textbox', { name: 'Commit message' });
  await expect(message).toBeFocused();
  await message.fill('Dark mode, at last\n\nWith a toggle in the header.');
  await historyEditor(page)
    .getByRole('button', { name: /^Apply/ })
    .click();
  await expect(historyEditor(page)).toBeHidden();

  // Beside Undo: what the edit made of each commit.
  const toast = page.getByRole('status');
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await toast.getByRole('button', { name: 'Compare with before' }).click();
  const after = git(repo, 'rev-parse', 'HEAD');
  expect(after).not.toBe(before);

  const title = `Rewrite from ${before} to main`;
  await expect(page.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel', { name: title });
  await expect(panel.getByRole('radio', { name: 'As a rewrite' })).toHaveAttribute('aria-checked', 'true');
  // The edit started after “Improve README”: the commits after it are what is compared.
  await expect(panel).toContainText('1 commit: 1 message only');
  await expect(panel).toContainText(`the commits after ${git(repo, 'rev-parse', 'HEAD~1').slice(0, 8)}`);
  expect(await pairs(page)).toEqual([
    `Message only: ${before.slice(0, 8)} Add dark mode toggle, now ${after.slice(0, 8)} Dark mode, at last`,
  ]);
  const edge = panel.getByRole('separator', { name: 'Width of Before' });
  const first = (await edge.boundingBox())!.x;
  await edge.press('ArrowRight');
  await expect.poll(async () => (await edge.boundingBox())!.x).toBeGreaterThan(first);
  await edge.dblclick();
  await expect.poll(async () => (await edge.boundingBox())!.x).toBeCloseTo(first, 0);
  // The pair something happened to is selected: what differs shows beside it.
  const differs = panel.getByRole('complementary', { name: 'What differs' });
  await expect(differs).toContainText('Only its message changed: the changes are the same.');
  const text = differs.getByRole('group', { name: 'The message before and after' });
  await expect(text.locator('[data-kind="removed"]')).toHaveText(['−Before: Add dark mode toggle']);
  await expect(text.locator('[data-kind="added"]')).toHaveText([
    '+After: Dark mode, at last',
    '+After:  ',
    '+After: With a toggle in the header.',
  ]);
  await expect(differs).toContainText('Both commits change the same files in the same way.');

  // The branch moves on: the comparison follows it (the edit is undone, nothing is left to tell apart).
  await page.getByRole('button', { name: /^Undo: Edit history of main/ }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD')).toBe(before);
  await expect(panel).toContainText(`${before.slice(0, 8)} and main are the same commit.`);
});

test('a commit folded into another says so, and where it is now, after a reload too', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'wip');
  writeFileSync(join(repo, 'toggle.txt'), 'Dark\nLight\n');
  git(repo, 'add', 'toggle.txt');
  git(repo, 'commit', '-q', '-m', 'fixup! Add dark mode toggle');
  const before = git(repo, 'rev-parse', 'HEAD');
  const old = (rev: string) => git(repo, 'rev-parse', `${before}${rev}`).slice(0, 8);
  const session = randomUUID();
  await page.goto(harnessUrl({ repo, session }));
  await graphRow(page, 'Add dark mode toggle').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await planRow(page, 'wip').click();
  await page.keyboard.press('d');
  await planRow(page, 'fixup! Add dark mode toggle').click();
  await page.keyboard.press('f');
  await expect(historyEditor(page).getByText('Applies cleanly')).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await expect(historyEditor(page)).toBeHidden();
  await page.getByRole('status').getByRole('button', { name: 'Compare with before' }).click();

  const after = git(repo, 'rev-parse', 'HEAD');
  const list = page.getByRole('listbox', { name: /what became of them/ });
  const differs = page.getByRole('complementary', { name: 'What differs' });
  const folded = list.getByRole('option', { name: /^Folded in/ });
  const said = [
    `Dropped: ${old('~1')} wip`,
    `Folded in: ${old('')} fixup! Add dark mode toggle, now in ${after.slice(0, 8)} Add dark mode toggle`,
    `Changed: ${old('~2')} Add dark mode toggle, now ${after.slice(0, 8)} Add dark mode toggle`,
  ].sort();
  const inPanel = page.getByRole('tabpanel', { name: /^Rewrite from/ });
  await expect.poll(async () => (await pairs(page)).sort()).toEqual(said);
  await expect(inPanel).toContainText('3 commits: 1 changed, 1 folded in, 1 dropped');
  await list.getByRole('option', { name: /^Changed/ }).click();
  await expect(differs).toContainText('Its changes differ: a commit was folded into it.');

  // Its own files, the commit that has them now, and the way there.
  await folded.click();
  await expect(differs).toContainText('It was folded into another commit.');
  await expect(differs.locator('dl')).toContainText(new RegExp(`Now in\\s*${after.slice(0, 8)}`));
  await expect(differs.getByRole('button', { name: /toggle\.txt/ })).toBeVisible();
  await expect(differs.getByRole('button', { name: 'New branch here…' })).toBeVisible();
  await differs.getByRole('button', { name: 'Show in graph' }).click();
  await expect(graphRow(page, after.slice(0, 8))).toHaveAttribute('aria-selected', 'true');

  // Opened later, from the reflog, in every theme.
  for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc']) {
    await page.goto(harnessUrl({ repo, theme, session }));
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: /Reflog/ }).click();
    await page
      .getByRole('listbox', { name: 'Reflog' })
      .getByRole('option', { name: /Committed “fixup! Add dark mode toggle”/ })
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Compare main with what it was here' }).click();
    await expect.poll(async () => (await pairs(page)).sort()).toEqual(said);
    await expect.poll(() => lowContrast(list)).toEqual([]);
    await folded.click();
    await expect(differs).toContainText('Now in');
    await expect.poll(() => lowContrast(list)).toEqual([]);
    await expect.poll(() => lowContrast(differs.locator('header').first())).toEqual([]);
  }
});

test('a commit made while the graph was out of sight is shown there from the comparison', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Add dark mode toggle').click();
  await page.keyboard.press('F2');
  const message = historyEditor(page).getByRole('textbox', { name: 'Commit message' });
  await expect(message).toBeFocused();
  await message.fill('Dark mode, at last');
  await historyEditor(page)
    .getByRole('button', { name: /^Apply/ })
    .click();
  await page.getByRole('status').getByRole('button', { name: 'Compare with before' }).click();
  const panel = page.getByRole('tabpanel', { name: /^Rewrite from/ });
  await expect(panel).toContainText('1 commit: 1 message only');

  // The branch is rewritten again behind the graph, which reads nothing while it is out of sight.
  git(repo, 'commit', '-q', '--amend', '-m', 'Dark mode, once more');
  const after = git(repo, 'rev-parse', 'HEAD');
  await expect.poll(() => pairs(page)).toEqual([expect.stringContaining(`now ${after.slice(0, 8)}`)]);
  await panel.getByRole('button', { name: 'Show in graph' }).click();
  await expect(page.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Dark mode, once more')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('That commit is not in this view')).toHaveCount(0);
});

test('a commit made while a filtered graph was out of sight is shown there from the reflog', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Improve README')).toBeVisible();
  await page.getByRole('textbox', { name: /Search/ }).fill('dark');
  await page.getByRole('radio', { name: 'Filter' }).click();
  await expect(graphRow(page, 'Improve README')).toHaveCount(0);
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const list = page.getByRole('listbox', { name: 'Reflog' });
  const show = page.getByRole('button', { name: 'Show in graph' });

  // It matches the search, which finds it once the graph has reloaded.
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Darker dark mode');
  await list.getByRole('option', { name: /Darker dark mode/ }).click();
  await show.click();
  await expect(graphRow(page, 'Darker dark mode')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('That commit is not in this view')).toHaveCount(0);

  // This one does not: that is still said, once it is known.
  await page.getByRole('tab', { name: /Reflog/ }).click();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Lighter mode');
  await list.getByRole('option', { name: /Lighter mode/ }).click();
  await show.click();
  await expect(page.getByText('That commit is not in this view')).toBeVisible();
});

test('a reflog entry compares the branch with what it was there', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const before = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'commit', '-q', '--amend', '-m', 'Toggle dark mode');
  const after = git(repo, 'rev-parse', 'HEAD');

  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Reflog/ }).click();
  const list = page.getByRole('listbox', { name: 'Reflog' });
  // Where the branch is now, there is nothing to compare it with.
  await list.getByRole('option', { name: /Amended “Toggle dark mode”/ }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Compare main with what it was here' })).toBeDisabled();
  await page.keyboard.press('Escape');

  await list.getByRole('option', { name: /Committed “Add dark mode toggle”/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Compare main with what it was here' }).click();
  const title = `Rewrite from ${before} to main`;
  await expect(page.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel', { name: title });
  // No operation says where the branch's own commits start: main sits on its upstream.
  await expect(panel).toContainText('1 commit: 1 message only');
  await expect(panel).toContainText('the commits on top of origin/main');
  expect(await pairs(page)).toEqual([
    `Message only: ${before.slice(0, 8)} Add dark mode toggle, now ${after.slice(0, 8)} Toggle dark mode`,
  ]);
});

test('two refs compared as a rewrite: the pairs, what differs in one, and its two patches', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const { before, after } = rewriteSearchBranch(repo);
  const old = (rev: string) => git(repo, 'rev-parse', `${before}${rev}`).slice(0, 8);
  const now = (rev: string) => git(repo, 'rev-parse', `${after}${rev}`).slice(0, 8);

  await page.goto(harnessUrl({ repo }));
  // Ahead of its upstream and behind it: the branch's menu offers the comparison.
  const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
  await tree
    .getByRole('treeitem', { name: /^search/ })
    .first()
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Compare with origin/feature/search as a rewrite' }).click();
  const title = 'Rewrite from origin/feature/search to feature/search';
  await expect(page.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel', { name: title });
  const list = panel.getByRole('listbox', { name: /what became of them/ });
  await expect(list.getByRole('option')).toHaveCount(6);

  // The mode switch is the way in for any two refs: there and back.
  // (The tab is named after what it compares and how: its panel changes names with the mode.)
  const kinds = page.getByRole('radiogroup', { name: 'Comparison' });
  await kinds.getByRole('radio', { name: 'Since common ancestor' }).click();
  await expect(
    page.getByRole('tab', { name: 'origin/feature/search compared with feature/search' }),
  ).toHaveAttribute('aria-selected', 'true');
  const compared = page.getByRole('tabpanel', { name: 'origin/feature/search compared with feature/search' });
  await expect(compared).toContainText('Only in feature/search');
  await expect(list).toBeHidden();
  // From the keyboard too: the arrow keys go round the three.
  await kinds.getByRole('radio', { name: 'Since common ancestor' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(kinds.getByRole('radio', { name: 'As a rewrite' })).toBeFocused();
  await expect(kinds.getByRole('radio', { name: 'As a rewrite' })).toHaveAttribute('aria-checked', 'true');

  // main's three newer commits are under the branch now: they are not listed as added.
  await expect(panel).toContainText(
    '6 commits: 2 unchanged, 1 changed, 1 message only, 1 added, 1 only before',
  );
  await expect(panel).toContainText('the commits main lacks');
  expect(await pairs(page)).toEqual([
    `Added: ${now('')} Keep the last five searches`,
    `Message only: ${old('')} Document search, now ${now('~1')} Document the search box`,
    `Changed: ${old('~1')} Style the search box, now ${now('~2')} Style the search box`,
    `Only before: ${old('~2')} Show recent searches`,
    `Unchanged: ${old('~3')} Debounce search requests, now ${now('~3')} Debounce search requests`,
    `Unchanged: ${old('~4')} Add city search box, now ${now('~4')} Add city search box`,
  ]);

  // The newest pair something happened to is selected; the arrow keys go through the others.
  const differs = panel.getByRole('complementary', { name: 'What differs' });
  await expect(list.getByRole('option', { name: /^Added/ })).toHaveAttribute('aria-selected', 'true');
  // A commit alone shows its own changes.
  await expect(differs).toContainText('Only after: no commit before is like it.');
  await differs.getByRole('button', { name: /history\.ts/ }).click();
  await list.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('option', { name: /^Changed/ })).toHaveAttribute('aria-selected', 'true');
  await expect(differs).toContainText('Its changes differ.');
  const files = differs.getByRole('list', { name: 'Files whose changes differ' });
  await expect(files.getByRole('listitem')).toHaveText([/search\.css\s*src\/\s*changed differently/]);
  // The file opens as the old commit's change to it against the new commit's: two patches.
  await files.getByRole('button', { name: /search\.css/ }).click();
  const oldSha = git(repo, 'rev-parse', `${before}~1`);
  const newSha = git(repo, 'rev-parse', `${after}~2`);
  await expect
    .poll(async () =>
      (await openedDiffs(page)).map(({ title: name, left, right }) => ({ name, left, right })),
    )
    .toEqual([
      {
        name: `history.ts (${now('~1')} vs ${now('')})`,
        left: undefined,
        right: `${after}:src/history.ts`,
      },
      {
        name: `search.css (patches ${old('~1')} vs ${now('~2')})`,
        left: `patch:${oldSha}:src/search.css`,
        right: `patch:${newSha}:src/search.css`,
      },
    ]);

  // A commit that is gone, or folded into another (made elsewhere: nobody knows which). The way
  // back to it is a branch on it.
  await list.getByRole('option', { name: /^Only before/ }).click();
  await expect(differs).toContainText(
    'No commit after is like it: it was dropped, or folded into another one.',
  );
  await expect(differs.getByRole('button', { name: /recent\.ts/ })).toBeVisible();
  await differs.getByRole('button', { name: 'New branch here…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Create a branch' });
  await sheet.getByRole('textbox', { name: /Branch name/ }).fill('recent-searches');
  await sheet.getByRole('button', { name: 'Create branch' }).click();
  const branch = () => {
    try {
      return git(repo, 'rev-parse', '--verify', '-q', 'recent-searches');
    } catch {
      return '';
    }
  };
  await expect.poll(branch).toBe(git(repo, 'rev-parse', `${before}~2`));
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc']) {
  test(`every text of a rewrite comparison reads at 4.5:1 or more (${theme})`, async ({ page }) => {
    const repo = copyDemo({ stash: true });
    rewriteSearchBranch(repo);
    await page.goto(harnessUrl({ repo, theme }));
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    await tree
      .getByRole('treeitem', { name: /^search/ })
      .first()
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: /as a rewrite/ }).click();
    const panel = page.getByRole('tabpanel', {
      name: 'Rewrite from origin/feature/search to feature/search',
    });
    const list = panel.getByRole('listbox', { name: /what became of them/ });
    const differs = panel.getByRole('complementary', { name: 'What differs' });
    // The list of changed files is the one every view has (its status letters are measured
    // nowhere): where a commit shows its own changes, the list and the heading are what is read.
    const own = async () => [
      ...(await lowContrast(list)),
      ...(await lowContrast(differs.locator('header').first())),
    ];
    // The selected pair before the list has focus (the selection has another colour then)…
    await expect(differs.getByRole('button', { name: /history\.ts/ })).toBeVisible();
    await expect.poll(own).toEqual([]);
    await list.getByRole('option', { name: /^Only before/ }).click();
    await expect(differs.getByRole('button', { name: /recent\.ts/ })).toBeVisible();
    await expect.poll(own).toEqual([]);
    // …and each kind of pair selected in the focused list, with what differs beside it: a
    // message's tinted lines, the files whose changes differ, or nothing.
    for (const [kind, shown] of [
      [/^Message only/, 'Reviewed with the support team.'],
      [/^Changed/, 'changed differently'],
      [/^Unchanged/, 'The same message and the same changes'],
    ] as const) {
      await list.getByRole('option', { name: kind }).first().click();
      await expect(differs).toContainText(shown);
      await expect.poll(() => lowContrast(panel)).toEqual([]);
    }
  });
}

test('compact rewrite details keep the recovery action, patch and selected pair reachable', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const { before, after } = rewriteSearchBranch(repo);
  await page.goto(harnessUrl({ repo }));
  await page
    .getByRole('complementary', { name: 'Branches' })
    .getByRole('treeitem', { name: /^search/ })
    .first()
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: /as a rewrite/ }).click();
  const list = page.getByRole('listbox', { name: /what became of them/ });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dropped = list.getByRole('option', { name: /^Only before/ });
  await dropped.click();
  await page.setViewportSize({ width: 520, height: 300 });
  await expect(dropped).toBeInViewport({ ratio: 1 });
  await button('Summary').click();
  await expect(page.getByRole('region', { name: 'Comparison summary' })).toContainText(
    '1 added, 1 only before',
  );
  await button('Summary').click();
  await button('View details').click();
  await expect(button('Back to commits')).toBeFocused();
  await expect(button('New branch here…')).toBeInViewport({ ratio: 1 });
  await button('New branch here…').click();
  await expect(page.getByRole('dialog', { name: 'Create a branch' })).toBeVisible();
  await page.keyboard.press('Escape');
  await button('Previous commit').click();
  const patch = page.getByRole('button', { name: /search\.css/ });
  await expect(patch).toBeInViewport({ ratio: 1 });
  await button('Back to commits').click();
  await expect(list).toBeFocused();
  const changed = list.getByRole('option', { name: /^Changed/ });
  await expect(changed).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 320, height: 240 });
  await list.press('Enter');
  await patch.click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({
      left: 'patch:' + git(repo, 'rev-parse', before + '~1') + ':src/search.css',
      right: 'patch:' + git(repo, 'rev-parse', after + '~2') + ':src/search.css',
    });
  await button('Next commit').click();
  await expect(button('New branch here…')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(list).toBeFocused();
  await expect(dropped).toBeInViewport({ ratio: 1 });
  await button('As a rewrite').click();
  await expect(page.getByRole('menuitemcheckbox', { name: /Direct difference/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 520, height: 620 });
  const divider = page.getByRole('separator', { name: 'Resize what differs' });
  await divider.press('Home');
  await expect(button('New branch here…')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('complementary', { name: 'What differs' })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 820, height: 330 });
  await expect(button('New branch here…')).toBeInViewport({ ratio: 1 });
});
