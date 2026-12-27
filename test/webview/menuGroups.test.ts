import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CodeHost } from '../../src/shared/codeHosts';
import type { ChangedFile, RefInfo, RemoteInfo, StashEntry } from '../../src/shared/models';
import type { OpState } from '../../src/shared/operations';
import type { MenuEntry, MenuPoint } from '../../src/webview/components/Menu';
import type { MenuContext } from '../../src/webview/views/log/logMenus';
import type { ReposMenuContext } from '../../src/webview/views/repos/reposMenus';
import { buildTopology, fakeOid, type CommitSpec } from '../unit/graph-helpers';

/*
 * A submenu costs a step each time, so it has to save room: with one action in it, it saves none,
 * and with two, a single row. How many a submenu holds often depends on the repository (its
 * remotes, a branch's upstream), which is easy to miss while writing one. So this opens the
 * menus in every combination of those and counts.
 *
 * `npm run menus` prints how many actions each submenu holds, and when it holds the fewest.
 */

/** The fewest actions a submenu may hold. */
const FEWEST = 3;

/** Submenus that may hold fewer now and then, as "menu > submenu", and why. */
const ALLOWED: Readonly<Record<string, string>> = {
  'commit > Compare': 'three on every commit but the one checked out: it stays in its place there',
  'untracked file > Ignore': 'four or six but for a file at the root without an extension',
};

let opened: readonly MenuEntry[] | undefined;
let hosts: readonly CodeHost[] = [];
/** Where the menus open: nobody looks. */
const POINT: MenuPoint = { x: 0, y: 0, about: undefined };

vi.mock('../../src/webview/components/Menu', async (original) => ({
  ...(await original<object>()),
  openMenu: (_anchor: unknown, entries: readonly MenuEntry[]) => void (opened = entries),
}));
vi.mock('../../src/webview/state/codeHosts', async (original) => ({
  ...(await original<object>()),
  codeHostsNow: () => hosts,
}));

type Submenu = Extract<MenuEntry, { kind: 'submenu' }>;
type Action = Extract<MenuEntry, { readonly id: string }>;
const isAction = (entry: MenuEntry): entry is Action => 'id' in entry;

interface Seen {
  readonly id: string;
  /** By how many actions it held: which, and in what states of the repository. */
  readonly sizes: Map<number, { readonly actions: readonly string[]; readonly states: Set<string> }>;
}

/** Every submenu that opened, as "menu > submenu". */
const seen = new Map<string, Seen>();
let menus = 0;

/** Counts the submenus of the menu that `open` opens (or returns). */
function count(menu: string, state: string, open: () => readonly MenuEntry[] | void): void {
  opened = undefined;
  const entries = open() ?? opened;
  if (!entries) throw new Error(`No menu opened: ${menu}, ${state}`);
  menus++;
  const walk = (list: readonly MenuEntry[]) => {
    for (const entry of list) {
      // A disabled one does not open: it only says why.
      if (entry.kind === 'submenu' && !entry.disabled) add(entry);
    }
  };
  const add = (submenu: Submenu) => {
    const actions = submenu.entries.filter(isAction).map((entry) => entry.label);
    const name = `${menu} > ${submenu.label}`;
    const group = seen.get(name) ?? { id: submenu.id, sizes: new Map() };
    const size = group.sizes.get(actions.length) ?? { actions, states: new Set<string>() };
    size.states.add(state);
    group.sizes.set(actions.length, size);
    seen.set(name, group);
    walk(submenu.entries);
  };
  walk(entries);
}

/** main (m3 m2 m1) on a merge (mg) of s1 into t1; topic (f2 f1) branches off m1. */
const HISTORY: readonly CommitSpec[] = [
  ['m3', ['m2']],
  ['f2', ['f1']],
  ['m2', ['m1']],
  ['f1', ['m1']],
  ['m1', ['mg']],
  ['mg', ['t1', 's1']],
  ['t1', ['root']],
  ['s1', ['root']],
  ['root', []],
];
const WORKING_TREE = '0'.repeat(40);
const { topo } = buildTopology(HISTORY);
const shas = HISTORY.map(([name]) => fakeOid(name));
const parentsOf = (row: number) =>
  Array.from({ length: topo.parentCount(row) }, (_, index) => topo.parentRow(row, index));

