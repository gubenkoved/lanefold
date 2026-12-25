import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { conflictRow, copyDemo, git, resolveFile } from './support';

const FILES = ['README.md', 'src/forecast.ts'];

/** The demo stopped in a merge that conflicts in {@link FILES}. */
function stoppedMerge(): string {
  const repo = copyDemo({ stash: true });
  for (const branch of ['feature/layout', 'main']) {
    git(repo, 'checkout', '-q', ...(branch === 'main' ? [branch] : ['-b', branch]));
    for (const file of FILES) writeFileSync(join(repo, file), `${branch}\n`);
    git(repo, 'commit', '-q', '-am', `Rewrite two files on ${branch}`);
  }
  expect(() => git(repo, 'merge', 'feature/layout')).toThrow();
  return repo;
}

const unmerged = (repo: string) => git(repo, 'diff', '--name-only', '--diff-filter=U').split('\n');

async function open(page: Page, repo: string, theme?: string) {
  await page.goto(harnessUrl({ repo, theme }));
  const banner = page.getByRole('region', { name: 'Operation in progress' });
  const row = (file: string) => conflictRow(page, file);
  await expect(row('README.md')).toBeVisible();
  return { banner, row };
}

test('a file with conflicts left is marked as resolved only after its row asked', async ({ page }) => {
  const repo = stoppedMerge();
  const { banner, row } = await open(page, repo);
  const readme = row('README.md');
  const resolve = readme.getByRole('button', { name: 'Resolve', exact: true });
  const mark = (file: string) => resolveFile(page, file, 'Mark resolved as it is now');
  await resolve.press('Enter');
  await page.getByRole('menuitem', { name: 'Mark resolved as it is now' }).press('Enter');
  await expect(readme).toContainText('Still has 1 conflict marked. Mark it as resolved anyway?');
  await expect(readme.getByRole('button', { name: 'Open the file' })).toBeFocused();
  expect(unmerged(repo)).toEqual(FILES);

  // Not yet: the button is back, with the focus where it was.
  await readme.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(resolve).toBeFocused();
  expect(unmerged(repo)).toEqual(FILES);

  await mark('README.md');
  await readme.getByRole('button', { name: 'Mark as resolved' }).click();
  // It keeps its row, which says that the markers are in what is staged.
  await expect(readme).toContainText('resolved with 1 conflict marked');
  expect(unmerged(repo)).toEqual(['src/forecast.ts']);

  // Solved by hand, there is nothing to ask.
  writeFileSync(join(repo, 'src/forecast.ts'), 'both\n');
  await expect(row('src/forecast.ts')).toContainText('no conflicts left');
  await mark('src/forecast.ts');
  await expect(row('src/forecast.ts')).toContainText('merged by hand');
  await expect(banner).toContainText('all resolved');
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc']) {
  test(`the question fits a narrow panel and reads well in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 480, height: 640 });
    const { row } = await open(page, stoppedMerge(), theme);
    const readme = row('README.md');
    await resolveFile(page, 'README.md', 'Mark resolved as it is now');
    const question = readme.getByRole('group', { name: 'README.md still has 1 conflict marked' });
    for (const name of ['Open the file', 'Mark as resolved', 'Cancel'])
      await expect(question.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    expect(await lowContrast(question)).toEqual([]);
  });
}
