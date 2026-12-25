import { expect, test, type Page } from '@playwright/test';
import type { Operation } from '../../src/shared/operations';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, subjects } from './support';

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** Opens the review of an operation, as an action of the menus does, and waits for its plan. */
async function review(page: Page, repo: string, operation: Operation) {
  const response = await page.request.get(
    debugUrl(page, 'command', {
      command: 'runOperation',
      args: JSON.stringify({ repoId: repo, operation, review: true }),
    }),
  );
  expect(response.ok()).toBe(true);
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('[data-busy="false"]')).toBeVisible();
  return sheet;
}

/** A new commit that no branch has. */
const onlyHere = (repo: string) => git(repo, 'commit-tree', '-p', 'HEAD', '-m', 'Only here', 'HEAD^{tree}');

const COMMIT = 'feature/search';

/** Where each review starts, in the demo with nothing uncommitted. */
const STARTS: readonly [string, Operation, { role: 'button' | 'textbox' | 'combobox'; name: string }][] = [
  // What one came for…
  ['push', { kind: 'push', branch: 'main' }, { role: 'button', name: 'Push' }],
  ['fetch', { kind: 'fetch' }, { role: 'button', name: 'Fetch' }],
  ['delete a merged branch', { kind: 'deleteBranch', name: 'done' }, { role: 'button', name: 'Delete' }],
  ['cherry-pick', { kind: 'cherryPick', commits: [COMMIT] }, { role: 'button', name: 'Cherry-pick' }],
  ['revert', { kind: 'revert', commits: ['HEAD'] }, { role: 'button', name: 'Revert' }],
  // …a field to write in, also after a checkbox or a row of choices…
  ['merge', { kind: 'merge', source: COMMIT, strategy: 'auto' }, { role: 'textbox', name: 'Merge message' }],
  [
    'push elsewhere',
    { kind: 'push', branch: 'main', to: '' },
    { role: 'combobox', name: 'Branch on origin' },
  ],
  ['stash', { kind: 'stashPush' }, { role: 'textbox', name: 'Message' }],
  // …and Cancel, where something is taken away or nothing can run.
  ['push a branch that is behind', { kind: 'push', branch: 'behind' }, { role: 'button', name: 'Cancel' }],
  ['force push', { kind: 'push', branch: 'behind', force: true }, { role: 'button', name: 'Cancel' }],
  [
    'delete a branch with commits of its own',
    { kind: 'deleteBranch', name: 'mine' },
    { role: 'button', name: 'Cancel' },
  ],
  ['rebase', { kind: 'rebase', onto: COMMIT }, { role: 'button', name: 'Cancel' }],
  ['reset', { kind: 'reset', to: 'HEAD~1', mode: 'soft' }, { role: 'button', name: 'Cancel' }],
];

test('a review starts on its text field, the button that runs it, or Cancel', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'done', 'HEAD~1');
  git(repo, 'branch', 'behind', `${COMMIT}~1`);
  git(repo, 'branch', '-q', '--set-upstream-to', `origin/${COMMIT}`, 'behind');
  git(repo, 'branch', 'mine', onlyHere(repo));
  await open(page, repo);
  for (const [name, operation, focus] of STARTS)
    await test.step(name, async () => {
      const sheet = await review(page, repo, operation);
      await expect(sheet.getByRole(focus.role, { name: focus.name })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    });
});

test('a review that changes in the way stop starts on the checkbox that is the way on', async ({ page }) => {
  // NOTES.md is staged: git cherry-picks and reverts only when nothing is.
  const repo = copyDemo();
  await open(page, repo);
  const sheet = await review(page, repo, { kind: 'cherryPick', commits: [COMMIT] });
  const carry = sheet.getByRole('checkbox', { name: /^Carry my uncommitted changes over/ });
  await expect(carry).toBeFocused();
  await page.keyboard.press('Space');
  await expect(sheet.getByRole('button', { name: 'Cherry-pick' })).toBeEnabled();
  await expect(carry).toBeFocused();
});

test('Enter runs what a review starts on, but not one that turned red meanwhile', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'done', 'HEAD~1');
  await open(page, repo);
  const sheet = await review(page, repo, { kind: 'deleteBranch', name: 'done' });
  await expect(sheet.getByRole('button', { name: 'Delete' })).toBeFocused();
  // It gets a commit no other branch has: deleting it would lose that one.
  git(repo, 'branch', '-f', 'done', onlyHere(repo));
  await page.keyboard.press('Enter');
  await expect(sheet).toContainText('Leaves commits behind');
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  expect(git(repo, 'branch', '--list', 'done')).toBe('done');

  await review(page, repo, { kind: 'revert', commits: ['HEAD'] });
  await expect(sheet.getByRole('button', { name: 'Revert' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => subjects(repo, 1)).toEqual(['Revert "Add dark mode toggle"']);
});

test('an Enter held down does not answer the review it opened', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'done', 'HEAD~1');
  await open(page, repo);
  const branches = page.getByRole('complementary', { name: 'Branches' });
  await branches.getByRole('treeitem', { name: 'done' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete branch', exact: true }).focus();
  // Shift: with its review.
  await page.keyboard.down('Shift');
  await page.keyboard.down('Enter');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('button', { name: 'Delete' })).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.up('Shift');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  await expect.poll(() => git(repo, 'branch', '--list', 'done')).toBe('');
});

test('in a review that rewrites commits, Enter in a field goes to the button first', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const head = git(repo, 'rev-parse', 'HEAD');
  await open(page, repo);
  const sheet = await review(page, repo, { kind: 'rebase', onto: COMMIT, exec: 'true' });
  await expect(sheet.getByRole('textbox', { name: 'Command' })).toBeFocused();
  await page.keyboard.press('Enter');
  const run = sheet.getByRole('button', { name: 'Rebase', exact: true });
  await expect(run).toBeFocused();
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  await expect.poll(() => subjects(repo, 4)).toContain('Show recent searches');
});