/** What the menus read of a loaded log. */
function model(refs: readonly RefInfo[], { detached = false, staged = 0 } = {}): MenuContext['model'] {
  const head = { branch: detached ? undefined : 'main', sha: fakeOid('m3'), detached, unborn: false };
  return {
    topology: topo,
    refs: { refs, head },
    view: {},
    workingTree: { staged, untracked: 0 },
    hasWorkingTreeRow: false,
    sha: (row: number) => shas[row],
    rowOf: (sha: string) => shas.indexOf(sha),
    metaOf: () => undefined,
    refsAt: (row: number) => refs.filter((ref) => ref.target === shas[row]),
    firstParent: (row: number) => (topo.parentCount(row) ? shas[topo.parentRow(row, 0)] : undefined),
    childrenOf: (row: number) => shas.flatMap((_, child) => (parentsOf(child).includes(row) ? [child] : [])),
    sourceAt: () => ({ repoId: 'repo', name: 'aurora', heads: [] }),
    sourceOf: () => 'aurora',
  } as unknown as MenuContext['model'];
}

function context(
  remotes: readonly string[],
  refs: readonly RefInfo[],
  options: { detached?: boolean; staged?: number; selection?: readonly string[] } = {},
): MenuContext {
  return {
    rpc: {},
    repoId: 'repo',
    model: model(refs, options),
    graph: { selection: options.selection ?? [] },
    remotes: remotes.map((name): RemoteInfo => ({ name, url: `/${name}.git` })),
  } as unknown as MenuContext;
}

const branch = (short: string, at: string, more: Partial<RefInfo> = {}): RefInfo => ({
  name: `refs/heads/${short}`,
  short,
  kind: 'branch',
  target: fakeOid(at),
  ...more,
});
const onOrigin = (name: string, at: string): RefInfo => ({
  name: `refs/remotes/origin/${name}`,
  short: `origin/${name}`,
  kind: 'remote',
  remote: 'origin',
  target: fakeOid(at),
});
const tracking = (name: string, more: Partial<RefInfo>): Partial<RefInfo> => ({
  upstream: `origin/${name}`,
  upstreamTarget: { remote: 'origin', branch: name },
  ...more,
});
const GITHUB: CodeHost = {
  remote: 'origin',
  kind: 'github',
  name: 'GitHub',
  url: 'https://github.com/acme/aurora',
  repository: 'acme/aurora',
};

const AT = { currentTarget: null, clientX: 0, clientY: 0, type: 'contextmenu' };

/** What a branch can have of an upstream. */
const UPSTREAMS: Readonly<Record<string, Partial<RefInfo>>> = {
  'no upstream': {},
  'an upstream': tracking('topic', { ahead: 0, behind: 0 }),
  'an upstream behind it': tracking('topic', { ahead: 2, behind: 0 }),
  'an upstream ahead of it': tracking('topic', { ahead: 0, behind: 1 }),
  'an upstream apart from it': tracking('topic', { ahead: 2, behind: 1 }),
  'its upstream gone': tracking('topic', { gone: true }),
  'its upstream gone, as another’s': tracking('topic', { gone: true }),
};

const REMOTES: readonly (readonly string[])[] = [[], ['origin'], ['origin', 'fork']];
const remotesText = (remotes: readonly string[]) =>
  remotes.length === 1 ? 'one remote' : `${remotes.length || 'no'} remotes`;

