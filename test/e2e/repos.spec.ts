import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { copyDemoWithRemote } from './syncFixtures';
import {
  chooseSearchMode,
  copyDemo,
  debugUrl,
  drag,
  fileButton,
  git,
  graphRow,
  openedDiffs,
  pauseRpc,
} from './support';

test.use({ viewport: { width: 1440, height: 560 } });

/** git in a repository of Erin's; her commits are made on `date` when there is one. */
function gitAsErin(repo: string, date: string | undefined, ...args: string[]): string {
  const when = date ? `${date}T12:00:00Z` : undefined;
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Erin Example',
      GIT_AUTHOR_EMAIL: 'erin@nimbus.dev',
      GIT_COMMITTER_NAME: 'Erin Example',
      GIT_COMMITTER_EMAIL: 'erin@nimbus.dev',
      ...(when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}),
    },
  }).trim();
}

/** A copy of the demo repository, and a second repository whose commits fall between its own. */
function twoRepositories(aurora = copyDemo()): { aurora: string; nimbus: string } {
  const nimbus = join(dirname(aurora), 'nimbus');
  execFileSync('git', ['init', '-q', '-b', 'main', nimbus]);
  const commit = (date: string, subject: string, file: string) => {
    writeFileSync(join(nimbus, file), `${subject}\n`);
    gitAsErin(nimbus, date, 'add', '--', file);
    gitAsErin(nimbus, date, 'commit', '-q', '-m', subject);
  };
  commit('2024-01-20', 'Start the nimbus service', 'README.md');
  commit('2024-03-30', 'Read settings from the environment', 'config.go');
  gitAsErin(nimbus, undefined, 'checkout', '-q', '-b', 'feature/metrics');
  commit('2024-04-21', 'Export request metrics', 'metrics.go');
  gitAsErin(nimbus, undefined, 'checkout', '-q', 'main');
  commit('2024-06-05', 'Log slow requests', 'log.go');
  return { aurora, nimbus };
}

/** The harness with several repositories in one session (the first one is the active one). */
function params(repos: readonly string[], session: string): string {
  const search = new URLSearchParams({ theme: 'dark-modern', session });
  for (const repo of repos) search.append('repo', repo);
  return search.toString();
}

