import { describe, expect, it } from 'vitest';
import { KnownFates, withFates, type KnownEdit } from '../../src/core/repo/commitFates';
import type { CommitFates } from '../../src/shared/operations';

const edit = (tip: string, fates: Partial<CommitFates>): KnownEdit => ({
  tip,
  fates: { became: {}, folded: [], split: [], dropped: [], ...fates },
});

/** What is known of the commits before, with `after` newest first, and `edits` the latest first. */
const known = (after: string[], ...edits: KnownEdit[]) => new KnownFates(edits, new Set(after), after[0]!);

describe('what became of the commits a rewrite replaced', () => {
  it('follows a commit through one edit after another', () => {
    const fates = known(
      ['c2', 'a3'],
      edit('c2', { became: { a2: 'a3', c1: 'c2' } }),
      edit('c1', { became: { a: 'a2', b: 'a2', c: 'c1' }, folded: ['b'], dropped: ['d'] }),
    );
    expect(fates.of('a')).toEqual({ kind: 'became', sha: 'a3' });
    expect(fates.of('b')).toEqual({ kind: 'folded', sha: 'a3' });
    expect(fates.of('d')).toEqual({ kind: 'dropped' });
    expect(fates.of('x')).toBeUndefined();
  });

  it('a commit folded into one that was dropped later is gone with it', () => {
    const fates = known(
      ['c2'],
      edit('c2', { became: { c1: 'c2' }, dropped: ['a2'] }),
      edit('c1', { became: { a: 'a2', b: 'a2', c: 'c1' }, folded: ['b'] }),
    );
    expect(fates.of('b')).toEqual({ kind: 'dropped' });
  });

  it('says nothing when the commits after did not come from the edit', () => {
    const elsewhere = known(
      ['z'],
      edit('a2', { became: { a: 'a2', b: 'a2' }, folded: ['b'], dropped: ['d'] }),
    );
    expect(elsewhere.of('b')).toBeUndefined();
    expect(elsewhere.of('d')).toBeUndefined();
  });

  it('comes to an end where edits led back to where they started', () => {
    const fates = known(['z'], edit('a', { became: { b: 'a' } }), edit('b', { became: { a: 'b' } }));
    expect(fates.of('a')).toBeUndefined();
  });

  it('knows a split, and not which part has what was folded in before', () => {
    const fates = known(
      ['p2', 'p1'],
      edit('p2', { became: { a2: 'p2' }, split: ['a2'] }),
      edit('a2', { became: { a: 'a2', b: 'a2' }, folded: ['b'] }),
    );
    expect(fates.of('a2')).toEqual({ kind: 'split' });
    expect(fates.of('a')).toEqual({ kind: 'split' });
    expect(fates.of('b')).toBeUndefined();
  });

  it('adds what is known to the pairs git found, and puts right what git took for another', () => {
    const fates = known(
      ['c2', 'a2'],
      edit('c2', { became: { a: 'a2', b: 'a2', c: 'c2' }, folded: ['b'], dropped: ['d'] }),
    );
    const alone = (old: string) => ({ mark: '<' as const, old, subject: old });
    const pairs = withFates(
      [
        // git found c and c2 unlike, and took b for what a2 was.
        { mark: '>', new: 'c2', subject: 'c2' },
        alone('c'),
        { mark: '!', old: 'b', new: 'a2', subject: 'a2' },
        alone('a'),
        alone('d'),
        alone('x'),
      ],
      fates,
    );
    expect(pairs).toEqual([
      { mark: '!', old: 'c', new: 'c2', subject: 'c2' },
      { mark: '!', old: 'a', new: 'a2', subject: 'a2' },
      { mark: '<', old: 'b', subject: '', into: 'a2' },
      { ...alone('d'), gone: 'dropped' },
      alone('x'),
    ]);
  });
});