beforeAll(async () => {
  vi.stubGlobal('Element', class {});
  const { showRefMenu, showRowMenu } = await import('../../src/webview/views/log/logMenus');
  const { favoriteEntry, shownEntry } = await import('../../src/webview/views/log/refDisplay');
  const { ignoreEntry } = await import('../../src/webview/views/log/ignoreMenu');
  const { remotesMenuEntries } = await import('../../src/webview/views/log/remoteMenu');
  const { showReposRowMenu } = await import('../../src/webview/views/repos/reposMenus');
  const { openStashesMenu } = await import('../../src/webview/views/stash/stashMenus');
  const { useOperations } = await import('../../src/webview/state/operations');
  const { branchColumnsMenu } = await import('../../src/webview/views/branches/branchColumns');
  const { queryColorMenu } = await import('../../src/webview/views/log/QuerySyntax');
  const { everyViewEntries, placementMenu } = await import('../../src/webview/views/viewOptions');

  // Branches, remote branches and tags, from their pills in the graph and from the pane.
  for (const remotes of REMOTES)
    for (const [upstream, tracked] of Object.entries(UPSTREAMS))
      for (const isHead of [false, true])
        for (const from of ['graph', 'branches pane', 'comparison'])
          for (hosts of remotes.length ? [[], [GITHUB]] : [[]]) {
            if (tracked.upstream && !remotes.length) continue;
            const topic = branch('topic', isHead ? 'm3' : 'f2', { ...tracked, isHead });
            const remoteTopic = onOrigin('topic', 'f1');
            const tag: RefInfo = { name: 'refs/tags/v1', short: 'v1', kind: 'tag', target: fakeOid('m1') };
            const refs = [
              topic,
              ...(isHead ? [] : [branch('main', 'm3', { isHead: true })]),
              ...(remotes.length ? [onOrigin('main', 'm2')] : []),
              ...(tracked.upstream && !tracked.gone ? [remoteTopic] : []),
              ...(upstream.endsWith('another’s')
                ? [branch('old', 'm1', tracking('old', { gone: true }))]
                : []),
              tag,
            ];
            const show = (ref: RefInfo) => () => {
              const favorite = favoriteEntry('repo', ref, []);
              const shown = shownEntry({ scope: { type: 'all' } }, ref, refs, () => undefined);
              // As the views have it: a comparison hides nothing, and only the pane adds them to a tag's.
              const extra = from === 'comparison' ? [favorite] : [favorite, shown];
              const own = ref.kind === 'tag' && from !== 'branches pane' ? [] : extra;
              showRefMenu(context(remotes, refs), ref, AT, own);
            };
            const where = `${remotesText(remotes)}, from the ${from}`;
            count('branch', `${isHead ? 'checked out, ' : ''}${upstream}, ${where}`, show(topic));
            count('tag', where, show(tag));
            if (refs.includes(remoteTopic)) count('remote branch', where, show(remoteTopic));
          }

  // As a comparison has it, which adds the least to the menus of the names on a commit.
  const extraOf = (ref: RefInfo) => (ref.kind === 'tag' ? [] : [favoriteEntry('repo', ref, [])]);

  // Commits: alone, and two or three selected, with and without the working tree.
  const refs = [branch('main', 'm3', { isHead: true }), onOrigin('main', 'm2')];
  for (const operation of [undefined, 'bisect', 'merge'] as const)
    for (const staged of [0, 1])
      for (const detached of [false, true])
        for (hosts of [[], [GITHUB]]) {
          useOperations.setState({ opState: operation ? ({ kind: operation } as OpState) : undefined });
          const state = [
            detached ? 'HEAD detached' : 'on a branch',
            ...(staged ? ['changes staged'] : []),
            ...(operation ? [`during a ${operation}`] : []),
          ].join(', ');
          const show = (menu: string, row: number, selection: readonly string[]) => {
            const at = context(['origin'], refs, { detached, staged, selection });
            const which = `${HISTORY[row]![0]}${row === 0 ? ' (checked out)' : ''}`;
            count(menu, `${which}, ${state}`, () => showRowMenu(at, row, POINT, () => undefined, extraOf));
          };
          for (const [row, sha] of shas.entries()) {
            show('commit', row, [sha]);
            show('commit and working tree', row, [WORKING_TREE, sha]);
            for (const other of shas.slice(row + 1)) {
              show('selected commits', row, [sha, other]);
              show('selected commits and working tree', row, [WORKING_TREE, sha, other]);
              show('selected commits', row, [...new Set([sha, other, shas.at(-1)!])]);
            }
          }
        }
  useOperations.setState({ opState: undefined });

  // A commit with names on it: each opens its own menu, and four or more are in a group but the first.
  const names = [
    branch('topic', 'f2'),
    onOrigin('topic', 'f2'),
    ...['v1', 'v2', 'v3', 'v4'].map((short): RefInfo => ({
      name: `refs/tags/${short}`,
      short,
      kind: 'tag',
      target: fakeOid('f2'),
    })),
  ];
  for (let few = 1; few <= names.length; few++)
    count('commit with names', `${few} on it`, () =>
      showRowMenu(
        context(['origin'], [...refs, ...names.slice(0, few)], { selection: [fakeOid('f2')] }),
        shas.indexOf(fakeOid('f2')),
        POINT,
        () => undefined,
        extraOf,
      ),
    );

  // Commits in the log of several repositories.
  for (const row of shas.keys())
    count('commit of several repositories', HISTORY[row]![0], () =>
      showReposRowMenu(context([], refs) as unknown as ReposMenuContext, row, POINT),
    );

  // An untracked file, by where it is and whether it has an extension.
  for (const path of ['LICENSE', '.env', 'notes.txt', 'logs/LICENSE', 'logs/debug.log'])
    count('untracked file', path, () => [ignoreEntry('repo', { path } as ChangedFile)]);

  // The remotes, from the Fetch menu.
  for (const remotes of REMOTES)
    count('remotes', remotesText(remotes), () =>
      remotesMenuEntries('repo', context(remotes, refs).remotes ?? [], refs),
    );

  // What View options fold: of a graph, and of the list of branches.
  count('search options', 'query colors', () => [queryColorMenu()]);
  count('view options', 'of a graph', () => everyViewEntries(undefined));
  count('view options of the branches', 'any', () => [branchColumnsMenu(), placementMenu('list')]);

  // Several stashes on one commit.
  const stash = (index: number): StashEntry => ({
    index,
    sha: fakeOid(`stash${index}`),
    subject: 'On main: idea',
    message: 'idea',
    generated: false,
    branch: 'main',
    base: fakeOid('m3'),
    untracked: false,
    time: 0,
  });
  count('stashes', 'two on a commit', () => openStashesMenu(POINT, [stash(0), stash(1)], fakeOid('m3')));
});

