import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureDir, harnessUrl } from './paths';
import { fileButton, git, gitRaw, graphRow, openedDiffs } from './support';

test.use({ viewport: { width: 1440, height: 800 } });

const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });
const tree = (page: Page) => details(page).getByRole('list', { name: 'All files of this commit' });
const filter = (page: Page) => details(page).getByRole('textbox', { name: 'Find a file by name' });
/** The path of the row with focus (its tooltip starts with it). */
const focusedPath = async (page: Page) =>
  (await page.locator(':focus').getAttribute('title'))?.split(' · ')[0];

function write(repo: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
}

/**
 * A repository of two commits. “Start the project” has a README, docs, sources in nested folders,
 * a file with spaces in its name, an executable and a submodule; “Rework the parser” changes
 * src/parser/index.ts, adds src/parser/tokens.ts and docs/guide/Parser.md, and moves LICENSE to
 * docs/LICENSE.
 */
function projectRepo(): { repo: string; first: string; second: string; library: string } {
  const repo = fixtureDir('tree');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch=main');
  write(repo, {
    'README.md': '# Project\n',
    LICENSE: 'A licence, long enough to be found again after it moves.\nSecond line.\nThird line.\n',
    'docs/README.md': '# Docs\n',
    'docs/guide/Intro.md': '# Intro\n',
    'src/index.ts': 'export {};\n',
    'src/parser/index.ts': 'export const parse = 1;\n',
    'src/parser/notes for later.txt': 'notes\n',
    'scripts/release.sh': '#!/bin/sh\n',
  });
  git(repo, 'add', '-A');
  git(repo, 'update-index', '--chmod=+x', 'scripts/release.sh');
  // A submodule as git records one: a commit of another repository, at a path.
  const library = git(repo, 'commit-tree', '-m', 'Library', git(repo, 'write-tree'));
  git(repo, 'update-index', '--add', '--cacheinfo', `160000,${library},vendor/library`);
  git(repo, 'commit', '-q', '-m', 'Start the project');
  const first = git(repo, 'rev-parse', 'HEAD');
  write(repo, {
    'src/parser/index.ts': 'export const parse = 2;\n',
    'src/parser/tokens.ts': 'export const tokens = [];\n',
    'docs/guide/Parser.md': '# Parser\n',
  });
  git(repo, 'mv', 'LICENSE', 'docs/LICENSE');
  git(repo, 'add', '-A', 'src', 'docs');
  git(repo, 'commit', '-q', '-m', 'Rework the parser');
  return { repo, first, second: git(repo, 'rev-parse', 'HEAD'), library };
}

/** Opens the repository, selects a commit and switches its files to All files. */
async function allFiles(page: Page, repo: string, subject: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, subject).click();
  await expect(details(page).getByRole('heading', { name: subject })).toBeVisible();
  await details(page).getByRole('radio', { name: 'All files' }).click();
  await expect(tree(page)).toBeVisible();
}

/** The names of the tree's rows, top to bottom. */
const names = (page: Page) => tree(page).locator('[class*="_name_"]').allInnerTexts();

