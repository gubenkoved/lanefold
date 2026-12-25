import { describe, expect, it } from 'vitest';
import type { RefInfo } from '../../src/shared/models';
import { switchChoices } from '../../src/webview/components/branchSwitcher';

/* Which branches the top bar's list has, and in what order. */

let day = 0;
const ref = (name: string, more: Partial<RefInfo> = {}): RefInfo => ({
  name,
  short: name.replace(/^refs\/(?:heads|remotes|tags)\//, ''),
  kind: name.startsWith('refs/heads/') ? 'branch' : name.startsWith('refs/tags/') ? 'tag' : 'remote',
  target: 'a'.repeat(40),
  date: ++day * 86_400,
  ...more,
});
const local = (name: string, more?: Partial<RefInfo>) => ref(`refs/heads/${name}`, more);
const remote = (name: string) => ref(`refs/remotes/${name}`);
const names = (refs: readonly RefInfo[]) => refs.map(({ short }) => short);

describe('the branches to switch to', () => {
  it('has those used lately first, in that order, then the rest by their latest commit', () => {
    const refs = [local('old'), local('main', { isHead: true }), local('a'), local('b'), local('new')];
    const { recent, others } = switchChoices([...refs, ref('refs/tags/v1')], ['a', 'gone', 'old', 'main']);
    expect(names(recent)).toEqual(['a', 'old']);
    // The one checked out is there, to see where one is.
    expect(names(others)).toEqual(['new', 'b', 'main']);
  });

  it('keeps the list of those used lately short, whatever was deleted since', () => {
    const refs = Array.from({ length: 9 }, (_, i) => local(`topic-${i}`));
    const deleted = Array.from({ length: 9 }, (_, i) => `merged-${i}`);
    const { recent, others } = switchChoices(refs, [...deleted, ...names(refs)]);
    expect(names(recent)).toEqual(names(refs).slice(0, 6));
    expect(others).toHaveLength(3);
  });

  it('tells remote branches with a local one from those without', () => {
    const refs = [
      local('main', { isHead: true, upstream: 'origin/main' }),
      local('maps', { upstream: 'origin/review/maps' }),
      remote('origin/main'),
      remote('fork/main'),
      remote('origin/review/maps'),
      remote('origin/only-there'),
    ];
    const { remotes, tracked } = switchChoices(refs, []);
    expect(names(remotes)).toEqual(['origin/only-there']);
    expect(names(tracked)).toEqual(['origin/review/maps', 'fork/main', 'origin/main']);
  });
});
