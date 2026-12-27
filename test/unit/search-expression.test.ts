import { describe, expect, it } from 'vitest';
import { parseSearch } from '../../src/shared/models';
import { expressionTokens, parseExpression } from '../../src/shared/searchExpression';

const term = (text: string, regex = false) => ({ kind: 'term', query: parseSearch(text, regex) });

describe('Boolean log search', () => {
  it('keeps ordinary queries, generated filters and unfinished flat input together', () => {
    for (const text of [
      '',
      'raise the retry budget author:Alice author:Bob',
      'contributor:"Jane Doe" contributor:"John Smith" authored:2026-09-21..2026-09-27 is:nonmerge counted:1..77',
      'branch:refs/heads/topic(test) exclude:refs/remotes/origin/HEAD',
      'branch:fix) folder:"" file:src/(group)/page.tsx',
      'message:AND file:OR @NOT #abcd and Or not CANDY ANDROID',
      '"NOT" "AND" "OR" message:"this AND (that OR another)"',
      'file:"open AND unfinished',
      'authored:',
    ]) {
      expect(parseExpression(text)).toEqual(term(text));
    }
  });

  it('binds NOT before AND and AND before OR, preserving traditional multiword leaves', () => {
    expect(parseExpression('fix retry OR author:Alice AND NOT is:merge OR #abcd')).toEqual({
      kind: 'or',
      children: [
        term('fix retry'),
        { kind: 'and', children: [term('author:Alice'), { kind: 'not', child: term('is:merge') }] },
        term('#abcd'),
      ],
    });
  });

  it('accepts compact groups and implicit AND beside them', () => {
    const group = { kind: 'or', children: [term('author:x'), term('author:y')] };
    expect(parseExpression('branch:main (author:x OR author:y) NOT(file:src/(draft))')).toEqual({
      kind: 'and',
      children: [term('branch:main'), group, { kind: 'not', child: term('file:src/(draft)') }],
    });
    expect(parseExpression('(author:x OR author:y)(foo OR bar)')).toEqual({
      kind: 'and',
      children: [group, { kind: 'or', children: [term('foo'), term('bar')] }],
    });
  });

  it('keeps quoted operators, spaces, and incomplete quoted values in their own token', () => {
    const text = '  ("AND" OR contributor:"Jo \\"JJ\\" Doe") AND NOT(message:"fix OR (bug)';
    const tokens = expressionTokens(text);
    expect(tokens.map(({ raw }) => raw)).toEqual([
      '(',
      '"AND"',
      'OR',
      'contributor:"Jo \\"JJ\\" Doe"',
      ')',
      'AND',
      'NOT',
      '(',
      'message:"fix OR (bug)',
    ]);
    expect(tokens.map(({ kind }) => kind)).toEqual([
      '(',
      'term',
      'OR',
      'term',
      ')',
      'AND',
      'NOT',
      '(',
      'term',
    ]);
    for (const { raw, start } of tokens) expect(text.slice(start, start + raw.length)).toBe(raw);
    expect(() => parseExpression(text)).toThrow(/quote/i);
  });

  it('leaves regex groups and their errors to Git while still recognizing Boolean operators', () => {
    for (const pattern of [
      'changed:retry(Budget',
      '^(raise|drop) the',
      '(raise|drop)+ the',
      'message:(a|b)',
    ]) {
      expect(parseExpression(pattern, true)).toEqual(term(pattern, true));
    }
    expect(parseExpression('(message:^(raise|drop) OR changed:retry(Budget)) AND (a|b)', true)).toEqual({
      kind: 'and',
      children: [
        { kind: 'or', children: [term('message:^(raise|drop)'), term('changed:retry(Budget)')] },
        term('(a|b)'),
      ],
    });
    expect(parseExpression('(NOT(author:Jane) OR NOT((foo|bar)+))', true)).toEqual({
      kind: 'or',
      children: [
        { kind: 'not', child: term('author:Jane') },
        { kind: 'not', child: term('(foo|bar)+') },
      ],
    });
  });

  it('explains missing operands and unmatched parentheses without throwing while lexing', () => {
    for (const [text, reason] of [
      ['AND message:a', /before AND/],
      ['a OR', /after OR/],
      ['a AND OR b', /after AND/],
      ['NOT', /after NOT/],
      ['a AND ()', /inside/],
      ['(a OR b', /closing parenthesis/],
      ['(a OR b))', /Unexpected closing/],
      ['author:bob)', /Unexpected closing/],
      ['a OR branch:', /value after branch:/],
    ] as const) {
      expect(() => expressionTokens(text)).not.toThrow();
      expect(() => parseExpression(text)).toThrow(reason);
    }
  });

  it('limits nested prefixes and Boolean operands without limiting ordinary searches', () => {
    expect(() => parseExpression('('.repeat(5000) + 'x')).toThrow(/nested/);
    expect(() => parseExpression('NOT '.repeat(5000) + 'x')).toThrow(/nested/);
    expect(() => parseExpression('a OR '.repeat(65) + 'b')).toThrow(/at most/);
    const flat = 'author:alice '.repeat(100);
    expect(parseExpression(flat)).toEqual(term(flat));
  });
});
