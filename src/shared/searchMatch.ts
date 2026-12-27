/*
 * Where a search matched. git says which commits match, never where in them: these find the words
 * again in a commit's message, its author, its files and the lines it changed, as git looked for
 * them, so that the log can mark them. The host and the webview share them.
 */

import { authorNames, type SearchQuery } from './models';
import { LITERAL_PATHSPEC } from './pathspec';

/** A part of a text: from `start` up to `end` (UTF-16 units, as strings are sliced). */
export type Span = readonly [start: number, end: number];

/** A text and the parts of it that match, in order and apart from each other. */
export interface MarkedText {
  readonly text: string;
  readonly marks: readonly Span[];
}

/**
 * Where a commit holds what a search looks for, as far as its row in the log cannot tell (its
 * subject, author and hash are there already).
 */
export interface CommitMatch {
  readonly sha: string;
  /** The words of its description around the first match, on one line. */
  readonly description?: MarkedText;
  /** The files it changed that the search names (`file:`): the first, and how many they are. */
  readonly files?: { readonly first: string; readonly count: number };
  /** The first line that matches of each file it changed (`changed:`), for so many files at most. */
  readonly changed?: readonly ChangedLine[];
}

/** A line a commit added or removed. */
export interface ChangedLine {
  readonly path: string;
  readonly added: boolean;
  /** The line without its indentation, cut short around the match. */
  readonly line: MarkedText;
}

/** Finds a search's words in the texts of a commit it found. */
export interface SearchMatcher {
  /** The search looks for words in messages. */
  readonly inMessages: boolean;
  /** A message term may match the description even when another matches the subject. */
  needsDescription(subject: string): boolean;
  /** What git should read once for a batch of commits, across all positive terms. */
  readonly paths: readonly string[];
  readonly changes: readonly string[];
  /** In a message, or a part of one with whole lines. */
  message(text: string): readonly Span[];
  /** In an author, whom git matches as “Name <email>”. */
  author(name: string, email: string): { readonly name: readonly Span[]; readonly email: readonly Span[] };
  /** In a line a commit added or removed. */
  changed(line: string): readonly Span[];
  /** In the path of a file the search names: the folder, or what is written out of a pattern. */
  path(path: string): readonly Span[];
  /** In a commit's hash: how it starts. */
  hash(sha: string): readonly Span[];
  /** A branch or tag the search names (the log finds the commit it is on by it). */
  ref(short: string): boolean;
}

const NONE: readonly Span[] = [];

/** Matches marked in one text at most: more would only cost time. */
const MAX_MARKS = 200;

/**
 * How far into a line an expression is looked for, by how many times it repeats something without
 * limit: JavaScript tries such an expression from every place again, which takes far longer than
 * git needs. One that repeats more often than this is not looked for.
 */
const REACH: readonly number[] = [65_536, 2000, 300, 120];

interface Pattern {
  readonly regex: RegExp;
  readonly reach: number;
}

/** The matcher of a search as `parseSearch` reads it, with the search box's switch. */
export function searchMatcher(query: SearchQuery & { readonly hash?: string }): SearchMatcher {
  // Compile each field together. A subject, identity or line is scanned as one text,
  // so marks from different positive branches coalesce even where they overlap.
  const leaves = query.highlights ?? [query];
  const patterns = (words: readonly (string | undefined)[]) =>
    [...new Set(words)].flatMap((word) => (word && patternOf(word, query.regex === true)) || []);
  const messages = patterns(leaves.flatMap((leaf) => [leaf.message, leaf.text]));
  // Plain text names an author too, unless that leaf has one already (see searchArgs).
  const authors = patterns(leaves.flatMap((leaf) => authorNames(leaf.author ?? leaf.text)));
  const changes = [...new Set(leaves.flatMap((leaf) => leaf.changed || []))];
  const lines = patterns(changes);
  const paths = [...new Set(leaves.flatMap((leaf) => leaf.paths ?? []))];
  const pathMatchers = paths.map(pathMatcher);
  const names = leaves.flatMap((leaf) => leaf.text?.trim() || []);
  const prefixes = leaves
    .flatMap(({ hash, text }) => hash || (text && /^[0-9a-f]{7,64}$/i.test(text) ? text.toLowerCase() : []))
    .sort((a, b) => b.length - a.length);
  return {
    paths,
    changes,
    inMessages: messages.length > 0,
    needsDescription: (subject) => messages.some((pattern) => find(subject, [pattern]).length === 0),
    message: (value) => (messages.length > 0 ? inLines(value, messages) : NONE),
    author: (name, email) => {
      if (authors.length === 0) return { name: NONE, email: NONE };
      const marks = find(`${name} <${email}>`, authors);
      return {
        name: within(marks, 0, name.length),
        email: within(marks, name.length + 2, name.length + 2 + email.length),
      };
    },
    changed: (line) => (lines.length > 0 ? find(line, lines) : NONE),
    path: (path) => merge(pathMatchers.flatMap((matcher) => matcher(path))),
    hash: (sha) => {
      const prefix = prefixes.find((value) => sha.startsWith(value));
      return prefix ? [[0, prefix.length]] : NONE;
    },
    ref: (short) => names.some((name) => short === name || short.endsWith(`/${name}`)),
  };
}

