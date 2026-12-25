import { useEffect, useRef } from 'react';
import type { ConflictsLeft } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import { inlinePath, pathLabel } from '../../components/PathText';
import banner from './OpBanner.module.css';
import styles from './ConflictsLeft.module.css';

/**
 * Asked in place, before a file that still has conflicts marked is staged as resolved: the
 * markers would go into the commit. `inRow`: it stands in the file's row, which names it;
 * otherwise above the list the file is in.
 */
export function ConflictsLeftQuestion({
  file: { path, conflicts },
  inRow,
  onOpen,
  onMark,
  onCancel,
}: {
  file: ConflictsLeft;
  inRow?: boolean;
  onOpen: () => void;
  onMark: () => void;
  onCancel: () => void;
}) {
  // The button pressed makes room for the question: the keyboard goes on here, on what is safe.
  const question = useRef<HTMLDivElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    question.current?.scrollIntoView({ block: inRow ? 'nearest' : 'start' });
    open.current?.focus({ preventScroll: true });
  }, [path, inRow]);
  const left = `has ${conflicts} conflict${conflicts === 1 ? '' : 's'} marked`;
  return (
    <div
      ref={question}
      className={[styles.question, inRow ? '' : styles.above].join(' ')}
      role="group"
      aria-label={`${pathLabel(path)} still ${left}`}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onCancel();
      }}
    >
      <span className={styles.text}>
        {inRow ? 'Still' : <>{inlinePath(path)} still</>} {left}. Mark it as resolved anyway?
      </span>
      <span className={banner.actions}>
        <button ref={open} type="button" className={banner.small} onClick={onOpen}>
          <Icon name="go-to-file" /> Open the file
        </button>
        <button type="button" className={banner.small} onClick={onMark}>
          Mark as resolved
        </button>
        <button type="button" className={banner.small} onClick={onCancel}>
          Cancel
        </button>
      </span>
    </div>
  );
}

/**
 * Asked above the list, before one side is taken for all open files while some of them were edited
 * since git stopped: what was done in them would be written over.
 */
export function EditedFilesQuestion({
  edited,
  total,
  version,
  onAll,
  onOthers,
  onCancel,
}: {
  edited: readonly string[];
  /** How many files the side would be taken for, those included. */
  total: number;
  /** The version they would get (“main’s version”). */
  version: string;
  onAll: () => void;
  onOthers: () => void;
  onCancel: () => void;
}) {
  const question = useRef<HTMLDivElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    question.current?.scrollIntoView({ block: 'nearest' });
    safe.current?.focus({ preventScroll: true });
  }, []);
  const others = total - edited.length;
  const one = edited.length === 1;
  const names = edited.slice(0, 3).map(pathLabel);
  const listed =
    edited.length > 3
      ? `${names.join(', ')} and ${edited.length - 3} more`
      : [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' and ');
  return (
    <div
      ref={question}
      className={[styles.question, styles.above].join(' ')}
      role="group"
      aria-label={`${edited.length} of the ${total} files ${one ? 'was' : 'were'} edited since git stopped`}
      title={edited.length > 3 ? edited.map(pathLabel).join('\n') : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onCancel();
      }}
    >
      <span className={styles.text}>
        {listed} {one ? 'was' : 'were'} edited since git stopped. Taking {version} replaces that; a copy stays
        beside {one ? 'it' : 'each'}, as .orig.
      </span>
      <span className={banner.actions}>
        {others > 0 ? (
          <button ref={safe} type="button" className={banner.small} onClick={onOthers}>
            {others === 1 ? 'Only the other file' : `Only the other ${others} files`}
          </button>
        ) : null}
        <button type="button" className={banner.small} onClick={onAll}>
          {total === 1 ? 'Replace it' : `All ${total} files`}
        </button>
        <button ref={others > 0 ? undefined : safe} type="button" className={banner.small} onClick={onCancel}>
          Cancel
        </button>
      </span>
    </div>
  );
}
