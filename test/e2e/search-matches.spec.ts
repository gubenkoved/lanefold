import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { chooseSearchMode, copyDemo, fileButton, git, graphRow, graphRows, hoverCommit } from './support';

/*
 * Where a search matched: marked in what the rows and the details show, and quoted after the
 * subject where a row does not show it.
 */

test.use({ viewport: { width: 1280, height: 620 }, reducedMotion: 'reduce' });

const LONG = 'Keep the settings of every panel that was ever opened in this window when it reloads telemetry';
const filler = Array.from({ length: 40 }, (_, i) => `${i + 1}. Another reason for this change.`).join('\n');

/** The demo with commits that have a word in each of the places a search looks in. */
function telemetry(): string {
  const repo = copyDemo({ stash: true });
  const commit = (file: string, content: string, subject: string, body?: string, author?: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
    git(repo, 'add', '--', file);
    const from = author
      ? ['-c', `user.name=${author.split('|')[0]}`, '-c', `user.email=${author.split('|')[1]}`]
      : [];
    git(repo, ...from, 'commit', '-q', '-m', subject, ...(body ? ['-m', body] : []));
  };
  commit('src/report.ts', 'export const report = 1;\n', 'Report Telemetry from the client');
  commit(
    'src/upload.ts',
    'export const uploadQueue = [];\n',
    'Batch the uploads',
    'Requests went out one by one.\n\nThe telemetry queue sends them together now.',
  );
  commit('docs/panel.md', 'Panels\n', LONG);
  commit(
    'src/telemetry/client.ts',
    'export {};\n',
    'Move the client',
    undefined,
    'Zoe Zed|zoe@telemetry.dev',
  );
  commit(
    'docs/why.md',
    'Why\n',
    'Explain at length',
    `${filler}\nIt is the telemetry that needs it.\n${filler}`,
  );
  git(repo, 'branch', 'spike/telemetry', 'HEAD~4');
  return repo;
}

// A narrow row can shorten the words before the match. The rest of the subject stays intact.
const reportRow = (page: Page) => graphRow(page, 'Telemetry from the client');
const searchBox = (page: Page) => page.getByRole('textbox', { name: /Search commits/ });
const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });
const marks = (within: Locator) => within.locator('mark');
const background = (element: Locator) =>
  element.evaluate(
    (node) =>
      (
        globalThis as unknown as { getComputedStyle(node: unknown): { backgroundColor: string } }
      ).getComputedStyle(node).backgroundColor,
  );

async function search(page: Page, text: string, mode: 'Highlight' | 'Filter', repo = telemetry()) {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Explain at length')).toBeVisible();
  await searchBox(page).fill(text);
  await chooseSearchMode(page, mode);
}

test('a match in the subject is marked there, one in the description is quoted after it', async ({
  page,
}) => {
  await search(page, 'message:telemetry', 'Filter');
  await expect(graphRows(page)).toHaveCount(4);

  const subject = reportRow(page);
  await expect(marks(subject)).toHaveText(['Telemetry']);
  await expect(subject).not.toContainText('Description:');

  // The quote says where it is from, in words too, and joins the lines around the match.
  const quoted = graphRow(page, 'Batch the uploads');
  await expect(quoted).toContainText('Description: The telemetry queue sends them together now.');
  await expect(marks(quoted)).toHaveText(['telemetry']);

  // The commit's pop-up marks the same words, and opens on the quote as on the subject.
  const card = page.getByRole('tooltip');
  await hoverCommit(page, 'Batch the uploads');
  await expect(marks(card)).toHaveText(['telemetry']);
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);
  await marks(quoted).hover();
  await expect(marks(card)).toHaveText(['telemetry']);
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);

  // On the selected row the mark is solid, and the details mark the same words.
  const soft = await background(marks(subject));
  await quoted.click();
  await expect.poll(() => background(marks(quoted))).not.toBe(soft);
  await expect(details(page).getByRole('heading', { name: 'Batch the uploads' })).toBeVisible();
  await expect(marks(details(page))).toHaveText(['telemetry']);
  await expect(marks(details(page))).toBeInViewport({ ratio: 1 });

  // Without the search, nothing is marked.
  await searchBox(page).fill('');
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await expect(marks(page.getByRole('tabpanel'))).toHaveCount(0);
  await expect(graphRow(page, 'Batch the uploads')).not.toContainText('Description:');
});