/**
 * Marks words as a filter by name looks for them: each as it is, wherever it is, in any case.
 * Without words it marks nothing.
 */
export function wordMatcher(words: readonly string[]): (text: string) => readonly Span[] {
  const patterns = words.filter(Boolean).flatMap((word) => patternOf(word, false) ?? []);
  return (text) => (patterns.length > 0 ? find(text, patterns) : NONE);
}

/** The marks between `from` and `to`, counted from `from`. */
export function within(marks: readonly Span[], from: number, to: number): readonly Span[] {
  const inside: Span[] = [];
  for (const [start, end] of marks) {
    const first = Math.max(start, from);
    const last = Math.min(end, to);
    if (last > first) inside.push([first - from, last - from]);
  }
  return inside;
}

/** A text in pieces, those that match and those between them. */
export function pieces(
  text: string,
  marks: readonly Span[],
): { readonly text: string; readonly mark: boolean }[] {
  const found: { text: string; mark: boolean }[] = [];
  let at = 0;
  for (const [start, end] of marks) {
    if (start > at) found.push({ text: text.slice(at, start), mark: false });
    found.push({ text: text.slice(start, end), mark: true });
    at = end;
  }
  if (at < text.length) found.push({ text: text.slice(at), mark: false });
  return found;
}

/**
 * The part of a text around its first match: `before` characters ahead of it at most, begun at a
 * word (or a folder of a path), and `after` from where it starts. What is left out shows as “…”.
 */
export function around({ text, marks }: MarkedText, before: number, after: number): MarkedText {
  const first = marks[0];
  if (!first) return { text, marks };
  let start = 0;
  if (first[0] > before) {
    start = whole(text, first[0] - before);
    const from = Math.max(0, start - 1);
    const word = /[\s/]\S/.exec(text.slice(from, first[0] + 1));
    if (word) start = from + word.index + 1;
  }
  const last = whole(text, Math.min(text.length, first[0] + after));
  const head = start > 0 ? '…' : '';
  return {
    text: `${head}${text.slice(start, last)}${last < text.length ? '…' : ''}`,
    marks: within(marks, start, last).map(([from, to]) => [from + head.length, to + head.length]),
  };
}

/** Never half of a surrogate pair. */
const whole = (text: string, at: number) => (/[\uDC00-\uDFFF]/.test(text.charAt(at)) ? at - 1 : at);

/** Lines that begin something of their own, whatever comes before: a list's item, a trailer. */
const STARTS = /^\s*(?:[-*+•]\s|\d+[.)]\s|[a-z][\w-]*-by:\s)/i;
/** Lines joined at most, before and after the one that matches: a quote is never longer. */
const JOINED = 4;
/** Characters of a quote before the first match, and from it on. */
const QUOTE_BEFORE = 80;
const QUOTE_AFTER = 240;

/**
 * The words of a message's description around its first match, on one line: messages are wrapped
 * by hand, so the lines of its paragraph are joined. Undefined where only the subject matches.
 */
export function quoteDescription(message: string, matcher: SearchMatcher): MarkedText | undefined {
  const lines = message.split('\n');
  const at = lines.findIndex((line, index) => index > 0 && matcher.message(line).length > 0);
  if (at < 0) return undefined;
  const blank = (index: number) => !lines[index]?.trim();
  let first = at;
  while (first > 1 && at - first < JOINED && !STARTS.test(lines[first]!) && !blank(first - 1)) first--;
  let last = at;
  while (last - at < JOINED && !blank(last + 1) && !STARTS.test(lines[last + 1]!)) last++;
  let text = '';
  const marks: Span[] = [];
  for (const line of lines.slice(first, last + 1)) {
    const words = line.trim();
    if (text) text += ' ';
    const indent = line.indexOf(words);
    for (const [start, end] of within(matcher.message(line), indent, indent + words.length))
      marks.push([start + text.length, end + text.length]);
    text += words;
  }
  return marks.length > 0 ? around({ text, marks }, QUOTE_BEFORE, QUOTE_AFTER) : undefined;
}

