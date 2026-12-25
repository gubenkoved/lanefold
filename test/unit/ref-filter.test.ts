import { describe, expect, it } from 'vitest';
import type { RefInfo } from '../../src/shared/models';
import { matchingRefs, wordsOf } from '../../src/webview/views/log/refFilter';

const refs = (...names: string[]): RefInfo[] =>
  names.map((name) => ({
    name: `refs/remotes/up/${name}`,
    short: `up/${name}`,
    kind: 'remote',
    target: 'a'.repeat(40),
    remote: 'up',
  }));
const label = (ref: RefInfo) => ref.short.slice('up/'.length);
const found = (typed: string, ...names: string[]) =>
  matchingRefs(refs(...names), wordsOf(typed), label).map(label);

describe('matchingRefs', () => {
  it('puts the branch of just that name before those that only mention it', () => {
    expect(
      found(
        'master',
        'AOS-1-to-master',
        'backup/master',
        'develop',
        'fix-master-ci',
        'master',
        'master-next',
      ),
    ).toEqual(['master', 'master-next', 'backup/master', 'AOS-1-to-master', 'fix-master-ci']);
  });

  it('finds it with the remote typed too, and in any case', () => {
    expect(found('up/master', 'master-next', 'master')).toEqual(['master', 'master-next']);
    expect(found('main', 'to-main', 'Main')).toEqual(['Main', 'to-main']);
  });

  it('finds a name by its words, in any order', () => {
    const names = ['feature/rack-view', 'feature/rack-names', 'fix/view-of-racks'];
    expect(found('rack view', ...names)).toEqual(['feature/rack-view', 'fix/view-of-racks']);
    expect(found('  view   RACK ', ...names)).toEqual(['fix/view-of-racks', 'feature/rack-view']);
    expect(found('up names', ...names)).toEqual(['feature/rack-names']);
    expect(found('rack login', ...names)).toEqual([]);
  });

  it('puts what only the remote’s name finds after the rest', () => {
    expect(found('up', 'main', 'fix/startup', 'upload')).toEqual(['upload', 'fix/startup', 'main']);
  });

  it('keeps the order of what matches equally well', () => {
    expect(found('x', 'b-x', 'a-x', 'c-x')).toEqual(['b-x', 'a-x', 'c-x']);
  });
});
