/**
 * A git command as a person types it in the Git Console, split into arguments the way a shell
 * splits a command line: words apart at spaces, quotes and backslashes taken off. There is no
 * shell behind the console, so what only a shell can do (pipes, redirection, several commands,
 * variables, file name patterns) is refused with the reason, never handed to git as text.
 */

export type ParsedCommandLine =
  | { readonly ok: true; readonly args: readonly string[] }
  | {
      readonly ok: false;
      /** Why the line cannot run, in plain words. */
      readonly error: string;
      /** Where in the text the part it is about starts and ends (to select it). */
      readonly at: number;
      readonly end: number;
    };

const QUOTED = 'In quotes, git gets it as text.';
const SINGLE_QUOTED = 'In single quotes, git gets it as text.';

/** Why each thing only a shell can do is refused (`text`: what was typed, in quotes). */
const REFUSED = {
  pipe: (text: string) =>
    `There is no shell here, so ${text} cannot pass git’s output on to another program: all of it is shown in the console. ${QUOTED}`,
  chain: (text: string) =>
    `There is no shell here to run several commands (${text}): run them one at a time. ${QUOTED}`,
  lines: () => 'There is no shell here to run several commands, a line each: run them one at a time.',
  redirect: (text: string) =>
    `There is no shell here to send output to a file or read input from one (${text}). ${QUOTED}`,
  variable: (text: string) =>
    `There is no shell here to put a value in place of ${text}: write the value itself. ${SINGLE_QUOTED}`,
  substitution: (text: string) =>
    `There is no shell here to run another command inside this one (${text}). ${SINGLE_QUOTED}`,
  pattern: (text: string) =>
    `There is no shell here to turn ${text} into file names. In quotes, git gets the pattern as it is, and matches it itself.`,
  home: (text: string) =>
    `There is no shell here to turn ${text} into your home folder: write the path in full. ${QUOTED}`,
  braces: (text: string) =>
    `There is no shell here to make several words of ${text}: write them out. ${QUOTED}`,
  comment: (text: string) => `A shell would take ${text} for a comment and leave it out. ${QUOTED}`,
  group: (text: string) => `${text} groups commands in a shell, and there is none here. ${QUOTED}`,
  openQuote: (quote: string) => `The quote opened here (${quote}) is never closed.`,
  backslash: () => 'The command ends in a backslash, with nothing after it to take as text.',
  nul: () => 'A command cannot contain a NUL character.',
};

const shown = (text: string) => `“${text.length > 40 ? `${text.slice(0, 39)}…` : text}”`;

const isBlank = (char: string | undefined) => char === ' ' || char === '\t' || char === '\r';

/** What follows a `$` when a shell would put something in its place. */
const EXPANDS = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?!$-]|\{[^}]*\}?)/;

/**
 * Splits what was typed after `git` into git's arguments. A leading `git` is left out (a
 * command pasted whole). Refused: `|`, `&&`, `||`, `;`, `&`, a second line, `<` and `>`, `$name`
 * and `$(…)`, backquotes, unquoted `*`, `?` and `[…]`, a leading `~`, `{a,b}`, a word starting
 * with `#`, and parentheses — unless quoted or escaped, when they are text like any other.
 */