/** A changed line as it is quoted: without its indentation, cut short around the match. */
export function quoteLine(line: string, marks: readonly Span[]): MarkedText {
  const text = line.trim();
  const indent = line.indexOf(text);
  return around({ text, marks: within(marks, indent, indent + text.length) }, QUOTE_BEFORE, QUOTE_AFTER);
}

// ---- words and expressions -------------------------------------------------------------------

function patternOf(words: string, regex: boolean): Pattern | undefined {
  if (!regex) return { regex: new RegExp(escapeRegExp(words), 'giu'), reach: Infinity };
  const read = fromPosix(words);
  if (!read) return undefined;
  const reach = REACH[read.loops];
  if (reach === undefined) return undefined;
  try {
    return { regex: new RegExp(read.source, 'giu'), reach };
  } catch {
    // Git reads it, JavaScript does not: its matches are found, and not marked.
    return undefined;
  }
}

const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

const CLASSES: Readonly<Record<string, string>> = {
  alpha: '\\p{L}',
  digit: '0-9',
  alnum: '\\p{L}0-9',
  upper: '\\p{L}',
  lower: '\\p{L}',
  space: '\\s',
  blank: ' \\t',
  xdigit: '0-9a-fA-F',
  punct: '!-\\/:-@\\[-`{-~',
  cntrl: '\\x00-\\x1f\\x7f',
  print: ' -~\\p{L}',
  graph: '!-~\\p{L}',
};

/**
 * A POSIX extended regular expression, as git reads it, written for JavaScript, with how many
 * times it repeats something without limit. Undefined for one that is better not run: a repeated
 * group that repeats or chooses inside can take JavaScript forever, where git reads it in one go.
 */
function fromPosix(source: string): { readonly source: string; readonly loops: number } | undefined {
  let out = '';
  let loops = 0;
  /** For each open group, whether it repeats something or chooses. */
  const groups: boolean[] = [];
  let closed = false;
  let repeated = false;
  const repeats = () => groups.length > 0 && (groups[groups.length - 1] = true);
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const after = closed;
    const again = repeated;
    closed = repeated = false;
    if (ch === '\\') {
      const next = source[++i];
      if (next === undefined) return undefined;
      if (next === '<') out += '\\b(?=\\w)';
      else if (next === '>') out += '\\b(?<=\\w)';
      else if (next === '`') out += '^';
      else if (next === "'") out += '$';
      else if (/[wsb1-9]/i.test(next)) out += `\\${next}`;
      // Anything else stands for itself in POSIX, “\d” too.
      else out += escapeRegExp(next);
    } else if (ch === '[') {
      const set = bracket(source, i);
      if (!set) return undefined;
      out += set.source;
      i = set.end;
    } else if (ch === '(') {
      if (source[i + 1] === '?') return undefined;
      groups.push(false);
      out += ch;
    } else if (ch === ')') {
      closed = groups.pop() === true;
      if (closed) repeats();
      out += ch;
    } else if (ch === '|') {
      repeats();
      out += ch;
    } else if (ch === '*' || ch === '+' || ch === '{') {
      const count = ch === '{' ? /^\{(\d*)(?:(,)(\d*))?\}/.exec(source.slice(i)) : null;
      if (ch === '{' && (!count || (!count[1] && !count[2]))) {
        out += '\\{';
        continue;
      }
      if (after) return undefined;
      // So many times and no other: there is one way to read it.
      if (!count || count[2]) repeats();
      if (!count || (count[2] && !count[3])) loops++;
      repeated = true;
      out += count ? `{${count[1] || '0'}${count[2] ?? ''}${count[3] ?? ''}}` : ch;
      if (count) i += count[0].length - 1;
    } else if (ch === '?' && again) {
      // Optional, on top of a repetition: JavaScript would take it to mean as few as possible.
      continue;
    } else if (ch === '}' || ch === ']') out += `\\${ch}`;
    else out += ch === '/' ? '\\/' : ch;
  }
  return { source: out, loops };
}

