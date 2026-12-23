import { describe, expect, it } from 'vitest';
import { parseHidden } from '../../src/webview/views/branches/branchColumns';

describe('the columns of the Branches view', () => {
  it('all show until one is hidden', () => {
    expect(parseHidden(null)).toEqual([]);
    expect(parseHidden('')).toEqual([]);
  });

  it('keeps what is hidden, and ignores what it does not know', () => {
    expect(parseHidden('standing author')).toEqual(['author', 'standing']);
    expect(parseHidden('name [] date')).toEqual(['date']);
  });
});
