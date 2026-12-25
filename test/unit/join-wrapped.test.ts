import { describe, expect, it } from 'vitest';
import { joinWrapped } from '../../src/webview/components/joinWrapped';

const joined = (...lines: string[]) => joinWrapped(lines.join('\n')).text.split('\n');
/** These lines stay as they are. */
const kept = (...lines: string[]) => expect(joined(...lines)).toEqual(lines);

const LONG = 'The refresh path resolves each upstream once per repository and';
const MORE = 'keeps the result until a ref under refs/remotes changes, which';
const LAST = 'removes one git process.';

describe('joining the lines of a paragraph wrapped by hand', () => {
  it('makes one line of each paragraph, a space for each break', () => {
    expect(joined(LONG, MORE, LAST, '', LONG, LAST)).toEqual([
      `${LONG} ${MORE} ${LAST}`,
      '',
      `${LONG} ${LAST}`,
    ]);
    const text = `${LONG}\n${MORE}\n\n${LONG}\nthen.`;
    expect(joinWrapped(text).text).toHaveLength(text.length);
  });

  it('names the lines it joined: with room for those, nothing needs joining', () => {
    const { lines } = joinWrapped(`${LONG}\n${LAST}\n\n    ${LONG} ${LONG} (code)`);
    expect(lines).toEqual([LONG, LAST]);
    expect(joinWrapped('Short.\nLines.').lines).toEqual([]);
  });

  it('goes by the words: a line can start with a name and a colon, a bracket or an issue', () => {
    expect(joined(`commands: ${LONG}`, MORE)).toHaveLength(1);
    expect(joined(LONG, 'way: the details pane showed something else.')).toHaveLength(1);
    expect(joined(LONG, '(`--recurse-submodules`) and more.')).toHaveLength(1);
    expect(joined(LONG, '#123 did.')).toHaveLength(1);
    expect(joined(LONG, 'that.')).toHaveLength(1);
  });

  it('keeps the end of a short line, and of one nobody would wrap so late', () => {
    kept('One thing.', 'Another thing.', 'A third.');
    kept(`${LONG} ${MORE} ${LAST}`, `${LONG} ${MORE} ${LAST}`);
  });

  it('keeps lists, indented lines, quotes, headings and tables', () => {
    kept(`- ${LONG}`, `  ${MORE}`, `- ${LONG}`, `* ${LONG}`, `1. ${LONG}`, `2) ${LONG}`);
    kept(LONG, `- ${MORE}`);
    kept(LONG, `    ${MORE}`);
    kept(`> ${LONG}`, `> ${MORE}`);
    kept(LONG, '-----------------------', `## ${LONG}`, LAST);
    kept(`| ${LONG} | ${LONG} |`, `| ${LAST} | ${LAST} |`);
    kept(`status of refs     1,204 ms     98 ms     and what it was`, 'log --all     3,100 ms     410 ms');
  });

  it('keeps code between fences, and joins again after them', () => {
    expect(joined('```sh', LONG, MORE, '', LONG, MORE, '```', '', LONG, LAST)).toEqual([
      '```sh',
      LONG,
      MORE,
      '',
      LONG,
      MORE,
      '```',
      '',
      `${LONG} ${LAST}`,
    ]);
  });

  it('keeps trailers, references and addresses', () => {
    kept(
      '(cherry picked from commit 1c1a40e3b5c84d6fa0f1c2d3e4b5a69788796a5b)',
      'Signed-off-by: Somebody With a Long Name <somebody@example.com>',
      'Co-Authored-By: Somebody Else With a Long Name <else@example.com>',
    );
    kept(
      'Fixes: 1c1a40e3b5c8 ("refs: read each upstream once per repository")',
      'Link: https://example.com/a/rather/long/address/of/a/discussion',
      'Cc: Somebody With a Long Name <somebody@example.com>',
    );
    kept(
      '[1] https://example.com/a/rather/long/address/of/a/discussion',
      '[2] https://example.com/a/rather/long/address/of/another',
    );
    kept(
      'https://example.com/a/rather/long/address/of/a/discussion',
      'https://example.com/a/rather/long/address/of/another',
    );
  });
});
