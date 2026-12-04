import { describe, expect, it } from 'vitest';
import { parseRemoteTags, remotesTalkedTo } from '../../src/core/repo/remoteTags';
import type { RefInfo } from '../../src/shared/models';
import { tagMark, tagOnlyHere } from '../../src/shared/tagMarks';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

describe('a remote’s tags', () => {
  it('are read from ls-remote: an annotated tag with the commit it names, a lightweight one as its commit', () => {
    const tags = parseRemoteTags(
      [
        `${A}\trefs/tags/v1`,
        `${B}\trefs/tags/v1^{}`,
        `${C}\trefs/tags/release/2`,
        `${A}\trefs/heads/main`,
        '',
      ].join('\r\n'),
    );
    expect([...tags]).toEqual([
      ['v1', { object: A, commit: B }],
      ['release/2', { object: C, commit: C }],
    ]);
  });

  it('are read anew from the remotes a command talked to', () => {
    const names = ['origin', 'upstream'];
    expect(remotesTalkedTo(['fetch', 'origin'], names)).toEqual(['origin']);
    expect(remotesTalkedTo(['fetch', '--multiple', 'origin', 'upstream'], names)).toEqual([
      'origin',
      'upstream',
    ]);
    expect(remotesTalkedTo(['fetch', '--all'], names)).toBe('all');
    expect(remotesTalkedTo(['-c', 'core.askPass=', 'push', 'upstream', 'refs/tags/v1'], names)).toEqual([
      'upstream',
    ]);
    // Its upstream's remote, or a URL: whichever it was, every remote is read.
    expect(remotesTalkedTo(['pull'], names)).toBe('all');
    expect(remotesTalkedTo(['push', 'https://example.com/r.git', 'main'], names)).toBe('all');
    expect(remotesTalkedTo(['tag', 'v1'], names)).toBeUndefined();
    expect(remotesTalkedTo(['remote', 'add', 'origin', 'x'], names)).toBeUndefined();
  });
});

describe('a tag’s mark', () => {
  const tag = (remotes?: RefInfo['remotes']): RefInfo => ({
    name: 'refs/tags/v1',
    short: 'v1',
    kind: 'tag',
    target: A,
    remotes,
  });

  it('shows only for a tag no remote has, or one a remote has another of', () => {
    expect(tagMark(tag())).toBeUndefined();
    expect(tagMark(tag({ origin: 'same' }))).toBeUndefined();
    // A tag fetched from upstream is not one to push to a fork.
    expect(tagMark(tag({ origin: 'none', upstream: 'same' }))).toBeUndefined();
    expect(tagOnlyHere(tag({ origin: 'none', upstream: 'none' }))).toBe(true);
    expect(tagMark(tag({ origin: 'none', upstream: 'none' }))).toEqual({
      kind: 'onlyHere',
      title: 'Only here: on none of origin and upstream',
    });
    expect(tagMark(tag({ origin: 'other', upstream: 'same' }))).toEqual({
      kind: 'differs',
      title: 'origin has another v1',
    });
  });
});
