import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Operation } from '../../src/shared/operations';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git, gitRaw, graphRow, openReview } from './support';

/** Every review with several ways to do a thing, the name of the choice, and its ways. */
const reviews = (patch: string): [Operation, string, string[], more?: true][] => [
  [{ kind: 'pull', mode: 'rebase' }, 'How', ['Rebase', 'Merge', 'Fast-forward only']],
  [{ kind: 'stashPush' }, 'What', ['All changes', 'Staged only']],
  [{ kind: 'clean' }, 'Delete', ['Untracked files', 'Ignored files too', 'Only ignored files']],
  [{ kind: 'applyPatch', file: patch }, 'How', ['Apply the changes', 'Recreate the commits']],
  [
    { kind: 'rebase', onto: 'feature/search' },
    'On a conflict',
    ['Stop to resolve it', 'Keep feature/search’s lines', 'Keep main’s lines'],
    true,
  ],
  [
    { kind: 'rebase', onto: 'feature/search' },
    'Dates',
    ['Keep author dates', 'Committed when written', 'Written now'],
    true,
  ],
  [
    { kind: 'merge', source: 'feature/search', strategy: 'auto' },
    'On a conflict',
    ['Stop to resolve it', 'Keep main’s lines', 'Keep feature/search’s lines'],
    true,
  ],
  [
    { kind: 'chooseFetched', remote: 'origin', mode: 'all', patterns: [] },
    'Which branches',
    ['All branches', 'Only these', 'All but these'],
  ],
];

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`every way to do a thing is explained, also in a small panel (${theme})`, async ({ page }) => {
    test.slow();
    const repo = copyDemo({ stash: true });
    writeFileSync(join(repo, 'README.md'), 'Mine\n');
    writeFileSync(join(repo, 'new.txt'), 'New\n');
    const patch = join(dirname(repo), 'search.patch');
    writeFileSync(patch, gitRaw(repo, 'format-patch', '-1', '--stdout', 'feature/search'));
    git(repo, 'reset', '-q');
    await page.goto(harnessUrl({ repo, theme }));
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    for (const [operation, name, ways, more] of reviews(patch))
      await test.step(`${operation.kind}: ${name}`, async () => {
        await page.setViewportSize({ width: 900, height: 360 });
        const sheet = await openReview(page, repo, operation);
        await expect(sheet).toHaveCSS('opacity', '1'); // it fades in
        if (more) await sheet.getByRole('button', { name: 'More options' }).click();
        const list = sheet.getByRole('radiogroup', { name, exact: true });
        await expect(list.getByRole('radio')).toHaveCount(ways.length);
        for (const width of [900, 420]) {
          await page.setViewportSize({ width, height: 360 });
          for (const way of ways) {
            const row = list.getByRole('radio', { name: way, exact: true });
            const detail = row.locator('span').last();
            await expect(detail).toBeVisible();
            await expect(row).toHaveAccessibleDescription((await detail.textContent())!);
            // Beside its name, or, in a narrow panel, under it.
            const [label, text] = [
              await row.locator('span').nth(1).boundingBox(),
              await detail.boundingBox(),
            ];
            expect(text!.y >= label!.y + label!.height - 1).toBe(width === 420);
          }
          // (Dimmed a little while the plan is made anew.)
          const body = sheet.locator('[data-busy]');
          await expect(body).toHaveCSS('opacity', '1');
          expect(await lowContrast(list)).toEqual([]);
          expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
        }
        // One tab stop; the arrow keys move the choice.
        await list.getByRole('radio', { name: ways[0]!, exact: true }).focus();
        await page.keyboard.press('ArrowDown');
        await expect(list.getByRole('radio', { name: ways[1]!, exact: true })).toBeChecked();
        await expect(list.getByRole('radio', { name: ways[1]!, exact: true })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
      });
  });

test('a long branch name leaves room for what its way means', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const long = 'feature/a-name-that-tells-the-whole-story-of-what-this-branch-is-about';
  git(repo, 'branch', '-m', 'feature/search', long);
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const sheet = await openReview(page, repo, { kind: 'merge', source: long, strategy: 'auto' });
  await sheet.getByRole('button', { name: 'More options' }).click();
  const list = sheet.getByRole('radiogroup', { name: 'On a conflict' });
  const detail = list
    .getByRole('radio', { name: `Keep ${long}’s lines` })
    .locator('span')
    .last();
  const width = async (locator: typeof list) => (await locator.boundingBox())!.width;
  expect(await width(detail)).toBeGreaterThan((await width(list)) * 0.4);
});
