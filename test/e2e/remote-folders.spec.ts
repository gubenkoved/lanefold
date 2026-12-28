import { execFileSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, git, switchRepository } from './support';

/*
 * The folders of a remote start folded in the branches pane: tags and stashes are in reach, and
 * what is on the remote can be seen at a glance. What is opened stays open.
 */

test.use({ viewport: { width: 1440, height: 420 }, reducedMotion: 'reduce' });

function setup(): string {
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', 'hotfix/clock');
  for (const name of ['feature/login', 'fix/a', 'fix/b', 'user/dan/one', 'user/dan/two', 'user/erin'])
    git(repo, 'update-ref', `refs/remotes/origin/${name}`, 'main~1');
  return repo;
}

const pane = (page: Page) => page.getByRole('complementary', { name: 'Branches' });
const treeOf = (page: Page) => pane(page).getByRole('tree');
const rowOf = (page: Page, id: string) => treeOf(page).locator(`[id="branch-row-${id}"]`);
const folder = (page: Page, path: string) => rowOf(page, `remote:origin:/${path}`);
const onOrigin = (page: Page, name: string) => rowOf(page, `remote:origin::refs/remotes/origin/${name}`);
/** The folders in sight of origin's, those that are open in capitals. */
const folders = (page: Page) =>
  treeOf(page)
    .locator('[id^="branch-row-remote:origin:/"]')
    .evaluateAll((rows) =>
      rows.map((row) => {
        const path = row.id.slice('branch-row-remote:origin:/'.length);
        return row.getAttribute('aria-expanded') === 'true' ? path.toUpperCase() : path;
      }),
    );
const filterOf = (page: Page) => pane(page).getByRole('textbox', { name: 'Filter branches and tags' });
const pick = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true }).click();

test('they start folded, and one that is opened stays open, in its repository alone', async ({ page }) => {
  const repo = setup();
  const other = join(dirname(repo), 'second');
  cpSync(repo, other, { recursive: true });
  await page.goto(`${harnessUrl({ repo })}&repo=${encodeURIComponent(other)}`);
  await expect(onOrigin(page, 'main')).toBeAttached();
  expect(await folders(page)).toEqual(['feature', 'fix', 'user']);
  await expect(rowOf(page, 'local/feature')).toHaveAttribute('aria-expanded', 'true');

  await folder(page, 'user').click();
  await expect(folder(page, 'user/dan')).toHaveAttribute('aria-expanded', 'false');
  await folder(page, 'user/dan').click();
  await expect(onOrigin(page, 'user/dan/one')).toBeAttached();
  await rowOf(page, 'local/hotfix').click();

  await page.reload();
  await expect.poll(() => folders(page)).toEqual(['feature', 'fix', 'USER', 'USER/DAN']);
  await expect(rowOf(page, 'local/hotfix')).toHaveAttribute('aria-expanded', 'false');

  await switchRepository(page, repo, other);
  await expect.poll(() => folders(page)).toEqual(['feature', 'fix', 'user']);
  await expect(rowOf(page, 'local/hotfix')).toHaveAttribute('aria-expanded', 'true');
});

test('the menus of Branches and of a remote fold and unfold all of theirs', async ({ page }) => {
  await page.goto(harnessUrl({ repo: setup() }));
  await expect(onOrigin(page, 'main')).toBeAttached();
  const origin = rowOf(page, 'remote:origin:');
  await origin.click({ button: 'right' });
  await pick(page, 'Unfold all folders');
  await expect.poll(() => folders(page)).toEqual(['FEATURE', 'FIX', 'USER', 'USER/DAN']);
  await expect(rowOf(page, 'local/feature')).toHaveAttribute('aria-expanded', 'true');

  await rowOf(page, 'local').click({ button: 'right' });
  await pick(page, 'Fold all folders');
  await expect(rowOf(page, 'local/feature')).toHaveAttribute('aria-expanded', 'false');
  await expect(rowOf(page, 'local/hotfix')).toHaveAttribute('aria-expanded', 'false');
  expect(await folders(page)).toEqual(['FEATURE', 'FIX', 'USER', 'USER/DAN']);

  // Of a folded remote, unfolding all opens it too.
  await origin.click();
  await expect(origin).toHaveAttribute('aria-expanded', 'false');
  await treeOf(page).press('Shift+F10');
  await pick(page, 'Fold all folders');
  await treeOf(page).press('Shift+F10');
  await pick(page, 'Unfold all folders');
  await expect(origin).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => folders(page)).toEqual(['FEATURE', 'FIX', 'USER', 'USER/DAN']);
  await origin.click({ button: 'right' });
  await pick(page, 'Fold all folders');
  await expect.poll(() => folders(page)).toEqual(['feature', 'fix', 'user']);

  // Without folders there is nothing to fold.
  const repo = copyDemo({ stash: true });
  git(repo, 'branch', '-q', '-D', 'feature/login');
  await page.goto(harnessUrl({ repo }));
  await rowOf(page, 'local').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'New branch…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /old all folders/ })).toHaveCount(0);
});

test('the filter looks in them, and what was chosen there is in sight afterwards', async ({ page }) => {
  await page.goto(harnessUrl({ repo: setup() }));
  await expect(onOrigin(page, 'main')).toBeAttached();
  const one = onOrigin(page, 'user/dan/one');
  await expect(one).toHaveCount(0);
  await filterOf(page).fill('dan');
  await expect(one).toBeInViewport();

  // Only looked at: the folds come back.
  await filterOf(page).fill('');
  await expect(one).toHaveCount(0);
  expect(await folders(page)).toEqual(['feature', 'fix', 'user']);

  await filterOf(page).fill('dan');
  await one.click();
  await filterOf(page).press('Escape');
  await expect(filterOf(page)).toHaveValue('');
  await expect(one).toBeInViewport({ ratio: 1 });
  await expect(one).toHaveAttribute('aria-selected', 'true');
  expect(await folders(page)).toEqual(['feature', 'fix', 'USER', 'USER/DAN']);

  // A tag's section opens for it.
  const tag = rowOf(page, 'tags:refs/tags/v0.1.0');
  await filterOf(page).fill('v0.1');
  await filterOf(page).press('Enter');
  await expect(tag).toHaveAttribute('aria-selected', 'true');
  await filterOf(page).fill('');
  await expect(tag).toBeInViewport({ ratio: 1 });
});

test('an open folder with more than the pane lists leaves the rest in sight, and goes on in Branches', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const refs = Array.from({ length: 400 }, (_, n) => `update refs/remotes/origin/feature/n${1000 + n} HEAD`);
  execFileSync('git', ['-C', repo, 'update-ref', '--stdin'], { input: `${refs.join('\n')}\n` });
  await page.goto(harnessUrl({ repo }));
  await folder(page, 'feature').click();
  const more = rowOf(page, 'remote:origin:/feature:more');
  await more.scrollIntoViewIfNeeded();
  await expect(more).toHaveText('Show all 401 in Branches');
  await expect(onOrigin(page, 'main')).toBeAttached();
  await more.getByRole('button').click();
  const view = page.getByRole('tabpanel', { name: 'Branches' });
  await expect(view.getByRole('textbox', { name: /^Search/ })).toHaveValue('origin/feature/');
  await expect(view.getByRole('status').filter({ hasText: /^401 found$/ })).toBeVisible();
});
