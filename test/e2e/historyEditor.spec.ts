import { expect, test, type Locator, type Page } from '@playwright/test';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, historyEditor, planRow, setAnimations } from './support';

// Rows glide to where a change puts them, unless motion is reduced: then they are at once where
// a drag measures them.
test.use({ reducedMotion: 'reduce' });

/** Opens the history editor on the last four commits of main (Polish dashboard layout selected). */
async function openEditor(page: Page, theme = 'dark-modern'): Promise<void> {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }), theme }));
  await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await expect(planRow(page, 'Polish dashboard layout')).toHaveAttribute('aria-selected', 'true');
}

/** Presses on a row and sends keys to the list in one go, before anything renders in between. */
async function clickThenKeys(row: Locator, ...keys: string[]): Promise<void> {
  await row.evaluate((element, pressed) => {
    // The test project has no DOM types: the page's own event classes, typed as far as needed.
    const page = globalThis as unknown as {
      PointerEvent: new (type: string, init: object) => unknown;
      KeyboardEvent: new (type: string, init: object) => unknown;
    };
    const list = element.closest('[role="listbox"]')!;
    element.dispatchEvent(
      new page.PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0 }),
    );
    for (const key of pressed) list.dispatchEvent(new page.KeyboardEvent('keydown', { key, bubbles: true }));
  }, keys);
}

/** The plan list's subjects with their actions, newest first ("Pick: Add dark mode toggle"). */
const arrangement = (page: Page) =>
  historyEditor(page)
    .getByRole('option')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')!.split(' · ')[0]));

/** Drags a row with the mouse to a point of another row (0 = its top edge, 1 = its bottom). */
async function dragRow(page: Page, from: Locator, to: Locator, at: number, alt = false): Promise<void> {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + 160, a.y + a.height / 2);
  await page.mouse.down();
  const y = b.y + b.height * at;
  for (let step = 1; step <= 8; step++)
    await page.mouse.move(a.x + 164, a.y + a.height / 2 + ((y - a.y - a.height / 2) * step) / 8);
  if (alt) await page.keyboard.down('Alt');
  await page.mouse.up();
  if (alt) await page.keyboard.up('Alt');
}

test('dragging moves commits between rows, and folds them into a commit dropped onto', async ({ page }) => {
  await openEditor(page);
  // Below "Update dependencies": "Add dark mode toggle" moves there.
  await dragRow(page, planRow(page, 'Add dark mode toggle'), planRow(page, 'Update dependencies'), 0.92);
  await expect
    .poll(() => arrangement(page))
    .toEqual([
      'Pick: Improve README',
      'Pick: Update dependencies',
      'Pick: Add dark mode toggle',
      'Pick: Polish dashboard layout',
    ]);
  // Onto "Update dependencies" with Alt: a fixup, keeping its message.
  await dragRow(
    page,
    planRow(page, 'Polish dashboard layout'),
    planRow(page, 'Update dependencies'),
    0.5,
    true,
  );
  await expect
    .poll(() => arrangement(page))
    .toEqual([
      'Pick: Improve README',
      'Fixup: Polish dashboard layout',
      'Pick: Update dependencies',
      'Pick: Add dark mode toggle',
    ]);
  await expect(historyEditor(page)).toContainText('4 commits');
  await expect(historyEditor(page).getByRole('tab', { name: /Result/ })).toContainText('3');
  // Onto "Improve README" without Alt: a squash, and the combined message opens.
  await dragRow(page, planRow(page, 'Add dark mode toggle'), planRow(page, 'Improve README'), 0.5);
  await expect(historyEditor(page).getByRole('textbox', { name: 'Commit message' })).toHaveValue(
    'Improve README\n\nAdd dark mode toggle',
  );
  // Each drop is one step of the editor's undo.
  await planRow(page, 'Improve README').click();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  await expect
    .poll(() => arrangement(page))
    .toEqual([
      'Pick: Add dark mode toggle',
      'Pick: Improve README',
      'Pick: Update dependencies',
      'Pick: Polish dashboard layout',
    ]);
});