export function parseCommandLine(text: string): ParsedCommandLine {
  const args: string[] = [];
  /** The word being read (undefined between words; an empty quoted word is ''). */
  let word: string | undefined;
  /** Where the word started, and the parts of it outside quotes (what a shell would expand). */
  let wordAt = 0;
  let bare = '';
  const refuse = (error: string, at: number, end: number): ParsedCommandLine => ({
    ok: false,
    error,
    at,
    end,
  });
  /** Where the text typed from `from` on ends: at the next space or line end. */
  const wordEnd = (from: number) => {
    let end = from;
    while (end < text.length && !isBlank(text[end]) && text[end] !== '\n') end++;
    return end;
  };
  /** A backquoted command starting at `i`. */
  const backquoted = (i: number) => {
    const close = text.indexOf('`', i + 1);
    const end = close < 0 ? text.length : close + 1;
    return refuse(REFUSED.substitution(shown(text.slice(i, end))), i, end);
  };
  /** The `$` at `i`: refused, or undefined when a shell would leave it as it is. */
  const dollar = (i: number, quoted: boolean): ParsedCommandLine | undefined => {
    const rest = text.slice(i + 1);
    if (rest.startsWith('(')) {
      const close = text.indexOf(')', i);
      const end = close < 0 ? text.length : close + 1;
      return refuse(REFUSED.substitution(shown(text.slice(i, end))), i, end);
    }
    // $'…' and $"…" are quoting of a shell's own.
    if (!quoted && (rest.startsWith("'") || rest.startsWith('"')))
      return refuse(REFUSED.variable(shown(text.slice(i, wordEnd(i)))), i, wordEnd(i));
    const name = EXPANDS.exec(rest)?.[0];
    return name === undefined
      ? undefined
      : refuse(REFUSED.variable(shown(`$${name}`)), i, i + 1 + name.length);
  };
  /** Ends the word being read, unless a shell would have made something else of it. */
  const finish = (end: number): ParsedCommandLine | undefined => {
    if (word === undefined) return undefined;
    const typed = shown(text.slice(wordAt, end));
    if (/[*?]/.test(bare) || /\[[^\]]+\]/.test(bare)) return refuse(REFUSED.pattern(typed), wordAt, end);
    if (/\{[^}]*(?:,|\.\.)[^}]*\}/.test(bare)) return refuse(REFUSED.braces(typed), wordAt, end);
    args.push(word);
    word = undefined;
    bare = '';
    return undefined;
  };

  const nul = text.indexOf('\0');
  if (nul >= 0) return refuse(REFUSED.nul(), nul, nul + 1);

  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    // A backslash at a line's end joins it to the next one, even in the middle of a word.
    if (char === '\\' && text[i + 1] === '\n') {
      i++;
      continue;
    }
    if (isBlank(char) || char === '\n') {
      const refused = finish(i);
      if (refused) return refused;
      // A second line is a second command (blank lines around the command are nothing).
      if (char === '\n' && args.length > 0 && text.slice(i).trim() !== '')
        return refuse(REFUSED.lines(), i + 1, text.length);
      continue;
    }
    if (word === undefined) {
      wordAt = i;
      if (char === '#') return refuse(REFUSED.comment(shown(text.slice(i, wordEnd(i)))), i, wordEnd(i));
      const next = text[i + 1];
      if (char === '~' && (next === undefined || isBlank(next) || next === '/' || next === '\n'))
        return refuse(REFUSED.home(shown(text.slice(i, wordEnd(i)))), i, wordEnd(i));
      word = '';
    }
    switch (char) {
      case "'": {
        const close = text.indexOf("'", i + 1);
        if (close < 0) return refuse(REFUSED.openQuote("'"), i, text.length);
        word += text.slice(i + 1, close);
        i = close;
        break;
      }
      case '"': {
        let j = i + 1;
        for (; j < text.length && text[j] !== '"'; j++) {
          const inner = text[j]!;
          if (inner === '\\' && j + 1 < text.length && '\\"$`\n'.includes(text[j + 1]!)) {
            // Only these are escaped inside double quotes (a line end is taken out with it).
            if (text[j + 1] !== '\n') word += text[j + 1];
            j++;
          } else if (inner === '`') return backquoted(j);
          else if (inner === '$') {
            const refused = dollar(j, true);
            if (refused) return refused;
            word += inner;
          } else word += inner;
        }
        if (j >= text.length) return refuse(REFUSED.openQuote('"'), i, text.length);
        i = j;
        break;
      }
      case '\\':
        if (i + 1 >= text.length) return refuse(REFUSED.backslash(), i, i + 1);
        word += text[i + 1];
        i++;
        break;
      case '|':
        return text[i + 1] === '|'
          ? refuse(REFUSED.chain(shown('||')), i, i + 2)
          : refuse(REFUSED.pipe(shown('|')), i, i + 1);
      case '&': {
        const sign = text[i + 1] === '&' ? '&&' : '&';
        return refuse(REFUSED.chain(shown(sign)), i, i + sign.length);
      }
      case ';':
        return refuse(REFUSED.chain(shown(';')), i, i + 1);
      case '<':
      case '>':
        return refuse(REFUSED.redirect(shown(char)), i, i + 1);
      case '(':
      case ')':
        return refuse(REFUSED.group(shown(char)), i, i + 1);
      case '`':
        return backquoted(i);
      case '$': {
        const refused = dollar(i, false);
        if (refused) return refused;
        word += char;
        break;
      }
      default:
        word += char;
        bare += char;
    }
  }
  const refused = finish(text.length);
  if (refused) return refused;
  // The console shows `git` in front already: a command pasted whole starts with it too.
  return { ok: true, args: args[0] === 'git' ? args.slice(1) : args };
}

