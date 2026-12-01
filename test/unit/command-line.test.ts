import { describe, expect, it } from 'vitest';
import { isReadOnlyGitCommand, parseCommandLine, READ_ONLY_GIT_COMMANDS } from '../../src/shared/commandLine';

/** The arguments of a line that parses (the test fails with the reason when it does not). */
function args(line: string): readonly string[] {
  const parsed = parseCommandLine(line);
  if (!parsed.ok) throw new Error(`${line}: ${parsed.error}`);
  return parsed.args;
}

/** Why a line is refused, and the part of it the reason is about. */
function refused(line: string): { error: string; part: string } {
  const parsed = parseCommandLine(line);
  if (parsed.ok) throw new Error(`${line}: not refused (${JSON.stringify(parsed.args)})`);
  return { error: parsed.error, part: line.slice(parsed.at, parsed.end) };
}

describe('parseCommandLine', () => {
  it('splits words at spaces and tabs, however many', () => {
    expect(args('status')).toEqual(['status']);
    expect(args('log --oneline -5')).toEqual(['log', '--oneline', '-5']);
    expect(args('  log \t --oneline\t\t-5   ')).toEqual(['log', '--oneline', '-5']);
    expect(args('log\r\n')).toEqual(['log']);
    expect(args('\n\n  status\n\n')).toEqual(['status']);
    expect(args('')).toEqual([]);
    expect(args(' \t \n')).toEqual([]);
  });

  it('leaves out a leading git: the console shows one already', () => {
    expect(args('git status')).toEqual(['status']);
    expect(args('  git   log -1')).toEqual(['log', '-1']);
    expect(args('git')).toEqual([]);
    // Only the first word, and only that word.
    expect(args('log git')).toEqual(['log', 'git']);
    expect(args('gitk')).toEqual(['gitk']);
    expect(args('git git')).toEqual(['git']);
  });

  it('takes single quotes off, and everything inside them as text', () => {
    expect(args("commit -m 'Fix the parser'")).toEqual(['commit', '-m', 'Fix the parser']);
    expect(args("log --grep='a|b' '--format=%h %s'")).toEqual(['log', '--grep=a|b', '--format=%h %s']);
    expect(args(`commit -m 'say "hi" to $USER \\ *.ts; ls > x'`)).toEqual([
      'commit',
      '-m',
      'say "hi" to $USER \\ *.ts; ls > x',
    ]);
    expect(args("commit -m 'two\nlines'")).toEqual(['commit', '-m', 'two\nlines']);
    // A shell's way to put a quote inside single quotes.
    expect(args(`commit -m 'it'\\''s done'`)).toEqual(['commit', '-m', "it's done"]);
  });

  it('takes double quotes off, where only \\ " $ and ` are escaped', () => {
    expect(args('commit -m "Fix the parser"')).toEqual(['commit', '-m', 'Fix the parser']);
    expect(args('commit -m "say \\"hi\\""')).toEqual(['commit', '-m', 'say "hi"']);
    expect(args('commit -m "costs \\$5, in C:\\\\dir"')).toEqual(['commit', '-m', 'costs $5, in C:\\dir']);
    expect(args('commit -m "a \\`quoted\\` word"')).toEqual(['commit', '-m', 'a `quoted` word']);
    // Any other backslash stays, with what follows it.
    expect(args('log --grep="\\d+ \\n"')).toEqual(['log', '--grep=\\d+ \\n']);
    expect(args(`log --grep="it's | a * [b] ; (c) > d # e ~"`)).toEqual([
      'log',
      "--grep=it's | a * [b] ; (c) > d # e ~",
    ]);
    // A dollar a shell would leave alone.
    expect(args('log --grep="100$" "5 $ each"')).toEqual(['log', '--grep=100$', '5 $ each']);
    expect(args('commit -m "one\\\ntwo"')).toEqual(['commit', '-m', 'onetwo']);
  });

  it('joins quoted and unquoted parts of one word, and keeps empty arguments', () => {
    expect(args(`log --author="Ann Lee" -S'a b'c`)).toEqual(['log', '--author=Ann Lee', '-Sa bc']);
    expect(args(`commit -m "" --allow-empty-message`)).toEqual(['commit', '-m', '', '--allow-empty-message']);
    expect(args(`tag -m '' v1`)).toEqual(['tag', '-m', '', 'v1']);
    expect(args(`a''b""c`)).toEqual(['abc']);
  });

  it('takes a backslash off, and what follows it as text', () => {
    expect(args('commit -m Fix\\ it')).toEqual(['commit', '-m', 'Fix it']);
    expect(args('add \\*.ts file\\?.md \\[x\\]')).toEqual(['add', '*.ts', 'file?.md', '[x]']);
    expect(args('log --grep=a\\|b\\;c\\&d \\#12 \\~/x \\$HOME')).toEqual([
      'log',
      '--grep=a|b;c&d',
      '#12',
      '~/x',
      '$HOME',
    ]);
    expect(args('log --format=\\"%s\\" C:\\\\dir')).toEqual(['log', '--format="%s"', 'C:\\dir']);
    // At a line's end it joins the next line on, even inside a word.
    expect(args('log \\\n  --oneline')).toEqual(['log', '--oneline']);
    expect(args('log --one\\\nline')).toEqual(['log', '--oneline']);
  });

  it('passes what git reads itself: revisions, ranges, pathspecs, formats', () => {
    expect(args('rebase --onto main HEAD~3 @{u}')).toEqual(['rebase', '--onto', 'main', 'HEAD~3', '@{u}']);
    expect(args('show HEAD^ HEAD^^2 HEAD^{tree} stash@{0} main@{2.days.ago} :/fix')).toEqual([
      'show',
      'HEAD^',
      'HEAD^^2',
      'HEAD^{tree}',
      'stash@{0}',
      'main@{2.days.ago}',
      ':/fix',
    ]);
    expect(args('log main..feature a...b ^c HEAD^! -- :!vendor src/')).toEqual([
      'log',
      'main..feature',
      'a...b',
      '^c',
      'HEAD^!',
      '--',
      ':!vendor',
      'src/',
    ]);
    expect(args('log --format=%h%x09%an,%s --since=2.weeks -n1 a=b a$')).toEqual([
      'log',
      '--format=%h%x09%an,%s',
      '--since=2.weeks',
      '-n1',
      'a=b',
      'a$',
    ]);
    expect(args('-c user.name=x -C ../other status')).toEqual([
      '-c',
      'user.name=x',
      '-C',
      '../other',
      'status',
    ]);
    // A bracket or a brace alone is no pattern, nor a tilde or a hash inside a word.
    expect(args('commit -m fix[1 a]b {x} a~1 a#b ~user/x')).toEqual([
      'commit',
      '-m',
      'fix[1',
      'a]b',
      '{x}',
      'a~1',
      'a#b',
      '~user/x',
    ]);
  });

  it('refuses a pipe, naming it', () => {
    const { error, part } = refused('log --oneline | head -5');
    expect(part).toBe('|');
    expect(error).toMatch(/no shell here/);
    expect(error).toMatch(/“\|” cannot pass git’s output on to another program/);
    expect(refused('log|head').part).toBe('|');
  });

  it('refuses several commands on one line, or on several', () => {
    expect(refused('add . && commit -m x')).toMatchObject({ part: '&&' });
    expect(refused('fetch || echo failed').part).toBe('||');
    expect(refused('fetch; status').part).toBe(';');
    expect(refused('fetch &').part).toBe('&');
    expect(refused('fetch&').part).toBe('&');
    for (const line of ['add . && commit -m x', 'fetch || true', 'fetch; status', 'fetch &'])
      expect(refused(line).error).toMatch(/several commands .*one at a time/);
    const lines = refused('fetch\nstatus');
    expect(lines.part).toBe('status');
    expect(lines.error).toMatch(/several commands, a line each/);
  });

  it('refuses redirection', () => {
    expect(refused('diff > changes.patch')).toMatchObject({ part: '>' });
    expect(refused('diff >> changes.patch').part).toBe('>');
    expect(refused('apply < changes.patch').part).toBe('<');
    expect(refused('fetch 2>&1').part).toBe('>');
    expect(refused('diff>x').error).toMatch(/send output to a file or read input from one/);
  });

  it('refuses variables, in and out of double quotes', () => {
    expect(refused('config user.name $USER')).toMatchObject({ part: '$USER' });
    expect(refused('clone x $HOME/src').part).toBe('$HOME');
    expect(refused('clone x ${HOME}/src').part).toBe('${HOME}');
    expect(refused('commit -m "by $USER"').part).toBe('$USER');
    expect(refused('commit -m "$1"').part).toBe('$1');
    expect(refused('log $@').part).toBe('$@');
    expect(refused("log $'a\\nb'").part).toBe("$'a\\nb'");
    const { error } = refused('log --author=$USER_NAME x');
    expect(error).toMatch(/put a value in place of “\$USER_NAME”: write the value itself/);
    expect(error).toMatch(/In single quotes/);
  });

  it('refuses a command inside the command', () => {
    expect(refused('checkout $(git merge-base a b)')).toMatchObject({ part: '$(git merge-base a b)' });
    expect(refused('checkout `git merge-base a b`').part).toBe('`git merge-base a b`');
    expect(refused('commit -m "on $(date)"').part).toBe('$(date)');
    expect(refused('commit -m "on `date`"').part).toBe('`date`');
    expect(refused('tag `date').error).toMatch(/run another command inside this one/);
  });

  it('refuses file name patterns that are not quoted', () => {
    expect(refused('add *.ts')).toMatchObject({ part: '*.ts' });
    expect(refused('add src/*').part).toBe('src/*');
    expect(refused('add file?.md').part).toBe('file?.md');
    expect(refused('add src/[ab].ts x').part).toBe('src/[ab].ts');
    expect(refused('log --grep=fix*').part).toBe('--grep=fix*');
    // Half of a word in quotes does not quote the other half.
    expect(refused(`add 'src dir'/*.ts`).part).toBe(`'src dir'/*.ts`);
    expect(refused('add *.ts').error).toMatch(
      /turn “\*\.ts” into file names\. In quotes, git gets the pattern/,
    );
  });

  it('refuses a home folder, braces to expand, a comment and parentheses', () => {
    expect(refused('apply ~/fix.patch')).toMatchObject({ part: '~/fix.patch' });
    expect(refused('config core.excludesFile ~').part).toBe('~');
    expect(refused('apply ~/fix.patch').error).toMatch(/your home folder: write the path in full/);

    expect(refused('add src/{a,b}.ts').part).toBe('src/{a,b}.ts');
    expect(refused('show HEAD~{1..3}').part).toBe('HEAD~{1..3}');
    expect(refused('add {a,b}').error).toMatch(/make several words of “\{a,b\}”/);

    expect(refused('commit -m fix #12').part).toBe('#12');
    expect(refused('status # where are we').part).toBe('#');
    expect(refused('status #x').error).toMatch(/take “#x” for a comment and leave it out/);

    expect(refused('for-each-ref --format=%(refname)').part).toBe('(');
    expect(refused('log -- :(glob)src').part).toBe('(');
    expect(refused('log )').error).toMatch(/“\)” groups commands in a shell/);
  });

  it('refuses a quote never closed, a backslash at the end and a NUL', () => {
    expect(refused(`commit -m 'Fix it`)).toMatchObject({ part: `'Fix it` });
    expect(refused(`commit -m 'Fix it`).error).toBe("The quote opened here (') is never closed.");
    expect(refused('commit -m "Fix it').part).toBe('"Fix it');
    expect(refused('commit -m "Fix \\"it').error).toBe('The quote opened here (") is never closed.');
    expect(refused('commit -m Fix\\').part).toBe('\\');
    expect(refused('commit -m Fix\\').error).toMatch(/ends in a backslash/);
    expect(refused('commit -m a\0b').error).toMatch(/NUL/);
    expect(refused("commit -m 'a\0b'").part).toBe('\0');
  });

  it('names a long part in short', () => {
    const { error } = refused(`add ${'very-long-name-'.repeat(8)}*.ts`);
    expect(error).toContain('“very-long-name-very-long-name-very-long…”');
  });
});