test('All files lists what the commit has, a folder at a time, and marks what it changed', async ({
  page,
}) => {
  const { repo, first, second } = projectRepo();
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Rework the parser').click();
  const pane = details(page);
  // The files it changed, as before, until asked for all of them.
  const shown = pane.getByRole('radiogroup', { name: 'Files shown' });
  await expect(shown.getByRole('radio', { name: 'Changed' })).toBeChecked();
  await expect(fileButton(pane, /tokens\.ts/)).toBeVisible();
  await expect(pane.getByRole('button', { name: /^README\.md/ })).toHaveCount(0);

  await shown.getByRole('radio', { name: 'All files' }).click();
  // Folders first, then files; nothing below the top folder is read yet.
  await expect.poll(() => names(page)).toEqual(['docs', 'scripts', 'src', 'vendor', 'README.md']);
  await expect(tree(page).getByRole('button', { name: /^src/ })).toHaveAttribute('aria-expanded', 'false');
  // Folders that hold what the commit changed say so.
  await expect(tree(page).getByRole('button', { name: /^src/ })).toHaveAttribute(
    'title',
    'src · this commit changed files in it',
  );
  await expect(tree(page).getByRole('button', { name: /^scripts/ })).toHaveAttribute('title', 'scripts');

  await tree(page).getByRole('button', { name: /^src/ }).click();
  await tree(page)
    .getByRole('button', { name: /^parser/ })
    .click();
  await expect
    .poll(() => names(page))
    .toEqual([
      'docs',
      'scripts',
      'src',
      'parser',
      'index.ts',
      'notes for later.txt',
      'tokens.ts',
      'index.ts',
      'vendor',
      'README.md',
    ]);
  const item = (title: string) => tree(page).locator(`button[title^="${title}"]`);
  await expect(item('src/parser/index.ts')).toHaveAttribute(
    'title',
    'src/parser/index.ts · modified by this commit',
  );
  await expect(item('src/parser/tokens.ts')).toHaveAttribute(
    'title',
    'src/parser/tokens.ts · added by this commit',
  );
  await expect(item('src/parser/notes for later.txt')).toHaveAttribute(
    'title',
    'src/parser/notes for later.txt',
  );
  await expect(item('src/index.ts')).toHaveAttribute('title', 'src/index.ts');
  await expect(item('src/parser/index.ts').getByText('M', { exact: true })).toBeVisible();

  // A file opens as it is in the commit, changed by it or not.
  await item('src/parser/notes for later.txt').click();
  await item('README.md').click();
  await expect
    .poll(async () => (await openedDiffs(page)).map((opened) => opened.right))
    .toEqual([`${second}:src/parser/notes for later.txt`, `${second}:README.md`]);

  // Another commit: still all files, as of that one, the same folders open.
  await graphRow(page, 'Start the project').click();
  await expect(pane.getByRole('heading', { name: 'Start the project' })).toBeVisible();
  await expect
    .poll(() => names(page))
    .toEqual([
      'docs',
      'scripts',
      'src',
      'parser',
      'index.ts',
      'notes for later.txt',
      'index.ts',
      'vendor',
      'LICENSE',
      'README.md',
    ]);
  await item('LICENSE').click();
  await expect.poll(async () => (await openedDiffs(page)).at(-1)?.right).toBe(`${first}:LICENSE`);
  // And back to what the commit changed.
  await shown.getByRole('radio', { name: 'Changed' }).click();
  await expect(pane.getByRole('list', { name: 'All files of this commit' })).toHaveCount(0);
  await expect(pane.getByRole('button', { name: /^A\s*LICENSE/ })).toBeVisible();
});

test('the numbers of the changed files stand with the actions, and the tabs never move', async ({ page }) => {
  const { repo } = projectRepo();
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Rework the parser').click();
  const pane = details(page);
  const heading = pane
    .locator('header')
    .filter({ has: page.getByRole('radiogroup', { name: 'Files shown' }) });
  const count = heading.locator('[data-lf-count]');
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const tabs = async () => [
    await box(heading.getByRole('radio', { name: 'Changed' })),
    await box(heading.getByRole('radio', { name: 'All files' })),
  ];
  await expect(count).toHaveText('4');
  const before = await tabs();
  // Right after “All files”, the number would read as how many files there are in all.
  const [all, number, lines] = [
    before[1]!,
    await box(count),
    await box(heading.locator('[class*="_stats_"]')),
  ];
  const actions = await box(heading.getByRole('button', { name: 'View as tree' }));
  expect(actions.x - (lines.x + lines.width)).toBeLessThan(20);
  expect(number.x - (all.x + all.width)).toBeGreaterThan(40);

  // Another number, and none.
  await graphRow(page, 'Start the project').click();
  await expect(count).toHaveText('9');
  expect(await tabs()).toEqual(before);
  await heading.getByRole('radio', { name: 'All files' }).click();
  await expect(count).toHaveCount(0);
  expect(await tabs()).toEqual(before);
});

