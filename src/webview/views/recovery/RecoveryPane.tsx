import { useId, type ReactNode } from 'react';
import type { ChangedFile } from '../../../shared/models';
import { FoldedMessage } from '../../components/FoldedMessage';
import { ReviewNotice } from '../../components/ReviewNotice';
import { useHost } from '../../hostContext';
import { openAllDiffs, openFileDiff } from '../log/diffActions';
import { FileList, totals, TreeToggle } from '../log/FileList';
import { commitFileEntries, fileMenu, type FileMenuPlace } from '../log/fileMenus';
import { ActionButton, ErrorLine, LoadingLine, Section } from '../log/parts';
import { usePreviews } from '../log/usePreviews';
import styles from './Recovery.module.css';

/** What can be done with the entry: a button in its pane, and in the bar that stands in for it. */
export interface EntryButton {
  /** The same as in the entry's menu, if that has it too. */
  readonly id: string;
  readonly icon: string;
  readonly label: string;
  readonly title: string;
  /** What one most likely came for. */
  readonly primary?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

/**
 * The selected entry, in the same order in every list: what it is, the facts, a warning, what to
 * do with it, and what it changed.
 */
export function RecoveryPane({
  title,
  facts,
  warning,
  buttons,
  option,
  message,
  children,
}: {
  title: string;
  /** Each fact an element of its own. */
  facts: ReactNode;
  warning?: string;
  buttons: readonly EntryButton[];
  /** A choice for what the buttons do. */
  option?: ReactNode;
  /** The rest of the commit's message. */
  message?: string;
  /** The files ({@link EntryFiles}). */
  children: ReactNode;
}) {
  return (
    <div className={styles.details}>
      <header className={styles.header}>
        <h2 className={styles.subject}>{title || <em>(no message)</em>}</h2>
        <div className={styles.facts}>{facts}</div>
        {warning ? (
          <div role="note">
            <ReviewNotice level="warning">{warning}</ReviewNotice>
          </div>
        ) : null}
        <div className={styles.actions}>
          {buttons.map(({ id, ...button }) => (
            <ActionButton key={id} {...button} />
          ))}
          {option}
        </div>
      </header>
      <div>
        {message ? <FoldedMessage className={styles.message} text={message} /> : null}
        {children}
      </div>
    </div>
  );
}

/**
 * What an entry is called in a reflog, with what git noted there, word for word: it shows while the
 * name is pointed at, has the focus or was pressed, and a screen reader reads it with the name.
 */
export function NotedName({ name, note }: { name: string; note: string }) {
  const id = useId();
  return (
    <span className={styles.noted}>
      <button type="button" aria-describedby={id}>
        {name}
      </button>
      <span id={id} role="tooltip" className={styles.note}>
        <span>Git noted: </span>
        <code>{note}</code>
      </span>
    </span>
  );
}

/** Files that an entry changed, with what acts on all of them on their heading. */
export function EntryFiles({
  repoId,
  title = 'Changes',
  files,
  error,
  loading,
  base,
  target,
  of,
  openAs,
  emptyText,
  untracked,
  badge,
  from,
}: {
  repoId: string;
  title?: string;
  /** Undefined until they are read. */
  files: readonly ChangedFile[] | undefined;
  error?: string;
  /** What is said until then. */
  loading?: string;
  /** The revisions they changed between (`base` undefined: the empty tree). */
  base: string | undefined;
  target: string;
  /** What the title of a file's diff says they are of, in place of the two revisions. */
  of?: string;
  /** Offers all of them in one diff, under this title. */
  openAs?: string;
  emptyText?: string;
  /** They were not tracked: git has no history of them to offer. */
  untracked?: boolean;
  badge?: (file: ChangedFile) => ReactNode;
  /** Where the history of a file starts. */
  from?: FileMenuPlace['from'];
}) {
  const { rpc } = useHost();
  const previews = usePreviews(repoId, base, target, undefined, of);
  const open = (file: ChangedFile) => openFileDiff(rpc, repoId, file, base, target, of);
  return (
    <Section
      title={title}
      count={files?.length}
      stats={files && !untracked ? totals(files) : undefined}
      actions={
        openAs === undefined ? null : (
          <>
            <TreeToggle />
            <ActionButton
              icon="diff-multiple"
              label="Open all"
              title="Open all changes in a multi-file diff"
              collapsible="narrow"
              disabled={!files?.length}
              onClick={() => openAllDiffs(rpc, repoId, openAs, files ?? [], base, target)}
            />
          </>
        )
      }
    >
      {files ? (
        <FileList
          files={files}
          untracked={untracked}
          emptyText={emptyText}
          expansion={previews}
          badge={badge}
          onOpen={open}
          onContextMenu={
            untracked
              ? undefined
              : (file, at) =>
                  fileMenu(file, at, () => open(file), commitFileEntries(repoId, file, target, base), {
                    from,
                  })
          }
        />
      ) : error ? (
        <ErrorLine error={error} />
      ) : (
        <LoadingLine text={loading} />
      )}
    </Section>
  );
}