test('older commits join the edit without losing what was arranged', async ({ page }) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await expect(historyEditor(page)).toContainText('3 commits');
  await planRow(page, 'Add dark mode toggle').click();
  await page.keyboard.press('d');

  // Named by the commit it adds (the one the edit starts after).
  await historyEditor(page)
    .getByRole('button', { name: /^Include [0-9a-f]{8}$/ })
    .click();
  await expect(historyEditor(page)).toContainText('4 commits');
  await expect
    .poll(() => arrangement(page))
    .toEqual([
      'Drop: Add dark mode toggle',
      'Pick: Improve README',
      'Pick: Update dependencies',
      'Pick: Polish dashboard layout',
    ]);
  // A merge can join too, with the commits it brought in: they come below, in a straight line.
  await historyEditor(page)
    .getByRole('button', { name: /^Include the merge [0-9a-f]{8}$/ })
    .click();
  await expect(historyEditor(page).getByTitle(/ commits and 1 merge become /)).toBeVisible();
  const wider = await arrangement(page);
  expect(wider.length).toBeGreaterThan(4);
  expect(wider.slice(0, 4)).toEqual([
    'Drop: Add dark mode toggle',
    'Pick: Improve README',
    'Pick: Update dependencies',
    'Pick: Polish dashboard layout',
  ]);
  // The list has the focus again, and its undo history still works.
  await page.keyboard.press('Control+z');
  await expect.poll(() => arrangement(page)).toContain('Pick: Add dark mode toggle');
  await expect(historyEditor(page).getByRole('option')).toHaveCount(wider.length);
});

test('a key pressed right after a click acts on the commit just clicked', async ({ page }) => {
  await openEditor(page);
  await clickThenKeys(planRow(page, 'Improve README'), 'd');
  await expect(planRow(page, 'Improve README')).toContainText('Drop');
  await expect(planRow(page, 'Polish dashboard layout')).toContainText('Pick');

  // Moving with the arrows right after a click starts from the commit clicked.
  await planRow(page, 'Polish dashboard layout').click();
  await expect(planRow(page, 'Polish dashboard layout')).toHaveAttribute('aria-selected', 'true');
  await clickThenKeys(planRow(page, 'Update dependencies'), 'ArrowUp', 's');
  await expect(planRow(page, 'Improve README')).toContainText('Squash');
  await expect(planRow(page, 'Update dependencies')).toContainText('Pick');
  await expect(planRow(page, 'Polish dashboard layout')).toContainText('Pick');

  // Enter opens the message of the commit clicked.
  await clickThenKeys(planRow(page, 'Add dark mode toggle'), 'Enter');
  await expect(historyEditor(page).getByRole('textbox', { name: 'Commit message' })).toHaveValue(
    'Add dark mode toggle',
  );
});

test('rows hold nothing focusable; their action menu opens from the keyboard and with a right click', async ({
  page,
}) => {
  await openEditor(page);
  // An option of a listbox must not contain other controls (axe: nested-interactive).
  const nested = await historyEditor(page)
    .getByRole('listbox')
    .evaluate(
      (list) =>
        list.querySelectorAll(
          '[role="option"] :is(button, a[href], input, select, textarea, [tabindex], [contenteditable])',
        ).length,
    );
  expect(nested).toBe(0);
  await expect(planRow(page, 'Update dependencies')).toHaveAccessibleName(
    /^Pick: Update dependencies · Bob Builder, /,
  );

  await planRow(page, 'Update dependencies').click();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitemcheckbox', { name: /^Split/ })).toBeVisible();
  await page.getByRole('menuitemcheckbox', { name: /^Split/ }).click();
  await expect(planRow(page, 'Update dependencies')).toContainText('Split');
  await expect(planRow(page, 'Update dependencies')).toHaveAccessibleName(/^Split: Update dependencies/);

  await planRow(page, 'Improve README').click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: /^Edit/ }).click();
  await expect(planRow(page, 'Improve README')).toContainText('Edit');
});

/** Opens the history editor on the commits after the one with `subject` (“Edit main from here”). */
async function editFrom(page: Page, subject: string): Promise<void> {
  await graphRow(page, subject).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit history' }).hover();
  await page.getByRole('menuitem', { name: /Edit main from here/ }).click();
  await expect(planRow(page, subject)).toHaveAttribute('aria-selected', 'true');
}

