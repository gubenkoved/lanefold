import { describe, it, expect } from 'vitest';
import { completedSearch, searchTerms } from '../../src/shared/searchTerms';
import { parseSearch } from '../../src/shared/models';
import { searchTerm } from '../../src/shared/historyFilter';

describe('search terms', () => {
  it('keeps the previous filters while an operator awaits its value', () => {
    expect(completedSearch('committed:')).toBe('');
    expect(completedSearch('branch:main  authored:')).toBe('branch:main');
    expect(completedSearch('branch:main @')).toBe('branch:main');
    expect(completedSearch('folder:""')).toBe('folder:""');
    expect(completedSearch('message:"file:"')).toBe('message:"file:"');
    expect(completedSearch('http:')).toBe('http:');
  });

  it('keeps committer regex escapes and decodes quoted literal suggestions only in word mode', () => {
    const pattern = String.raw`\bJane Doe\b`;
    expect(parseSearch('committer:"' + pattern + '"', true).committer).toEqual([pattern]);
    const name = 'Jane "JJ" Doe \\ Team';
    expect(parseSearch(searchTerm('committer', name)).committer).toEqual([name]);
  });

  it('only treats supported fields, aliases and valid shorthands as operators', () => {
    const text =
      'FIX  A:"Jane Doe" m:login  @bob #ABcd #issue FeTcHeD:LAST https://example.com file:docs/a:b.md';
    const terms = [...searchTerms(text)];
    expect(terms.map((t) => t.key)).toEqual([
      undefined,
      'author',
      'message',
      'author',
      'hash',
      undefined,
      'fetched',
      undefined,
      'file',
    ]);
    expect(terms.map((t) => text.slice(t.start, t.start + t.raw.length))).toEqual(terms.map((t) => t.raw));
    expect(parseSearch(text)).toMatchObject({
      author: ['Jane Doe', 'bob'],
      message: 'login',
      hash: 'abcd',
      text: 'FIX #issue https://example.com',
      fetched: true,
      paths: ['docs/a:b.md'],
    });
  });
  it('keeps escaped quotes and embedded field names in their own value', () => {
    const name = 'Jane "JJ" Doe';
    const quoted = 'contributor:' + JSON.stringify(name);
    const text = quoted + ' "branch:feature authored:2026" committed:"2024-01-03 10:30"';
    expect([...searchTerms(text)].map((t) => t.key)).toEqual(['contributor', undefined, 'committed']);
    expect(parseSearch(text)).toMatchObject({
      contributor: [name],
      committed: ['2024-01-03 10:30'],
      text: 'branch:feature authored:2026',
    });
  });
  it('never promotes text inside an open quote to another filter', () => {
    for (const tail of [
      'contributor:"Jane branch:main',
      'message:"fix ' + String.fromCharCode(92),
      'file:"a b  ',
      'authored:',
    ]) {
      expect([...searchTerms('branch:one ' + tail)].map((t) => [t.raw, t.incomplete])).toEqual([
        ['branch:one', false],
        [tail, true],
      ]);
    }
  });
});
