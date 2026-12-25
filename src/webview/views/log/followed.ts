import type { ChangedFile, ViewConfig } from '../../../shared/models';

/*
 * What a view is the history of, when it is that of a file, a folder or lines of a file: which
 * changes of a commit are about it, and what it is called.
 */

/** The parts of a log model read here (a LogModel is one). */
export interface FollowingView {
  readonly view: ViewConfig;
  /** The names its file had before; undefined unless it is the history of a file, or of its lines. */
  readonly earlierNames: readonly string[] | undefined;
}

const viewPaths = (view: ViewConfig): readonly string[] =>
  view.lines ? [view.lines.path] : (view.paths ?? []);

/**
 * In a file, folder or line history view: whether a changed file is (in) what the view follows.
 * A file followed across renames is the one under the name it had in the commit.
 */
export function followed({
  view,
  earlierNames,
}: FollowingView): ((file: ChangedFile) => boolean) | undefined {
  const own = viewPaths(view);
  if (own.length === 0) return undefined;
  const paths = [...own, ...(earlierNames ?? [])];
  return (file) =>
    paths.some(
      (path) =>
        file.path === path || file.oldPath === path || file.path.startsWith(`${path.replace(/\/$/, '')}/`),
    );
}

/** The menu entry's words for opening only what the view follows, and git's own way to show it. */
export function followedChanges({
  view,
  earlierNames,
}: FollowingView): { readonly label: string; readonly paths: string } | undefined {
  const own = viewPaths(view);
  if (own.length === 0) return undefined;
  const names = own.map((path) => path.replace(/\/$/, '').split('/').at(-1)).join(', ');
  const folder = own.length === 1 && earlierNames === undefined;
  return {
    label: `Open changes ${folder ? 'in' : 'to'} ${names}`,
    paths: [...own, ...(earlierNames ?? [])].join(' '),
  };
}
