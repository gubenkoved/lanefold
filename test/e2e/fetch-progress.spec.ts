import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { heldRemote, type HeldRemote } from '../fixtures/heldRemote';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow } from './support';

test.use({ viewport: { width: 1440, height: 640 } });

let remote: HeldRemote;
let repo: string;

/** The demo repository, and a remote that stops half-way through what it sends. */
test.beforeEach(async () => {
  repo = copyDemo();
  const big = join(dirname(repo), 'big');
  mkdirSync(big);
  execFileSync('git', ['init', '-q', '-b', 'main', big]);
  // Nothing git could compress, and over 100 objects (fewer are unpacked as they arrive).
  for (let i = 0; i < 150; i++) writeFileSync(join(big, `data-${i}.txt`), randomBytes(2000).toString('hex'));
  git(big, 'add', '.');
  git(big, 'commit', '-q', '-m', 'Add data');
  git(big, 'branch', 'big-only');
  remote = await heldRemote(big);
});

test.afterEach(() => remote.close());

const branchesTree = (page: Page) => page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
const fetchButton = (page: Page) =>
  page.getByRole('group', { name: 'Sync' }).getByRole('button', { name: 'Fetch' });

test('a remote added and fetched: the sheet closes, and its section says how far the fetch is', async ({
  page,
}) => {
  await page.goto(harnessUrl({ repo }));
  const tree = branchesTree(page);
  const sheet = page.getByRole('dialog');
  await tree.getByRole('treeitem', { name: 'Add remote…' }).click();
  await sheet.getByRole('textbox', { name: 'Name' }).fill('big');
  await sheet.getByRole('textbox', { name: 'URL' }).fill(remote.url);
  await sheet.getByRole('button', { name: 'Add remote', exact: true }).click();

  // Half-way: the sheet is gone, the remote is listed, and nothing offers to fetch it.
  await expect(sheet).toBeHidden();
  const status = tree.getByRole('treeitem', { name: /Receiving \d+%/ });
  await expect(status).toBeVisible();
  const bar = status.getByRole('progressbar');
  await expect(bar).toHaveAccessibleName(/^Fetching big: receiving objects, \d+% \(\d+ of \d+\)/);
  await expect(status).toContainText(/\d:\d\d/);
  await expect(tree.getByText('No branches fetched yet')).toHaveCount(0);
  await expect(tree.getByRole('button', { name: 'Fetch', exact: true })).toHaveCount(0);
  await expect(tree.getByRole('img', { name: 'Fetching big' })).toBeVisible();
  // Of this remote only: origin's can wait, but is not said to be fetched.
  await expect(tree.getByRole('button', { name: 'Fetch origin' })).toBeDisabled();
  await expect(fetchButton(page)).toBeDisabled();
  await expect(fetchButton(page)).toHaveAttribute('title', /^Fetching big: receiving objects/);

  // Anything else asked for meanwhile gets an answer.
  await tree.getByRole('treeitem', { name: 'timezone' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Check out' }).click();
  await expect(page.getByRole('status')).toContainText('Try again once the fetch is done.');
  await expect(sheet).toBeHidden();

  // At no time until its branches are there does it say again that nothing was fetched.
  await page.evaluate(`
    window.flashed = false;
    new MutationObserver(() => {
      if (document.body.textContent.includes('No branches fetched yet')) window.flashed = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  `);
  remote.release();
  await expect(tree.getByRole('treeitem', { name: 'big-only' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Added remote big');
  await expect(tree.getByRole('img', { name: 'Fetching big' })).toHaveCount(0);
  await expect(fetchButton(page)).toBeEnabled();
  expect(await page.evaluate('window.flashed')).toBe(false);
});

test('a first fetch that fails half-way offers to fetch again', async ({ page }) => {
  git(repo, 'remote', 'add', 'big', remote.url);
  await page.goto(harnessUrl({ repo }));
  const tree = branchesTree(page);
  await tree.getByRole('button', { name: 'Fetch', exact: true }).click();
  await expect(tree.getByRole('treeitem', { name: /Receiving \d+%/ })).toBeVisible();

  // A view opened meanwhile (or loaded again) knows of the fetch too.
  await page.reload();
  await expect(tree.getByRole('treeitem', { name: /Receiving \d+%/ })).toBeVisible();
  await expect(tree.getByRole('button', { name: 'Fetch origin' })).toBeDisabled();

  remote.drop();
  await expect(tree.getByText('No branches fetched yet')).toBeVisible();
  // The remote answers in full now.
  await tree.getByRole('button', { name: 'Fetch', exact: true }).click();
  await expect(tree.getByRole('treeitem', { name: 'big-only' })).toBeVisible();
});

test('the filter lists the branch of just that name first, however many mention it', async ({ page }) => {
  const head = git(repo, 'rev-parse', 'HEAD');
  const updates = Array.from(
    { length: 320 },
    (_, i) => `create refs/remotes/origin/a-${i}-to-target ${head}`,
  );
  updates.push(`create refs/remotes/origin/target ${head}`);
  execFileSync('git', ['-C', repo, 'update-ref', '--stdin'], { input: `${updates.join('\n')}\n` });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const tree = branchesTree(page);
  await page.getByRole('textbox', { name: 'Filter branches and tags' }).fill('target');
  const items = tree.getByRole('treeitem');
  await expect(items.nth(0)).toHaveAccessibleName(/^origin\s*321/);
  await expect(items.nth(1)).toHaveAccessibleName(/^target/);
  // 300 are listed: the rest are a click away.
  await expect(tree.getByRole('button', { name: 'Show all 321 in Branches' })).toBeVisible();
});