test('compact log keeps all repositories reachable with oversized saved panes', async ({ page }) => {
  const { aurora, nimbus } = twoRepositories();
  await page.addInitScript(() => {
    localStorage.setItem('lanefold.size.details.width', '960');
    localStorage.setItem('lanefold.size.details.height', '480');
  });
  await page.setViewportSize({ width: 800, height: 400 });
  await page.goto(`/?${params([aurora, nimbus], randomUUID())}`);
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await expect(page.getByRole('tab', { name: /All repositories/ })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Log slow requests')).toBeInViewport();
  await page.setViewportSize({ width: 520, height: 300 });
  await graphRow(page, 'Log slow requests').click();
  const pane = page.getByRole('complementary', { name: 'Commit details' });
  await expect(pane).toContainText('nimbus');
  await expect(graphRow(page, 'Add dark mode toggle')).toBeInViewport({ ratio: 1 });
  const view = pane.getByRole('button', { name: 'View changes' });
  await view.click();
  await fileButton(pane, /log\.go/).click();
  await expect.poll(async () => (await openedDiffs(page)).at(-1)?.repo).toMatch(/\/nimbus$/);
  await pane.getByRole('button', { name: 'Back to graph' }).click();
  await graphRow(page, 'Add dark mode toggle').click({ modifiers: ['ControlOrMeta'] });
  await expect(pane).toContainText('2 commits selected');
  await view.click();
  await expect(pane).toContainText('cannot be compared');
});

test('the names behind a +N have their menus in all repositories, and in a comparison too', async ({
  page,
}) => {
  const { aurora, nimbus } = twoRepositories();
  const names = ['a-rather-long-tag-name', 'another-quite-long-tag-name', 'one-more-quite-long-tag-name'];
  for (const name of names) {
    gitAsErin(nimbus, undefined, 'tag', name, 'main');
    git(aurora, 'tag', name, 'feature/search');
  }
  // Wide enough for the branch beside its tags, also in a wide font.
  await page.setViewportSize({ width: 1700, height: 700 });
  await page.goto(`/?${params([aurora, nimbus], randomUUID())}`);
  await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Compare with main' }).click();
  await page.setViewportSize({ width: 820, height: 700 });
  const list = page.getByRole('menu', { name: /^\d more on this commit$/ });
  await graphRow(page, 'Show recent searches').locator('[data-lf-key^="more "]').click();
  await list.getByRole('menuitem').last().hover();
  await expect(page.getByRole('menuitem', { name: 'Delete local tag' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);

  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await graphRow(page, 'Log slow requests').locator('[data-lf-key^="more "]').click();
  await list.getByRole('menuitem').last().hover();
  await expect(page.getByRole('menuitem', { name: 'Show in nimbus' })).toBeVisible();
});

test('all repositories in one graph: markers, details from each, filter, Show in', async ({ page }) => {
  const { aurora, nimbus } = twoRepositories();
  const query = params([aurora, nimbus], randomUUID());
  await page.goto(`/?${query}`);
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();

  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await expect(page.getByRole('tab', { name: /All repositories/ })).toHaveAttribute('aria-selected', 'true');

  await expect(page.getByPlaceholder('Search 24 commits', { exact: true })).toBeVisible();
  // Both histories, newest first, each row marked with its repository (no uncommitted rows).
  const order = ['Add dark mode toggle', 'Log slow requests', 'Improve README', 'Update dependencies'];
  for (const [index, subject] of order.entries())
    await expect(graphRow(page, subject)).toHaveAttribute('aria-rowindex', String(index + 2));
  await expect(
    graphRow(page, 'Log slow requests').getByRole('gridcell', { name: 'nimbus', exact: true }),
  ).toHaveCount(1);
  await expect(
    graphRow(page, 'Add dark mode toggle').getByRole('gridcell', { name: 'aurora', exact: true }),
  ).toHaveCount(1);
  await expect(graphRow(page, 'Uncommitted changes')).toHaveCount(0);

  await graphRow(page, 'Update dependencies').click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Go to parent Right arrow' }).locator('kbd .codicon-arrow-right'),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Go to child Left arrow' }).locator('kbd .codicon-arrow-left'),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  const legend = page.getByRole('group', { name: 'Repositories in this view' });
  await expect(legend.getByRole('button', { name: 'aurora', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(legend.getByRole('button', { name: 'nimbus', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Each commit's details and diffs come from its own repository.
  const details = page.getByRole('complementary', { name: 'Commit details' });
  await graphRow(page, 'Export request metrics').click();
  await expect(details.getByRole('heading', { name: 'Export request metrics' })).toBeVisible();
  await expect(details.getByRole('button', { name: 'Show in nimbus' })).toBeVisible();
  await fileButton(details, /metrics\.go/).click();
  await expect
    .poll(async () =>
      (await openedDiffs(page)).some(
        (diff) => diff.repo?.endsWith('/nimbus') && diff.right?.endsWith(':metrics.go'),
      ),
    )
    .toBe(true);
  // A file opens as it is now in its own repository's working tree: that only reads.
  await graphRow(page, 'Log slow requests').click();
  await fileButton(details, /log\.go/).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open file' }).click();
  await expect
    .poll(async () => (await openedDiffs(page)).at(-1))
    .toMatchObject({ repo: expect.stringMatching(/\/nimbus$/), right: 'WORKTREE:log.go' });
  await graphRow(page, 'Update dependencies').click();
  await expect(details.getByRole('button', { name: 'Show in aurora' })).toBeVisible();
  await expect(fileButton(details, /package\.json/)).toBeVisible();

  // Commits of two repositories cannot be compared: the pane says so.
  await graphRow(page, 'Export request metrics').click({ modifiers: ['ControlOrMeta'] });
  await expect(details).toContainText('aurora and nimbus are separate repositories');
  await expect(details).toContainText('cannot be compared');

  // The legend filters repositories out and back in.
  await legend.getByRole('button', { name: 'nimbus', exact: true }).click();
  await expect(legend.getByRole('button', { name: 'nimbus', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(graphRow(page, 'Log slow requests')).toHaveCount(0);
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await legend.getByRole('button', { name: 'nimbus', exact: true }).click();
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();

  // Only reading here: changes are made in the repository's own log, which "Show in" opens.
  await graphRow(page, 'Export request metrics').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /Check out, branch, merge, rebase/ })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Show in nimbus' }).click();
  const repoChip = page.getByRole('banner').getByRole('button', { name: /^nimbus/ });
  await expect(repoChip).toBeVisible();
  await expect(graphRow(page, 'Export request metrics')).toHaveAttribute('aria-selected', 'true');
  // "All repositories" is no repository's: every repository's tabs have it.
  await expect(page.getByRole('tab', { name: /All repositories/ })).toHaveAttribute('aria-selected', 'false');

  // Back in aurora, it is where aurora had it, still open.
  await repoChip.click();
  await page.getByRole('menuitemcheckbox', { name: /aurora/ }).click();
  await expect(page.getByRole('tab', { name: /All repositories/ })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();

  // It is kept, renamed or not, like any tab.
  await page.getByRole('tab', { name: /All repositories/ }).dblclick();
  await page.getByRole('textbox', { name: 'Tab name' }).fill('Everything');
  await page.keyboard.press('Enter');
  await page.reload();
  await expect(page.getByRole('tab', { name: /Everything/ })).toHaveAttribute('aria-selected', 'true');
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();
  await page
    .getByRole('banner')
    .getByRole('button', { name: /^aurora/ })
    .click();
  await page.getByRole('menuitemcheckbox', { name: /nimbus/ }).click();
  await expect(repoChip).toBeVisible();
  await expect(page.getByRole('tab', { name: /Everything/ })).toBeVisible();
});

/** nimbus (as above) and an app with a submodule, libs/lib. */
function appAndNimbus(): { app: string; nimbus: string } {
  const { nimbus } = twoRepositories();
  const dir = resolve(nimbus, '..');
  const lib = join(dir, 'lib');
  const app = join(dir, 'app');
  mkdirSync(lib);
  mkdirSync(app);
  git(lib, 'init', '-q', '-b', 'main');
  for (const step of [1, 2]) {
    writeFileSync(join(lib, 'lib.txt'), `step ${step}\n`);
    git(lib, 'add', 'lib.txt');
    git(lib, 'commit', '-q', '-m', `Lib step ${step}`);
  }
  git(app, 'init', '-q', '-b', 'main');
  writeFileSync(join(app, 'README.md'), '# App\n');
  git(app, 'add', 'README.md');
  git(app, 'commit', '-q', '-m', 'Start the app');
  git(app, 'submodule', 'add', '-q', '--', lib, 'libs/lib');
  git(app, 'commit', '-q', '-m', 'Add lib');
  return { app, nimbus };
}

test('the view follows repositories that open and close, and their colors stay', async ({
  page,
  request,
}) => {
  const { app, nimbus } = appAndNimbus();
  const query = params([app, nimbus], randomUUID());
  await page.goto(`/?${query}`);
  await expect(graphRow(page, 'Add lib')).toBeVisible();
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();
  const legend = page.getByRole('group', { name: 'Repositories in this view' });
  // A legend swatch's color (its style names it).
  const color = (name: string) =>
    legend.getByRole('button', { name, exact: true }).locator('span').first().getAttribute('style');
  const colors = { app: await color('app'), nimbus: await color('nimbus') };
  expect(colors.app).toMatch(/--lf-repo: rgb/);
  expect(colors.app).not.toBe(colors.nimbus);

  // Opening the submodule (from app's own log) adds a repository, and makes it the active one.
  await page.locator('[role="tab"][title="All"]').click();
  await page
    .getByRole('complementary', { name: 'Branches' })
    .getByRole('tree', { name: 'Submodules' })
    .getByRole('treeitem', { name: /^libs\/lib/ })
    .dblclick();
  await expect(page.locator('header').getByTitle(join(app, 'libs/lib'), { exact: true })).toBeVisible();
  await expect(graphRow(page, 'Lib step 2')).toBeVisible();

  // Its tabs have "All repositories" too, which now shows it as well; the others keep their colors.
  await page.getByRole('tab', { name: /All repositories/ }).click();
  await expect(legend.getByRole('button', { name: 'lib', exact: true })).toBeVisible();
  await expect(graphRow(page, 'Lib step 2').getByRole('gridcell', { name: 'lib', exact: true })).toHaveCount(
    1,
  );
  await expect(legend.getByRole('button', { name: 'lib', exact: true })).toBeVisible();
  expect({ app: await color('app'), nimbus: await color('nimbus') }).toEqual(colors);

  // A repository that closes leaves the view.
  expect((await request.get(debugUrl(page, 'close-repository', { folder: nimbus }))).status()).toBe(204);
  await expect(legend.getByRole('button', { name: 'nimbus', exact: true })).toHaveCount(0);
  await expect(graphRow(page, 'Log slow requests')).toHaveCount(0);
  await expect(graphRow(page, 'Add lib')).toBeVisible();
  expect(await color('app')).toBe(colors.app);
});

test('in a narrow panel the legend is a menu', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const { aurora, nimbus } = twoRepositories();
  await page.goto(`/?${params([aurora, nimbus], randomUUID())}`);
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();

  const repositories = page.getByRole('button', { name: 'Repositories in this view' });
  await repositories.click();
  await page.getByRole('menuitemcheckbox', { name: 'nimbus' }).click();
  await expect(graphRow(page, 'Log slow requests')).toHaveCount(0);
  await repositories.click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'nimbus' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  // The last one shown stays.
  await expect(page.getByRole('menuitemcheckbox', { name: 'aurora' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Show every repository' }).click();
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();
});

test('each repository’s main line takes its color, kept when filtering', async ({ page }) => {
  const { aurora, nimbus } = twoRepositories();
  await page.goto(`/?${params([aurora, nimbus], randomUUID())}`);
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();

  const legend = page.getByRole('group', { name: 'Repositories in this view' });
  // A legend swatch's color, and a pill's (its commit's lane color), from their styles.
  const property = (style: string | null, name: string) =>
    (style ?? '')
      .split(';')
      .map((declaration) => declaration.split(':'))
      .find(([key]) => key?.trim() === name)?.[1]
      ?.trim();
  const repoColor = async (name: string) =>
    property(
      await legend.getByRole('button', { name, exact: true }).locator('span').first().getAttribute('style'),
      '--lf-repo',
    );
  const laneColor = async (subject: string, pill: string) =>
    property(
      await graphRow(page, subject).getByText(pill, { exact: true }).locator('..').getAttribute('style'),
      '--c',
    );
  const colors = { aurora: await repoColor('aurora'), nimbus: await repoColor('nimbus') };
  expect(colors.aurora).toMatch(/^rgb/);
  expect(await laneColor('Add dark mode toggle', 'main')).toBe(colors.aurora);
  // Down its first parents (origin/main: with one remote, its pills leave off its name).
  expect(await laneColor('Improve README', 'main')).toBe(colors.aurora);
  expect(await laneColor('Log slow requests', 'main')).toBe(colors.nimbus);
  // Other lines take other colors.
  for (const [subject, pill] of [
    ['Show recent searches', 'feature/search'],
    ['Export request metrics', 'feature/metrics'],
  ] as const)
    expect([colors.aurora, colors.nimbus]).not.toContain(await laneColor(subject, pill));

  // Filtering repaints nothing.
  await page.getByRole('textbox', { name: /Search commits/ }).fill('README');
  await chooseSearchMode(page, 'Filter');
  await expect(graphRow(page, 'Add dark mode toggle')).toHaveCount(0);
  await expect.poll(() => laneColor('Improve README', 'main')).toBe(colors.aurora);
});

test('All repositories refreshes tag badges when a remote check completes', async ({ page }) => {
  const { aurora, nimbus } = twoRepositories();
  git(nimbus, 'remote', 'add', 'origin', aurora);
  git(nimbus, 'tag', 'nightly', 'main');
  await page.goto('/?' + params([aurora, nimbus], randomUUID()));
  await page.getByRole('button', { name: 'New view' }).click();
  await page.getByRole('menuitem', { name: /All repositories/ }).click();
  const row = graphRow(page, 'Log slow requests');
  await expect(row.getByText('nightly', { exact: true })).toBeVisible();
  const arrow = row.locator('.codicon-arrow-small-up');
  await expect(arrow).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(arrow).toHaveCount(1);
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
});

async function switchToNimbus(page: Page) {
  const banner = page.getByRole('banner');
  await banner.getByRole('button', { name: /^aurora/ }).click();
  await page.getByRole('menuitemcheckbox', { name: /nimbus/ }).click();
  await expect(banner.getByRole('button', { name: /^nimbus/ })).toBeVisible();
}

/** Switch while staging is pending or while the commit result is on its way back. */
async function pauseForSwitch(page: Page, method: 'op.execute' | 'op.plan' | 'index.stage') {
  const paused = await pauseRpc(page, method);
  return () => paused(() => switchToNimbus(page));
}

for (const timing of ['after checkout', 'while checkout is finishing'] as const) {
  test(`New branch here cannot follow a repository switch ${timing}`, async ({ page }) => {
    const aurora = copyDemo({ stash: true });
    const nimbus = join(dirname(aurora), 'nimbus');
    git(aurora, 'clone', '-q', aurora, nimbus);
    const switchPending =
      timing === 'while checkout is finishing' && (await pauseForSwitch(page, 'op.execute'));
    await page.goto('/?' + params([aurora, nimbus], randomUUID()));
    await graphRow(page, 'Update dependencies').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Check out this commit/ }).click();
    const status = page.getByRole('status');
    const create = status.getByRole('button', { name: 'New branch here…' });
    if (switchPending) {
      await switchPending();
      await expect(auroraNotice(page)).toContainText('aurora · Checked out', { timeout: 3000 });
      await expect(auroraNotice(page).getByRole('button', { name: 'Open aurora' })).toBeVisible();
    } else {
      await expect(create).toBeVisible();
      await switchToNimbus(page);
    }
    await expect(create).toBeHidden({ timeout: 2000 });
    expect(git(aurora, 'branch', '--show-current')).toBe('');
    expect(git(nimbus, 'branch', '--show-current')).toBe('main');
  });
}

test('the cherry-pick suggestion expires when leaving its repository', async ({ page }) => {
  // Both repositories have the same main and the commit to pick, so the wrong pick would succeed.
  const aurora = copyDemo({ stash: true });
  const nimbus = join(dirname(aurora), 'nimbus');
  git(aurora, 'clone', '-q', aurora, nimbus);
  const head = git(aurora, 'rev-parse', 'HEAD');
  await page.goto('/?' + params([aurora, nimbus], randomUUID()));
  await graphRow(page, 'Show recent searches').click();
  await drag(page, 'Show recent searches', 'Update dependencies');
  const pick = page.getByRole('button', { name: 'Cherry-pick onto main' });
  await expect(pick).toBeVisible();
  await switchToNimbus(page);
  // Check well before the suggestion's normal six-second timeout.
  await expect(pick).toBeHidden({ timeout: 2000 });
  const banner = page.getByRole('banner');
  await banner.getByRole('button', { name: /^nimbus/ }).click();
  await page.getByRole('menuitemcheckbox', { name: /aurora/ }).click();
  await expect(banner.getByRole('button', { name: /^aurora/ })).toBeVisible();
  await expect(pick).toBeHidden();
  expect(git(aurora, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(nimbus, 'rev-parse', 'HEAD')).toBe(head);
});

// A repository switch may also show a live loading status in the history grid.
function auroraNotice(page: Page) {
  return page.getByRole('status').filter({ hasText: 'aurora ·' });
}

for (const timing of ['before clicking', 'while staging'] as const) {
  test(`Stage all and amend expires on a repository switch ${timing}`, async ({ page }) => {
    // Both repositories have the target commit. A review in the wrong one could really run.
    const aurora = copyDemo();
    const nimbus = join(dirname(aurora), 'nimbus');
    git(aurora, 'clone', '-q', aurora, nimbus);
    git(aurora, 'reset', '-q');
    writeFileSync(join(nimbus, 'private.md'), 'unrelated');
    git(nimbus, 'add', 'private.md');
    const head = git(aurora, 'rev-parse', 'HEAD');
    const index = git(nimbus, 'write-tree');
    const switchPending = timing === 'while staging' && (await pauseForSwitch(page, 'index.stage'));
    await page.goto('/?' + params([aurora, nimbus], randomUUID()));
    await graphRow(page, 'Uncommitted changes').click();
    await drag(page, 'Uncommitted changes', 'Add dark mode toggle');
    const action = page.getByRole('button', { name: 'Stage all and amend…' });
    await expect(action).toBeVisible();
    if (switchPending) {
      await action.click();
      await switchPending();
      await expect(auroraNotice(page)).toContainText('aurora · Amend stopped');
      expect(git(aurora, 'diff', '--cached', '--name-only')).toBe('NOTES.md\nsrc/dashboard.css');
    } else {
      await switchToNimbus(page);
      await expect(action).toBeHidden({ timeout: 2000 });
      expect(git(aurora, 'diff', '--cached', '--name-only')).toBe('');
    }
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(git(aurora, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(nimbus, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(nimbus, 'write-tree')).toBe(index);
  });
}

for (const trigger of ['button', 'shortcut'] as const) {
  test(`Commit & Push stays with its original repository after switching (${trigger})`, async ({ page }) => {
    const { repo: aurora, remote, dir } = copyDemoWithRemote();
    const { nimbus } = twoRepositories(aurora);
    const other = join(dir, 'nimbus.git');
    git(nimbus, 'init', '--bare', '-q', other);
    git(nimbus, 'remote', 'add', 'origin', other);
    git(nimbus, 'push', '-q', '-u', 'origin', 'main');
    const before = git(other, 'rev-parse', 'main');
    git(nimbus, 'commit', '--allow-empty', '-qm', 'Local-only notes');
    const switchRepo = await pauseForSwitch(page, 'op.execute');
    await page.goto('/?' + params([aurora, nimbus], randomUUID()));
    await graphRow(page, 'Uncommitted changes').click();
    const box = page.getByRole('textbox', { name: 'Commit message' });
    await box.fill('Notes for Aurora');
    if (trigger === 'button') await page.getByRole('button', { name: 'Commit & Push' }).click();
    else await box.press('Control+Shift+Enter');
    await box.fill('Next draft for Aurora');
    await switchRepo();
    await expect(auroraNotice(page)).toContainText('aurora · Pushed main to origin');
    expect(git(aurora, 'log', '-1', '--format=%s')).toBe('Notes for Aurora');
    expect(git(remote, 'rev-parse', 'main')).toBe(git(aurora, 'rev-parse', 'HEAD'));
    expect(git(other, 'rev-parse', 'main')).toBe(before);
    await page.getByRole('button', { name: 'Open aurora' }).click();
    await expect(graphRow(page, 'Notes for Aurora')).toBeVisible();
    await graphRow(page, 'Uncommitted changes').click();
    await expect(box).toHaveValue('Next draft for Aurora');
  });
}

test('a repository switch before Git starts leaves the commit draft and both indexes alone', async ({
  page,
}) => {
  const { aurora, nimbus } = twoRepositories();
  writeFileSync(join(nimbus, 'private.md'), 'unrelated');
  git(nimbus, 'add', 'private.md');
  const snapshot = () =>
    [aurora, nimbus].map((repo) => [git(repo, 'rev-parse', 'HEAD'), git(repo, 'write-tree')]);
  const before = snapshot();
  const switchRepo = await pauseForSwitch(page, 'op.plan');
  await page.goto('/?' + params([aurora, nimbus], randomUUID()));
  await graphRow(page, 'Uncommitted changes').click();
  const box = page.getByRole('textbox', { name: 'Commit message' });
  await box.fill('Keep this draft');
  await box.press('Control+Enter');
  await switchRepo();
  await expect(auroraNotice(page)).toContainText('aurora · Commit stopped');
  expect(snapshot()).toEqual(before);
  await page.getByRole('button', { name: 'Open aurora' }).click();
  // Both repositories have an Uncommitted changes row. Wait for Aurora's graph.
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await graphRow(page, 'Uncommitted changes').click();
  await expect(box).toHaveValue('Keep this draft');
});

test('switching repositories while staging cannot commit the other repository’s files', async ({ page }) => {
  const { aurora, nimbus } = twoRepositories();
  git(aurora, 'reset', '-q');
  writeFileSync(join(nimbus, 'private.md'), 'unrelated');
  git(nimbus, 'add', 'private.md');
  const before = git(nimbus, 'rev-parse', 'HEAD');
  const switchRepo = await pauseForSwitch(page, 'index.stage');
  await page.goto('/?' + params([aurora, nimbus], randomUUID()));
  await graphRow(page, 'Uncommitted changes').click();
  const box = page.getByRole('textbox', { name: 'Commit message' });
  await box.fill('Dashboard update');
  const css = page
    .getByRole('complementary', { name: 'Commit details' })
    .getByRole('listitem')
    .filter({ hasText: 'dashboard.css' })
    .first();
  await css.hover();
  await css.getByRole('button', { name: 'Stage src/dashboard.css' }).click();
  await box.press('Control+Enter');
  await switchRepo();
  await expect(auroraNotice(page)).toContainText('aurora · Commit stopped');
  expect(git(nimbus, 'rev-parse', 'HEAD')).toBe(before);
  expect(git(nimbus, 'diff', '--cached', '--name-only')).toBe('private.md');
  expect(git(aurora, 'diff', '--cached', '--name-only')).toBe('src/dashboard.css');
});

test('a background push needing review leaves the current repository in view', async ({ page }) => {
  const { repo: aurora, remote } = copyDemoWithRemote();
  const { nimbus } = twoRepositories(aurora);
  const before = git(remote, 'rev-parse', 'main');
  const switchRepo = await pauseForSwitch(page, 'op.execute');
  await page.goto('/?' + params([aurora, nimbus], randomUUID()));
  await graphRow(page, 'Uncommitted changes').click();
  const box = page.getByRole('textbox', { name: 'Commit message' });
  await box.fill('Request review');
  await box.press('Control+Shift+Enter');
  await expect.poll(() => git(aurora, 'log', '-1', '--format=%s')).toBe('Request review');
  git(aurora, 'config', 'branch.main.merge', 'refs/heads/other');
  await switchRepo();
  await expect(auroraNotice(page)).toContainText('aurora · Push needs review');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(graphRow(page, 'Log slow requests')).toBeVisible();
  expect(git(remote, 'rev-parse', 'main')).toBe(before);
  expect(git(remote, 'branch', '--list', 'other')).toBe('');
});
