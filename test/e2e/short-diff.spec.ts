import { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { RpcMessage } from '../../src/shared/rpc';
import { lowContrast } from './contrast';
import { fixtureDir, harnessUrl } from './paths';
import { git, graphRow, openedDiffs, setSettings } from './support';

/*
 * A changed file opens to a short preview of its changes, the same for one commit, several commits
 * and a comparison: the first changed lines and how many are left, or what it is in words.
 */

const CHANGE = 'Change every kind of file';

const numbered = (count: number, word: string) =>
  Array.from({ length: count }, (_, i) => `${word} ${i + 1}\n`);

/** A commit on `main` with every kind of change, then a smaller one. `start` is before both. */
function kindsRepo(): string {
  const repo = fixtureDir('short-diff');
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch=main');
  write('src/list.ts', numbered(30, 'item').join(''));
  write('src/block.ts', 'one\ntwo\n');
  write('src/tabs.ts', 'one\ntwo\n');
  write('src/before.ts', numbered(9, 'same').join(''));
  write('logo.bin', 'a\0b');
  write('gone.txt', 'bye\n');
  write('run.sh', 'echo\n');
  git(repo, 'add', '-A');
  // A submodule is a commit recorded at a path.
  git(repo, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},parts`);
  git(repo, 'commit', '-qm', 'Add the files');
  git(repo, 'branch', 'start');

  write(
    'src/list.ts',
    numbered(30, 'item')
      .with(1, 'second\n')
      .with(9, 'tenth\n')
      .toSpliced(20, 0, ...numbered(4, 'new'))
      .join(''),
  );
  write('src/block.ts', 'if (ready) {\n  one\n  two\n}\n');
  write('src/tabs.ts', '\tone\n\ttwo\n');
  renameSync(join(repo, 'src/before.ts'), join(repo, 'src/after.ts'));
  write('logo.bin', 'a\0c');
  write('empty.txt', '');
  write('fresh.txt', 'hello\n');
  write('large.txt', numbered(90_000, 'a long enough line').join(''));
  rmSync(join(repo, 'gone.txt'));
  git(repo, 'add', '-A', '--', 'src', 'logo.bin', 'empty.txt', 'fresh.txt', 'large.txt', 'gone.txt');
  git(repo, 'update-index', '--chmod=+x', 'run.sh');
  git(repo, 'update-index', '--cacheinfo', `160000,${'2'.repeat(40)},parts`);
  git(repo, 'commit', '-qm', CHANGE);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Rest a little');
  return repo;
}

/** The paths whose changes the page asked for. */
async function countPreviews(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.routeWebSocket(/\/rpc/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((text) => {
      const message = JSON.parse(String(text)) as RpcMessage;
      if (message.kind === 'req' && message.method === 'diff.excerpt')
        asked.push((message.params as { path: string }).path);
      server.send(text);
    });
    server.onMessage((text) => socket.send(text));
  });
  return asked;
}

const row = (page: Page, name: string) => page.locator('button[data-main]').filter({ hasText: name });
const preview = (page: Page, path: string) =>
  page.getByRole('group', { name: `Preview of the changes in ${path}`, exact: true });

/** The places of a preview with their lines, as read out. */
const places = (page: Page, path: string) =>
  preview(page, path)
    .locator('[data-places] > *')
    .evaluateAll((all) =>
      (all as unknown as { children: ArrayLike<{ textContent: string }> }[]).map((place) =>
        Array.from(place.children, (line) => line.textContent),
      ),
    );

const LIST = [
  ['Removed line 2: item 2', 'Added line 2: second'],
  ['Removed line 10: item 10', 'Added line 10: tenth'],
  ['Added line 21: new 1', 'Added line 22: new 2'],
];

test('one commit: the preview goes on to the next places and says what is left', async ({ page }) => {
  const asked = await countPreviews(page);
  const repo = kindsRepo();
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, CHANGE).click();
  await expect(row(page, 'list.ts')).toBeVisible();
  // Closed, and nothing read, until a file is opened: here with the keyboard.
  expect(asked).toEqual([]);
  await row(page, 'list.ts').focus();
  await page.keyboard.press('ArrowRight');
  const list = preview(page, 'src/list.ts');
  await expect(list.getByRole('button')).toHaveText('2 more changed lines');
  expect(await places(page, 'src/list.ts')).toEqual(LIST);
  expect(asked).toEqual(['src/list.ts']);
  expect(await openedDiffs(page)).toEqual([]);

  // The last line opens the whole diff, and so does the name, as before.
  const diff = {
    left: `${git(repo, 'rev-parse', 'main~2')}:src/list.ts`,
    right: `${git(repo, 'rev-parse', 'main~1')}:src/list.ts`,
  };
  await list.getByRole('button').click();
  await expect.poll(() => openedDiffs(page)).toMatchObject([diff]);
  await row(page, 'list.ts').click();
  await expect.poll(() => openedDiffs(page)).toMatchObject([diff, diff]);
  await expect(list).toBeVisible();

  await page.keyboard.press('ArrowLeft');
  await expect(list).toBeHidden();
  await expect(row(page, 'list.ts')).toBeFocused();

  // Another commit's files are closed, the same paths too.
  await page.keyboard.press('ArrowRight');
  await expect(list).toBeVisible();
  await graphRow(page, 'Add the files').click();
  await expect(row(page, 'before.ts')).toBeVisible();
  await expect(row(page, 'list.ts')).toBeVisible();
  await expect(page.getByRole('group', { name: /^Preview of/ })).toHaveCount(0);
  expect(asked).toEqual(['src/list.ts']);
});

test('what has no lines to show says in words what it is', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.goto(harnessUrl({ repo: kindsRepo() }));
  await graphRow(page, CHANGE).click();
  for (const [path, words, button] of [
    ['empty.txt', 'New empty file.', 'Open the diff'],
    ['fresh.txt', 'New file.', 'Open the diff'],
    ['gone.txt', 'Deleted file.', 'Open the diff'],
    ['large.txt', 'New file. Too large to preview: 90,000 changed lines.', 'Open the diff'],
    ['logo.bin', 'Binary file.', 'Open the diff'],
    ['parts', 'Submodule: another commit of it is recorded.', 'Show its commits'],
    ['run.sh', 'Mode changed from 100644 to 100755. No line changed.', 'Open the diff'],
    ['src/after.ts', 'Renamed from src/before.ts. No line changed.', 'Open the diff'],
    ['src/tabs.ts', 'Only whitespace at the start or end of lines changed.', 'Open the diff'],
  ] as const) {
    await page.getByRole('button', { name: `Show changes in ${path.split('/').at(-1)}` }).click();
    await expect(preview(page, path)).toContainText(words);
    await expect(preview(page, path).getByRole('button')).toHaveText(button);
  }
  expect(await places(page, 'fresh.txt')).toEqual([['Added line 1: hello']]);
  expect(await places(page, 'gone.txt')).toEqual([['Removed line 1: bye']]);
});

test('whitespace counts as in the diff editor', async ({ page }) => {
  await page.goto(harnessUrl({ repo: kindsRepo() }));
  await graphRow(page, CHANGE).click();
  await page.getByRole('button', { name: 'Show changes in block.ts' }).click();
  const block = preview(page, 'src/block.ts');
  await expect(block).toContainText('4 only in whitespace');
  expect(await places(page, 'src/block.ts')).toEqual([['Added line 1: if (ready) {'], ['Added line 4: }']]);

  await setSettings(page, { ignoreTrimWhitespace: false });
  await expect(block).not.toContainText('only in whitespace');
  await expect(block).toContainText('two');
  expect((await places(page, 'src/block.ts')).flat()).toHaveLength(6);
});

test('several commits and a comparison have the same preview', async ({ page }) => {
  const repo = kindsRepo();
  await page.goto(harnessUrl({ repo }));
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await graphRow(page, CHANGE).click();
  await graphRow(page, 'Rest a little').click({ modifiers: ['Control'] });
  await expect(details).toContainText('Includes both commits');
  await details.getByRole('button', { name: 'Show changes in list.ts' }).click();
  await expect(preview(page, 'src/list.ts').getByRole('button')).toHaveText('2 more changed lines');
  expect(await places(page, 'src/list.ts')).toEqual(LIST);

  // Each commit's own edit.
  await details.getByRole('radio', { name: 'Individual edits', exact: true }).click();
  await details.getByRole('button', { name: 'Show changes in list.ts' }).click();
  await expect(preview(page, 'src/list.ts').getByRole('button')).toHaveText('2 more changed lines');

  // A tab that compares two branches, by their names.
  const compare = async () => {
    await page.getByRole('tab', { name: 'All', exact: true }).click();
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    await tree.getByRole('treeitem', { name: /^start/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Compare with main', exact: true }).click();
    await page.getByRole('radio', { name: 'Direct difference' }).click();
    const changes = page.getByRole('complementary', { name: 'Changes', exact: true });
    await changes.getByRole('button', { name: 'Show changes in list.ts' }).click();
  };
  await compare();
  const more = preview(page, 'src/list.ts').getByRole('button');
  await expect(more).toHaveText('2 more changed lines');
  expect((await places(page, 'src/list.ts')).map((lines) => lines.length)).toEqual([2, 2, 2]);
  // A name can come to mean another commit: the preview is of what it is now, in a new tab as well.
  appendFileSync(join(repo, 'src/list.ts'), 'last\n');
  git(repo, 'commit', '-q', '-m', 'Add a last item', '--', 'src/list.ts');
  await expect(more).toHaveText('3 more changed lines');
  await page.getByRole('tab', { selected: true }).focus();
  await page.keyboard.press('Delete');
  await expect(more).toHaveCount(0);
  await compare();
  await expect(more).toHaveText('3 more changed lines');
});

test('a preview opened at the end of the list comes into view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.goto(harnessUrl({ repo: kindsRepo() }));
  await graphRow(page, CHANGE).click();
  await row(page, 'list.ts').scrollIntoViewIfNeeded();
  await row(page, 'list.ts').focus();
  await page.keyboard.press('ArrowRight');
  await expect(preview(page, 'src/list.ts').getByRole('button')).toBeInViewport({ ratio: 1 });
  await expect(row(page, 'list.ts')).toBeInViewport({ ratio: 1 });
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`its texts stand out from what is behind them (${theme})`, async ({ page }) => {
    await page.goto(harnessUrl({ repo: kindsRepo(), theme }));
    await graphRow(page, CHANGE).click();
    for (const name of ['block.ts', 'list.ts', 'tabs.ts'])
      await page.getByRole('button', { name: `Show changes in ${name}` }).click();
    const list = preview(page, 'src/list.ts');
    await expect(list.getByRole('button')).toHaveText('2 more changed lines');
    await expect(preview(page, 'src/tabs.ts')).toContainText('Only whitespace');
    for (const path of ['src/block.ts', 'src/list.ts', 'src/tabs.ts'])
      expect(await lowContrast(preview(page, path))).toEqual([]);
  });
