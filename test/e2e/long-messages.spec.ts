import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, historyEditor, planRow } from './support';

test.use({ reducedMotion: 'reduce' });

const paragraph =
  'The refresh path now resolves each upstream once per repository and keeps the result until a ' +
  'ref under refs/remotes changes, which removes one git process per branch from every poll.';

/** A repository whose last commits carry a long message, another long one and a short one. */
function repoWithMessages(): string {
  const repo = copyDemo();
  const commit = (subject: string, paragraphs: number) => {
    for (let i = 0; i < 6; i++) writeFileSync(join(repo, `notes-${i}.txt`), `${subject} ${i}\n`);
    git(repo, 'add', '.');
    const body = Array.from({ length: paragraphs }, (_, i) => `${i + 1}. ${paragraph}`).join('\n\n');
    git(
      repo,
      'commit',
      '-q',
      '-m',
      subject,
      ...(paragraphs ? ['-m', `${body}\n\nLast line of ${subject}`] : []),
    );
  };
  commit('Cache resolved upstreams', 14);
  commit('Explain the refresh path', 10);
  commit('Fix a typo', 0);
  commit('Keep the focused row in view', 1);
  return repo;
}

const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });
const message = (pane: Locator) => pane.locator('pre').first();
/** The height of the message's text that shows. */
const shown = (text: Locator) => text.evaluate((pre) => pre.clientHeight);

test('a long message folds where it would push the files out of view, and Show more is remembered', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(harnessUrl({ repo: repoWithMessages() }));
  const pane = details(page);

  // A short message shows whole, with nothing to unfold.
  await graphRow(page, 'Keep the focused row in view').click();
  await expect(pane.getByText(paragraph.slice(0, 40))).toBeVisible();
  await expect(pane.getByRole('button', { name: /^Show / })).toHaveCount(0);

  // A long one folds above the files: all six stay in view.
  await graphRow(page, 'Cache resolved upstreams').click();
  const more = pane.getByRole('button', { name: /^Show \d+ more lines$/ });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(pane.getByRole('button', { name: /notes-5\.txt/ })).toBeInViewport({ ratio: 1 });
  // Six lines of 18px at the least.
  const folded = await shown(message(pane));
  expect(folded).toBeGreaterThanOrEqual(6 * 18);

  // A taller pane shows more of it.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await expect.poll(() => shown(message(pane))).toBeGreaterThan(folded);

  // Expanded, it shows whole, and so does the next long message until Show less.
  await more.click();
  await expect(pane.getByText('Last line of Cache resolved upstreams')).toBeVisible();
  await graphRow(page, 'Explain the refresh path').click();
  await expect(pane.getByText('Last line of Explain the refresh path')).toBeAttached();
  const less = pane.getByRole('button', { name: 'Show less' });
  await expect(less).toHaveAttribute('aria-expanded', 'true');
  await less.click();
  // Folded again from its end: Show more is where the eye is, the files are back in view.
  await expect(more).toBeInViewport();
  await expect(pane.getByRole('button', { name: /notes-5\.txt/ })).toBeInViewport({ ratio: 1 });
});

test('the selected card in the history editor folds a long message too', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(harnessUrl({ repo: repoWithMessages() }));
  await graphRow(page, 'Cache resolved upstreams').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await expect(planRow(page, 'Cache resolved upstreams')).toHaveAttribute('aria-selected', 'true');

  const result = historyEditor(page).getByRole('complementary', { name: 'Result' });
  const more = result.getByRole('button', { name: /^Show \d+ more lines$/ });
  await expect(more).toBeVisible();
  // At most about half the pane: the cards around it stay in sight.
  const card = (await message(result).boundingBox())!;
  const pane = (await result.boundingBox())!;
  expect(card.height).toBeLessThan(pane.height / 2);
  await expect(result.getByText('Fix a typo')).toBeInViewport();

  // Pressing it does not select anything else, and shows the whole message.
  await more.click();
  await expect(planRow(page, 'Cache resolved upstreams')).toHaveAttribute('aria-selected', 'true');
  await expect(result.getByText('Last line of Cache resolved upstreams')).toBeAttached();
  await expect(result.getByRole('button', { name: 'Show less' })).toBeVisible();
});
