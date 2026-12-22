import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEMO_REMOTE, harnessUrl } from './paths';
import { copyDemo, debugUrl, git, graphRow } from './support';

// Room for the whole demo history (rows out of view are not in the page) and the branches pane.
test.use({ viewport: { width: 1440, height: 800 } });

const branchesPane = (page: Page) => page.getByRole('complementary', { name: 'Branches' });
const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });

async function open(page: Page, repo: string): Promise<void> {
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
}

/** The pill of a tag on the row of the commit it is at. */
function tagPill(page: Page, subject: string, tag: string) {
  return graphRow(page, subject).getByText(tag, { exact: true });
}

/** Where an element is, once it stays there (rows move while the history still comes in). */
async function settledBox(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  let last: { x: number; y: number; width: number; height: number } | null = null;
  await expect(async () => {
    const box = await locator.boundingBox();
    const settled = !!box && !!last && box.x === last.x && box.y === last.y;
    last = box;
    expect(settled).toBe(true);
  }).toPass();
  return last!;
}

/** A copy of the demo repository with a private copy of its remote as origin. */
function withOwnRemote(): { repo: string; origin: string } {
  const repo = copyDemo({ stash: true });
  const origin = join(dirname(repo), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', DEMO_REMOTE, origin]);
  git(repo, 'remote', 'set-url', 'origin', origin);
  return { repo, origin };
}

test('a tag’s pill tells who tagged, when and what the tag says; a lightweight tag says it is one', async ({
  page,
}) => {
  const repo = copyDemo();
  git(repo, 'tag', 'nightly', 'v0.1.0^{commit}');
  await open(page, repo);

  await tagPill(page, 'Polish dashboard layout', 'v1.0.0').hover();
  const card = page.getByRole('tooltip');
  await expect(card).toContainText('v1.0.0');
  await expect(card).toContainText('annotated tag');
  await expect(card).toContainText('Alice Archer');
  await expect(card).toContainText(/tagged .+/);
  await expect(card).toContainText('Aurora 1.0');
  // The tag's card, not the commit's too.
  await expect(card).toHaveCount(1);
  await expect(card).not.toContainText('Polish dashboard layout');

  // Off the pill, on the rest of the row: the tag's card goes (the commit's comes after a while).
  await graphRow(page, 'Polish dashboard layout').locator('[class*="subject"]').hover();
  await expect(page.getByRole('tooltip').filter({ hasText: 'annotated tag' })).toHaveCount(0);

  const row = rowWithTag(page, 'nightly');
  await row.getByText('nightly', { exact: true }).hover();
  await expect(card).toContainText('lightweight tag');
  await expect(card).toContainText('A name for this commit: it has no message or tagger of its own.');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

/** The row a tag's pill is on (the tag is the only thing known of it). */
function rowWithTag(page: Page, tag: string) {
  return page
    .getByRole('tabpanel')
    .locator('[role="grid"] [role="rowgroup"] > [role="row"]:not([hidden])')
    .filter({ has: page.getByText(tag, { exact: true }) })
    .first();
}

test('the branches pane tells the same of a tag, by the pointer and from the keyboard', async ({ page }) => {
  await open(page, copyDemo());
  const tree = branchesPane(page).getByRole('tree');
  await tree.getByRole('treeitem', { name: /^Tags/ }).click();
  const row = tree.getByRole('treeitem', { name: 'v1.0.0' });
  await row.hover();
  const card = page.getByRole('tooltip');
  await expect(card).toContainText('Aurora 1.0');
  await expect(card).toContainText('annotated tag');
  await expect(row).toHaveAttribute('aria-describedby', (await card.getAttribute('id'))!);

  // Off the row, then to the tag with the arrow keys alone.
  const filter = branchesPane(page).getByRole('textbox', { name: 'Filter branches and tags' });
  await filter.hover();
  await expect(card).toHaveCount(0);
  await tree.getByRole('treeitem', { name: /^Tags/ }).click();
  await tree.getByRole('treeitem', { name: /^Tags/ }).click();
  await filter.hover();
  await page.keyboard.press('ArrowDown');
  await expect(card).toContainText('Aurora 1.0');
  await page.keyboard.press('ArrowDown');
  await expect(card).toContainText('First preview');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('a commit’s details list its tags with what they say', async ({ page }) => {
  const repo = copyDemo();
  const long = Array.from({ length: 14 }, (_, index) => `Line ${index + 1}`).join('\n');
  git(repo, 'tag', '-a', '-m', long, 'notes', 'v1.0.0^{commit}');
  git(repo, 'tag', 'plain', 'v1.0.0^{commit}');
  await open(page, repo);
  // A click while rows still come in can land on the row that takes this one's place: again then.
  await expect(async () => {
    await graphRow(page, 'Polish dashboard layout').click();
    await expect(details(page).getByRole('heading', { name: 'Polish dashboard layout' })).toBeVisible({
      timeout: 2000,
    });
  }).toPass();
  await details(page).getByRole('button', { name: 'Details', exact: true }).click();
  const tags = details(page).getByRole('list', { name: 'Tags at this commit' });
  await expect(tags.getByRole('listitem')).toHaveCount(3);
  const release = tags.getByRole('listitem').filter({ hasText: 'v1.0.0' });
  await expect(release).toContainText('annotated tag');
  await expect(release).toContainText('Alice Archer');
  await expect(release).toContainText('Aurora 1.0');
  await expect(tags.getByRole('listitem').filter({ hasText: 'plain' })).toContainText('lightweight tag');

  // A long message shows its first lines, and the rest when asked.
  const notes = tags.getByRole('listitem').filter({ hasText: 'notes' });
  await expect(notes).toContainText('Line 10');
  await expect(notes).not.toContainText('Line 11');
  await notes.getByRole('button', { name: 'Show all 14 lines' }).click();
  await expect(notes).toContainText('Line 14');
  await notes.getByRole('button', { name: 'Show less' }).click();
  await expect(notes).not.toContainText('Line 11');
});

test('dragging a tag onto a commit moves it there after a review, and Undo puts the tag back', async ({
  page,
}) => {
  const repo = copyDemo({ stash: true });
  const old = git(repo, 'rev-parse', 'refs/tags/v1.0.0');
  const was = git(repo, 'rev-parse', 'v1.0.0^{commit}');
  const target = git(repo, 'rev-parse', 'main');
  await open(page, repo);

  const from = await settledBox(tagPill(page, 'Polish dashboard layout', 'v1.0.0'));
  const to = await settledBox(graphRow(page, 'Add dark mode toggle'));
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 8, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.getByRole('menuitem', { name: 'Move v1.0.0 here…' }).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Move tag v1.0.0 to main' })).toBeVisible();
  await expect(sheet).toContainText(`git tag -f -a --cleanup=verbatim -F - v1.0.0 ${target}`);
  await expect(sheet).toContainText(
    'v1.0.0 is an annotated tag: it cannot be pointed elsewhere, so git makes it again at the new commit, with its message and with you as the tagger, as of now. Undo puts the old tag back exactly as it was.',
  );
  await expect(sheet).toContainText(
    'A remote that already has v1.0.0 keeps the old one until the tag is deleted there and pushed again.',
  );
  await sheet.getByRole('button', { name: 'Move tag', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Moved tag v1.0.0 to main');
  await expect(page.getByRole('status')).toContainText(`It was at ${was.slice(0, 8)}.`);
  expect(git(repo, 'rev-parse', 'v1.0.0^{commit}')).toBe(target);
  // Made again as the person at the keyboard, with the message it had.
  expect(git(repo, 'for-each-ref', '--format=%(taggername)|%(contents)', 'refs/tags/v1.0.0')).toBe(
    'Lanefold E2E|Aurora 1.0',
  );
  await expect(tagPill(page, 'Add dark mode toggle', 'v1.0.0')).toBeVisible();

  // Undo: the tag object that was there, not one made a third time.
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => git(repo, 'rev-parse', 'refs/tags/v1.0.0')).toBe(old);
  await expect(tagPill(page, 'Polish dashboard layout', 'v1.0.0')).toBeVisible();
});

test('a tag’s menu moves it to a commit that is picked', async ({ page }) => {
  const repo = copyDemo({ stash: true });
  git(repo, 'tag', 'nightly', 'v0.1.0^{commit}');
  const target = git(repo, 'rev-parse', 'feature/search');
  await open(page, repo);
  await rowWithTag(page, 'nightly').getByText('nightly', { exact: true }).click({ button: 'right' });
  await page.getByRole('menu', { name: 'Tag nightly' }).getByRole('menuitem', { name: 'Move to…' }).click();
  const picker = page.getByRole('dialog', { name: 'Move nightly to' });
  await picker.getByRole('combobox').fill('feature/search');
  await picker
    .getByRole('option', { name: /^feature\/search/ })
    .first()
    .click();

  const sheet = page.getByRole('dialog').filter({ hasText: 'What changes' });
  await expect(sheet.getByRole('heading', { name: 'Move tag nightly to feature/search' })).toBeVisible();
  await expect(sheet).toContainText(`git tag -f nightly ${target}`);
  await sheet.getByRole('button', { name: 'Move tag', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Moved tag nightly to feature/search');
  expect(git(repo, 'rev-parse', 'refs/tags/nightly')).toBe(target);
  await expect(tagPill(page, 'Show recent searches', 'nightly')).toBeVisible();
});

test('Fetch tags, from a remote’s menu and from the Tags section’s', async ({ page }) => {
  const { repo, origin } = withOwnRemote();
  // A tag the remote has on a commit no branch has: a plain fetch does not bring it.
  const apart = git(origin, 'commit-tree', '-p', 'main', '-m', 'Tagged apart', 'main^{tree}');
  git(origin, 'tag', 'apart', apart);
  await open(page, repo);
  const tree = branchesPane(page).getByRole('tree');

  await tree.getByRole('treeitem', { name: /^origin\s*\d/ }).click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Remote origin' })
    .getByRole('menuitem', { name: 'Fetch tags' })
    .click();
  await expect(page.getByRole('status')).toContainText('Fetched 1 new tag from origin');
  expect(git(repo, 'rev-parse', 'refs/tags/apart')).toBe(apart);

  // From the Tags section, with the keyboard; a tag that differs here is kept, and named.
  git(origin, 'tag', 'later', apart);
  git(repo, 'tag', '-f', 'apart', 'main');
  await tree.getByRole('treeitem', { name: /^Tags/ }).click();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Tags' });
  await expect(menu.getByRole('menuitem', { name: 'Push all tags to origin…' })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Fetch tags from origin' }).click();
  await expect(page.getByRole('status')).toContainText('Fetched 1 new tag from origin');
  await expect(page.getByRole('status')).toContainText(
    'apart differs from the remote’s: git kept the tag you have.',
  );
  expect(git(repo, 'rev-parse', 'refs/tags/later')).toBe(apart);
  expect(git(repo, 'rev-parse', 'refs/tags/apart')).toBe(git(repo, 'rev-parse', 'main'));
});

test('tag navigation stays visible and deletion targets only the chosen copy', async ({ page }) => {
  const { repo, origin } = withOwnRemote();
  const backup = join(dirname(repo), 'backup.git');
  execFileSync('git', ['clone', '-q', '--bare', origin, backup]);
  git(repo, 'remote', 'add', 'backup', backup);
  const tag = 'v1.0.0';
  const hasTag = (path: string) => git(path, 'tag', '--list', tag);
  await page.setViewportSize({ width: 1280, height: 420 });
  await open(page, repo);
  const tree = branchesPane(page).getByRole('tree');
  await tree.getByRole('treeitem', { name: /^Tags/ }).click();
  const row = tree.getByRole('treeitem', { name: tag });
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Tag v1.0.0' });
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveText([
    'Show history of this tag',
    'Compare with main',
    'Compare with…',
    'Copy name',
    'Add to favorites',
    /Hide in this view/,
    'Check out (detached)',
    'Push to backup',
    'Push to origin',
    'Move to…',
    'Delete tag',
  ]);
  await expect(items.first()).toBeInViewport({ ratio: 1 });
  await expect(items.last()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  const submenu = page.getByRole('menu').nth(1);
  await expect(submenu.getByRole('menuitem')).toHaveText([
    'Delete local tag',
    'Delete from backup…',
    'Delete from origin…',
  ]);
  await submenu.getByRole('menuitem', { name: 'Delete from backup…' }).click();
  const review = page.getByRole('dialog', { name: 'Delete tag v1.0.0 from backup' });
  await expect(review).toContainText('Your local tag stays');
  expect(hasTag(backup)).toBe(tag);
  await review.getByRole('button', { name: 'Delete from remote', exact: true }).click();
  await expect.poll(() => hasTag(backup)).toBe('');
  expect(hasTag(repo)).toBe(tag);
  expect(hasTag(origin)).toBe(tag);

  await expect(review).toBeHidden();
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Delete tag' }).click();
  await submenu.getByRole('menuitem', { name: 'Delete local tag' }).click({ modifiers: ['Shift'] });
  const local = page.getByRole('dialog', { name: 'Delete tag v1.0.0' });
  await local.getByRole('button', { name: 'Delete tag', exact: true }).click();
  await expect.poll(() => hasTag(repo)).toBe('');
  expect(hasTag(origin)).toBe(tag);
});

test('a tag not pushed, or one its remote has another of, is marked; its menu offers what applies', async ({
  page,
}) => {
  const { repo, origin } = withOwnRemote();
  git(repo, 'tag', 'nightly', 'v0.1.0^{commit}');
  await open(page, repo);
  const tree = branchesPane(page).getByRole('tree');
  const tags = tree.getByRole('treeitem', { name: /^Tags/ });
  const fetchOrigin = async () => {
    const section = tree.getByRole('treeitem', { name: /^origin\s*\d/ });
    await section.hover();
    await section.getByRole('button', { name: 'Fetch origin' }).click();
  };

  // Until origin's tags are read (with a fetch), nothing is said of them.
  await tags.click();
  const nightly = tree.getByRole('treeitem', { name: 'nightly' });
  const released = tree.getByRole('treeitem', { name: 'v1.0.0' });
  await expect(nightly).toBeVisible();
  const toPush = (row: typeof tags) => row.locator('[data-sync="up"]');
  await expect(toPush(tags)).toHaveCount(0);
  await fetchOrigin();
  await expect(toPush(tags)).toHaveAttribute('title', /^1 tag is only here/);
  await expect(toPush(nightly)).toHaveCount(1);
  await expect(toPush(released)).toHaveCount(0);
  await nightly.hover();
  await expect(page.getByRole('tooltip')).toContainText('Only here: not on origin yet');
  await released.hover();
  await expect(page.getByRole('tooltip')).toContainText('On origin');

  // A tag origin has: nothing to push. One it lacks: nothing to delete there.
  await released.click({ button: 'right' });
  let menu = page.getByRole('menu', { name: 'Tag v1.0.0' });
  await expect(menu.getByRole('menuitem', { name: 'Push to origin' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Delete tag' }).click();
  const deleteThere = page.getByRole('menuitem', { name: 'Delete from origin…' });
  await expect(deleteThere).toBeEnabled();
  await page.keyboard.press('Escape');
  await nightly.click({ button: 'right' });
  menu = page.getByRole('menu', { name: 'Tag nightly' });
  await menu.getByRole('menuitem', { name: 'Delete tag' }).click();
  await expect(deleteThere).toBeDisabled();
  await deleteThere.hover();
  await expect(page.getByText('origin does not have nightly')).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Push to origin' }).click();
  await expect(page.getByRole('status')).toContainText('nightly is on origin now');
  await expect(toPush(nightly)).toHaveCount(0);
  await expect(toPush(tags)).toHaveCount(0);

  // Moved on origin meanwhile: the next fetch tells, and the tag here replaces origin's.
  git(origin, 'tag', '-f', 'nightly', 'main');
  await fetchOrigin();
  await expect(nightly.getByTitle('origin has another nightly')).toBeVisible();
  await nightly.click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Tag nightly' })
    .getByRole('menuitem', { name: 'Replace on origin…' })
    .click();
  const sheet = page.getByRole('dialog', { name: 'Replace tag nightly on origin' });
  await expect(sheet).toContainText(
    'Everyone who fetched nightly from origin keeps the old one: git does not replace a tag someone already has.',
  );
  await sheet.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('nightly on origin is the one here now');
  expect(git(origin, 'rev-parse', 'refs/tags/nightly')).toBe(git(repo, 'rev-parse', 'refs/tags/nightly'));
  await expect(nightly.getByTitle('origin has another nightly')).toHaveCount(0);
});

test('Refresh checks tags without fetching. An external fetch also updates the badges', async ({ page }) => {
  const { repo, origin } = withOwnRemote();
  git(repo, 'tag', 'nightly', 'main');
  git(origin, 'tag', 'remote-only', 'main');
  await open(page, repo);
  const tree = branchesPane(page).getByRole('tree');
  await tree.getByRole('treeitem', { name: /^Tags/ }).click();
  const nightly = tree.getByRole('treeitem', { name: 'nightly' });
  const badge = nightly.locator('[data-sync="up"]');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(badge).toHaveCount(1);
  expect(git(repo, 'tag', '--list', 'remote-only')).toBe('');

  // Pushing a tag need not change any local ref. FETCH_HEAD is the next signal.
  git(repo, 'push', '-q', 'origin', 'refs/tags/nightly');
  git(repo, 'fetch', '-q', '--no-tags', 'origin');
  await expect(badge).toHaveCount(0);
  await nightly.hover();
  await expect(page.getByRole('tooltip')).toContainText('On origin');
  await page.keyboard.press('Escape');
  git(origin, 'tag', '-d', 'nightly');
  await page.request.get(debugUrl(page, 'command', { command: 'refresh' }));
  await expect(badge).toHaveCount(1);
  expect(git(repo, 'tag', '--list', 'remote-only')).toBe('');
});

test('a failed check leaves the previous result on the card without claiming the tag is local-only', async ({
  page,
}) => {
  const { repo, origin } = withOwnRemote();
  git(repo, 'tag', 'nightly', 'main');
  await open(page, repo);
  const tree = branchesPane(page).getByRole('tree');
  await tree.getByRole('treeitem', { name: /^Tags/ }).click();
  const nightly = tree.getByRole('treeitem', { name: 'nightly' });
  const badge = nightly.locator('[data-sync="up"]');
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await refresh.click();
  await expect(badge).toHaveCount(1);
  git(repo, 'remote', 'set-url', 'origin', origin + '-offline');
  await refresh.click();
  await expect(badge).toHaveCount(0);
  await nightly.hover();
  await expect(page.getByRole('tooltip')).toContainText('Last check failed');
  await expect(page.getByRole('tooltip')).toContainText('Not on origin');
  git(repo, 'remote', 'set-url', 'origin', origin);
  await refresh.click();
  await expect(badge).toHaveCount(1);
});