test('Highlight dims the other commits and marks the matches, without bold subjects', async ({ page }) => {
  await search(page, 'message:telemetry', 'Highlight');
  const row = reportRow(page);
  await expect(marks(row)).toHaveText(['Telemetry']);
  await expect(row.locator('[class*="subject"]')).toHaveCSS('font-weight', '400');
  await expect(marks(graphRow(page, 'Move the client'))).toHaveCount(0);
  await expect(graphRow(page, 'Move the client')).toHaveClass(/dim/);
});

test('the match in a subject too long for its row stays in sight, and the subject reads whole', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 620 });
  await search(page, 'message:telemetry', 'Filter');
  await expect(graphRows(page)).toHaveCount(4);
  const row = graphRow(page, 'Keep the settings');
  const mark = marks(row);
  await expect(mark).toHaveText(['telemetry']);
  await expect(mark).toBeInViewport({ ratio: 1 });
  // Measure both edges in one frame: the graph can replace the row between reads.
  const overflow = await mark.evaluate((element) => {
    const cell = element.closest('[class*="subject"]')!;
    return element.getBoundingClientRect().right - cell.getBoundingClientRect().right;
  });
  expect(overflow).toBeLessThanOrEqual(0.5);
  // What is cut is read out all the same; the ellipsis is not.
  const read = await row.locator('[class*="subject"]').evaluate((element) => {
    const copy = element.cloneNode(true) as typeof element;
    for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
    return copy.textContent;
  });
  expect(read).toBe(LONG);
});

test('files, changed lines, addresses, branches and hashes show where they match', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 620 });
  const repo = telemetry();
  await search(page, 'file:src/telemetry', 'Filter', repo);
  await expect(graphRows(page)).toHaveCount(1);
  const moved = graphRow(page, 'Move the client');
  await expect(moved).toContainText('File: src/telemetry/client.ts');
  await expect(marks(moved)).toHaveText(['src/telemetry']);
  await moved.click();
  const pane = details(page);
  await expect(marks(fileButton(pane, /client\.ts/))).toHaveText(['src/telemetry']);

  // The line that matches, in the row and under its file.
  await searchBox(page).fill('changed:uploadQueue');
  const line = graphRow(page, 'Batch the uploads');
  await expect(line).toContainText('Added line in src/upload.ts: export const uploadQueue = [];');
  await expect(marks(line)).toHaveText(['uploadQueue']);
  await line.click();
  await expect(pane.getByRole('listitem').filter({ hasText: 'upload.ts' })).toContainText(
    'Added line: export const uploadQueue = [];',
  );
  await expect(marks(pane)).toHaveText(['uploadQueue']);

  // A name shows in its column; an address is quoted, and stands in for the name in the details.
  await searchBox(page).fill('author:zoe');
  await expect(marks(moved)).toHaveText(['Zoe']);
  await searchBox(page).fill('author:telemetry.dev');
  await expect(moved).toContainText('Author’s email: zoe@telemetry.dev');
  await expect(marks(moved)).toHaveText(['telemetry.dev']);
  await moved.click();
  await expect(marks(pane)).toHaveText(['telemetry.dev']);

  // A branch, by its own name: marked on its label, here and in the details.
  await searchBox(page).fill('spike/telemetry');
  const reported = reportRow(page);
  await expect(reported.locator('[class*="pillFound"]')).toHaveText(['spike/telemetry']);
  await reported.click();
  await expect(marks(pane)).toHaveText(['spike/telemetry']);

  const sha = git(repo, 'rev-parse', 'HEAD~3');
  await searchBox(page).fill(sha.slice(0, 7));
  await expect(marks(line)).toHaveText([sha.slice(0, 7)]);
  await line.click();
  await expect(marks(pane)).toHaveText([sha.slice(0, 7)]);
});

