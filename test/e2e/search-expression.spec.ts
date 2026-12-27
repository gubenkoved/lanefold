import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { chooseSearchMode, copyDemo, git, graphRow, graphRows, searchStatus } from './support';

async function open(page: Page) {
  const repo = copyDemo({ stash: true });
  for (const subject of ['Cedar one', 'Cedar draft', 'Maple draft', 'Maple AND oak']) {
    git(repo, 'commit', '--allow-empty', '-qm', subject);
  }
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Maple AND oak')).toBeVisible();
  return page.getByRole('textbox', { name: /Search commits/ });
}

test('nested conditions filter rows and only unquoted operators receive syntax colors', async ({ page }) => {
  const input = await open(page);
  const layer = input.locator('xpath=..').locator('[data-syntax]');
  const query = '(message:Cedar OR message:"Maple AND oak") AND NOT message:draft';
  await input.fill(query);
  await expect(layer).toHaveText(query);
  await expect(layer.locator('[data-part="operator"]')).toHaveText(['(', 'OR', ')', 'AND', 'NOT']);
  await expect(layer.locator('[data-part="field"]')).toHaveCount(3);
  await expect(searchStatus(page)).toHaveText('2');
  await chooseSearchMode(page, 'Filter');
  await expect(graphRows(page)).toHaveCount(2);
  await expect(graphRow(page, 'Cedar one')).toBeVisible();
  await expect(graphRow(page, 'Maple AND oak')).toBeVisible();
  await input.fill('message:Cedar OR message:Maple AND NOT message:draft');
  await expect(graphRows(page)).toHaveCount(3);
  await expect(graphRow(page, 'Cedar draft')).toBeVisible();
  await input.fill('message:Maple AND "AND"');
  await expect(graphRows(page)).toHaveCount(1);
  await expect(graphRow(page, 'Maple AND oak')).toBeVisible();
  await expect(layer.locator('[data-part="operator"]')).toHaveText(['AND']);
});

test('unfinished expressions are editable and show details only on demand', async ({ page }) => {
  const input = await open(page);
  const query = '(message:Cedar OR message:Maple';
  await input.fill(query);
  await expect(input).toHaveAccessibleDescription(/closing parenthesis/);
  await expect(page.getByRole('note')).toBeHidden();
  await expect(input).toBeFocused();
  await input.press('End');
  await page.keyboard.type(')');
  await expect(searchStatus(page)).toHaveText('4');
  await page.keyboard.type(' AND');
  await expect(input).toHaveAccessibleDescription(/after AND/);
  await expect(input).toBeFocused();
  await page.keyboard.type(' NOT message:draft');
  await expect(searchStatus(page)).toHaveText('2');
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveValue(query + ') AND NOT message:draft');
});

test('the operator reference inserts a group and completes a field inside it', async ({ page }) => {
  const input = await open(page);
  const tips = page.getByRole('group', { name: 'Search operators' });
  await input.fill('message:Cedar');
  await input.press('End');
  await input.press('Control+Space');
  await tips.getByRole('button', { name: /^OR / }).click();
  await expect(input).toHaveValue('message:Cedar OR ');
  await input.press('Control+Space');
  await tips.getByRole('button', { name: /Group searches/ }).click();
  await expect(input).toHaveValue('message:Cedar OR ()');
  await page.keyboard.type('branch:mai');
  await tips.getByRole('button', { name: /branch:main/ }).click();
  await expect(input).toHaveValue('message:Cedar OR (branch:main)');
  await page.keyboard.type(' AND message:Maple');
  await expect(input).toHaveValue('message:Cedar OR (branch:main AND message:Maple)');
  await expect(searchStatus(page)).toHaveText('4');
});
