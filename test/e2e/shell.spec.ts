import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { harnessUrl } from './paths';
import { branchButton, copyDemo, debugUrl, git, graphRow, openedDiffs, repoButton } from './support';

for (const theme of ['dark-modern', 'light-modern', 'dark-hc']) {
  test(`shell renders the repository, views and console (${theme})`, async ({ page }, testInfo) => {
    await page.goto(harnessUrl({ theme }));

    // The top bar names the repository and its checked-out branch.
    await expect(repoButton(page)).toHaveText('aurora');
    await expect(branchButton(page)).toHaveText('main');

    // Default views plus the console.
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');

    // The console lists the commands the backend ran to load the repository.
    await page.getByRole('tab', { name: /Console/ }).click();
    await page.getByRole('button', { name: /All commands/ }).click();
    const symbolicRef = page.getByRole('button', { name: /symbolic-ref/ }).first();
    await expect(symbolicRef).toBeVisible();
    await symbolicRef.click();
    await expect(page.getByRole('button', { name: 'Copy command' })).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath(`shell-${theme}.png`) });
  });
}

for (const theme of ['dark-modern', 'light-modern']) {
  test(`repository and branch stay centered when scrolling Statistics (${theme})`, async ({ page }) => {
    await page.goto(harnessUrl({ theme }));
    const checkInsets = async () => {
      const bar = (await page.getByRole('banner').boundingBox())!;
      expect(bar.y).toBe(0);
      for (const button of [repoButton(page), branchButton(page)]) {
        const box = (await button.boundingBox())!;
        // The bottom hairline is outside the space shared by the controls.
        expect(box.y).toBe(bar.height - 1 - box.y - box.height);
        expect(box.y).toBeGreaterThanOrEqual(5);
      }
    };
    await expect(branchButton(page)).toBeVisible();
    await checkInsets();
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: /Statistics/ }).click();
    const files = page.getByRole('listbox', { name: 'Files changed most often' });
    await files.press('End');
    await expect(files.getByRole('option').last()).toBeInViewport();
    await checkInsets();
  });
}

test('views can be added, reordered by keyboard and closed', async ({ page }) => {
  await page.goto(harnessUrl());
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Local branches/ }).click();
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(4);
  const local = page.getByRole('tab', { name: /Local/ });
  await expect(local).toHaveAttribute('aria-selected', 'true');

  // Alt+Left moves the focused tab.
  await local.focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(tabs.nth(1)).toContainText('Local');

  await page.keyboard.press('Delete');
  await expect(tabs).toHaveCount(3);
});

test('views are named after what they show, and no two tabs are alike', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  const tabs = page.getByRole('tab');
  // The current branch's view is named after the branch.
  await expect(tabs).toHaveText(['All', 'main', 'Console']);

  // Asking for a view that is open shows that one.
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Current branch/ }).click();
  await expect(tabs).toHaveText(['All', 'main', 'Console']);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

  // A copy is numbered.
  await tabs.nth(0).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(tabs).toHaveText(['All', 'main', 'All 2', 'Console']);

  // The name follows the branch checked out.
  git(repo, 'checkout', '-q', 'feature/login');
  await expect(tabs.nth(1)).toHaveText('feature/login');
});

test('pickers work from the keyboard: typing filters, Enter chooses, Escape gives focus back', async ({
  page,
}) => {
  await page.goto(harnessUrl());
  await graphRow(page, 'Update dependencies').click();
  const newView = page.getByRole('button', { name: 'New view' });
  await newView.click();
  await page.getByRole('menuitem', { name: /Branch or tag/ }).click();
  const picker = page.getByRole('dialog', { name: 'Show history of' });
  const search = picker.getByRole('combobox');
  await expect(search).toBeFocused();
  // Escape closes it, and focus goes back to what opened it.
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(newView).toBeFocused();

  // Escape closes it wherever focus is, before the view there sees the key (the graph would
  // drop its selection).
  await newView.click();
  await page.getByRole('menuitem', { name: /Branch or tag/ }).click();
  await expect(search).toBeFocused();
  await page.getByRole('tabpanel').getByRole('grid').focus();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(graphRow(page, 'Update dependencies')).toHaveAttribute('aria-selected', 'true');

  await newView.click();
  await page.getByRole('menuitem', { name: /Branch or tag/ }).click();
  await expect(search).toBeFocused();
  await page.keyboard.type('login');
  await expect(picker.getByRole('option').first()).toHaveText(/^feature\/login/);
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();
  await expect(page.getByRole('tab', { name: 'feature/login' })).toHaveAttribute('aria-selected', 'true');
});

test('a list of thousands of branches draws the first ones, and the rest as it scrolls', async ({ page }) => {
  const repo = copyDemo();
  const names = Array.from({ length: 3000 }, (_, i) => `many/${String(i).padStart(4, '0')}`);
  execFileSync('git', ['-C', repo, 'update-ref', '--stdin'], {
    input: names.map((name) => `create refs/heads/${name} main\n`).join(''),
  });
  await page.goto(harnessUrl({ repo }));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Branch or tag/ }).click();
  const picker = page.getByRole('dialog', { name: 'Show history of' });
  const options = picker.getByRole('option');
  const first = await options.count();
  expect(first).toBeLessThan(200);
  // It says how many there are all the same.
  expect(Number(await options.first().getAttribute('aria-setsize'))).toBeGreaterThan(3000);

  await picker.getByRole('listbox').hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => options.count()).toBeGreaterThan(first);
  // The keys go on past what is drawn, and typing finds any of them.
  for (let i = 0; i < 20; i++) await page.keyboard.press('PageDown');
  await expect(picker.locator('[data-active="true"]')).toBeInViewport();
  await page.keyboard.type('many 2987');
  await expect(options).toHaveCount(1);
  await expect(options).toContainText('many/2987');
});

