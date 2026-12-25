import axe, { type AxeResults, type RunOptions } from 'axe-core';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ThemeSnapshot } from '../../src/shared/protocol';
import { lowContrast } from './contrast';
import { OWN_CHANGE, withMerge } from './mergeFixture';
import { DEMO_REMOTE, DEMO_REPO, harnessUrl } from './paths';
import { rewriteSearchBranch } from './rewriteFixture';
import { signedDemo } from './signing';
import {
  branchButton,
  copyDemo,
  debugUrl,
  fileButton,
  git,
  graphRow,
  repoButton,
  setSettings,
  tickOption,
} from './support';

/**
 * Accessibility audit: axe (WCAG 2.1 A and AA) over every view and the transient UI (menus,
 * the review sheet, the history editor, inline diffs), in each harness theme. Text contrast of
 * the history editor, split banner and commit box is also measured through their colour layers (see contrast.ts).
 *
 * A test goes through its views once and audits each state in every theme, switching the theme in
 * place as VS Code does: getting to a state costs far more than another look at it.
 */
const THEMES = ['dark-modern', 'light-modern', 'dark-hc', 'light-hc'] as const;
type Theme = (typeof THEMES)[number];

/** The theme the pages open in, and are in between audits. */
const theme: Theme = 'dark-modern';

const SNAPSHOTS = Object.fromEntries(
  THEMES.map((name) => [name, JSON.parse(readFileSync(`dev/harness/themes/${name}.json`, 'utf8'))]),
) as Record<Theme, ThemeSnapshot>;

// Reduced motion: moves and resizes are instant and CSS fades shorter, so audits wait less for them.
test.use({ reducedMotion: 'reduce' });
// A test runs dozens of axe audits, and on a busy machine one alone can take a second or more.
test.describe.configure({ timeout: 180_000 });

/** A second, small repository next to a copy of the demo one. */
function secondRepository(next: string): string {
  const repo = join(next, '..', 'nimbus');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Erin Example',
    GIT_AUTHOR_EMAIL: 'erin@nimbus.dev',
    GIT_COMMITTER_NAME: 'Erin Example',
    GIT_COMMITTER_EMAIL: 'erin@nimbus.dev',
  };
  for (const [date, subject] of [
    ['2024-02-01T12:00:00Z', 'Start the nimbus service'],
    ['2024-05-01T12:00:00Z', 'Log slow requests'],
  ]) {
    writeFileSync(join(repo, `${subject.length}.txt`), `${subject}\n`);
    execFileSync('git', ['-C', repo, 'add', '-A'], { env });
    execFileSync('git', ['-C', repo, 'commit', '-q', '-m', subject], {
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  }
  return repo;
}

/**
 * Waits until nothing has animated for a few frames in a row: no CSS transition or animation, and
 * none of the fades motion plays as Web Animations (it starts them a frame after an element
 * appears). Endless animations, like spinners, do not count, nor do those that follow scrolling:
 * they are there as long as their element is.
 */
async function animationsFinished(page: Page): Promise<void> {
  await page.evaluate(async () => {
    // The test project has no DOM types: what is used of them, typed as far as needed.
    const scope = globalThis as unknown as {
      document: {
        timeline: unknown;
        getAnimations(): {
          playState: string;
          timeline: unknown;
          effect: { getComputedTiming(): { endTime?: unknown } } | null;
        }[];
      };
      requestAnimationFrame(callback: () => void): number;
    };
    const animating = () =>
      scope.document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === 'running' &&
            animation.timeline === scope.document.timeline &&
            animation.effect?.getComputedTiming().endTime !== Infinity,
        );
    let still = 0;
    while (still < 3) {
      await new Promise<void>((resolve) => scope.requestAnimationFrame(() => resolve()));
      still = animating() ? 0 : still + 1;
    }
  });
}

/** Switches the page's theme as VS Code does: the variables on <html>, the class and kind on <body>. */
async function setTheme(page: Page, name: Theme): Promise<void> {
  await page.evaluate(({ variables, bodyClass, themeKind }) => {
    // The test project has no DOM types: what is used of them, typed as far as needed.
    const { document } = globalThis as unknown as {
      document: {
        documentElement: {
          style: ArrayLike<string> & {
            setProperty(name: string, value: string): void;
            removeProperty(name: string): void;
          };
        };
        body: { className: string; dataset: Record<string, string> };
      };
    };
    const { style } = document.documentElement;
    for (const name of Array.from(style))
      if (name.startsWith('--vscode-') && !(name in variables)) style.removeProperty(name);
    for (const [name, value] of Object.entries(variables)) style.setProperty(name, value);
    document.body.className = bodyClass;
    document.body.dataset.vscodeThemeKind = themeKind;
  }, SNAPSHOTS[name]);
}

/** Runs a check of the page as it is in every theme, then goes back to the theme it opened in. */
async function inEveryTheme(page: Page, check: (name: Theme) => Promise<void>): Promise<void> {
  for (const name of THEMES) {
    await setTheme(page, name);
    // Half-faded text reads as low contrast: entrance animations and colour fades finish first.
    await animationsFinished(page);
    await check(name);
  }
  await setTheme(page, theme);
}

/**
 * axe's WCAG 2.1 A and AA rules on the page (or only `within` a part of it). axe is loaded once a
 * page and run in it directly, with details of violations only: @axe-core/playwright loads it anew
 * for every audit and opens a second page to put the results of frames together (there are none
 * here), which took six times as long for the same violations.
 */
async function runAxe(page: Page, within?: string): Promise<AxeResults> {
  if (!(await page.evaluate(() => 'axe' in globalThis))) await page.evaluate(axe.source);
  const options: RunOptions = {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    resultTypes: ['violations'],
  };
  return page.evaluate(
    ([selector, runOptions]) => {
      const scope = globalThis as unknown as {
        document: unknown;
        axe: { run(context: unknown, options: RunOptions): Promise<AxeResults> };
      };
      return scope.axe.run(selector ?? scope.document, runOptions);
    },
    [within, options] as const,
  );
}

/**
 * Runs axe on the page as it is (or only `within` a part of it), in every theme, and reports every
 * violation (the test goes on to the next state).
 */
