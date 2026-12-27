import { parseSearch, type SearchQuery } from './models';
import { searchTerms } from './searchTerms';

export type SearchLeaf = SearchQuery & { readonly hash?: string };
export type SearchExpression =
  | { kind: 'term'; query: SearchLeaf }
  | { kind: 'and' | 'or'; children: SearchExpression[] }
  | { kind: 'not'; child: SearchExpression };

export interface ExpressionToken {
  kind: 'term' | 'AND' | 'OR' | 'NOT' | '(' | ')';
  start: number;
  raw: string;
}

const BOOLEAN_SYNTAX = /[()]|\b(?:AND|OR|NOT)\b/;
const LITERAL_FIELDS = new Set(['branch', 'exclude', 'file', 'folder', 'hotspot', 'contributor']);

// In regex mode an unbroken pattern like (foo|bar)+ belongs to Git. A field,
// a quote, a space or a Boolean operator inside the group makes it a search.
function startsPattern(text: string, start: number): boolean {
  let inner = start;
  while (text[inner] === '(') inner++;
  if (inner === text.length || /[\s")]/.test(text[inner]!)) return false;
  const first = searchTerms(text.slice(inner)).next().value!;
  return !first.key && first.raw.includes(')') && !/^(?:AND|OR|NOT)(?:[()]|$)/.test(first.raw);
}

/** A balanced pair inside a word belongs to its file name, branch name or regex. */
function termLength(raw: string, regex: boolean): number {
  if (!raw.includes(')')) return raw.length;
  let nested = 0;
  for (let i = 0; i < raw.length; i++) {
    if (regex && raw[i] === '\\') {
      i++;
    } else if (raw[i] === '(') nested++;
    else if (raw[i] === ')') {
      if (!nested) return i;
      nested--;
    }
  }
  return raw.length;
}

/** Tokens retain the input's UTF-16 offsets, even for an unfinished expression.
 * The ordinary field scanner owns quoted values, including escaped quotes. */
export function expressionTokens(text: string, regex = false): ExpressionToken[] {
  if (!BOOLEAN_SYNTAX.test(text))
    return Array.from(searchTerms(text), ({ start, raw }) => ({ kind: 'term', start, raw }));
  const tokens: ExpressionToken[] = [];
  let at = 0;
  let depth = 0;
  const take = (kind: ExpressionToken['kind'], length: number) => {
    tokens.push({ kind, start: at, raw: text.slice(at, at + length) });
    at += length;
  };
  const operator = /(AND|OR|NOT)(?=[\s()]|$)/y;
  while (at < text.length) {
    if (/\s/.test(text[at]!)) {
      at++;
      continue;
    }
    operator.lastIndex = at;
    const word = operator.exec(text)?.[0] as 'AND' | 'OR' | 'NOT' | undefined;
    if (word) {
      take(word, word.length);
    } else if (text[at] === ')') {
      take(')', 1);
      depth--;
    } else if (text[at] === '(' && tokens.at(-1)?.kind === 'NOT' && text[at - 1] === 'T') {
      take('(', 1);
      depth++;
    } else if (text[at] === '(' && (!regex || !startsPattern(text, at))) {
      do {
        take('(', 1);
        depth++;
      } while (text[at] === '(');
    } else {
      const { raw, open, quoted, key } = searchTerms(text.slice(at)).next().value!;
      const literal = open || quoted || (depth <= 0 && (regex || (key && LITERAL_FIELDS.has(key))));
      take('term', literal ? raw.length : termLength(raw, regex));
    }
  }
  return tokens;
}

const MAX_DEPTH = 32;
const MAX_LEAVES = 64;

/** Keep adjacent words and fields in one traditional search. Explicit operators
 * combine their results, with NOT binding most tightly, then AND, then OR. */
export function parseExpression(text: string, regex = false): SearchExpression {
  if (!BOOLEAN_SYNTAX.test(text)) return { kind: 'term', query: parseSearch(text, regex) };
  const tokens = expressionTokens(text, regex);
  if (tokens.every((token) => token.kind === 'term'))
    return { kind: 'term', query: parseSearch(text, regex) };

  let at = 0;
  let leaves = 0;
  const peek = () => tokens[at]?.kind;
  function operand(depth: number): SearchExpression {
    if (depth > MAX_DEPTH) throw new Error('Use fewer nested groups or NOT operators.');
    const token = tokens[at];
    if (token?.kind === 'NOT') {
      at++;
      return { kind: 'not', child: operand(depth + 1) };
    }
    if (token?.kind === '(') {
      at++;
      const group = disjunction(depth + 1);
      if (peek() !== ')') throw new Error('Add a closing parenthesis to the search group.');
      at++;
      return group;
    }
    if (token?.kind !== 'term') {
      const previous = tokens[at - 1]?.kind;
      if (previous === '(') throw new Error('Enter a search inside the parentheses.');
      if (previous) throw new Error('Enter a search after ' + previous + '.');
      if (token?.kind === ')') throw new Error('Unexpected closing parenthesis.');
      throw new Error('Enter a search before ' + token?.kind + '.');
    }
    if (++leaves > MAX_LEAVES) throw new Error('Combine at most ' + MAX_LEAVES + ' searches.');
    while (peek() === 'term') at++;
    const last = tokens[at - 1]!;
    const input = text.slice(token.start, last.start + last.raw.length);
    for (const part of searchTerms(input)) {
      if (part.open) throw new Error('Close the quoted search value.');
      if (part.incomplete) throw new Error('Enter a value after ' + part.raw + '.');
    }
    const query = parseSearch(input, regex);
    if (!Object.values(query).some(Boolean)) throw new Error('Enter a nonempty search value.');
    return { kind: 'term', query };
  }

  function conjunction(depth: number): SearchExpression {
    const first = operand(depth);
    const children = [first];
    // Two groups beside one another, or a term beside a group, imply AND.
    while (peek() && peek() !== ')' && peek() !== 'OR') {
      if (peek() === 'AND') at++;
      children.push(operand(depth));
    }
    return children.length === 1 ? first : { kind: 'and', children };
  }

  function disjunction(depth: number): SearchExpression {
    const first = conjunction(depth);
    const children = [first];
    while (peek() === 'OR') {
      at++;
      children.push(conjunction(depth));
    }
    return children.length === 1 ? first : { kind: 'or', children };
  }

  const result = disjunction(0);
  if (at < tokens.length) throw new Error('Unexpected closing parenthesis.');
  return result;
}
