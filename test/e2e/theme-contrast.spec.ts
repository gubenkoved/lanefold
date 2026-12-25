import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { fixtureDir, harnessUrl } from './paths';
import { copyDemo, git, graphRow, historyEditor, openReview, planRow } from './support';
import { setTheme } from './themes';

/**
 * Themes whose own colors are too weak in places: greys and hints (Dark 2026), a strong selection
 * color under labels (Light+), and most of the text (Solarized Light).
 */
const THEMES = ['dark-2026', 'light-plus', 'solarized-light'] as const;

test.use({ reducedMotion: 'reduce' });

/** Every text, hint and icon in `area` can be read, authors' initials too. */
async function reads(area: Locator, state: string): Promise<void> {
  await expect.poll(() => lowContrast(area, 4.5, { hidden: true, icons: true }), state).toEqual([]);
}

for (const theme of THEMES) {
  test(`labels, handles and icons read on selected commits of the history editor (${theme})`, async ({
    page,
  }) => {
    await page.goto(harnessUrl({ repo: copyDemo({ stash: true }), theme }));
    await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit history' }).hover();
    await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
    const list = historyEditor(page).getByRole('listbox');
    await planRow(page, 'Update dependencies').click();
    await page.keyboard.press('f');
    await planRow(page, 'Add dark mode toggle').click();
    await page.keyboard.press('d');
    await planRow(page, 'Update dependencies').click({ modifiers: ['Shift'] });
    await expect(list.getByRole('option', { selected: true })).toHaveCount(3);
    await reads(list, 'the list has the focus');
    await historyEditor(page)
      .getByRole('tab', { name: /^Result/ })
      .focus();
    await reads(list, 'the focus is elsewhere');
    await reads(historyEditor(page), 'the rest of the editor');
  });

  test(`the log reads: hints, rows pointed at and selected, and commits a search leaves out (${theme})`, async ({
    page,
  }) => {
    await page.goto(harnessUrl({ repo: copyDemo(), theme }));
    await graphRow(page, 'Update dependencies').click();
    await graphRow(page, 'Improve README').hover({ position: { x: 300, y: 10 } });
    await reads(page.locator('#root'), 'a commit selected, another pointed at');
    const box = page.getByRole('textbox', { name: 'Search commits' });
    await box.fill('search');
    await expect(graphRow(page, 'Improve README')).toHaveClass(/dim/);
    await expect(graphRow(page, 'Debounce search requests')).not.toHaveClass(/dim/);
    await reads(page.locator('#root'), 'a search');
    await graphRow(page, 'Debounce search requests').click();
    await reads(page.locator('#root'), 'a match selected');
    await box.focus();
    await reads(page.locator('#root'), 'a match selected, the focus back in the search box');
  });

  test(`a review reads, also while it prepares (${theme})`, async ({ page }) => {
    const repo = copyDemo({ stash: true });
    await page.goto(harnessUrl({ repo, theme }));
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    const sheet = await openReview(page, repo, { kind: 'merge', source: 'feature/search', strategy: 'auto' });
    await reads(sheet, 'ready');
    // As it is for a moment after every choice.
    await sheet.locator('[data-busy]').evaluate((body) => body.setAttribute('data-busy', 'true'));
    await reads(sheet, 'preparing');
  });

  test(`changed files and conflicts read (${theme})`, async ({ page }) => {
    const repo = join(fixtureDir('contrast'), 'fabric');
    mkdirSync(join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    const files = ['src/index.ts', 'src/types.ts', 'src/store.ts'];
    const commit = (who: string) => {
      for (const file of files) writeFileSync(join(repo, file), `${who}\n`);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', `Write as ${who}`);
    };
    commit('base');
    git(repo, 'checkout', '-q', '-b', 'side');
    commit('side');
    git(repo, 'checkout', '-q', 'main');
    commit('main');
    expect(() => git(repo, 'merge', 'side')).toThrow();
    writeFileSync(join(repo, 'src/index.ts'), 'settled\n');
    writeFileSync(join(repo, 'src/new.ts'), 'new\n');
    git(repo, 'add', 'src/index.ts');
    writeFileSync(join(repo, 'src/loose.ts'), 'loose\n');
    git(repo, 'add', 'src/new.ts');
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Uncommitted changes').click();
    await expect(page.getByText('loose.ts')).toBeVisible();
    await reads(page.locator('#root'), 'conflicts, and files of every kind');
  });
}

/** What the page sets of its own over the theme's colors. */
const own = (page: Page) => page.locator('body').getAttribute('style');

test('colors are kept readable in the theme switched to, and none of them stays for the next', async ({
  page,
}) => {
  await page.goto(harnessUrl({ repo: copyDemo(), theme: 'dark-2026' }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  // Colors on their way from one theme to the other are measured where they arrive.
  await page.addStyleTag({ content: '* { transition: none !important; }' });
  const first = await own(page);
  expect(first).not.toContain('--lf-primary-bg');
  await setTheme(page, 'solarized-light');
  await expect.poll(() => own(page)).toContain('--lf-primary-bg');
  await reads(page.locator('#root'), 'switched to Solarized Light');
  await setTheme(page, 'dark-2026');
  await reads(page.locator('#root'), 'back in Dark 2026');
  await expect.poll(() => own(page)).toBe(first);
});