async function audit(page: Page, state: string, within?: string): Promise<void> {
  await inEveryTheme(page, async (name) => {
    const results = await runAxe(page, within);
    const report = results.violations.map(
      (violation) =>
        `${violation.id} (${violation.impact}): ${violation.help}\n` +
        violation.nodes
          .slice(0, 6)
          .map(
            (node) => `    ${node.target.join(' ')} — ${node.failureSummary?.split('\n').slice(1).join(' ')}`,
          )
          .join('\n'),
    );
    expect.soft(report, `${state} (${name}): accessibility violations`).toEqual([]);
  });
}

/** Measures the text contrast of a part of the page in every theme (see contrast.ts). */
async function auditContrast(target: Locator, state: string): Promise<void> {
  await inEveryTheme(target.page(), async (name) => {
    expect.soft(await lowContrast(target), `${state} (${name}): text contrast`).toEqual([]);
  });
}

test.describe('accessibility', () => {
  test('log, details, branches and uncommitted changes', async ({ page }) => {
    await page.goto(harnessUrl({ repo: copyDemo(), theme }));
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    await audit(page, 'log, nothing selected');
    await graphRow(page, 'Add dark mode toggle').click();
    await expect(page.getByRole('complementary', { name: 'Commit details' })).toContainText(
      'Add dark mode toggle',
    );
    await page.getByRole('button', { name: 'Show changes in theme.ts' }).click();
    await expect(page.getByRole('group', { name: /^Preview of the changes/ })).toContainText('dark = true');
    await audit(page, 'one commit selected, with a preview of a file’s changes');
    await graphRow(page, 'Uncommitted changes').click();
    await expect(page.getByRole('form', { name: 'Commit' })).toBeVisible();
    await audit(page, 'uncommitted changes');
    const details = page.getByRole('complementary', { name: 'Commit details' });
    await details.getByRole('button', { name: 'Show changes in dashboard.css' }).click();
    await expect(details.getByRole('listbox').first()).toBeVisible();
    // Expanding the diff can move the row away from the pointer. Check its hover contrast too.
    await details.getByRole('button', { name: 'Hide changes in dashboard.css' }).hover();
    await audit(page, 'an inline diff with the file row hovered');
    await page.setViewportSize({ width: 820, height: 330 });
    await expect(details.getByRole('button', { name: 'Commit message', exact: true })).toBeVisible();
    await audit(page, 'inline diff with folded commit form');
    await page.setViewportSize({ width: 1280, height: 420 });
    await graphRow(page, 'Add dark mode toggle').click();
    await graphRow(page, 'Merge branch').click({ modifiers: ['Control'] });
    await audit(page, 'two commits compared');
    await graphRow(page, 'Add city search box').click();
    await graphRow(page, 'Debounce search requests').click({ modifiers: ['Shift'] });
    await expect(details).toContainText('Includes both commits');
    await audit(page, 'combined changes');
    await details.getByRole('radio', { name: 'Individual edits', exact: true }).click();
    await details.getByRole('button', { name: 'Show changes in search.tsx' }).click();
    await expect(details).toContainText('debounced');
    await audit(page, 'each selected edit to a file');
  });

  test('Reset review, compact and with its list of modes', async ({ page }) => {
    const repo = copyDemo();
    git(
      repo,
      'branch',
      '-m',
      'release/2026-12-21/feature-team-integration-keep-customer-configuration-and-shortcuts-synchronized',
    );
    await page.setViewportSize({ width: 360, height: 300 });
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Improve README').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: /Reset .* to here/ }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('radio', { name: 'Hard' }).click();
    await expect(sheet.getByRole('button', { name: 'Hard reset' })).toBeEnabled();
    await audit(page, 'hard reset', '[data-operation-sheet]');
    await sheet.getByRole('heading', { name: 'Git commands' }).scrollIntoViewIfNeeded();
    await audit(page, 'reset commands', '[data-operation-sheet]');
    await page.setViewportSize({ width: 1000, height: 600 });
    await expect(sheet.getByText('Keep your files. Changes become unstaged.')).toBeVisible();
    await audit(page, 'reset modes', '[data-operation-sheet]');
  });

  test('compact log summary and full details', async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 300 });
    await page.goto(harnessUrl({ theme }));
    await graphRow(page, 'Add dark mode toggle').click();
    const pane = page.getByRole('complementary', { name: 'Commit details' });
    await expect(pane).toContainText('1 file changed');
    await audit(page, 'compact selection');
    await pane.getByRole('button', { name: 'View changes' }).click();
    await expect(pane.getByRole('heading', { name: 'Add dark mode toggle' })).toBeVisible();
    await audit(page, 'expanded details');
  });

  test('a file’s history across renames, and its view options', async ({ page }) => {
    const repo = copyDemo({ stash: true });
    git(repo, 'mv', 'src/forecast.ts', 'src/weather.ts');
    git(repo, 'commit', '-q', '-m', 'Rename the forecast client to weather');
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Rename the forecast client to weather').click();
    const details = page.getByRole('complementary', { name: 'Commit details' });
    await fileButton(details, /weather\.ts/).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'History of this file' }).click();
    await expect(page.getByTitle(/^Commits that touch src\/weather\.ts/)).toContainText('and 1 earlier name');
    await expect(graphRow(page, 'Add forecast API client')).toBeVisible();
    await audit(page, 'file history with an earlier name');
    // (One of the settings is the workspace's to decide.)
    await setSettings(page, { ofWorkspace: ['density'] });
    await page.getByRole('button', { name: 'View options' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Follow renames' })).toBeVisible();
    await audit(page, 'view options of a file history');
    await page.getByRole('menuitem', { name: /^Look/ }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Compact' }).hover();
    await expect(page.getByText('The settings of this workspace decide it')).toBeVisible();
    await audit(page, 'the look in view options');
    await auditContrast(page.getByRole('menu', { name: 'Look' }), 'the look in view options');
  });

  test('the search box: its tips, the regular expression switch and a bad expression', async ({ page }) => {
    await page.goto(harnessUrl({ repo: DEMO_REPO, theme }));
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    const search = page.getByRole('textbox', { name: /Search commits/ });
    await search.focus();
    await expect(page.getByRole('group', { name: 'Search operators' })).toContainText('changed:');
    await audit(page, 'search tips');
    await page.getByRole('button', { name: 'Use regular expressions' }).click();
    await search.fill('changed:"cache\\.(get|set)"');
    await expect(page.locator('label').filter({ has: search })).toContainText('1');
    await audit(page, 'a search with regular expressions on');
    await search.fill('changed:cache.(get');
    await expect(page.getByRole('alert')).toContainText('is not a regular expression git can read');
    await audit(page, 'a search git cannot read');
  });

  test('menus, the review sheet and the history editor', async ({ page }) => {
    await page.goto(harnessUrl({ repo: copyDemo(), theme }));
    await graphRow(page, 'Add dark mode toggle').click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await audit(page, 'commit menu');
    await page.getByRole('menuitem', { name: /New branch/ }).click();
    // A sheet is dimmed until its plan comes (slow under load): audited once the plan names it.
    await expect(page.getByRole('dialog', { name: 'Create a branch' })).toBeVisible();
    await audit(page, 'review sheet with a form');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    await tree.getByRole('treeitem', { name: /^origin\s*\d/ }).click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await audit(page, 'remote menu');
    await page.keyboard.press('Escape');
    await tree.getByRole('treeitem', { name: 'Add remote…' }).click();
    await expect(page.getByRole('dialog', { name: 'Add a remote' })).toBeVisible();
    await audit(page, 'add remote sheet');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await repoButton(page).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await audit(page, 'repository menu');
    await page.keyboard.press('Escape');
    await branchButton(page).click();
    const branches = page.getByRole('dialog', { name: 'Switch branch' });
    await expect(branches).toBeVisible();
    await audit(page, 'branches to switch to');
    await auditContrast(branches, 'branches to switch to');
    await page.keyboard.type('nothing like it');
    await expect(branches.getByRole('option')).toHaveCount(0);
    await audit(page, 'a new branch offered where none matches');
    await auditContrast(branches, 'a new branch offered where none matches');
    await page.keyboard.press('Escape');
    await graphRow(page, 'Add dark mode toggle').click();
    await page.keyboard.press('F2');
    await expect(page.getByRole('region', { name: /Edit history of/ })).toBeVisible();
    await audit(page, 'history editor');
    const editor = page.getByRole('region', { name: /Edit history of/ });
    await page.keyboard.press('Escape');
    await editor
      .getByRole('button', { name: /^Show changes in/ })
      .first()
      .click();
    await expect(editor.getByRole('button', { name: 'Open the diff' })).toBeVisible();
    await audit(page, 'history editor, what a commit changed');
    await editor.getByRole('listbox').press('Enter');
    await page.setViewportSize({ width: 480, height: 280 });
    await editor.getByRole('textbox', { name: 'Commit message' }).fill('Change the dark mode toggle');
    await editor.getByRole('button', { name: 'Done' }).click();
    await audit(page, 'compact plan');
    await editor.getByRole('button', { name: 'Review' }).click();
    await audit(page, 'compact history comparison');
    await editor.getByRole('button', { name: 'Details' }).click();
    await audit(page, 'compact plan details');
  });

  test('branches that are not fetched: several selected, their menu and the form', async ({ page }) => {
    const repo = copyDemo();
    const origin = join(dirname(repo), 'origin.git');
    git(repo, 'clone', '-q', '--bare', DEMO_REMOTE, origin);
    for (let n = 0; n < 8; n++) git(origin, 'branch', `import/part-${n}`, 'main');
    git(repo, 'remote', 'set-url', 'origin', origin);
    git(repo, 'remote', 'set-branches', 'origin', 'main', 'import/part-0');
    git(repo, 'fetch', '-q', 'origin');
    await page.goto(harnessUrl({ repo, theme }));
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: 'Branches', exact: true }).click();
    const view = page.getByRole('tabpanel');
    await view.getByRole('textbox', { name: 'Search the branches by name' }).fill('import');
    await view.getByRole('option', { name: /^Look among the branches of origin / }).click();
    await expect(view.getByText('7 branches on origin, not fetched here')).toBeVisible();
    await audit(page, 'branches here and not fetched');
    await auditContrast(view, 'branches here and not fetched');
    await view.getByText('Select all 7').click();
    await audit(page, 'several that are not fetched');
    await auditContrast(view, 'several that are not fetched');
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu')).toBeVisible();
    await audit(page, 'menu of several that are not fetched');
    await page.keyboard.press('Escape');
    await view.getByRole('button', { name: 'Fetch these from now on…' }).click();
    const sheet = page.locator('[data-operation-sheet]');
    await expect(sheet).toContainText('7 come with this fetch');
    await audit(page, 'form for many more to fetch', '[data-operation-sheet]');
    await auditContrast(sheet, 'form for many more to fetch');
    await sheet.getByRole('button', { name: 'Fetch import/part-* instead' }).click();
    await expect(sheet.getByRole('button', { name: 'List the names instead' })).toBeVisible();
    // (The sheet is faded until the plan for it is there.)
    await expect(sheet).toContainText("remote set-branches origin main 'import/part-*'");
    await auditContrast(sheet, 'form with the pattern they share');
  });

  test('merges laid out in a straight line: the quick rebase and the history editor', async ({ page }) => {
    const { repo } = withMerge();
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Update dependencies').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'More', exact: true }).hover();
    await page.getByRole('menuitem', { name: 'Rebase main onto here' }).click();
    await expect(page.getByRole('dialog')).toContainText('Every file ends up as it is now.');
    await audit(page, 'rebase that keeps what a merge changed');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await graphRow(page, 'Improve README').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit history' }).hover();
    await page.getByRole('menuitem', { name: 'Edit main from here…' }).click();
    const editor = page.getByRole('region', { name: /Edit history of/ });
    await expect(editor.getByText('Same files as now')).toBeVisible();
    await audit(page, 'what a merge changed, kept');
    await editor.getByRole('option', { name: new RegExp(OWN_CHANGE) }).click();
    await page.keyboard.press('d');
    await expect(editor.getByRole('button', { name: '1 change left out' })).toBeVisible();
    await audit(page, 'what a merge changed, left out');
  });

  test('the ignore menu, and the reviews of stop tracking and clean', async ({ page }) => {
    const repo = copyDemo();
    mkdirSync(join(repo, 'logs'));
    writeFileSync(join(repo, 'logs', 'debug.log'), 'debug\n');
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Uncommitted changes').click();
    const details = page.getByRole('complementary', { name: 'Commit details' });
    const row = (name: string) =>
      details.getByRole('listitem').filter({ hasText: name }).first().locator('[data-main]');
    await row('debug.log').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Ignore' }).click();
    await page.getByRole('menuitem', { name: 'This file, for everyone' }).hover();
    await expect(page.getByText(/^Adds “\/logs\/debug\.log” to \.gitignore/)).toBeVisible();
    await audit(page, 'ignore menu');
    // Out of the submenu, then out of the menu.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await row('dashboard.css').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Stop tracking…' }).click();
    await expect(page.getByRole('dialog', { name: 'Stop tracking dashboard.css' })).toBeVisible();
    await audit(page, 'stop tracking sheet');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await details.getByRole('button', { name: 'Clean…' }).click();
    const sheet = page.getByRole('dialog', { name: 'Clean the working tree' });
    await expect(sheet.getByRole('list', { name: 'What is deleted' })).toBeVisible();
    await audit(page, 'clean sheet');
    await sheet.getByRole('radio', { name: 'Ignored files too' }).click();
    await expect(sheet).toContainText('Deletes ignored files for good');
    await audit(page, 'clean sheet, ignored files too');
  });

  test('the commit options, a hook’s refusal and the menu of an uncommitted file', async ({ page }) => {
    const repo = copyDemo();
    const hook = join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "src/dashboard.css" >&2\necho "  12:3  error" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Uncommitted changes').click();
    const details = page.getByRole('complementary', { name: 'Commit details' });
    await details
      .getByRole('listitem')
      .filter({ hasText: 'dashboard.css' })
      .first()
      .locator('[data-main]')
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Discard changes…' }).hover();
    await audit(page, 'menu of an uncommitted file');
    await page.keyboard.press('Escape');

    const box = details.getByRole('form', { name: 'Commit' });
    // An unchecked native box follows the webview theme, even when the OS theme differs.
    const signoff = box.getByRole('checkbox', { name: 'Sign off' });
    await inEveryTheme(page, (name) =>
      expect(signoff).toHaveCSS('color-scheme', name.startsWith('dark-') ? 'dark' : 'light'),
    );
    await box.getByRole('textbox', { name: 'Commit message' }).fill('Write the notes');
    await box.getByRole('button', { name: 'More options' }).click();
    const author = box.getByLabel('Author', { exact: true });
    await author.fill('Ada');
    await expect(author).toHaveAttribute('aria-invalid', 'true');
    await audit(page, 'commit options, an author that will not do');
    await auditContrast(box, 'commit options');
    await author.fill('');
    await box.getByRole('button', { name: 'Add…' }).click();
    const picker = page.getByRole('dialog', { name: 'Co-authors' });
    await picker.getByRole('option', { name: /Bob Builder/ }).click();
    await audit(page, 'co-author picker');
    await picker.getByRole('button', { name: 'Credit' }).click();
    await expect(box.getByRole('group', { name: 'Co-authors' })).toContainText('Bob Builder');
    await audit(page, 'commit options with a co-author');
    await box.getByRole('button', { name: 'Commit 1 file' }).click();
    await expect(box.getByRole('group', { name: 'The hook’s refusal' })).toBeVisible();
    await audit(page, 'a hook’s refusal');
    await auditContrast(box, 'a hook’s refusal');
  });

  test('the reviews of pulls and pushes', async ({ page }) => {
    // git is set to merge: the review of a pull says which setting chose that. Two commits of
    // main are not pushed yet, and there are two remotes to push to.
    const repo = copyDemo({ stash: true });
    git(repo, 'config', 'pull.rebase', 'false');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'Tune the toggle');
    git(repo, 'remote', 'add', 'fork', join(repo, '..', 'fork.git'));
    await page.goto(harnessUrl({ repo, theme }));
    await expect(graphRow(page, 'Tune the toggle')).toBeVisible();
    const sheet = page.getByRole('dialog');
    /** Opens the review of an operation, as a command does, in place of the one showing. */
    const review = async (operation: object, title: string | RegExp) => {
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await page.request.get(
        debugUrl(page, 'command', {
          command: 'runOperation',
          args: JSON.stringify({ repoId: repo, operation, review: true }),
        }),
      );
      await expect(page.getByRole('dialog', { name: title })).toBeVisible();
    };
    const sync = page.getByRole('group', { name: 'Sync', exact: true });
    await sync.getByRole('button', { name: 'Push' }).press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Skip local pre-push hook…' })).toBeVisible();
    await audit(page, 'push shortcuts');
    await page.getByRole('menuitem', { name: 'Skip local pre-push hook…' }).click();
    await expect(sheet).toContainText('git push --no-verify origin refs/heads/main:refs/heads/main');
    await audit(page, 'one-time hook bypass');
    await review({ kind: 'fetch', prune: true }, 'Fetch all remotes');
    await audit(page, 'fetch options');
    await review({ kind: 'pull' }, 'Pull main');
    await expect(sheet).toContainText('As git is set to: pull.rebase');
    await audit(page, 'pull review, as git is set to');
    await review({ kind: 'pull', from: 'origin/feature/search' }, 'Pull origin/feature/search into main');
    await audit(page, 'pull from another branch');
    await review({ kind: 'push', branch: 'main', to: '' }, 'Push main to another branch');
    await expect(sheet.getByRole('button', { name: 'origin' })).toBeVisible();
    await sheet.getByLabel('Branch on origin').fill('release/1.0');
    await expect(page.getByRole('dialog', { name: 'Push main to origin/release/1.0' })).toBeVisible();
    await audit(page, 'push to another branch');
    await review({ kind: 'push', upTo: git(repo, 'rev-parse', 'main~1') }, /^Push main up to/);
    await audit(page, 'push up to a commit');
  });

  test('the options of a merge, and of a cherry-pick that stops before committing', async ({ page }) => {
    const repo = copyDemo({ stash: true });
    // A history with no commit in common with main, to merge anyway.
    git(repo, 'checkout', '-q', '--orphan', 'imported');
    git(repo, 'rm', '-rfq', '.');
    writeFileSync(join(repo, 'imported.txt'), 'from another project\n');
    git(repo, 'add', 'imported.txt');
    git(repo, 'commit', '-qm', 'Start of another project');
    git(repo, 'checkout', '-q', 'main');
    await page.goto(harnessUrl({ repo, theme }));
    const sheet = page.getByRole('dialog');
    await graphRow(page, 'Show recent searches').getByText('feature/search', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Merge feature/search into main' }).click();
    await sheet.getByRole('button', { name: 'More options' }).click();
    await sheet.getByRole('checkbox', { name: 'Stop before committing' }).check();
    await sheet.getByRole('radio', { name: 'Keep main’s lines' }).click();
    await expect(sheet).toContainText('--no-commit -X ours');
    await audit(page, 'merge sheet, its rarer options chosen');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await graphRow(page, 'Start of another project').getByText('imported', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Merge imported into main' }).click();
    const anyway = sheet.getByRole('checkbox', { name: 'Merge anyway' });
    await expect(anyway).toBeVisible();
    // The form alone: what a sheet that cannot run dims is not this option's.
    await audit(page, 'merge sheet, unrelated histories', '[data-operation-sheet] fieldset');
    await anyway.check();
    await expect(sheet).toContainText('merge --allow-unrelated-histories');
    await audit(page, 'merge sheet, unrelated histories merged anyway');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await graphRow(page, 'Add city search box').click();
    await graphRow(page, 'Show recent searches').click({ modifiers: ['Control'] });
    await graphRow(page, 'Show recent searches').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Cherry-pick 2 commits onto main' }).click();
    await sheet.getByRole('checkbox', { name: 'Stop before committing' }).check();
    await expect(sheet).toContainText('cherry-pick -n');
    await audit(page, 'cherry-pick sheet, stopping before committing');
  });

  test('a bisect that a command decides: its form, and the banner while it runs', async ({ page }) => {
    const repo = copyDemo({ stash: 'including untracked' });
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Add dark mode toggle').click();
    await graphRow(page, 'Polish dashboard layout').click({ modifiers: ['Control'] });
    await graphRow(page, 'Polish dashboard layout').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Find the commit that broke it/ }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText('git bisect start');
    await audit(page, 'bisect sheet, with its command field');
    await sheet.getByRole('button', { name: 'Start bisecting' }).click();
    const banner = page.getByRole('region', { name: 'Operation in progress' });
    await banner.getByRole('button', { name: 'Run a command to decide…' }).click();
    await sheet.getByLabel('Command', { exact: true }).fill('sleep 300');
    await expect(sheet).toContainText('git bisect run sh -c');
    await audit(page, 'sheet of a command that decides a bisect');
    await sheet.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(banner.getByRole('button', { name: 'Stop the command' })).toBeVisible();
    await audit(page, 'banner of a bisect a command is deciding');
    await banner.getByRole('button', { name: 'Stop the command' }).click();
    await expect(banner.getByRole('button', { name: 'Good' })).toBeEnabled();
    await audit(page, 'banner of a bisect, with the way to run a command');
  });

  test('links to the code host: the hash card, and links in a message', async ({ page }) => {
    const repo = copyDemo();
    git(repo, 'remote', 'set-url', 'origin', 'git@github.com:acme/aurora.git');
    const linked = git(
      repo,
      'commit-tree',
      '-p',
      'origin/main',
      '-m',
      'Link the forecast docs (#12)',
      '-m',
      'The units changed: see https://example.com/docs/units.',
      'origin/main^{tree}',
    );
    git(repo, 'update-ref', 'refs/remotes/origin/docs', linked);
    await page.goto(harnessUrl({ repo, theme }));
    await graphRow(page, 'Link the forecast docs').click();
    const details = page.getByRole('complementary', { name: 'Commit details' });
    await expect(details.getByRole('link', { name: '#12' })).toBeVisible();
    await audit(page, 'links in a commit message');
    await details.getByRole('button', { name: linked.slice(0, 8), exact: true }).hover();
    await expect(page.getByRole('group', { name: `Commit ${linked}` })).toContainText('Open on GitHub');
    await audit(page, 'the hash card');
  });

  test('tags: what a tag says, by its pill, in the branches pane and in a commit’s details', async ({
    page,
  }) => {
    const repo = copyDemo({ stash: true });
    git(repo, 'tag', 'nightly', 'v1.0.0^{commit}');
    await page.goto(harnessUrl({ repo, theme }));
    const row = graphRow(page, 'Polish dashboard layout');
    await row.getByText('v1.0.0', { exact: true }).hover();
    await expect(page.getByRole('tooltip')).toContainText('Aurora 1.0');
    await audit(page, 'a tag’s card on its pill');
    await expect(async () => {
      await row.click();
      await expect(page.getByRole('heading', { name: 'Polish dashboard layout' })).toBeVisible({
        timeout: 2000,
      });
    }).toPass();
    const pane = page.getByRole('complementary', { name: 'Commit details' });
    await pane.getByRole('button', { name: /branches, 2 tags/ }).click();
    await audit(page, 'branches and tags that contain the commit');
    await pane.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(pane.getByRole('list', { name: 'Tags at this commit' })).toContainText('Aurora 1.0');
    await audit(page, 'a commit’s tags in its details');
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    await tree.getByRole('treeitem', { name: /^Tags/ }).click();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('tooltip')).toContainText(/annotated tag|lightweight tag/);
    await audit(page, 'a tag’s card in the branches pane');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu', { name: 'Tags' })).toBeVisible();
    await audit(page, 'tags menu');
    await page.keyboard.press('Escape');
    await tree.getByRole('treeitem', { name: 'v1.0.0' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to…' }).click();
    await page.getByRole('dialog', { name: 'Move v1.0.0 to' }).getByRole('combobox').fill('main');
    await page.getByRole('option', { name: /^main/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Move tag v1.0.0 to main' })).toBeVisible();
    await audit(page, 'the review of moving a tag');
  });

  test('signatures: one that cannot be checked, a good one, a bad one, and a signed tag’s', async ({
    page,
  }) => {
    const demo = signedDemo();
    test.skip(!demo, 'no SSH key can be made here to sign with (ssh-keygen, git 2.34)');
    const { repo, allowSigner } = demo!;
    git(repo, 'tag', '-s', '-m', 'Aurora 2.0, signed', 'v2.0.0', 'v1.0.0^{commit}');
    await page.goto(harnessUrl({ repo, theme }));
    const details = page.getByRole('complementary', { name: 'Commit details' });
    const select = async (subject: string) =>
      expect(async () => {
        await graphRow(page, subject).click();
        await expect(details.getByRole('heading', { name: subject })).toBeVisible({ timeout: 2000 });
      }).toPass();
    await select('Sign the release notes');
    await expect(details).toContainText(/Signed, (but it cannot be checked|with a key that is not trusted)/);
    await audit(page, 'a signature that cannot be checked');
    allowSigner('releases@aurora.dev');
    await expect(details).toContainText('Signed by releases@aurora.dev');
    await audit(page, 'a good signature');
    await select('Rewrite the notes after signing');
    await expect(details).toContainText('Bad signature');
    await audit(page, 'a bad signature');
    await graphRow(page, 'Polish dashboard layout').getByText('v2.0.0', { exact: true }).hover();
    await expect(page.getByRole('tooltip')).toContainText('Signed by releases@aurora.dev');
    await audit(page, 'a signed tag’s card');
  });

  test('all files of a commit: the tree, a file’s menu and the filter', async ({ page }) => {
    await page.goto(harnessUrl({ repo: copyDemo({ stash: true }), theme }));
    const details = page.getByRole('complementary', { name: 'Commit details' });
    await expect(async () => {
      await graphRow(page, 'Add dark mode toggle').click();
      await expect(details.getByRole('heading', { name: 'Add dark mode toggle' })).toBeVisible({
        timeout: 2000,
      });
    }).toPass();
    await details.getByRole('radio', { name: 'All files' }).click();
    const tree = details.getByRole('list', { name: 'All files of this commit' });
    await tree.getByRole('button', { name: /^src/ }).click();
    await expect(tree.getByRole('button', { name: /^theme\.ts/ })).toBeVisible();
    await audit(page, 'all files of a commit');
    await tree.getByRole('button', { name: /^theme\.ts/ }).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Open this version' })).toBeVisible();
    await audit(page, 'the menu of a file in the tree');
    await page.keyboard.press('Escape');
    await details.getByRole('textbox', { name: 'Find a file by name' }).fill('.ts');
    await expect(details.getByRole('list', { name: /match/ })).toBeVisible();
    await audit(page, 'files found by name');
    await details.getByRole('textbox', { name: 'Find a file by name' }).fill('no such file');
    await expect(details).toContainText('No file of this commit has');
    await audit(page, 'no file found by name');
  });

  test('stashes, reflog, console and compare views', async ({ page }) => {
    await page.goto(harnessUrl({ repo: copyDemo(), theme }));
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    for (const [preset, ready] of [
      [/Stashes/, /No stashes/],
      [/Reflog/, /HEAD/],
    ] as const) {
      await page.getByRole('button', { name: 'New view' }).click();
      await page.getByRole('menuitem', { name: preset }).click();
      await expect(page.getByRole('tabpanel')).toContainText(ready);
      await audit(page, `${String(preset)} view`);
    }
    await page.getByRole('tab', { name: /Console/ }).click();
    await page.getByRole('button', { name: /All commands/ }).click();
    await audit(page, 'console');
    // Its input line: a line that needs a shell is refused there, a command's output opens.
    const command = page.getByRole('textbox', { name: 'Git command to run' });
    await command.fill('log --oneline -3 | head');
    await command.press('Enter');
    await expect(page.getByRole('alert')).toContainText('There is no shell here');
    await audit(page, 'console, a typed line refused');
    await command.fill('log --oneline -3');
    await command.press('Enter');
    await expect(command).toHaveValue('', { timeout: 30_000 });
    await expect(
      page.getByRole('log').getByRole('button', { name: 'git log --oneline -3', expanded: true }),
    ).toBeVisible();
    await audit(page, 'console, a typed command and its output');
    // Too narrow for the five tabs open now.
    await page.setViewportSize({ width: 580, height: 420 });
    await page.getByRole('button', { name: /out of sight: show the list$/ }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Reflog' })).toBeVisible();
    await audit(page, 'the list of open tabs');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: /Compare/ }).click();
    await audit(page, 'compare picker');
  });

  test('stashes in the branches pane and on the graph, and a branch from one', async ({ page }) => {
    await page.goto(harnessUrl({ repo: copyDemo({ stash: true }), theme }));
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    await tree.getByRole('treeitem', { name: /^Stashes/ }).click();
    await expect(tree.getByRole('treeitem', { name: /WIP on main/ })).toBeVisible();
    const pill = graphRow(page, 'Add dark mode toggle').getByRole('img', { name: 'stash', exact: true });
    await expect(pill).toBeVisible();
    await audit(page, 'stashes in the branches pane, a stash pill in the graph');
    await pill.click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await audit(page, 'stash menu');
    await page.getByRole('menuitem', { name: 'Branch from this stash…' }).click();
    await expect(page.getByRole('dialog', { name: /^Create a branch from stash/ })).toBeVisible();
    await audit(page, 'branch from a stash sheet');
  });

  test('the Branches view, choosing what to fetch, and branches that are not fetched', async ({ page }) => {
    const repo = copyDemo({ stash: true });
    const origin = join(repo, '..', 'origin.git');
    execFileSync('git', ['clone', '-q', '--bare', git(repo, 'remote', 'get-url', 'origin'), origin]);
    for (const name of ['bot/one', 'bot/two']) git(origin, 'branch', name, 'main');
    git(repo, 'remote', 'set-url', 'origin', origin);
    git(repo, 'fetch', '-q', 'origin');
    await page.goto(harnessUrl({ repo, theme }));
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: 'Branches', exact: true }).click();
    const view = page.getByRole('tabpanel');
    const rows = view.getByRole('listbox', { name: 'Branches' }).getByRole('option');
    await rows.filter({ hasText: 'main' }).first().click();
    await audit(page, 'the Branches view, one branch chosen');
    await auditContrast(view, 'the Branches view, one branch chosen');
    // Every column there is, with a branch chosen that has something in each.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 1900, height: size.height });
    for (const name of ['Remote', 'Files changed', 'Lines changed']) await tickOption(page, name, 'Columns');
    await expect(rows.filter({ hasText: 'feature/search' })).toHaveAccessibleName(/lines? added/);
    await rows.filter({ hasText: 'feature/search' }).click();
    await audit(page, 'the Branches view, every column');
    await auditContrast(view, 'the Branches view, every column');
    await page.setViewportSize(size);
    await view.getByRole('button', { name: 'Where: All sources' }).click();
    await page.getByRole('menuitemcheckbox', { name: /^origin/ }).hover();
    await audit(page, 'the sources to list branches from');
    await auditContrast(page.getByRole('menu'), 'the sources to list branches from');
    await page.keyboard.press('Escape');
    await view.getByRole('button', { name: 'Latest commit: Any age' }).click();
    const picker = page.getByRole('dialog');
    await audit(page, 'the ages to pick from');
    await auditContrast(picker, 'the ages to pick from');
    await picker.getByRole('combobox').fill('soon');
    await auditContrast(picker, 'an age that is none');
    await picker.getByRole('combobox').fill('100y');
    await audit(page, 'an age that is typed');
    await page.keyboard.press('Escape');
    await view.getByRole('button', { name: 'Author: Any author' }).click();
    await auditContrast(picker, 'the authors, none checked');
    await picker.getByRole('option').nth(1).click();
    await picker.getByRole('checkbox', { name: 'Everyone but these' }).click();
    await audit(page, 'the authors, all but one');
    await auditContrast(picker, 'the authors, all but one');
    await picker.getByRole('option', { name: 'Any author' }).click();
    await page.keyboard.press('Escape');
    await view.getByRole('button', { name: 'Status compared with main: Any status' }).click();
    await audit(page, 'merged or not');
    await auditContrast(page.getByRole('menu'), 'merged or not');
    await page.keyboard.press('Escape');
    await view.getByRole('textbox', { name: 'Search the branches by name' }).fill('bot');
    await rows.first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await audit(page, 'several branches chosen');
    await view.getByRole('button', { name: /^Stop fetching/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Branches to fetch from origin' });
    await expect(sheet.getByRole('button', { name: 'Leave out 2' })).toBeEnabled();
    await audit(page, 'choosing what to fetch');
    await auditContrast(sheet, 'choosing what to fetch');
    await sheet.getByRole('button', { name: 'Leave out 2' }).click();
    await expect(sheet).toBeHidden();
    await audit(page, 'a search that can look on the remote');
    await rows.filter({ hasText: 'Look among' }).click();
    await rows.filter({ hasText: 'bot/one' }).click();
    await audit(page, 'branches that are not fetched');
    await auditContrast(view, 'branches that are not fetched');
  });

  test('several branches chosen in the branches pane, some hidden, and their menus', async ({ page }) => {
    await page.goto(harnessUrl({ theme }));
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    const row = (id: string) => tree.locator(`[id="branch-row-${id}"]`);
    const local = (name: string) => row(`local:refs/heads/${name}`);
    for (const hidden of [local('hotfix/timezone'), row('local/feature')]) {
      await hidden.hover();
      await hidden.getByRole('button', { name: /^Hide/ }).click();
    }
    await local('experiment/maps').click();
    for (const more of ['hotfix/timezone', 'main']) await local(more).click({ modifiers: ['ControlOrMeta'] });
    await expect(local('hotfix/timezone')).toHaveAttribute('aria-selected', 'true');
    await audit(page, 'branches chosen and hidden');
    await auditContrast(tree, 'branches chosen and hidden');
    await local('main').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: '3 branches' })).toBeVisible();
    await audit(page, 'the menu of several branches');
    await page.keyboard.press('Escape');
    await row('local/feature').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'Folder feature/, 2 branches' })).toBeVisible();
    await audit(page, 'the menu of a folder');
    await page.keyboard.press('Escape');
    await auditContrast(tree, 'a folder chosen and hidden');
  });

  test('a branch compared with what it was before a rewrite', async ({ page }) => {
    const repo = copyDemo({ stash: true });
    rewriteSearchBranch(repo);
    await page.goto(harnessUrl({ repo, theme }));
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    await tree
      .getByRole('treeitem', { name: /^search/ })
      .first()
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: /as a rewrite/ }).click();
    const list = page.getByRole('listbox', { name: /what became of them/ });
    await expect(list.getByRole('option')).toHaveCount(6);
    const differs = page.getByRole('complementary', { name: 'What differs' });
    // The newest pair something happened to is selected (the list is not focused yet).
    await expect(differs.getByRole('button', { name: /history\.ts/ })).toBeVisible();
    await audit(page, 'rewrite comparison, an added commit');
    await list.getByRole('option', { name: /^Changed/ }).click();
    await expect(differs.getByRole('list', { name: 'Files whose changes differ' })).toBeVisible();
    await audit(page, 'rewrite comparison, a changed pair in the focused list');
    await list.getByRole('option', { name: /^Message only/ }).click();
    await expect(differs.getByRole('group', { name: 'The message before and after' })).toBeVisible();
    await audit(page, 'rewrite comparison, a reworded pair');
    await list.getByRole('option', { name: /^Only before/ }).click();
    await expect(differs.getByRole('button', { name: /recent\.ts/ })).toBeVisible();
    await audit(page, 'rewrite comparison, a commit only before');
    await list
      .getByRole('option', { name: /^Unchanged/ })
      .first()
      .click();
    await differs.getByRole('button', { name: 'Show in graph' }).focus();
    await audit(page, 'rewrite comparison, an unchanged pair selected in the unfocused list');
    await page.setViewportSize({ width: 520, height: 300 });
    const details = page.getByRole('button', { name: 'View details' });
    await list.getByRole('option', { name: /^Only before/ }).click();
    await expect(details).toBeVisible();
    await audit(page, 'compact rewrite list');
    await details.click();
    await expect(differs.getByRole('button', { name: 'New branch here…' })).toBeInViewport({ ratio: 1 });
    await audit(page, 'compact rewrite recovery');
  });

  test('the stash list, and what a stash holds', async ({ page }) => {
    const repo = copyDemo({ stash: true });
    writeFileSync(join(repo, 'README.md'), 'Second thoughts\n');
    writeFileSync(join(repo, 'sketch.txt'), 'Only here\n');
    git(repo, 'stash', 'push', '-q', '--include-untracked', '-m', 'Second thoughts');
    await page.goto(harnessUrl({ repo, theme }));
    await page.getByRole('button', { name: '2 stashes: show the list' }).click();
    const list = page.getByRole('listbox', { name: 'Stashes' });
    await expect(list).toBeFocused();
    const pane = page.getByRole('complementary', { name: 'Stash details' });
    await expect(pane).toContainText('sketch.txt');
    await audit(page, 'a stash with untracked files');
    await page.keyboard.press('ArrowDown');
    await pane.getByRole('button', { name: 'Show changes in NOTES.md' }).click();
    await expect(pane.getByRole('group', { name: /^Preview of the changes/ })).toContainText('Open the diff');
    await audit(page, 'a stash, one of its files opened');
  });

  test('compact reflog selection and recovery actions', async ({ page }) => {
    const repo = copyDemo();
    git(repo, 'switch', '-q', '--detach');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Keep the dashboard filters');
    git(repo, 'switch', '-q', 'main');
    await page.setViewportSize({ width: 520, height: 300 });
    await page.goto(harnessUrl({ repo, theme }));
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: /Reflog/ }).click();
    const list = page.getByRole('listbox', { name: 'Reflog' });
    await expect(list).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(list.getByRole('option', { selected: true })).toContainText('lost');
    await audit(page, 'compact lost entry');
    await page.getByRole('button', { name: 'View details' }).click();
    await expect(page.getByRole('button', { name: 'New branch…' })).toBeVisible();
    await audit(page, 'compact recovery actions');
  });

  test('a branch’s reflog, the list of reflogs, and lost commits', async ({ page }) => {
    const repo = copyDemo();
    git(repo, 'stash', 'push', '-q', '-m', 'Dashboard experiment');
    git(repo, 'stash', 'drop', '-q');
    const tip = git(repo, 'commit-tree', '-p', 'main', '-m', 'Sketch the hourly view', 'main^{tree}');
    git(repo, 'branch', 'experiment/hourly', tip);
    git(repo, 'branch', '-q', '-D', 'experiment/hourly');
    await page.goto(harnessUrl({ repo, theme }));
    const tree = page.getByRole('complementary', { name: 'Branches' }).getByRole('tree');
    await tree.getByRole('treeitem', { name: 'login', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Reflog of this branch' }).click();
    const panel = page.getByRole('tabpanel', { name: 'Reflog' });
    await expect(panel.getByRole('listbox', { name: 'Reflog' })).toContainText('feature/login@{0}');
    await audit(page, 'a branch’s reflog');
    await panel.getByRole('button', { name: 'Reflog of feature/login' }).click();
    await expect(page.getByRole('dialog', { name: 'Reflog of' })).toBeVisible();
    await audit(page, 'the list of reflogs');
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Find lost commits…' }).click();
    await expect(panel.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
    await audit(page, 'lost commits, before the search');
    await panel.getByRole('button', { name: 'Search', exact: true }).click();
    const lost = panel.getByRole('listbox', { name: 'Lost commits' });
    await expect(lost.getByRole('option')).toHaveCount(2);
    // The stash's badge on a plain row, then on the selected one.
    await lost.getByRole('option', { name: /Sketch the hourly view/ }).click();
    await expect(panel.getByRole('complementary', { name: 'Lost commit' })).toContainText(
      'This commit changes no files.',
    );
    // What git will do with it is a warning, as in the reflog.
    const warning = panel.getByRole('note').locator('[data-level="warning"]');
    await expect(warning).toContainText('No branch, tag or reflog has this commit.');
    await audit(page, 'lost commits, a commit selected');
    await lost.getByRole('option', { name: /Dashboard experiment/ }).click();
    await expect(panel.getByRole('complementary', { name: 'Lost commit' })).toContainText('dashboard.css');
    await expect(warning).toContainText('This stash was dropped or popped.');
    await audit(page, 'lost commits, a dropped stash selected');
  });

  test('statistics, overall and for one author', async ({ page }) => {
    await page.goto(harnessUrl({ repo: DEMO_REPO, theme }));
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: /Statistics/ }).click();
    const view = page.getByRole('tabpanel', { name: 'Statistics' });
    const authors = view.getByRole('listbox', { name: 'Contributors' });
    await expect(authors.getByRole('option')).toHaveCount(4);
    await expect(view.getByRole('list', { name: 'Languages' })).toBeVisible();
    await audit(page, 'statistics');
    await view
      .getByRole('radiogroup', { name: 'Activity shows' })
      .getByRole('radio', { name: 'Lines' })
      .click();
    await view
      .getByRole('group', { name: /^Lines added and removed per/ })
      .getByRole('button')
      .first()
      .hover();
    await audit(page, 'statistics, lines per period with a tooltip');
    await authors.getByRole('option', { name: /^Carol Chen/ }).click();
    await expect(view.getByRole('region', { name: 'About Carol Chen' })).toBeVisible();
    await audit(page, 'statistics of one author');
  });

  test('all repositories in one graph', async ({ page }) => {
    const aurora = copyDemo();
    const nimbus = secondRepository(aurora);
    const search = new URLSearchParams({ theme, session: randomUUID() });
    search.append('repo', aurora);
    search.append('repo', nimbus);
    await page.goto(`/?${search.toString()}`);
    await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
    await page.getByRole('button', { name: 'New view' }).click();
    await page.getByRole('menuitem', { name: /All repositories/ }).click();
    await expect(graphRow(page, 'Log slow requests')).toBeVisible();
    await audit(page, 'all repositories');
    await graphRow(page, 'Log slow requests').click();
    await expect(page.getByRole('complementary', { name: 'Commit details' })).toContainText(
      'Log slow requests',
    );
    await audit(page, 'all repositories, a commit selected');
  });
});