test('a file’s menu opens, compares, shows history, restores and copies its path', async ({ page }) => {
  const { repo, first } = projectRepo();
  await allFiles(page, repo, 'Start the project');
  await tree(page).getByRole('button', { name: /^src/ }).click();
  await tree(page)
    .getByRole('button', { name: /^parser/ })
    .click();
  const file = tree(page).locator('button[title^="src/parser/index.ts"]');
  await file.click({ button: 'right' });
  const menu = page.getByRole('menu');
  for (const name of [
    'Open this version',
    'Open file',
    'Compare with the working tree',
    'Open its changes in this commit',
    'History of this file',
    'Restore this version',
    'Copy path',
  ])
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
  // The row opens the version of the commit: the file as it is now comes next.
  await expect(menu.getByRole('menuitem').nth(1)).toHaveText('Open file');
  // What applies to a change only is not offered for a file as of the commit.
  await expect(menu.getByRole('menuitem', { name: /Revert this change|Apply this change/ })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Compare with the working tree' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({ left: `${first}:src/parser/index.ts`, right: 'WORKTREE:src/parser/index.ts' });

  // A file the commit did not change has no changes to open.
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Rework the parser').click();
  await details(page).getByRole('radio', { name: 'All files' }).click();
  await tree(page)
    .getByRole('button', { name: /^README\.md/ })
    .click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Open this version' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Open its changes in this commit' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Restore the parser as the first commit had it; Undo puts the newer one back.
  await graphRow(page, 'Start the project').click();
  await expect(details(page).getByRole('heading', { name: 'Start the project' })).toBeVisible();
  await tree(page).getByRole('button', { name: /^src/ }).click();
  await tree(page)
    .getByRole('button', { name: /^parser/ })
    .click();
  const current = readFileSync(join(repo, 'src/parser/index.ts'), 'utf8');
  await tree(page).locator('button[title^="src/parser/index.ts"]').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Restore this version' }).click();
  await expect
    .poll(() => readFileSync(join(repo, 'src/parser/index.ts'), 'utf8'))
    .toBe(gitRaw(repo, 'show', `${first}:src/parser/index.ts`));
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => readFileSync(join(repo, 'src/parser/index.ts'), 'utf8')).toBe(current);

  // Its history, from that commit, in a tab of its own.
  await tree(page).locator('button[title^="src/parser/index.ts"]').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'History of this file' }).click();
  await expect(page.getByRole('tab', { name: /index\.ts/ })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Start the project')).toBeVisible();
  await expect(graphRow(page, 'Rework the parser')).toHaveCount(0);
});