/** A bracket expression that starts at `at`, for JavaScript: in POSIX's, a backslash is itself. */
function bracket(source: string, at: number): { readonly source: string; readonly end: number } | undefined {
  let i = at + 1;
  let out = '[';
  if (source[i] === '^') {
    out += '^';
    i++;
  }
  for (let first = true; i < source.length; first = false) {
    const ch = source[i]!;
    if (ch === ']' && !first) return { source: `${out}]`, end: i };
    const named = ch === '[' ? /^\[:([a-z]+):\]/.exec(source.slice(i)) : null;
    if (named) {
      const known = CLASSES[named[1]!];
      if (!known) return undefined;
      out += known;
      i += named[0].length;
      continue;
    }
    // “[.” and “[=” name characters of a language: hardly ever written.
    if (ch === '[' && /[.=]/.test(source[i + 1] ?? '')) return undefined;
    out += /[\\[\]]/.test(ch) ? `\\${ch}` : ch;
    i++;
  }
  return undefined;
}

/** Where the patterns match in one line. */
function find(line: string, patterns: readonly Pattern[]): readonly Span[] {
  const marks: Span[] = [];
  for (const { regex, reach } of patterns) {
    const text = line.length > reach ? line.slice(0, reach) : line;
    regex.lastIndex = 0;
    for (let match = regex.exec(text); match; match = regex.exec(text)) {
      if (match[0]) marks.push([match.index, match.index + match[0].length]);
      // An expression can match nothing at all: it goes on after the next character.
      else regex.lastIndex += /[\uD800-\uDBFF]/.test(text.charAt(match.index)) ? 2 : 1;
      if (marks.length >= MAX_MARKS) break;
    }
  }
  return merge(marks);
}

/** The same in a text of several lines: git reads a message line by line. */
function inLines(text: string, patterns: readonly Pattern[]): readonly Span[] {
  if (!text.includes('\n')) return find(text, patterns);
  const marks: Span[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    for (const [start, end] of find(line, patterns)) marks.push([at + start, at + end]);
    if (marks.length >= MAX_MARKS) break;
    at += line.length + 1;
  }
  return marks;
}

/** In order, with those that touch or overlap in one. */
function merge(marks: readonly Span[]): readonly Span[] {
  if (marks.length < 2) return marks;
  const merged: [number, number][] = [];
  for (const [start, end] of [...marks].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

// ---- paths -----------------------------------------------------------------------------------

/** Wildcards a pattern may have and still be looked for (each “*” is tried at every place). */
const MAX_STARS = 4;

/** What a pathspec names of a path that matches it: a file or folder whole, or a pattern's own text. */
function pathMatcher(spec: string): (path: string) => readonly Span[] {
  if (spec.startsWith(LITERAL_PATHSPEC)) {
    const literal = spec.slice(LITERAL_PATHSPEC.length);
    return (path) => (path === literal ? [[0, literal.length]] : NONE);
  }
  // Magic (“:(icase)src”, “:!docs”) is git's to read.
  if (spec.startsWith(':')) return () => NONE;
  const name = spec.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (!name) return () => NONE;
  if (!/[*?[\\]/.test(name))
    return (path) => (path === name || path.startsWith(`${name}/`) ? [[0, name.length]] : NONE);
  const parts = globParts(name);
  if (!parts) return () => NONE;
  const regex = new RegExp(`^${parts.map((part) => `(${part.source})`).join('')}$`, 'su');
  return (path) => {
    const match = regex.exec(path);
    if (!match) return NONE;
    const marks: Span[] = [];
    let at = 0;
    parts.forEach((part, index) => {
      const { length } = match[index + 1]!;
      if (part.written && length > 0) marks.push([at, at + length]);
      at += length;
    });
    return marks;
  };
}

/** A pathspec's pattern in pieces: what is written out, and its wildcards (“*” matches “/” too). */
function globParts(
  glob: string,
): readonly { readonly source: string; readonly written: boolean }[] | undefined {
  const parts: { source: string; written: boolean }[] = [];
  const add = (source: string, written: boolean) => {
    const last = parts.at(-1);
    if (written && last?.written) last.source += source;
    else parts.push({ source, written });
  };
  let stars = 0;
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*') {
      while (glob[i + 1] === '*') i++;
      if (++stars > MAX_STARS) return undefined;
      add('.*', false);
    } else if (ch === '?') add('.', false);
    else if (ch === '[') {
      const set = bracket(glob.slice(i).replace(/^\[!/, '[^'), 0);
      if (!set) return undefined;
      add(set.source, false);
      i += set.end;
    } else {
      const literal = ch === '\\' ? glob[++i] : ch;
      if (literal === undefined) return undefined;
      add(escapeRegExp(literal), true);
    }
  }
  return parts;
}