/**
 * git's own commands that only read: they change neither refs, nor the index, nor files. An
 * alias cannot take the name of one (git ignores it), so the name tells. Commands that read or
 * change depending on their arguments (`branch`, `tag`, `stash`, `remote`, `config`, `notes`,
 * `worktree`, `reflog`, `bisect`, `submodule`, `fetch`) are not among them.
 */
export const READ_ONLY_GIT_COMMANDS: ReadonlySet<string> = new Set([
  'status',
  'log',
  'show',
  'diff',
  'rev-parse',
  'rev-list',
  'ls-files',
  'ls-tree',
  'cat-file',
  'describe',
  'blame',
  'shortlog',
  'grep',
  'for-each-ref',
  'show-ref',
  'merge-base',
  'name-rev',
  'ls-remote',
  'count-objects',
  'range-diff',
  'cherry',
  'show-branch',
  'diff-tree',
  'diff-index',
  'diff-files',
  'check-ignore',
  'check-attr',
  'verify-commit',
  'verify-tag',
  'var',
  'version',
  'help',
]);

/** Options of git itself (before the command) that change nothing about what a command may do. */
const GLOBAL_FLAGS = new Set([
  '-p',
  '--paginate',
  '-P',
  '--no-pager',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-optional-locks',
]);
/** Those that say where to run, with the place as the next word or after `=`. */
const GLOBAL_PLACES = new Set(['-C', '--git-dir', '--work-tree', '--namespace']);
const GLOBAL_PLACE_INLINE = /^--(?:git-dir|work-tree|namespace)=/;
/** git asked about itself, with no command at all. */
const ABOUT_GIT = new Set(['--version', '-v', '--help', '-h']);

/**
 * Whether a typed command (`args`: what follows `git`) can only read, whatever its arguments: a
 * command of {@link READ_ONLY_GIT_COMMANDS}, after none but the plainest of git's own options.
 * Such a command needs no snapshot and leaves nothing to undo. Anything else is not known to be
 * read-only, which is what false means: in doubt, a command gets the whole safety net.
 *
 * Not read-only, though the command is: with `-c` (a setting can make `status` or `diff` run a
 * program: `core.fsmonitor`, `diff.external`), with `--output` (writes a file), `grep -O` and
 * `ls-remote --upload-pack` (run a program of the person's choosing).
 */
export function isReadOnlyGitCommand(args: readonly string[]): boolean {
  let at = 0;
  for (; at < args.length && args[at]!.startsWith('-'); at++) {
    const option = args[at]!;
    if (GLOBAL_FLAGS.has(option) || GLOBAL_PLACE_INLINE.test(option)) continue;
    if (GLOBAL_PLACES.has(option)) at++;
    // An option not known here (`-c`, `--exec-path`, one of a newer git) may change anything.
    else return ABOUT_GIT.has(option);
  }
  const command = args[at];
  if (command === undefined || !READ_ONLY_GIT_COMMANDS.has(command)) return false;
  for (const arg of args.slice(at + 1)) {
    // What follows is paths, whatever it looks like.
    if (arg === '--') break;
    if (arg.startsWith('--ou')) return false;
    if (command === 'grep' && (arg.startsWith('--op') || /^-[A-Za-z]*O/.test(arg))) return false;
    if (command === 'ls-remote' && (arg.startsWith('--up') || arg.startsWith('--ex'))) return false;
  }
  return true;
}
