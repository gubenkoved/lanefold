import { renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, switchRepository } from './support';

/** The commit box of the uncommitted changes, once they are selected. */
function commitBox(page: Page) {
  const form = page
    .getByRole('complementary', { name: 'Commit details' })
    .getByRole('form', { name: 'Commit' });
  return {
    message: form.getByRole('textbox', { name: 'Commit message' }),
    amend: form.getByRole('checkbox', { name: 'Amend' }),
    form,
  };
}

async function openBox(page: Page, url: string) {
  await page.goto(url);
  await graphRow(page, 'Uncommitted changes').click();
  const box = commitBox(page);
  await expect(box.message).toBeVisible();
  return box;
}

const WRITTEN = 'Give the grid some room\n\nThe cards touched each other on a narrow screen.';

test('a message being written is there again after the page reloads, to its last word', async ({ page }) => {
  const box = await openBox(page, harnessUrl({ repo: copyDemo() }));
  await box.message.fill(WRITTEN);
  // Nothing waits between the last key and the reload.
  await box.message.press('End');
  await box.message.pressSequentially(' So they have a gap.');
  await page.reload();
  await graphRow(page, 'Uncommitted changes').click();
  await expect(box.message).toHaveValue(`${WRITTEN} So they have a gap.`);

  // Emptied, it stays empty.
  await box.message.fill('');
  await page.reload();
  await graphRow(page, 'Uncommitted changes').click();
  await expect(box.form.getByRole('button', { name: /^Commit \d/ })).toBeDisabled();
  await expect(box.message).toHaveValue('');
});

test('what is chosen for one commit does not come back with its message', async ({ page }) => {
  const box = await openBox(page, harnessUrl({ repo: copyDemo() }));
  await box.amend.check();
  // The last commit's message came with Amend: nobody wrote it, so it is not kept.
  await expect(box.message).toHaveValue('Add dark mode toggle');
  await page.reload();
  await graphRow(page, 'Uncommitted changes').click();
  await expect(box.amend).not.toBeChecked();
  await expect(box.message).toHaveValue('');

  await box.amend.check();
  await expect(box.message).toHaveValue('Add dark mode toggle');
  await box.message.fill('Add a dark mode toggle to the header');
  await box.form.getByRole('button', { name: /^More options/ }).click();
  await box.form.getByRole('checkbox', { name: /Skip hooks/ }).check();
  await page.reload();
  await graphRow(page, 'Uncommitted changes').click();
  await expect(box.message).toHaveValue('Add a dark mode toggle to the header');
  await expect(box.amend).not.toBeChecked();
  await expect(box.form.getByRole('button', { name: /^More options/ })).toHaveAccessibleName('More options');
});

test('two views of a repository show the same message, and a commit takes it out of both', async ({
  page,
  context,
}) => {
  const repo = copyDemo();
  const url = harnessUrl({ repo });
  const panel = await openBox(page, url);
  const tab = await context.newPage();
  const editor = await openBox(tab, url);

  await panel.message.fill('Give the grid');
  await expect(editor.message).toHaveValue('Give the grid');
  // Written on in the other view, it is not set back by the first.
  await editor.message.press('End');
  await editor.message.pressSequentially(' some room', { delay: 40 });
  await expect(panel.message).toHaveValue('Give the grid some room');
  await expect(editor.message).toHaveValue('Give the grid some room');

  // A view opened later starts with it too.
  const third = await context.newPage();
  const late = await openBox(third, url);
  await expect(late.message).toHaveValue('Give the grid some room');
  await third.close();

  await panel.message.press('Control+Enter');
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s')).toBe('Give the grid some room');
  await expect(panel.message).toHaveValue('');
  await expect(editor.message).toHaveValue('');
  await tab.reload();
  await graphRow(tab, 'Uncommitted changes').click();
  await expect(editor.message).toBeVisible();
  await expect(editor.message).toHaveValue('');
});

test('each repository keeps its own message', async ({ page }) => {
  const first = copyDemo();
  const copy = copyDemo();
  const second = join(dirname(copy), 'borealis');
  renameSync(copy, second);
  const box = await openBox(page, `${harnessUrl({ repo: first })}&repo=${encodeURIComponent(second)}`);
  await box.message.fill('For the first one');
  await switchRepository(page, first, second);
  await graphRow(page, 'Uncommitted changes').click();
  await expect(box.message).toHaveValue('');
  await box.message.fill('For the second one');
  await switchRepository(page, second, first);
  await graphRow(page, 'Uncommitted changes').click();
  await expect(box.message).toHaveValue('For the first one');
});
