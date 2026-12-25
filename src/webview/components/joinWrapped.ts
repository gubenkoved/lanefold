/*
 * Messages are wrapped by hand near 72 columns, as git's own are. Where that does not fit, every line
 * wraps and then breaks again where its author broke it: the lines of a paragraph are then joined.
 */

/** A line shorter than this ends where its author meant it to. */
const MIN_WRAPPED = 50;
/** Nobody wraps by hand beyond this: a longer line is a whole paragraph, and its end is meant. */
const MAX_WRAPPED = 120;

/** Lines that are not running text, and stay lines of their own. */
const STRUCTURE = [
  /^\s/, // blank, or indented: code, or what continues a list
  /^(?:[-*+•]|\d+[.)]|\$)\s/, // lists, and commands
  /^(?:>|\||#+\s|```|~~~)/, // quotes, tables, headings, fences
  /^\[[^\]]+\]:?\s/, // references: "[1] https://…"
  /^([-=~*_])\1{2,}$/, // rules, and lines under headings
  /^[a-z]+(?:-[a-z]+)+:\s/i, // trailers: "Signed-off-by: …"
  /^\(cherry picked from /,
  /^\S*[/\\@=]\S*$/, // a web address or a path by itself
  /\t|\s{3,}|\s$/, // columns, and Markdown's line break
];
const isText = (line: string) => !STRUCTURE.some((structure) => structure.test(line));
/** "Fixes: …", "Link: …": a paragraph of nothing else is a list. */
const isNamed = (line: string) => /^[a-z][\w-]*:\s/i.test(line);

export interface JoinedText {
  /** The text with those breaks as spaces, one character for one: places in it stay the same. */
  readonly text: string;
  /** The lines the joined ones were: with room for all of them, nothing needs joining. */
  readonly lines: readonly string[];
}

/** Joins the lines of `text` that were wrapped by hand: a long line of text and the text after it. */
export function joinWrapped(text: string): JoinedText {
  const wrapped = new Set<string>();
  let joined = '';
  let fenced = false;
  for (const paragraph of text.split(/(\n[^\S\n]*\n)/)) {
    const lines = paragraph.split('\n');
    const list = lines.length > 1 && lines.every(isNamed);
    lines.forEach((line, index) => {
      if (/^(?:```|~~~)/.test(line)) fenced = !fenced;
      const next = lines[index + 1];
      joined += line;
      if (next === undefined) return;
      const joins =
        !fenced &&
        !list &&
        line.length >= MIN_WRAPPED &&
        line.length <= MAX_WRAPPED &&
        isText(line) &&
        isText(next);
      if (joins) wrapped.add(line).add(next);
      joined += joins ? ' ' : '\n';
    });
  }
  return { text: joined, lines: [...wrapped] };
}
