import { expect, test, type Page } from '@playwright/test';
import type { Operation } from '../../src/shared/operations';
import { lowContrast } from './contrast';
import { harnessUrl } from './paths';
import { copyDemo, git, graphRow, openReview, subjects } from './support';

const merge = (source: string) => ({ kind: 'merge', source, strategy: 'auto' }) satisfies Operation;

/** `ahead` has a commit main lacks; `apart` as well, and main one that `apart` lacks. */
function twoBranches(): string {
  const repo = copyDemo({ stash: true });
  const commit = (parent: string, subject: string) =>
    git(repo, 'commit-tree', '-p', parent, '-m', subject, `${parent}^{tree}`);
  git(repo, 'branch', 'ahead', commit('HEAD', 'Ahead'));
  git(repo, 'branch', 'apart', commit('HEAD~1', 'Apart'));
  return repo;
}

async function open(page: Page, repo: string, source: string, theme?: string) {
  await page.goto(harnessUrl(theme ? { repo, theme } : { repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  const sheet = await openReview(page, repo, merge(source));
  const ways = sheet.getByRole('radiogroup', { name: 'How' });
  return {
    sheet,
    ways,
    way: (name: string) => ways.getByRole('radio', { name, exact: true }),
    message: sheet.getByRole('textbox', { name: 'Merge message' }),
    run: sheet.getByRole('button', { name: 'Merge', exact: true }),
  };
}

test('the way git takes by itself is chosen in advance, and each way says what it does here', async ({
  page,
}) => {
  const repo = twoBranches();
  const { sheet, ways, way, message, run } = await open(page, repo, 'ahead');
  await expect(ways.getByRole('radio')).toHaveCount(3);
  await expect(way('Fast-forward')).toBeChecked();
  await expect(way('Fast-forward')).toHaveAccessibleDescription(
    'Moves main forward to ahead. No new commit.',
  );
  await expect(way('Merge commit')).toHaveAccessibleDescription(
    'Records the merge, so ahead stays visible in history.',
  );
  await expect(way('Squash')).toHaveAccessibleDescription(
    'One new commit with all the changes. No merge is recorded.',
  );
  // It makes no commit: nothing to write a message for, or to choose.
  await expect(message).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'More options' })).toHaveCount(0);
  await expect(run).toBeFocused();

  // Another way, and back to git's own: without a flag, as before.
  await way('Merge commit').click();
  await expect(sheet).toContainText('git merge --no-ff --no-edit ahead');
  await way('Fast-forward').click();
  await expect(sheet).toContainText('git merge --no-edit ahead');
  await run.click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => subjects(repo, 1)).toEqual(['Ahead']);
});

test('a fast-forward that is not possible says why, and cannot be chosen', async ({ page }) => {
  const repo = twoBranches();
  const { sheet, way, message, run } = await open(page, repo, 'apart');
  await expect(way('Merge commit')).toBeChecked();
  await expect(sheet).toContainText('git merge --no-edit apart');
  await expect(way('Fast-forward')).toBeDisabled();
  await expect(way('Fast-forward')).toHaveAccessibleDescription('Not possible: main has commits of its own.');
  await way('Fast-forward').click({ force: true });
  await expect(way('Merge commit')).toBeChecked();
  // The arrow keys pass over it.
  await way('Merge commit').focus();
  await page.keyboard.press('ArrowDown');
  await expect(way('Squash')).toBeFocused();
  await expect(way('Squash')).toBeChecked();
  await page.keyboard.press('ArrowUp');
  await expect(way('Merge commit')).toBeChecked();
  await expect(message).toBeVisible();
  await run.click();
  await expect.poll(() => subjects(repo, 1)).toEqual(["Merge branch 'apart'"]);
});

test('in a low panel, the message to type in is clear of the fade', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 360 });
  const { sheet, ways, message } = await open(page, twoBranches(), 'apart');
  await expect(ways).toBeVisible();
  await expect(message).toBeFocused();
  const under = () =>
    sheet.locator('[data-busy]').evaluate((body) => {
      const field = body.ownerDocument.activeElement!.getBoundingClientRect();
      return Math.round(field.bottom - (body.getBoundingClientRect().bottom - 30));
    });
  await expect.poll(under).toBeLessThanOrEqual(0);
});

test('in a panel too low for both, the ways come before the message', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 225 });
  const { way, message } = await open(page, twoBranches(), 'apart');
  await expect(message).toBeFocused();
  await expect(way('Merge commit')).toBeInViewport({ ratio: 1 });
  await expect(way('Merge commit')).toBeChecked();
  // Typing goes to it all the same, and shows it.
  await page.keyboard.type('Bring it in');
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect(message).toHaveValue('Bring it in');
});

test('a message and the options chosen stay when the way is changed', async ({ page }) => {
  const repo = twoBranches();
  const { sheet, way, message } = await open(page, repo, 'ahead');
  const more = sheet.getByRole('button', { name: 'More options' });
  const stop = sheet.getByRole('checkbox', { name: 'Stop before committing' });
  await way('Merge commit').click();
  await message.fill('Bring it in');
  await more.click();
  await stop.check();
  await expect(sheet).toContainText('git merge --no-ff --no-commit -m');
  await way('Fast-forward').click();
  await expect(message).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  await expect(sheet).not.toContainText('Bring it in');
  await expect(sheet).toContainText('git merge --no-edit ahead');
  await way('Merge commit').click();
  await expect(message).toHaveValue('Bring it in');
  await expect(stop).toBeChecked();
  await expect(sheet).toContainText('git merge --no-ff --no-commit -m');
  // A squash has the same two.
  await way('Squash').click();
  await expect(stop).toBeChecked();
  await stop.uncheck();
  await expect(sheet.getByRole('textbox', { name: 'Commit message' })).toHaveValue('Bring it in');
});

