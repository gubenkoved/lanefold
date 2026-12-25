import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow, historyEditor } from './support';

/*
 * One name and one icon for one thing, wherever it is met; and names of branches as they are
 * written, also where a heading is in capitals.
 */

test.use({ viewport: { width: 1440, height: 760 } });

/** As it reads on screen, capitals included. */
const reading = { useInnerText: true };

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

test('headings in capitals leave the names in them as they are written', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  const mixed = 'Fix/Search-Box';
  git(repo, 'branch', mixed, 'feature/search');
  await open(page, repo);
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: 'Branches', exact: true }).click();
  const view = page.getByRole('tabpanel');
  await view.getByRole('button', { name: /^Compared with .* Compare with another branch$/ }).click();
  await page.getByRole('dialog').getByRole('combobox').fill(mixed);
  await page.keyboard.press('Enter');
  const heading = view.getByRole('button', { name: `Sort by vs. ${mixed}` });
  await expect(heading).toHaveText(`VS. ${mixed}`, reading);
  await view.getByRole('option', { name: /^feature\/login,/ }).click();
  await expect(view.getByRole('heading', { name: /^Compared with/ })).toHaveText(
    `COMPARED WITH ${mixed}`,
    reading,
  );
  await view.getByRole('button', { name: /^Status compared with/ }).click();
  await expect(page.getByRole('menu').getByText('Compared with')).toHaveText(
    `COMPARED WITH ${mixed}`,
    reading,
  );
  await page.keyboard.press('Escape');

  const args = JSON.stringify({ repoId: repo, a: 'main', b: mixed });
  await page.request.get(debugUrl(page, 'command', { command: 'openCompare', args }));
  await expect(view.getByText('Only in').first()).toHaveText(`ONLY IN ${mixed}`, reading);
  await view.getByRole('radio', { name: 'As a rewrite' }).click();
  await expect(view.getByText('After ·')).toHaveText(`AFTER · ${mixed}`, reading);
});

test('Undo and Redo have the same icons in the history editor as in the top bar', async ({ page }) => {
  await open(page, copyDemo({ stash: true }));
  await graphRow(page, 'Improve README').click();
  await page.keyboard.press('F2');
  const editor = historyEditor(page);
  for (const [name, elsewhere] of [
    ['Undo', 'Nothing to undo'],
    ['Redo', 'Nothing to redo'],
  ] as const) {
    const icon = (button: ReturnType<Page['getByRole']>) =>
      button.locator('.codicon').evaluate((element) => {
        const { getComputedStyle } = globalThis as unknown as {
          getComputedStyle(element: unknown, part?: string): { content: string; transform: string };
        };
        return [getComputedStyle(element, '::before').content, getComputedStyle(element).transform];
      });
    expect(await icon(editor.getByRole('button', { name, exact: true }))).toEqual(
      await icon(page.getByRole('banner').getByRole('button', { name: elsewhere })),
    );
  }
});
