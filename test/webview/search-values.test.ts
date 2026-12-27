import { describe, expect, it } from 'vitest';
import type { RefInfo } from '../../src/shared/models';
import { parseSearch } from '../../src/shared/models';
import { branchValues, dateValues, fileValue } from '../../src/webview/views/log/searchValues';

describe('search suggestions', () => {
  it('inserts literal file names without changing manual patterns or indexed hotspot keys', () => {
    for (const path of ['app/[slug]/page.tsx', ':notes', 'a "draft" ?\\x.md']) {
      for (const key of ['file', 'path', 'f']) {
        expect(parseSearch(fileValue(key, path).token).paths).toEqual([':(literal)' + path]);
      }
      expect(parseSearch(fileValue('hotspot', path).token).hotspot).toEqual([path]);
    }
    expect(fileValue('file', 'src/main.ts').token).toBe('file:src/main.ts');
    expect(parseSearch('file:src/*.ts').paths).toEqual(['src/*.ts']);
  });

  it('uses the viewer calendar, Monday weeks, and explicit inclusive dates', () => {
    const now = new Date(2027, 0, 3, 23, 45);
    const values = dateValues('committed', '', now);
    expect(values).toContainEqual({ label: 'Today', token: 'committed:2027-01-03' });
    expect(values).toContainEqual({ label: 'Last month', token: 'committed:2026-12' });
    expect(values).toContainEqual({ label: 'This week', token: 'committed:2026-12-28..2027-01-03' });
    const feb = dateValues('authored', '2024-02-29', new Date(2024, 2, 1));
    expect(feb).toEqual([{ label: 'Yesterday', token: 'authored:2024-02-29' }]);
  });

  it('offers real branches, qualifies ambiguous names, and de-duplicates across repositories', () => {
    const local: RefInfo = {
      short: 'main',
      name: 'refs/heads/main',
      kind: 'branch',
      target: 'a',
      isHead: true,
    };
    const remote: RefInfo = {
      short: 'origin/main',
      name: 'refs/remotes/origin/main',
      kind: 'remote',
      target: 'b',
    };
    const refs: RefInfo[] = [
      local,
      remote,
      local,
      { ...local, short: 'origin/main', name: 'refs/heads/origin/main' },
      { ...remote, name: 'refs/remotes/origin/HEAD', short: 'origin/HEAD' },
      { ...local, kind: 'tag', name: 'refs/tags/release', short: 'release' },
    ];
    const tokens = branchValues(refs, 'branch', '').map((r) => parseSearch(r.token).branch?.[0]);
    expect(tokens).toEqual(['main', 'refs/remotes/origin/main', 'refs/heads/origin/main']);
    expect(branchValues(refs, 'exclude', 'refs/remotes/').map((r) => r.token)).toEqual([
      'exclude:refs/remotes/origin/main',
    ]);
    expect(branchValues(refs, 'exclude', 'orIGin')).toHaveLength(2);
  });
});
