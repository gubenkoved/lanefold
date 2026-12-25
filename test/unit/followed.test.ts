import { describe, expect, it } from 'vitest';
import type { ChangedFile, ViewConfig } from '../../src/shared/models';
import { followed, followedChanges } from '../../src/webview/views/log/followed';

const HEAD: ViewConfig = { scope: { type: 'head' } };

function view(config: Partial<ViewConfig>, earlierNames?: readonly string[]) {
  return { view: { ...HEAD, ...config }, earlierNames };
}

function taken(of: ReturnType<typeof view>, files: readonly Partial<ChangedFile>[]): string[] {
  const only = followed(of);
  return files.filter((file) => only?.(file as ChangedFile)).map((file) => file.path!);
}

describe('what a history is about, among the files of a commit', () => {
  it('is the file, under any name it had', () => {
    const file = view({ paths: ['src/api/weather.ts'] }, ['src/weather.ts']);
    expect(
      taken(file, [{ path: 'src/api/weather.ts' }, { path: 'src/api/weather.ts.map' }, { path: 'a.ts' }]),
    ).toEqual(['src/api/weather.ts']);
    expect(taken(file, [{ path: 'src/weather.ts' }, { path: 'src/api/other.ts' }])).toEqual([
      'src/weather.ts',
    ]);
    // The commit that gives it another name later on, seen from the one before.
    expect(taken(file, [{ path: 'src/new.ts', oldPath: 'src/api/weather.ts' }])).toEqual(['src/new.ts']);
  });

  it('is everything in a folder, and the file whose lines are followed', () => {
    const files = [{ path: 'src/a.ts' }, { path: 'src/deep/b.ts' }, { path: 'srcs/c.ts' }];
    expect(taken(view({ paths: ['src'] }), files)).toEqual(['src/a.ts', 'src/deep/b.ts']);
    expect(taken(view({ paths: ['src/'] }), files)).toEqual(['src/a.ts', 'src/deep/b.ts']);
    expect(taken(view({ lines: { path: 'src/a.ts', start: 1, end: 5 } }, []), files)).toEqual(['src/a.ts']);
  });

  it('is nothing in particular in any other view', () => {
    expect(followed(view({}))).toBeUndefined();
    expect(followedChanges(view({}))).toBeUndefined();
  });

  it('is called by its name in the menu', () => {
    expect(followedChanges(view({ paths: ['src/api/weather.ts'] }, ['src/weather.ts']))).toEqual({
      label: 'Open changes to weather.ts',
      paths: 'src/api/weather.ts src/weather.ts',
    });
    expect(followedChanges(view({ paths: ['src/api/'] }))?.label).toBe('Open changes in api');
    expect(followedChanges(view({ lines: { path: 'src/a.ts', start: 1, end: 5 } }, []))?.label).toBe(
      'Open changes to a.ts',
    );
  });
});