/** The states a submenu holds that few actions in, a few of them. */
function when(states: ReadonlySet<string>): string {
  const all = [...states];
  return all.slice(0, 3).join('; ') + (all.length > 3 ? `; and ${all.length - 3} more` : '');
}

afterAll(() => {
  if (import.meta.env.MODE !== 'menus') return;
  const lines = [...seen]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([name, { sizes }]) => {
      const counts = [...sizes.keys()].sort((a, b) => a - b);
      const few = counts[0]!;
      const { actions, states } = sizes.get(few)!;
      return [
        `${name}: ${counts.join(', ')}`,
        ...(few < FEWEST ? [`    ${few}: ${actions.join(', ')}`, `    when ${when(states)}`] : []),
        ...(ALLOWED[name] ? [`    allowed: ${ALLOWED[name]}`] : []),
      ];
    });
  console.log(`\nActions in each submenu, over ${menus} menus\n\n${lines.join('\n')}\n`);
});

describe('submenus', () => {
  it(`hold ${FEWEST} actions or more: fewer are listed in the menu itself`, () => {
    const small = [...seen].flatMap(([name, { sizes }]) =>
      ALLOWED[name]
        ? []
        : [...sizes]
            .filter(([size]) => size < FEWEST)
            .map(
              ([size, { actions, states }]) =>
                `${name}: ${size} (${actions.join(', ')}) when ${when(states)}`,
            ),
    );
    expect(small).toEqual([]);
  });

  it('are allowed fewer only where they still do', () => {
    const needed = Object.keys(ALLOWED).filter((name) =>
      [...(seen.get(name)?.sizes.keys() ?? [])].some((size) => size < FEWEST),
    );
    expect(needed).toEqual(Object.keys(ALLOWED));
  });

  it('are all counted here: a new one needs its menu opened above', () => {
    const sources = import.meta.glob<string>('../../src/webview/**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    // As written, by ID: `remote:${remote.name}` stands for any remote.
    const written = Object.entries(sources)
      .filter(([file]) => !file.endsWith('/components/Menu.tsx'))
      .flatMap(([file, source]) =>
        source
          .split("kind: 'submenu',")
          .slice(1)
          .map((rest) => /^\s*id: (['`])(.+?)\1/.exec(rest)?.[2] ?? `no ID after its kind, in ${file}`),
      );
    expect(written.length).toBeGreaterThan(0);
    const missing = [...new Set(written)].filter((id) => {
      const pattern = new RegExp(`^${id.replace(/\$\{.+?\}/g, '.+')}$`);
      // An ID used in two places is in two menus (at least).
      const found = [...seen.values()].filter((group) => pattern.test(group.id));
      return found.length < written.filter((other) => other === id).length;
    });
    expect(missing).toEqual([]);
  });
});
