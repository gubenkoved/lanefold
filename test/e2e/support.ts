import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Settings } from '../../src/shared/models';
import type { Operation } from '../../src/shared/operations';
import { DEMO_REPO, fixtureDir } from './paths';

/*
 * What the e2e specs share: git for fixtures and checks, private copies of the demo repository,
 * the graph's rows, the history editor, and what the harness recorded of a session.
 */

/**
 * Runs git in `repo` (a folder; `-C`) and returns its output, trimmed. Commits are by
 * "Test <test@example.com>" (`-c user.name=…` among the arguments names someone else); no
 * editor opens (git keeps the message it offers); submodules may be cloned from local folders,
 * which git refuses by default (the tests' own commands allow it, never the app's). Reads take no
 * lock: a `git status` repeated while waiting would hold index.lock against the app's own git,
 * which then fails or stops half way. A failing command throws with git's messages.
 */
export function git(repo: string, ...args: string[]): string {
  return gitRaw(repo, ...args).trim();
}

/** {@link git}, its output untrimmed (to compare file contents exactly). */
export function gitRaw(repo: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-C',
      repo,
      '-c',
      'protocol.file.allow=always',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      ...args,
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_EDITOR: 'true', GIT_OPTIONAL_LOCKS: '0' },
    },
  );
}

/** The subjects of `repo`'s last `count` commits, newest first. */
export function subjects(repo: string, count: number): string[] {
  return git(repo, 'log', `-${count}`, '--format=%s').split('\n');
}

/**
 * A private copy of the demo repository for a test that changes it: `aurora`, in a folder of its
 * own under the spec's (see fixtureDir) (other fixtures can go next to it). The demo has uncommitted changes,
 * NOTES.md staged and src/dashboard.css modified; `stash` sets them aside first, so the copy
 * starts clean (`git stash`; 'including untracked' adds `--include-untracked`, and the stash
 * then has a commit of untracked files, empty here).
 */
export function copyDemo(options: { stash?: true | 'including untracked' } = {}): string {
  const dir = fixtureDir(basename(test.info().file, '.spec.ts'));
  mkdirSync(dir, { recursive: true });
  const repo = join(dir, 'aurora');
  cpSync(DEMO_REPO, repo, { recursive: true });
  if (options.stash === true) git(repo, 'stash', '-q');
  else if (options.stash) git(repo, 'stash', 'push', '-q', '--include-untracked');
  return repo;
}

/** Selects a fixture repository and waits until the header reflects the change. */
export async function switchRepository(page: Page, from: string, to: string): Promise<void> {
  const banner = page.getByRole('banner');
  await banner.getByTitle(from, { exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: basename(to) }).click();
  await expect(banner.getByTitle(to, { exact: true })).toBeVisible();
}

/** The half of the top bar's chip with the repository, which opens its menu. */
export function repoButton(page: Page): Locator {
  return page.getByRole('banner').getByRole('button', { name: /: repositories and remotes$/ });
}

/** The other half, with the branch (or the commit): it lists the branches to switch to. */
export function branchButton(page: Page): Locator {
  return page.getByRole('banner').getByRole('button', { name: /: switch branch$/ });
}

/** Only the visible tab's match count, separate from the query itself. */
export function searchStatus(page: Page): Locator {
  return page.getByRole('tabpanel').locator('[data-search-status]');
}

export function searchOptions(page: Page): Locator {
  return page.getByRole('button', { name: 'Search options', exact: true });
}

export async function toggleSearchRegex(page: Page): Promise<void> {
  await searchOptions(page).click();
  await page.getByRole('menuitemcheckbox', { name: 'Use regular expressions' }).click();
}

type SearchMode = 'Highlight' | 'Filter';

export function searchMode(page: Page, mode?: SearchMode): Locator {
  return page.getByRole('button', { name: mode ? `Search results: ${mode}` : /^Search results: / });
}

export async function chooseSearchMode(page: Page, mode: SearchMode): Promise<void> {
  await searchMode(page).click();
  await page.getByRole('menuitemcheckbox', { name: mode, exact: true }).click();
  await expect(searchMode(page, mode)).toBeVisible();
}

/** The graph's rows in the visible tab (kept-alive tabs are hidden; ghosts and spare rows excluded). */
export function graphRows(page: Page): Locator {
  return page.getByRole('tabpanel').locator('[role="grid"] [role="rowgroup"] > [role="row"]:not([hidden])');
}

/** The first graph row with `text`: a commit's subject, “Uncommitted changes”, a branch… */
export function graphRow(page: Page, text: string | RegExp): Locator {
  return graphRows(page).filter({ hasText: text }).first();
}

/** Rests the pointer on the words of a commit's message, which its card opens on (not on the room beside them). */
export async function hoverCommit(page: Page, subject: string): Promise<void> {
  const words = graphRow(page, subject).getByText(subject, { exact: true });
  await words.hover({ position: { x: 12, y: 8 } });
}

/** Drags a commit's row (by its subject, not a pill on it) onto another row. */
export async function drag(page: Page, from: string, to: string): Promise<void> {
  const start = (await graphRow(page, from).locator('[class*="subject"]').boundingBox())!;
  const end = (await graphRow(page, to).boundingBox())!;
  await page.mouse.move(start.x + 12, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 20, start.y + start.height / 2 + 8, { steps: 4 });
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
  await page.mouse.up();
}

/** The history editor, editing main. */
export function historyEditor(page: Page): Locator {
  return page.getByRole('region', { name: /Edit history of main/ });
}