test('the filter finds files by name anywhere in the tree', async ({ page }) => {
  const { repo, second } = projectRepo();
  await allFiles(page, repo, 'Rework the parser');
  await tree(page).getByRole('button', { name: /^docs/ }).click();

  await filter(page).fill('readme');
  const matches = details(page).getByRole('list', { name: 'Files of this commit that match “readme”' });
  await expect(matches.getByRole('listitem')).toHaveCount(2);
  await expect(matches.locator('button[title^="README.md"]')).toBeVisible();
  // Each with the folder it is in, and what the commit did to it.
  await expect(matches.locator('button[title^="docs/README.md"]')).toContainText('docs');
  await filter(page).fill('PARSER');
  const parser = details(page).getByRole('list', { name: 'Files of this commit that match “PARSER”' });
  await expect(parser.getByRole('listitem')).toHaveCount(1);
  await expect(parser.getByRole('button')).toHaveAttribute(
    'title',
    'docs/guide/Parser.md · added by this commit',
  );
  await parser.getByRole('button').click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1)?.right)
    .toBe(`${second}:docs/guide/Parser.md`);

  // With a slash, the path is what is looked in.
  await filter(page).fill('parser/');
  const inFolder = details(page).getByRole('list', { name: 'Files of this commit that match “parser/”' });
  await expect(inFolder.getByRole('listitem')).toHaveCount(3);
  await filter(page).fill('no such file');
  await expect(details(page)).toContainText('No file of this commit has “no such file” in its name.');

  // Escape empties the box: the tree is back as it was left.
  await filter(page).press('Escape');
  await expect(filter(page)).toHaveValue('');
  await expect(tree(page).getByRole('button', { name: /^docs/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(tree(page).locator('button[title^="docs/LICENSE"]')).toHaveAttribute(
    'title',
    'docs/LICENSE · renamed by this commit',
  );
});

test('a submodule shows as the commit it records, an executable and a long folder as they are', async ({
  page,
}) => {
  const { repo, library } = projectRepo();
  // Many files in one folder: only the rows near the view are in the page, and a search stops at 500.
  const many = Object.fromEntries(
    Array.from({ length: 620 }, (_, index) => [
      `assets/icon-${String(index).padStart(3, '0')}.svg`,
      '<svg/>\n',
    ]),
  );
  write(repo, many);
  git(repo, 'add', '-A', 'assets');
  git(repo, 'commit', '-q', '-m', 'Add the icons');
  await allFiles(page, repo, 'Add the icons');

  await tree(page)
    .getByRole('button', { name: /^vendor/ })
    .click();
  const submodule = tree(page).locator('button[title^="vendor/library"]');
  await expect(submodule).toHaveAttribute('title', `vendor/library · submodule at ${library.slice(0, 8)}`);
  await expect(submodule).toContainText(library.slice(0, 8));
  await submodule.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Open library in Lanefold' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'History of this submodule' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Copy the commit hash' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Restore this version' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await tree(page)
    .getByRole('button', { name: /^scripts/ })
    .click();
  await expect(tree(page).locator('button[title^="scripts/release.sh"]')).toHaveAttribute(
    'title',
    'scripts/release.sh · executable',
  );

  await tree(page)
    .getByRole('button', { name: /^assets/ })
    .click();
  const items = tree(page).getByRole('listitem');
  await expect(items.first()).toHaveAttribute('aria-setsize', String(620 + 8));
  expect(await items.count()).toBeLessThan(200);
  // End reaches the last row, which is rendered as it gets focus.
  await tree(page)
    .getByRole('button', { name: /^assets/ })
    .focus();
  await page.keyboard.press('End');
  await expect.poll(() => focusedPath(page)).toBe('README.md');

  await filter(page).fill('icon-');
  const matches = details(page).getByRole('list', { name: 'Files of this commit that match “icon-”' });
  await expect(matches.getByRole('listitem').first()).toHaveAttribute('aria-setsize', '500');
  await expect(details(page)).toContainText(
    'The first 500 files that match. More of the name narrows them down.',
  );
  await filter(page).fill('icon-61');
  await expect(
    details(page)
      .getByRole('list', { name: 'Files of this commit that match “icon-61”' })
      .getByRole('listitem'),
  ).toHaveCount(10);
  await expect(details(page)).not.toContainText('The first');
});

test('the tree works from the keyboard as the changed files’ tree does', async ({ page }) => {
  const { repo, second } = projectRepo();
  await allFiles(page, repo, 'Rework the parser');
  await tree(page).getByRole('button', { name: /^docs/ }).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => focusedPath(page)).toBe('src');
  // → opens the folder, then steps into it; ← steps out, then closes it.
  await page.keyboard.press('ArrowRight');
  await expect(tree(page).getByRole('button', { name: /^src/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(tree(page).getByRole('button', { name: /^parser/ })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focusedPath(page)).toBe('src/parser');
  await page.keyboard.press('ArrowRight');
  await expect(tree(page).locator('button[title^="src/parser/tokens.ts"]')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focusedPath(page)).toBe('src/parser/index.ts');
  await expect(tree(page).getByRole('listitem').filter({ hasText: 'tokens.ts' })).toHaveAttribute(
    'aria-level',
    '3',
  );
  // Enter opens the file, as of the commit.
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1)?.right)
    .toBe(`${second}:src/parser/index.ts`);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => focusedPath(page)).toBe('src/parser');
  await page.keyboard.press('ArrowLeft');
  await expect(tree(page).getByRole('button', { name: /^parser/ })).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Home');
  await expect.poll(() => focusedPath(page)).toBe('docs');
  await page.keyboard.press('End');
  await expect.poll(() => focusedPath(page)).toBe('README.md');

  // The switch itself is a radio group: the arrow keys choose.
  await details(page).getByRole('radio', { name: 'All files' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(details(page).getByRole('radio', { name: 'Changed' })).toBeChecked();
  await expect(fileButton(details(page), /tokens\.ts/)).toBeVisible();
});