describe('isReadOnlyGitCommand', () => {
  /** Whether a line, split as the console splits it, is a command that can only read. */
  const reads = (line: string) => isReadOnlyGitCommand(args(line));

  it('knows git’s own commands that only read, by their name', () => {
    expect([...READ_ONLY_GIT_COMMANDS].sort()).toEqual([
      'blame',
      'cat-file',
      'check-attr',
      'check-ignore',
      'cherry',
      'count-objects',
      'describe',
      'diff',
      'diff-files',
      'diff-index',
      'diff-tree',
      'for-each-ref',
      'grep',
      'help',
      'log',
      'ls-files',
      'ls-remote',
      'ls-tree',
      'merge-base',
      'name-rev',
      'range-diff',
      'rev-list',
      'rev-parse',
      'shortlog',
      'show',
      'show-branch',
      'show-ref',
      'status',
      'var',
      'verify-commit',
      'verify-tag',
      'version',
    ]);
    for (const command of READ_ONLY_GIT_COMMANDS) expect(reads(command), command).toBe(true);
    expect(reads('status --short --branch')).toBe(true);
    expect(reads('log --oneline -5 main..feature -- src/')).toBe(true);
    expect(reads(`log --format='%h %s' --grep="fix it"`)).toBe(true);
    expect(reads('diff --stat HEAD~3')).toBe(true);
    expect(reads('show HEAD:README.md')).toBe(true);
    expect(reads('grep -n -e TODO -- src')).toBe(true);
    expect(reads('ls-remote --heads origin')).toBe(true);
    expect(reads('git blame -L 10,20 src/a.ts')).toBe(true);
  });

  it('does not take a command that changes things, or may, for one', () => {
    for (const line of [
      'commit -m x',
      'reset --hard',
      'checkout main',
      'merge feature',
      'push',
      'pull',
      'add .',
      'clean -fd',
      // Reading or changing, depending on their arguments.
      'branch',
      'branch --list',
      'branch -D x',
      'tag',
      'tag -l',
      'stash',
      'stash list',
      'remote -v',
      'config --list',
      'notes list',
      'worktree list',
      'reflog',
      'bisect log',
      'submodule status',
      'fetch --dry-run',
      // Not git's own: an alias, a typo git may correct, another case.
      'st',
      'statu',
      'Status',
      'lg -5',
      'format-patch -1',
      'update-index --refresh',
    ])
      expect(reads(line), line).toBe(false);
    expect(isReadOnlyGitCommand([])).toBe(false);
    expect(isReadOnlyGitCommand([''])).toBe(false);
  });

  it('reads past git’s own plainest options to the command', () => {
    expect(reads('--no-pager log -3')).toBe(true);
    expect(reads('-p diff')).toBe(true);
    expect(reads('-P --no-replace-objects --literal-pathspecs --no-optional-locks status')).toBe(true);
    // Where to run: the place is not the command.
    expect(reads('-C ../other status')).toBe(true);
    expect(reads('-C status log')).toBe(true);
    expect(reads('-C log commit -m x')).toBe(false);
    expect(reads('--git-dir=/r/.git --work-tree=/r status')).toBe(true);
    expect(reads('--git-dir /r/.git --work-tree /r --namespace n log')).toBe(true);
    expect(reads('--git-dir status')).toBe(false);
    expect(reads('--work-tree /r checkout .')).toBe(false);
    expect(reads('-C')).toBe(false);
    expect(reads('--no-pager')).toBe(false);
    // git asked about itself.
    for (const line of ['--version', '-v', '--help', '-h', '--no-pager --version', '--help log'])
      expect(reads(line), line).toBe(true);
  });

  it('takes any other option of git itself for a reason to doubt', () => {
    for (const line of [
      // A setting can make a read-only command run a program (core.fsmonitor, diff.external).
      '-c core.fsmonitor=x status',
      `-c alias.status='!rm -rf x' status`,
      '-c color.ui=always log',
      '--config-env=core.fsmonitor=X status',
      '--exec-path=/elsewhere status',
      '--exec-path',
      '--bare log',
      '--attr-source=HEAD check-attr -a x',
      '--some-option-of-a-newer-git log',
      '--no-pager -c a=b log',
    ])
      expect(reads(line), line).toBe(false);
  });

  it('doubts a read-only command told to write a file or to run a program', () => {
    expect(reads('diff --output=changes.patch')).toBe(false);
    expect(reads('log -p --output changes.patch')).toBe(false);
    expect(reads('show --outp=x HEAD')).toBe(false);
    expect(reads('diff-tree -p --output=x HEAD')).toBe(false);
    // After `--` it is a path, whatever it looks like.
    expect(reads('log -- --output=x')).toBe(true);
    expect(reads('diff --output-indicator-new=+')).toBe(false);

    expect(reads('grep -Ovim TODO')).toBe(false);
    expect(reads('grep -O TODO')).toBe(false);
    expect(reads('grep -nOless TODO')).toBe(false);
    expect(reads('grep --open-files-in-pager=rm TODO')).toBe(false);
    expect(reads('grep --open-files-in-pager TODO')).toBe(false);
    expect(reads('grep -e OPEN -i')).toBe(true);
    // Elsewhere -O is an option like any other.
    expect(reads('diff -Oorder.txt')).toBe(true);

    expect(reads(`ls-remote --upload-pack='rm -rf x' .`)).toBe(false);
    expect(reads('ls-remote --exec=prog origin')).toBe(false);
    expect(reads('ls-remote --upload-pack prog origin')).toBe(false);
  });
});