test('a long description opens at the first match, folded and shown whole', async ({ page }) => {
  await search(page, 'message:telemetry', 'Filter');
  await graphRow(page, 'Explain at length').click();
  const pane = details(page);
  const more = pane.getByRole('button', { name: /^Show \d+ more lines$/ });
  await expect(more).toBeVisible();
  await expect(marks(pane)).toBeInViewport({ ratio: 1 });
  await more.click();
  await expect(pane.getByRole('button', { name: 'Show less' })).toBeAttached();
  await expect(marks(pane)).toBeInViewport({ ratio: 1 });

  // So does the next commit selected, and this one when it is come back to.
  await reportRow(page).click();
  await expect(pane.getByRole('heading', { name: 'Report Telemetry' })).toBeVisible();
  await graphRow(page, 'Explain at length').click();
  await expect(marks(pane)).toHaveText(['telemetry']);
  await expect(marks(pane)).toBeInViewport({ ratio: 1 });

  // Without the search it opens at its start again.
  await pane.getByRole('button', { name: 'Show less' }).click();
  await searchBox(page).fill('');
  await expect(marks(pane)).toHaveCount(0);
  await expect(pane.getByText('1. Another reason for this change.').first()).toBeInViewport();
  await expect
    .poll(() =>
      pane
        .locator('pre')
        .first()
        .evaluate((pre) => pre.scrollTop),
    )
    .toBe(0);
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`matches are readable in ${theme}`, async ({ page }) => {
    await page.goto(harnessUrl({ repo: telemetry(), theme }));
    await searchBox(page).fill('telemetry');
    await chooseSearchMode(page, 'Filter');
    const quoted = graphRow(page, 'Batch the uploads');
    await expect(marks(quoted)).toHaveText(['telemetry']);
    await quoted.click();
    await expect(marks(details(page))).toHaveText(['telemetry']);
    await page.mouse.move(2, 2);
    const reported = reportRow(page);
    await expect(marks(reported)).toHaveText(['Telemetry']);
    for (const row of [quoted, reported]) await expect.poll(() => lowContrast(row)).toEqual([]);
    await expect.poll(() => lowContrast(details(page).locator('pre').first())).toEqual([]);
    // Focus elsewhere: the selected row's marks are as in the others.
    await searchBox(page).focus();
    await expect.poll(() => lowContrast(quoted.locator('[class*="message"]'))).toEqual([]);
  });

test('a search over all repositories shows where it matched in each', async ({ page }) => {
  const aurora = telemetry();
  const nimbus = join(dirname(aurora), 'nimbus');
  execFileSync('git', ['init', '-q', '-b', 'main', nimbus]);
  writeFileSync(join(nimbus, 'log.go'), 'package log\n');
  git(nimbus, 'add', '-A');
  git(nimbus, 'commit', '-q', '-m', 'Log slow requests', '-m', 'So that telemetry has them.');

  const params = new URLSearchParams({ theme: 'dark-modern', session: randomUUID() });
  for (const repo of [aurora, nimbus]) params.append('repo', repo);
  await page.goto(`/?${params.toString()}`);
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();
  await searchBox(page).fill('message:telemetry');
  await chooseSearchMode(page, 'Filter');
  await expect(graphRow(page, 'Log slow requests')).toContainText('Description: So that telemetry has them.');
  await expect(graphRow(page, 'Batch the uploads')).toContainText('Description: The telemetry queue');
  await graphRow(page, 'Log slow requests').click();
  await expect(marks(details(page))).toHaveText(['telemetry']);
});