test('a setting that asks for a merge commit is named, and rules out a squash', async ({ page }) => {
  const repo = twoBranches();
  git(repo, 'config', 'merge.ff', 'false');
  const { sheet, way } = await open(page, repo, 'ahead');
  await expect(way('Merge commit')).toBeChecked();
  await expect(sheet).toContainText('As git is set to: merge.ff');
  await expect(sheet).toContainText('git merge --no-edit ahead');
  await expect(way('Squash')).toBeDisabled();
  await expect(way('Squash')).toHaveAccessibleDescription('Not possible: merge.ff asks for a merge commit.');
  await way('Fast-forward').click();
  await expect(sheet).toContainText('git merge --ff-only ahead');
  await expect(sheet).not.toContainText('As git is set to');
});

test('a setting that allows only what is not possible leaves one way, and it is not chosen', async ({
  page,
}) => {
  const repo = twoBranches();
  git(repo, 'config', 'merge.ff', 'only');
  const { sheet, ways, way, run } = await open(page, repo, 'apart');
  await expect(ways.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(way('Merge commit')).toBeFocused();
  await expect(way('Fast-forward')).toBeDisabled();
  await expect(way('Squash')).toHaveAccessibleDescription(
    'Not possible: merge.ff allows only fast-forwards.',
  );
  await expect(sheet.getByRole('button', { name: 'Not possible' })).toBeDisabled();
  await page.keyboard.press('Space');
  await expect(way('Merge commit')).toBeChecked();
  await expect(sheet).toContainText('git merge --no-ff --no-edit apart');
  await expect(run).toBeEnabled();
});

test('a setting that Lanefold cannot read leaves it to git, and the list says so', async ({ page }) => {
  const repo = twoBranches();
  git(repo, 'config', 'branch.main.mergeOptions', '-s ours');
  const { sheet, ways, way, message } = await open(page, repo, 'ahead');
  await expect(ways.getByRole('radio')).toHaveCount(4);
  await expect(way('Git decides')).toBeChecked();
  await expect(way('Git decides')).toHaveAccessibleDescription(
    'By branch.main.mergeOptions, which Lanefold cannot read.',
  );
  await expect(sheet).toContainText('Lanefold cannot predict how this will change main');
  await way('Merge commit').click();
  await expect(sheet).toContainText('git merge --no-ff --no-edit ahead');
  await way('Git decides').click();
  await expect(sheet).toContainText('git merge --no-edit ahead');
  await expect(message).toBeVisible();
});

/** How much the colours in a part of the page differ: 0 for one plain surface. */
async function spread(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const png = (await page.screenshot({ clip, caret: 'hide' })).toString('base64');
  return page.evaluate(async (data) => {
    // The test project has no DOM types: typed as far as needed.
    interface Bitmap {
      readonly width: number;
      readonly height: number;
    }
    const { createImageBitmap, OffscreenCanvas } = globalThis as unknown as {
      createImageBitmap(source: Blob): Promise<Bitmap>;
      OffscreenCanvas: new (
        width: number,
        height: number,
      ) => {
        getContext(kind: '2d'): {
          drawImage(image: Bitmap, x: number, y: number): void;
          getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
        };
      };
    };
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const greens = Array.from({ length: pixels.length / 4 }, (_, i) => pixels[i * 4 + 1]!);
    return Math.max(...greens) - Math.min(...greens);
  }, png);
}

for (const theme of ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'])
  test(`the ways are readable, and a fade says that there is more below (${theme})`, async ({ page }) => {
    const repo = twoBranches();
    const { sheet, ways, way } = await open(page, repo, 'apart', theme);
    const body = sheet.locator('[data-busy]');
    const fade = () =>
      body.evaluate((el) => {
        const style = el.ownerDocument.defaultView!.getComputedStyle(el, '::after');
        return style.display === 'none' ? 0 : Number(style.opacity);
      });
    for (const size of [
      { width: 900, height: 360 },
      { width: 420, height: 700 },
    ]) {
      await page.setViewportSize(size);
      for (const radio of await ways.getByRole('radio').all())
        await expect(radio).toBeInViewport({ ratio: 1 });
      expect(await lowContrast(ways)).toEqual([]);
      expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    // Under its name in the narrow panel, beside it in a wide one.
    const beside = () =>
      way('Squash').evaluate((el) => {
        const [, name, detail] = [...el.children].map((child) => child.getBoundingClientRect());
        return detail!.top < name!.bottom;
      });
    expect(await beside()).toBe(false);
    await page.setViewportSize({ width: 900, height: 360 });
    expect(await beside()).toBe(true);

    const contrast = theme.endsWith('hc');
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect.poll(fade).toBe(contrast ? 0 : 1);
    // Down to the edge, whatever is cut there: the text does not come back under the fade.
    const box = (await body.boundingBox())!;
    const clip = {
      x: box.x,
      y: Math.floor(box.y + box.height) - 3,
      width: await body.evaluate((el) => el.clientWidth),
      height: 2,
    };
    const cut: number[] = [];
    for (const top of [0, 6, 12, 18, 24, 30, 36, 42]) {
      await body.evaluate((el, to) => el.scrollTo(0, to), top);
      cut.push(await spread(page, clip));
    }
    if (contrast) expect(Math.max(...cut)).toBeGreaterThan(60);
    else expect(Math.max(...cut)).toBeLessThan(12);
    await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect.poll(fade).toBe(0);
    await body.evaluate((el) => el.scrollTo(0, 0));
    await expect.poll(fade).toBe(contrast ? 0 : 1);
    // With room for all of it, there is nothing to say.
    await page.setViewportSize({ width: 900, height: 900 });
    await expect.poll(fade).toBe(0);
  });