test('a blocked Apply keeps its explanation and flashes only with full motion', async ({ page }) => {
  await openEditor(page);
  const editor = historyEditor(page);
  await page.keyboard.press('s');
  await expect(editor.getByRole('button', { name: 'Can’t apply' })).toBeVisible();
  for (const [setting, os, flash] of [
    ['full', 'reduce', false],
    ['reduced', 'no-preference', false],
    ['off', 'no-preference', false],
    ['full', 'no-preference', true],
  ] as const) {
    await page.emulateMedia({ reducedMotion: os });
    await setAnimations(page, setting);
    await page.keyboard.press('Control+Enter');
    const cues = editor.locator('[data-nudge]');
    await expect(cues).toHaveCount(2);
    for (const cue of await cues.all())
      await expect(cue).toHaveCSS('animation-name', flash ? /nudge/ : 'none');
    await expect(editor.locator('[aria-live]')).toContainText(
      'The oldest remaining commit cannot be squashed',
    );
    await expect(editor.getByRole('button', { name: 'Pick it instead' })).toBeVisible();
  }
});

test('an arrangement that cannot be applied says why, marks its commit and offers a way out', async ({
  page,
}) => {
  await page.goto(harnessUrl({ repo: copyDemo({ stash: true }) }));
  await editFrom(page, 'Update dependencies');
  // Nothing arranged yet: Ctrl+Enter says so rather than doing nothing.
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('status')).toContainText('Nothing to apply yet');

  // The oldest commit of the edit squashed: there is nothing below it to squash into.
  await page.keyboard.press('s');
  const state = historyEditor(page).getByRole('button', { name: 'Can’t apply' });
  await expect(state).toBeVisible();
  await expect(historyEditor(page).getByText('Applies cleanly')).toHaveCount(0);
  await expect(historyEditor(page).getByRole('button', { name: /^Apply/ })).toBeDisabled();
  await expect(planRow(page, 'Update dependencies')).toHaveAccessibleName(
    /· can’t apply: The oldest remaining commit cannot be squashed/,
  );
  // Ctrl+Enter is not dropped silently: the reason, where it is shown, lights up again (and is
  // read out), rather than a message that would cover the ways out below.
  await page.keyboard.press('Control+Enter');
  await expect(state).toHaveAttribute('data-nudge');
  await expect(historyEditor(page).locator('[aria-live]')).toHaveText(
    /^Can’t apply: The oldest remaining commit cannot be squashed/,
  );
  // The header's state selects the commit it is about.
  await planRow(page, 'Add dark mode toggle').click();
  await state.click();
  await expect(planRow(page, 'Update dependencies')).toHaveAttribute('aria-selected', 'true');

  // The ways out, after the reason: keep it as a commit of its own, or let the commit below it
  // join the edit (as the base row offers too) so that it folds into that one.
  await expect(historyEditor(page).getByRole('button', { name: 'Pick it instead' })).toBeVisible();
  const include = historyEditor(page).getByRole('button', { name: /^Include [0-9a-f]{8}$/ });
  await expect(include).toHaveCount(2);
  await include.last().click();
  await expect(historyEditor(page)).toContainText('4 commits');
  await expect(planRow(page, 'Update dependencies')).toHaveAccessibleName(
    /^Squash: Update dependencies · folds into “Polish dashboard layout”/,
  );
  await expect(state).toHaveCount(0);
  await expect(historyEditor(page).getByText('Applies cleanly')).toBeVisible();
});

