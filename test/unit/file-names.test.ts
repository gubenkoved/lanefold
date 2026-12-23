import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/** The names among these that Windows and macOS take for one another: they differ only in case. */
function clashes(files: readonly string[]): string[][] {
  const byName = new Map<string, Set<string>>();
  for (const file of files) {
    // Without its extension, as an import names it; and the folders it is in.
    const parts = file.replace(/(?<=[^/])\.[^./]+$/, '').split('/');
    for (let end = 1; end <= parts.length; end++) {
      const name = parts.slice(0, end).join('/');
      const names = byName.get(name.toLowerCase()) ?? new Set();
      byName.set(name.toLowerCase(), names.add(name));
    }
  }
  return [...byName.values()].filter((names) => names.size > 1).map((names) => [...names].sort());
}

describe('the names of the files', () => {
  it('that differ only in case are found, with any extension and in folders', () => {
    expect(clashes(['a/List.tsx', 'a/list.ts', 'a/list.module.css', 'b/list.ts'])).toEqual([
      ['a/List', 'a/list'],
    ]);
    expect(clashes(['Views/a.ts', 'views/b.ts'])).toEqual([['Views', 'views']]);
    expect(clashes(['a/List.tsx', 'a/List.ts', 'a/.env', 'a/.ENVRC'])).toEqual([]);
  });

  it('differ in more than case, or the project does not build on Windows and macOS', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(clashes(files.split('\0').filter(Boolean))).toEqual([]);
  });
});
