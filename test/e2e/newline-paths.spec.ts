import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, gitRaw, graphRow } from './support';

test.skip(process.platform === 'win32', 'Windows disallows control characters in file names.');
test.use({ permissions: ['clipboard-read', 'clipboard-write'], reducedMotion: 'reduce' });

const name = (separator: string) => 'first' + separator + 'second.txt';
const separators = [
  ' ',
  '\\n',
  '\n',
  '\n'.repeat(3),
  '\n'.repeat(4),
  '\n'.repeat(5),
  '\r',
  '\r\n',
  '\t\t',
  '\r\r\r\n\r\n',
];
const clipboard = (page: Page) =>
  page.evaluate(() =>
    (
      globalThis as unknown as { navigator: { clipboard: { readText(): Promise<string> } } }
    ).navigator.clipboard.readText(),
  );

async function open(page: Page) {
  const repo = copyDemo({ stash: 'including untracked' });
  for (const sep of separators) writeFileSync(join(repo, name(sep)), JSON.stringify(sep));
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Uncommitted changes').click();
  const pane = page.getByRole('complementary', { name: 'Commit details' });
  const rows = pane.getByRole('listitem').filter({ hasText: 'first' });
  await expect(rows).toHaveCount(separators.length);
  return { repo, pane, rows };
}

test('line feed counts distinguish rows while Copy path and Stage use the original name', async ({
  page,
}) => {
  const { repo, rows } = await open(page);
  for (const [label, code] of [
    ['line feed', 'LF'],
    ['3 line feeds', 'LF3'],
    ['4 line feeds', 'LF4'],
    ['5 line feeds', 'LF5'],
    ['carriage return', 'CR'],
    ['carriage return and line feed', 'CRLF'],
    ['2 tabs', 'TAB2'],
    ['2 carriage returns', 'CR2'],
    ['2 carriage return and line feed pairs', 'CRLF2'],
  ] as const) {
    const badge = rows.getByTitle(label, { exact: true }).locator('[aria-hidden="true"]');
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText(code);
  }
  await expect(rows.getByText(name(' '), { exact: true })).toBeVisible();
  await expect(rows.getByText(name('\\n'), { exact: true })).toBeVisible();
  const heights = await rows.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);

  const row = rows.filter({ hasText: '5 line feeds' });
  await row.locator('[data-main]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy path', exact: true }).click();
  const selected = name('\n'.repeat(5));
  await expect.poll(() => clipboard(page)).toBe(selected);
  await row.hover();
  await row.getByRole('button', { name: 'Stage first (5 line feeds) second.txt' }).click();
  await expect.poll(() => gitRaw(repo, 'diff', '--cached', '--name-only', '-z')).toBe(selected + '\0');
});

test('Clean and Delete identify the exact path and Undo restores only the selected file', async ({
  page,
}) => {
  const { repo, pane, rows } = await open(page);
  await pane.getByRole('button', { name: 'Clean…' }).click();
  const sheet = page.locator('[data-operation-sheet]');
  const list = sheet.getByRole('list', { name: 'What is deleted' });
  await expect(list.getByTitle('3 line feeds', { exact: true })).toBeVisible();
  await expect(list.getByTitle('2 tabs', { exact: true })).toBeVisible();
  await expect(list.getByTitle('carriage return', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  const target = rows.filter({ hasText: '3 line feeds' });
  await target.locator('[data-main]').press('Shift+F10');
  await page
    .getByRole('menu', { name: 'first (3 line feeds) second.txt' })
    .getByRole('menuitem', { name: 'Delete file…' })
    .click();
  await expect(sheet).toHaveAccessibleName('Discard changes to first (3 line feeds) second.txt');
  await expect(sheet.getByRole('heading').getByTitle('3 line feeds', { exact: true })).toBeVisible();
  await sheet.getByRole('button', { name: 'Copy', exact: true }).click();
  const selected = name('\n'.repeat(3));
  await expect.poll(() => clipboard(page)).toContain(selected);
  await sheet.locator('[data-primary]').click();
  await expect.poll(() => existsSync(join(repo, selected))).toBe(false);
  for (const sep of separators) {
    if (name(sep) !== selected) expect(readFileSync(join(repo, name(sep)), 'utf8')).toBe(JSON.stringify(sep));
  }
  await page.getByRole('status').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => existsSync(join(repo, selected))).toBe(true);
  expect(readFileSync(join(repo, selected), 'utf8')).toBe(JSON.stringify('\n'.repeat(3)));
});
