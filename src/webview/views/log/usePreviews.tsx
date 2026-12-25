import { useRef, useState, type ReactNode } from 'react';
import type { ChangedFile } from '../../../shared/models';
import { useHost } from '../../hostContext';
import { openFileDiff } from './diffActions';
import type { FileExpansion } from './FileList';
import { ShortDiff } from './ShortDiff';
import { scrollParent } from './viewWindow';

/** The height of the heading that stays above a list of files (`.sectionHeader`). */
const HEADING = 28;

/** Scrolls what was opened under a row into view, as far as the row itself stays there. */
function reveal(element: HTMLElement): void {
  const list = scrollParent(element)?.getBoundingClientRect();
  const row = element.closest('[role="listitem"]')?.getBoundingClientRect();
  if (!list || !row) return;
  const below = row.bottom - list.bottom;
  if (below > 0) scrollParent(element)!.scrollTop += Math.min(below, row.top - list.top - HEADING);
}

/**
 * Rows of changed files that open to show something under them, closed until opened. Those open are
 * known by `key`: a list of other files starts closed. What `render` returns calls `onReady` once
 * it is all there, to be scrolled into view.
 */
export function useExpansion(
  key: string,
  render: (file: ChangedFile, onReady: (element: HTMLElement) => void) => ReactNode,
): FileExpansion {
  const [expanded, setExpanded] = useState<{ key: string; paths: Set<string> }>({ key, paths: new Set() });
  const isExpanded = (file: ChangedFile) => expanded.key === key && expanded.paths.has(file.path);
  // Only what was just opened, never a row that a long list draws again.
  const opened = useRef<string>(undefined);
  return {
    submodules: true,
    isExpanded,
    toggle: (file) => {
      opened.current = isExpanded(file) ? undefined : file.path;
      setExpanded((prev) => {
        const paths = new Set(prev.key === key ? prev.paths : []);
        if (paths.has(file.path)) paths.delete(file.path);
        else paths.add(file.path);
        return { key, paths };
      });
    },
    render: (file) =>
      render(file, (element) => {
        if (opened.current !== file.path) return;
        opened.current = undefined;
        reveal(element);
      }),
  };
}

/**
 * Lets the files that changed from `base` to `target` open to a short preview of their changes.
 * `revision`: as {@link ShortDiff} takes it, for a branch or the files on disk. `of`: as
 * {@link openFileDiff} takes it.
 */
export function usePreviews(
  repoId: string,
  base: string | undefined,
  target: string,
  revision?: string | number,
  of?: string,
): FileExpansion {
  const { rpc } = useHost();
  return useExpansion(`${repoId}:${base}:${target}`, (file, onReady) => (
    <ShortDiff
      repoId={repoId}
      file={file}
      base={base}
      target={target}
      revision={revision}
      onOpen={() => openFileDiff(rpc, repoId, file, base, target, of)}
      onReady={onReady}
    />
  ));
}