test('a comparison is set up from the keyboard', async ({ page }) => {
  await page.goto(harnessUrl());
  // A comparison starts from the current branch (from HEAD while that is not known yet).
  await expect(branchButton(page)).toHaveText('main');
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /Compare branches/ }).click();

  // The side still to choose has focus: Enter opens its list, Escape comes back to it.
  const to = page.getByRole('button', { name: 'Compare to: Choose…' });
  await expect(to).toBeFocused();
  await page.keyboard.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Compare to' });
  await expect(picker.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(to).toBeFocused();

  await page.keyboard.press('Enter');
  await page.keyboard.type('feature/search');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'main compared with feature/search' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Compare to: feature/search' })).toBeFocused();

  // What is compared is one Tab stop: the arrow keys change it.
  const kinds = page.getByRole('radiogroup', { name: 'Comparison' });
  await kinds.getByRole('radio', { name: 'Since common ancestor' }).focus();
  await page.keyboard.press('ArrowRight');
  const direct = kinds.getByRole('radio', { name: 'Direct difference' });
  await expect(direct).toBeFocused();
  await expect(direct).toHaveAttribute('aria-checked', 'true');
});

test('a toast stays clear of the commit box, so committing again is in reach', async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 700 });
  await page.goto(harnessUrl({ repo: copyDemo() }));
  await graphRow(page, 'Uncommitted changes').click();
  const box = page.getByRole('form', { name: 'Commit' });
  await box.getByRole('textbox', { name: 'Commit message' }).fill('Add notes');
  await box.getByRole('textbox', { name: 'Commit message' }).press('Control+Enter');
  const status = page.getByRole('status');
  await expect(status.getByRole('button', { name: 'Undo' })).toBeVisible();
  const toast = status.locator(':scope > *').first();
  await expect
    .poll(async () => {
      const [over, under] = await Promise.all([toast.boundingBox(), box.boundingBox()]);
      return !!over && !!under && over.y + over.height <= under.y;
    })
    .toBe(true);
});

test('the app never scrolls as a whole', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(harnessUrl());
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  // Something a few pixels past the window's edge (a splitter's grip did) let focus shift it all.
  const scrolled = await page.locator('#root').evaluate((root) => {
    root.scrollTop = 50;
    root.scrollLeft = 50;
    return root.scrollTop + root.scrollLeft + root.closest('html')!.scrollTop;
  });
  expect(scrolled).toBe(0);
});

test('comparison graph tooltips and native diff titles describe the revisions in order', async ({ page }) => {
  const repoId = copyDemo();
  const a = 'feature/search';
  const b = 'main';
  const base = git(repoId, 'merge-base', a, b);
  await page.goto(harnessUrl({ repo: repoId }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const args = JSON.stringify({ repoId, a, b });
  expect((await page.request.get(debugUrl(page, 'command', { command: 'openCompare', args }))).status()).toBe(
    204,
  );
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByTitle('main tracks origin/main (1 ahead)', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Open all' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).map(({ title }) => title))
    .toEqual([`${base.slice(0, 8)} vs main`]);
});

test('comparison tabs keep both revisions and preserve a custom title', async ({ page }) => {
  const repoId = copyDemo();
  const a = 'release/2026-12-22/dashboard-refresh';
  const b = 'release/2026-12-22/search-filters';
  git(repoId, 'branch', a, 'main');
  git(repoId, 'branch', b, 'feature/search');
  await page.goto(harnessUrl({ repo: repoId }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const args = JSON.stringify({ repoId, a, b });
  expect((await page.request.get(debugUrl(page, 'command', { command: 'openCompare', args }))).status()).toBe(
    204,
  );
  const title = `${a} compared with ${b}`;
  const tab = page.getByRole('tab', { selected: true });
  await expect(tab).toHaveAccessibleName(title);
  await expect(tab).toHaveAttribute('title', title);
  await page.setViewportSize({ width: 320, height: 240 });
  await expect(tab).toBeInViewport({ ratio: 1 });
  await expect(tab.locator('.codicon-git-compare')).toHaveCount(0);
  await expect(tab.locator('svg[aria-hidden="true"]')).toBeInViewport({ ratio: 1 });
  for (const rev of [a, b]) {
    const label = tab.getByText(rev, { exact: true });
    await expect(label).toBeInViewport({ ratio: 1 });
    expect(await label.evaluate((el) => el.clientWidth)).toBeGreaterThan(30);
  }
  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(tab).toHaveAccessibleName(title + ' 2');
  await expect(tab.getByText('2', { exact: true })).toBeVisible();
  await tab.dblclick();
  const input = page.getByRole('textbox', { name: 'Tab name' });
  const custom = 'Review ↔ keep this text';
  await input.fill(custom);
  await input.press('Enter');
  await expect(tab).toHaveText(custom);
  await expect(tab.locator('svg')).toHaveCount(0);
});