test('a narrow editor shows every warning whole, keeps Undo and Redo, and its drag label inside', async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 720 });
  // With the uncommitted changes: they are set aside, a note says.
  await page.goto(harnessUrl({ repo: copyDemo() }));
  await editFrom(page, 'Update dependencies');
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('s');

  // The warning wraps instead of being cut; the notes fold behind one line that opens them.
  const warning = historyEditor(page).getByText(/Publishing the result needs a force push/);
  await expect(warning).toBeVisible();
  expect(await warning.evaluate((text) => text.scrollWidth <= text.clientWidth)).toBe(true);
  const note = historyEditor(page).getByText(/author dates are kept/);
  await expect(note).toBeHidden();
  await historyEditor(page).getByRole('button', { name: '2 more notes' }).click();
  await expect(note).toBeVisible();
  await expect(historyEditor(page).getByRole('button', { name: 'Fewer notes' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(historyEditor(page).getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(historyEditor(page).getByRole('button', { name: 'Redo', exact: true })).toBeVisible();

  // Dragged to the right edge, above the first row: the label stays in the window, and the line
  // that shows where the commit goes is inside the list, clear of the column headers.
  await expect(historyEditor(page).getByText(/^Drag to reorder, or drop onto a commit/)).toBeVisible();
  const from = (await planRow(page, 'Improve README').boundingBox())!;
  const first = (await planRow(page, 'Add dark mode toggle').boundingBox())!;
  await page.mouse.move(from.x + 200, from.y + from.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 6; step++)
    await page.mouse.move(
      from.x + 200 + ((505 - from.x - 100) * step) / 6,
      from.y + from.height / 2 + ((first.y + 3 - from.y - from.height / 2) * step) / 6,
    );
  const label = page.getByText('Move “Improve README” here').locator('..');
  await expect(label).toBeVisible();
  const box = (await label.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(520);
  const line = (await historyEditor(page).locator('[data-insertion]').boundingBox())!;
  expect(line.y).toBeGreaterThanOrEqual(first.y);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(historyEditor(page).locator('[data-insertion]')).toHaveCount(0);
});

test('the question before discarding an arrangement keeps its icon beside its whole text', async ({
  page,
}) => {
  await openEditor(page);
  await page.keyboard.press('s');
  await historyEditor(page).getByRole('button', { name: 'Cancel' }).click();
  const question = historyEditor(page).getByText(/^Discard this arrangement\?/);
  const bar = question.locator('..');
  const icon = bar.locator('.codicon-warning');
  for (const width of [1280, 420, 300]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(question).toBeVisible();
    const text = (await question.boundingBox())!;
    const mark = (await icon.boundingBox())!;
    expect(mark.width, `icon width at ${width}`).toBe(16);
    expect(text.x - mark.x - mark.width, `gap at ${width}`).toBeCloseTo(8, 0);
    // The bar grows with the wrapped text rather than cutting its first and last lines.
    const around = (await bar.boundingBox())!;
    expect(text.y, `top at ${width}`).toBeGreaterThanOrEqual(around.y);
    expect(text.y + text.height, `bottom at ${width}`).toBeLessThanOrEqual(around.y + around.height);
  }
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the question before discarding an arrangement is readable, its buttons too (${theme})`, async ({
    page,
  }) => {
    await openEditor(page, theme);
    await page.keyboard.press('s');
    await historyEditor(page).getByRole('button', { name: 'Cancel' }).click();
    const bar = historyEditor(page)
      .getByText(/^Discard this arrangement\?/)
      .locator('..');
    await expect(bar.getByRole('button', { name: 'Discard' })).toBeVisible();
    await expect.poll(() => lowContrast(bar)).toEqual([]);
  });

/** How far a message box scrolls: 0 when it shows its whole message. */
const hiddenLines = (box: Locator) => box.evaluate((text) => text.scrollHeight - text.clientHeight);

test('the message box fits its message, wrapped lines included, up to the room of the pane', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const repo = copyDemo({ stash: true });
  // Paragraphs typed without line breaks, as a web editor writes them, and more lines than the
  // box used to show.
  const paragraph =
    'The pull sheet showed the rebase toggle, the autostash checkbox and the fast-forward-only ' +
    'switch as three controls, though only some of their combinations make sense, so people ' +
    'kept picking ones that git then rejected without saying which option was at fault.';
  const list = Array.from({ length: 8 }, (_, i) => `- Item ${i + 1} of the list`).join('\n');
  git(repo, 'commit', '--allow-empty', '-m', 'Rework the pull sheet', '-m', paragraph, '-m', list);
  await page.goto(harnessUrl({ repo }));
  await editFrom(page, 'Rework the pull sheet');
  await page.keyboard.press('r');
  const box = historyEditor(page).getByRole('textbox', { name: 'Commit message' });
  await expect(box).toBeFocused();
  await expect.poll(() => hiddenLines(box)).toBeLessThanOrEqual(1);

  // It grows as it is typed into…
  const before = (await box.boundingBox())!.height;
  await page.keyboard.press('Control+End');
  await page.keyboard.type(`\n\n${paragraph}`);
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(before + 30);
  await expect.poll(() => hiddenLines(box)).toBeLessThanOrEqual(1);

  // …up to the room the pane has: a longer message scrolls in the box, which stays in view with
  // its buttons.
  await box.fill(`Rework the pull sheet\n\n${Array.from({ length: 12 }, () => paragraph).join('\n\n')}`);
  await expect.poll(() => hiddenLines(box)).toBeGreaterThan(100);
  const pane = (await historyEditor(page).getByRole('complementary', { name: 'Result' }).boundingBox())!;
  const done = (await historyEditor(page).getByRole('button', { name: 'Done' }).boundingBox())!;
  expect(done.y + done.height).toBeLessThanOrEqual(pane.y + pane.height);
  expect((await box.boundingBox())!.y).toBeGreaterThanOrEqual(pane.y);
});

test('the divider beside the result resizes it, within limits, and is remembered until double-clicked', async ({
  page,
}) => {
  await openEditor(page);
  const divider = historyEditor(page).getByRole('separator', { name: 'Resize result' });
  const pane = historyEditor(page).getByRole('complementary');
  const width = async () => Math.round((await pane.boundingBox())!.width);
  const height = async () => Math.round((await pane.boundingBox())!.height);
  // Until it is dragged: 40% of the editor, at most 500px (room for a message wrapped at 72).
  await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
  await expect.poll(width).toBe(500);

  const bar = (await divider.boundingBox())!;
  await page.mouse.move(bar.x + 1, bar.y + 100);
  await page.mouse.down();
  await page.mouse.move(bar.x - 99, bar.y + 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBe(600);
  // From the keyboard too, and no wider than leaves the list 40% of the editor.
  await divider.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(width).toBe(584);
  await page.keyboard.press('Home');
  await expect.poll(width).toBe(768);

  // Opened again, it keeps that width; a double-click hands it back to the editor's.
  await historyEditor(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(historyEditor(page)).toHaveCount(0);
  await editFrom(page, 'Polish dashboard layout');
  await expect.poll(width).toBe(768);
  await divider.dblclick();
  await expect.poll(width).toBe(500);

  // Under the list in a narrow editor, it sets the height instead.
  await page.setViewportSize({ width: 600, height: 700 });
  await expect(divider).toHaveAttribute('aria-orientation', 'horizontal');
  const tall = await height();
  const line = (await divider.boundingBox())!;
  await page.mouse.move(line.x + 200, line.y + 1);
  await page.mouse.down();
  await page.mouse.move(line.x + 200, line.y - 99, { steps: 5 });
  await page.mouse.up();
  await expect.poll(height).toBe(tall + 100);
});

test('git commands wrap between their words, never inside one', async ({ page }) => {
  await openEditor(page);
  await planRow(page, 'Improve README').click();
  await page.keyboard.press('Alt+ArrowDown');
  await historyEditor(page).getByRole('tab', { name: 'Git commands' }).click();
  const rebase = historyEditor(page)
    .getByRole('complementary', { name: 'Git commands' })
    .getByRole('listitem')
    .filter({ hasText: '--empty=keep' });
  const lines = await rebase.evaluate((item) => {
    // The test project has no DOM types: elements, typed as far as needed.
    interface Box {
      readonly children: ArrayLike<unknown>;
      readonly textContent: string | null;
      readonly parentElement: Box | null;
      getBoundingClientRect(): { readonly height: number };
      getClientRects(): ArrayLike<unknown>;
    }
    const words = (Array.from(item.querySelectorAll('span > span')) as Box[]).filter(
      (word) => word.children.length === 0 && word.textContent!.trim(),
    );
    const height = words[0]!.getBoundingClientRect().height;
    return {
      // The command spans several lines…
      command: Math.round(words[0]!.parentElement!.getBoundingClientRect().height / height),
      // …but each word keeps to one.
      split: words
        .filter(
          (word) => word.getClientRects().length > 1 || word.getBoundingClientRect().height > height * 1.5,
        )
        .map((word) => word.textContent),
    };
  });
  expect(lines.command).toBeGreaterThan(1);
  expect(lines.split).toEqual([]);
});

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc']) {
  test(`every text of the history editor reads at 4.5:1 or more (${theme})`, async ({ page }) => {
    await openEditor(page, theme);
    const list = historyEditor(page).getByRole('listbox');
    // A dropped commit, a commit folded into another, and the selected one with the list focused…
    await planRow(page, 'Polish dashboard layout').click();
    await page.keyboard.press('d');
    await planRow(page, 'Improve README').click();
    await page.keyboard.press('f');
    await planRow(page, 'Update dependencies').click();
    await expect(planRow(page, 'Update dependencies')).toHaveAttribute('aria-selected', 'true');
    expect(await lowContrast(list)).toEqual([]);
    // …and once the list lost focus (the selection has another colour then).
    await historyEditor(page)
      .getByRole('tab', { name: /^Result/ })
      .focus();
    expect(await lowContrast(list)).toEqual([]);
    // The rest of the editor too: header, toolbar and notices, with what a folded commit changed…
    await planRow(page, 'Improve README').click();
    const changes = historyEditor(page).getByRole('complementary', { name: 'Changes' });
    await expect(changes.getByText('README.md')).toBeVisible();
    await historyEditor(page).getByRole('button', { name: 'Details' }).click();
    expect(await lowContrast(historyEditor(page))).toEqual([]);
    // …and with the result, which has no card of the dropped and the folded commit.
    await historyEditor(page)
      .getByRole('tab', { name: /^Result/ })
      .click();
    const result = historyEditor(page).getByRole('complementary', { name: 'Result' });
    await expect(result.getByText('Polish dashboard layout')).toHaveCount(0);
    await expect(result.getByText('Improve README')).toHaveCount(0);
    // The prediction has settled (its pill is text too).
    await expect(historyEditor(page).getByText(/Applies cleanly|Conflict at/)).toBeVisible();
    expect(await lowContrast(historyEditor(page))).toEqual([]);
  });
}

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc']) {
  test(`compact fixup keeps the toolbar, all four commits and the force-push warning visible (${theme})`, async ({
    page,
  }) => {
    await openEditor(page, theme);
    const editor = historyEditor(page);
    await page.keyboard.press('ArrowUp');
    await page.setViewportSize({ width: 480, height: 280 });
    const toolbar = editor.getByRole('toolbar');
    await toolbar.getByRole('button', { name: 'Fixup', exact: true }).click();
    const warning = editor.getByText('3 pushed commits. Publishing needs a force push.');
    await expect(warning).toBeInViewport({ ratio: 1 });
    await expect(toolbar).toBeInViewport({ ratio: 1 });
    const fixup = planRow(page, 'Update dependencies');
    await expect(fixup).toContainText('Merges below');
    await expect(fixup).toHaveAccessibleName(/folds into “Polish dashboard layout”/);
    await expect(editor.getByRole('option')).toHaveCount(4);
    for (const row of await editor.getByRole('option').all()) await expect(row).toBeInViewport({ ratio: 1 });
    await expect(editor.getByText('Applies cleanly')).toBeVisible();
    expect(await lowContrast(editor)).toEqual([]);

    await editor.getByRole('button', { name: 'Review' }).click();
    const compare = editor.getByRole('region', { name: 'Before and after' });
    await expect(compare.getByText('Before (4)')).toBeVisible();
    await expect(compare.getByText('After (3)')).toBeVisible();
    await expect(
      compare
        .getByRole('listitem')
        .filter({ hasText: 'Polish dashboard layout' })
        .getByText('Includes Update dependencies'),
    ).toBeInViewport({ ratio: 1 });
    await expect(warning).toBeInViewport({ ratio: 1 });
    expect(await lowContrast(editor)).toEqual([]);
    await editor.getByRole('tab', { name: /Result/ }).click();
    await expect(editor.getByText('2 commits', { exact: true })).toBeInViewport();
    await editor.getByRole('tab', { name: 'Git commands' }).click();
    await expect(editor.getByRole('complementary', { name: 'Git commands' })).toContainText('rebase');
    await editor.getByRole('button', { name: 'Details' }).click();
    await expect(editor.getByText(/Publishing the result needs a force push/)).toBeInViewport({ ratio: 1 });
    await expect(editor.getByText(/author dates are kept/)).toBeVisible();
    await expect(editor.getByRole('checkbox', { name: 'Run a command after each commit' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor.getByRole('tab', { name: 'Git commands' })).toBeFocused();
    await editor.getByRole('button', { name: 'Back' }).click();
    await expect(editor.getByRole('listbox')).toBeFocused();
    await expect(fixup).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('p');
    await expect(fixup).toHaveAttribute('data-action', 'pick');
  });
}

test('compact message editing returns to the plan and Ctrl+Enter reviews before applying', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  await page.goto(harnessUrl({ repo }));
  await graphRow(page, 'Add dark mode toggle').click();
  await page.setViewportSize({ width: 480, height: 280 });
  await page.keyboard.press('F2');
  const editor = historyEditor(page);
  const message = editor.getByRole('textbox', { name: 'Commit message' });
  await expect(message).toBeFocused();
  await message.fill('Revised toggle');
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(editor.getByRole('listbox')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(message).toBeFocused();
  await page.keyboard.press('Control+Enter');
  await expect(editor.getByRole('tab', { name: 'Compare' })).toBeFocused();
  await expect(
    editor.getByRole('region', { name: 'Before and after' }).getByText('Revised toggle', { exact: true }),
  ).toBeVisible();
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('Add dark mode toggle');
  await expect(editor.getByRole('button', { name: 'Apply' })).toBeEnabled();
  await page.keyboard.press('Control+Enter');
  await expect(editor).toBeHidden();
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('Revised toggle');
});

test('resizing keeps the selected fixup and its destination together and restores the wide preview', async ({
  page,
}) => {
  await openEditor(page);
  const editor = historyEditor(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('f');
  await expect(editor.getByText(/Publishing needs a force push/)).toBeVisible();
  await editor.getByRole('tab', { name: 'Git commands' }).click();
  await page.setViewportSize({ width: 320, height: 240 });
  await expect(editor.getByRole('listbox')).toBeFocused();
  await expect(planRow(page, 'Update dependencies')).toBeInViewport({ ratio: 1 });
  await expect(planRow(page, 'Polish dashboard layout')).toBeInViewport({ ratio: 1 });
  await expect(editor.getByText(/Publishing needs a force push/)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Control+Enter');
  await expect(editor.getByRole('tab', { name: 'Compare' })).toBeFocused();
  await page.setViewportSize({ width: 1100, height: 532 });
  await expect(editor.getByRole('tab', { name: 'Git commands' })).toHaveAttribute('aria-selected', 'true');
  await expect(planRow(page, 'Update dependencies')).toHaveAttribute('aria-selected', 'true');
  await expect(editor.getByRole('separator', { name: 'Resize result' })).toBeVisible();
  await expect(editor.getByRole('listbox')).toBeFocused();
});

test('compact review offers fixes for a blocked plan and cannot apply on a double click', async ({
  page,
}) => {
  await openEditor(page);
  const editor = historyEditor(page);
  await page.setViewportSize({ width: 480, height: 280 });
  await expect(editor.getByRole('button', { name: 'Review' })).toBeVisible();
  await page.keyboard.press('f');
  await page.keyboard.press('Control+Enter');
  await expect(editor.getByText(/The oldest remaining commit cannot be squashed/).first()).toBeVisible();
  await editor.getByRole('button', { name: 'Pick it instead' }).click();
  await expect(editor.getByRole('listbox')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('f');
  await expect(editor.getByText(/Publishing needs a force push/)).toBeVisible();
  await editor.getByRole('button', { name: 'Review' }).dblclick();
  await expect(editor.getByRole('tab', { name: 'Compare' })).toHaveAttribute('aria-selected', 'true');
  await expect(editor.getByRole('button', { name: 'Apply' })).toBeEnabled();
});

test('plan columns resize, fold to icons and move independently of the rebase and graph', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1550, height: 650 });
  await openEditor(page);
  const editor = historyEditor(page);
  const head = editor.getByRole('toolbar', { name: 'Columns' });
  const author = head.getByRole('button', { name: 'Author', exact: true });
  const edge = head.getByRole('separator', { name: 'Width of Author', exact: true });
  const cell = head.locator('[data-column="author"]');
  const width = async () => Math.round((await cell.boundingBox())!.width);
  const before = await arrangement(page);
  const selected = planRow(page, 'Polish dashboard layout');
  const identity = selected.locator('> span[title*="@"]');
  const name = await identity.getAttribute('title');
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 10, { steps: 6 });
  const badge = head.getByText('34 px');
  await expect(badge).toBeVisible();
  // Both the guide and the badge ignore pointer events. Hit-test their paint order at the overlap.
  const hitTest = await page.addStyleTag({
    content: '[data-dragging="edge"] [role="toolbar"] span { pointer-events: auto !important }',
  });
  expect(
    await badge.evaluate((label) => {
      const { x, y, width, height } = label.getBoundingClientRect();
      return label.ownerDocument.elementFromPoint(x + width / 2, y + height / 2) === label;
    }),
  ).toBe(true);
  await hitTest.evaluate((style) => style.remove());
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(width).toBe(168);
  await author.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Avatar only/ }).click();
  await expect(author.locator('.codicon-person')).toBeVisible();
  await expect.poll(width).toBe(34);
  await expect(identity).toHaveAttribute('title', name!);
  await expect(identity).toHaveText(/^[A-Z]{1,2}$/);
  await author.press('Shift+ArrowRight');
  await expect.poll(width).toBe(70);
  await edge.dblclick();
  await expect(identity).toContainText(name!.split(' <')[0]!);
  await author.click();
  await page.getByRole('menuitem', { name: /^Compact names/ }).click();
  await expect.poll(width).toBe(108);
  await author.press('Alt+ArrowLeft');
  await expect(author).toBeFocused();
  await expect(head.locator('[data-column]').first()).toHaveAttribute('data-column', 'author');
  expect((await identity.boundingBox())!.x).toBeCloseTo((await cell.boundingBox())!.x, 0);
  await author.press('ArrowDown');
  await expect(editor.getByRole('listbox')).toBeFocused();
  await head.getByRole('button', { name: 'Choose columns' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Commit hash' }).click();
  await page.keyboard.press('Escape');
  await expect(head.locator('[data-column="sha"]')).toHaveCount(0);
  await expect(selected).toHaveAttribute('aria-selected', 'true');
  expect(await arrangement(page)).toEqual(before);
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: 'Commit', exact: true }).first()).toBeVisible();
  await editFrom(page, 'Polish dashboard layout');
  await expect.poll(width).toBe(108);
  await expect(head.locator('[data-column]').first()).toHaveAttribute('data-column', 'author');
  await page.setViewportSize({ width: 400, height: 740 });
  await expect(author).toBeHidden();
  await page.setViewportSize({ width: 1550, height: 650 });
  await expect.poll(width).toBe(108);
  await author.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Reset columns' }).click();
  await expect.poll(width).toBe(168);
  await expect(head.locator('[data-column="sha"]')).toBeVisible();
});

test('the Changes title stays level below the tabs as the result pane narrows', async ({ page }) => {
  await openEditor(page);
  const editor = historyEditor(page);
  const divider = editor.getByRole('separator', { name: 'Resize result' });
  await editor.getByRole('tab', { name: 'Changes' }).click();
  const pane = editor.getByRole('complementary', { name: 'Changes' });
  const title = pane.locator('header').getByText('Polish dashboard layout', { exact: true });
  await expect(pane.locator('header [data-lf-count]')).toBeVisible();
  const tabs = pane.getByRole('tablist');
  const gap = async () => {
    const b = (await tabs.boundingBox())!;
    return (await title.boundingBox())!.y - b.y - b.height;
  };
  await divider.press('Home');
  const start = await gap();
  for (const press of ['End', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Home']) {
    await divider.press(press);
    await expect.poll(gap).toBeCloseTo(start, 0);
    expect(
      await tabs.evaluate((t) => t.scrollWidth <= t.clientWidth && t.scrollHeight <= t.clientHeight + 1),
    ).toBe(true);
    expect(await title.evaluate((t) => t.clientHeight)).toBeGreaterThanOrEqual(22);
  }
});
