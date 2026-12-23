import { describe, expect, it, vi } from 'vitest';
import type { RefInfo, ViewConfig } from '../../src/shared/models';
import type { Operation } from '../../src/shared/operations';
import type { MenuEntry } from '../../src/webview/components/Menu';
import type { RefsContext } from '../../src/webview/views/log/refsMenu';

/* What the branches pane offers for several branches, or a folder of them. */

const ran: { operation: Operation; review?: boolean }[] = [];
vi.mock('../../src/webview/state/operations', async (original) => ({
  ...(await original<object>()),
  runOperation: (operation: Operation, options?: { review?: boolean }) => {
    ran.push({ operation, review: options?.review });
    return Promise.resolve();
  },
}));
const { refsEntries } = await import('../../src/webview/views/log/refsMenu');

const ref = (name: string, more: Partial<RefInfo> = {}): RefInfo => {
  const kind = name.startsWith('refs/heads/') ? 'branch' : name.startsWith('refs/tags/') ? 'tag' : 'remote';
  const short = name.replace(/^refs\/(?:heads|remotes|tags)\//, '');
  return { name, short, kind, target: 'a'.repeat(40), ...more };
};
const main = ref('refs/heads/main', { isHead: true });
const one = ref('refs/heads/feature/one');
const two = ref('refs/heads/feature/two');
const theirs = ref('refs/remotes/origin/bot/a', { remote: 'origin' });
const forked = ref('refs/remotes/fork/bot/a', { remote: 'fork' });
const tag = ref('refs/tags/v1');
const all = [main, one, two, theirs, forked, tag];

let view: ViewConfig = { scope: { type: 'all' } };
const context = (next: ViewConfig = { scope: { type: 'all' } }): RefsContext => {
  view = next;
  return {
    repoId: 'repo',
    view,
    setView: (changed) => (view = changed),
    all,
    head: { branch: 'main', sha: 'a'.repeat(40) } as RefsContext['head'],
    favorites: [],
    remotes: ['origin', 'fork'],
  };
};
type Item = Extract<MenuEntry, { onSelect: () => void }>;
const items = (entries: readonly MenuEntry[]) =>
  entries.filter((entry): entry is Item => 'onSelect' in entry && 'label' in entry);
const labels = (entries: readonly MenuEntry[]) => items(entries).map((entry) => entry.label);
const choose = (entries: readonly MenuEntry[], id: string) =>
  items(entries)
    .find((entry) => entry.id === id)!
    .onSelect();

describe('the menu of several branches', () => {
  it('hides those shown, or shows those hidden, and offers both when they differ', () => {
    expect(labels(refsEntries(context(), [one, two]))[0]).toBe('Hide in this view');
    choose(refsEntries(context(), [one, two]), 'hide');
    expect(view.hidden).toEqual([one.name, two.name]);
    const mixed = refsEntries(context({ scope: { type: 'all' }, hidden: [one.name] }), [one, two, theirs]);
    expect(labels(mixed).slice(0, 2)).toEqual(['Hide the 2 shown here', 'Show the 1 hidden here']);
    choose(mixed, 'show');
    expect(view.hidden).toBeUndefined();
  });

  it('deletes what is here, on each remote, and tags apart, always after a review', () => {
    ran.length = 0;
    const entries = refsEntries(context(), [main, one, theirs, forked, tag]);
    expect(labels(entries).filter((label) => label.startsWith('Delete'))).toEqual([
      'Delete 1 local branch…',
      'Delete 1 from origin…',
      'Delete 1 from fork…',
      'Delete 1 local tag…',
    ]);
    for (const id of ['delete', 'delete-from-origin', 'delete-tags']) choose(entries, id);
    expect(ran).toEqual([
      { operation: { kind: 'deleteBranches', names: ['main', 'feature/one'] }, review: true },
      { operation: { kind: 'deleteRemoteBranches', names: ['origin/bot/a'] }, review: true },
      { operation: { kind: 'deleteTags', names: ['v1'] }, review: true },
    ]);
  });

  it('compares two, and not more', () => {
    expect(labels(refsEntries(context(), [one, two]))).toContain('Compare with each other');
    expect(labels(refsEntries(context(), [one, two, main]))).not.toContain('Compare with each other');
  });
});

describe('the menu of a folder', () => {
  it('names the folder, and starts a branch only where branches are made', () => {
    const local = refsEntries(context(), [one, two], { path: 'feature/' });
    expect(local[0]).toMatchObject({ kind: 'title', label: 'Folder feature/, 2 branches' });
    expect(labels(local)).toContain('New branch in feature/…');
    const remote = refsEntries(context(), [theirs], { path: 'bot/', remote: 'origin' });
    expect(remote[0]).toMatchObject({ kind: 'title', label: 'Folder origin/bot/, 1 branch' });
    expect(labels(remote)).toContain('Show only origin/bot/*');
    expect(labels(remote).join('\n')).not.toContain('New branch');
  });
});