/**
 * A commit in the history editor's list, by its subject. Its name starts with its action
 * (“Squash: Improve README · …”) and can mention other commits (“folds into “…””): matched from
 * the action, only the commit itself matches.
 */
export function planRow(page: Page, subject: string): Locator {
  return historyEditor(page).getByRole('option', { name: new RegExp(`^[A-Za-z]+: ${subject}`) });
}

/**
 * A harness debug endpoint, `/debug/<what>`, for the page's session (the repositories and session
 * of its URL), with more `params` when the endpoint takes some.
 */
export function debugUrl(page: Page, what: string, params: Record<string, string> = {}): string {
  const url = new URL(page.url());
  const query = new URLSearchParams();
  for (const repo of url.searchParams.getAll('repo')) query.append('repo', repo);
  query.set('session', url.searchParams.get('session') ?? '');
  for (const [name, value] of Object.entries(params)) query.set(name, value);
  return `/debug/${what}?${query.toString()}`;
}

/** A diff the app asked the editor to open (the harness keeps them for the tests). */
export interface OpenedDiff {
  readonly title: string;
  readonly repo?: string;
  readonly left?: string;
  readonly right?: string;
  readonly base?: string;
  readonly target?: string;
  readonly files?: readonly string[];
}

/** The diffs the page's session asked the editor to open so far. */
export async function openedDiffs(page: Page): Promise<OpenedDiff[]> {
  const response = await page.request.get(debugUrl(page, 'diffs'));
  if (!response.ok()) throw new Error(`${response.url()}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as OpenedDiff[];
}

/** Changes settings of the page's session, as if in VS Code's settings. */
export async function setSettings(page: Page, settings: Partial<Settings>): Promise<void> {
  const response = await page.request.get(debugUrl(page, 'settings', { set: JSON.stringify(settings) }));
  expect(response.ok()).toBe(true);
}

export async function setAnimations(page: Page, animations: 'full' | 'reduced' | 'off'): Promise<void> {
  await setSettings(page, { animations });
  await expect(page.locator('html')).toHaveAttribute('data-motion', animations);
}

/** The rows of the files whose name or folder says `name`, in a list of changed files: they open them. */
export function fileButton(list: Page | Locator, name: string | RegExp): Locator {
  return list.locator('button[data-main]').filter({ hasText: name });
}

/**
 * Hold a reply (the request for index.stage) while the user acts in the webview. `including`: only
 * a request with this in it counts.
 */
export async function pauseRpc(
  page: Page,
  method:
    | 'commit.containedIn'
    | 'op.execute'
    | 'op.plan'
    | 'index.stage'
    | 'commit.details'
    | 'log.search'
    | 'log.stats',
  occurrence = 1,
  including = '',
) {
  let resume: (() => void) | undefined;
  await page.routeWebSocket(/\/rpc/, (socket) => {
    const server = socket.connectToServer();
    let pending: number | undefined;
    socket.onMessage((message) => {
      if (typeof message === 'string' && pending === undefined) {
        const request = JSON.parse(message) as { kind: string; method: string; id: number };
        const counts = request.kind === 'req' && request.method === method && message.includes(including);
        if (counts && --occurrence === 0) {
          if (method === 'index.stage') {
            resume = () => server.send(message);
            return;
          }
          pending = request.id;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === 'string' && pending !== undefined) {
        const response = JSON.parse(message) as { kind: string; id: number };
        if (response.kind === 'res' && response.id === pending) {
          resume = () => socket.send(message);
          return;
        }
      }
      socket.send(message);
    });
  });
  return async (during: () => Promise<void>) => {
    await expect.poll(() => !!resume).toBe(true);
    try {
      await during();
    } finally {
      resume!();
    }
  };
}

/** Opens the review of an operation, as Shift and an action of a menu do, and waits for its plan. */
export async function openReview(page: Page, repo: string, operation: Operation): Promise<Locator> {
  const response = await page.request.get(
    debugUrl(page, 'command', {
      command: 'runOperation',
      args: JSON.stringify({ repoId: repo, operation, review: true }),
    }),
  );
  expect(response.ok()).toBe(true);
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('[data-busy="false"]')).toBeVisible();
  return sheet;
}

/**
 * Ticks something in the View options of the tab on screen, in the menu itself or in one it opens
 * (`within`), and closes them: ticks leave them open.
 */
export async function tickOption(
  page: Page,
  name: string | RegExp,
  within?: 'Columns' | 'Details pane' | 'Look',
): Promise<void> {
  await page.getByRole('tabpanel').getByRole('button', { name: 'View options' }).click();
  if (within) await page.getByRole('menuitem', { name: new RegExp(`^${within}`) }).click();
  await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
  if (within) await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
}

/** The files git stopped on, among the uncommitted changes. */
export const conflictList = (page: Page): Locator =>
  page.getByRole('list', { name: 'Files with conflicts' }).filter({ visible: true });

export const conflictRow = (page: Page, file: string): Locator =>
  conflictList(page).locator(`[data-path=${JSON.stringify(file)}]`);

/** Chooses a way to settle a file in the menu of its button. */
export async function resolveFile(page: Page, file: string, how: string | RegExp): Promise<void> {
  await conflictRow(page, file).getByRole('button', { name: 'Resolve', exact: true }).click();
  await page.getByRole('menuitem', { name: how, exact: typeof how === 'string' }).click();
}
