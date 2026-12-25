import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ShortDiff as Diff } from '../../../shared/hunks';
import type { ChangedFile } from '../../../shared/models';
import { SharedReads } from '../../../shared/sharedReads';
import { DiffSign, Icon } from '../../components/Icon';
import { inlinePath, pathLabel } from '../../components/PathText';
import { useHost } from '../../hostContext';
import { useQuery } from '../../state/queries';
import { useApp } from '../../state/store';
import { ErrorLine, LoadingLine } from './parts';
import diffStyles from './InlineDiff.module.css';
import styles from './ShortDiff.module.css';

/** Those between two commits that were read last: at once there again when a file is reopened. */
const reads = new SharedReads<Diff>(100);

export interface ShortDiffProps {
  readonly repoId: string;
  /** What changed, as a list of changed files has it. */
  readonly file: ChangedFile;
  /** The revisions it changed between: `base` undefined for the empty tree, `target` maybe 'WORKTREE'. */
  readonly base: string | undefined;
  readonly target: string;
  /**
   * Given when `base` or `target` can come to mean something else (a branch, the files on disk), and
   * another one when they may have: the changes are read again. Without it they are remembered.
   */
  readonly revision?: string | number;
  /** Opens the whole change: in the diff editor, or a submodule's commits. */
  readonly onOpen: () => void;
  /** It shows what it has to say (it takes no more room from here on). */
  readonly onReady?: (element: HTMLElement) => void;
}

/**
 * What changed in a file, in a few lines to read under its name: the first changed lines, from as
 * many places as fit, and how many there are besides. What has no lines to show is said in words.
 */
export function ShortDiff({ repoId, file, base, target, revision, onOpen, onReady }: ShortDiffProps) {
  const { rpc } = useHost();
  const ignoreTrimWhitespace = useApp((state) => state.settings.ignoreTrimWhitespace);
  const { path, oldPath } = file;
  // Nothing to read of a submodule (it records a commit) or of what became another kind of file.
  const readable = !file.submodule && !file.binary && file.status !== 'T';
  const change = [repoId, base, target, oldPath, path].join('\0');
  const key = [change, revision, ignoreTrimWhitespace].join('\0');
  const read = useQuery(readable ? key : undefined, async (signal) => {
    const start = (stop: AbortSignal) =>
      rpc.call(
        'diff.excerpt',
        { repoId, base, target, path, oldPath, ignoreTrimWhitespace },
        { signal: stop },
      );
    return { change, diff: await (revision === undefined ? reads.read(key, start, signal) : start(signal)) };
  });
  // While it is read again (a branch moved, say), what it was: never what another file was.
  const diff = read.data?.change === change ? read.data.diff : undefined;
  const waiting = readable && !diff && !read.error;

  const ref = useRef<HTMLDivElement>(null);
  const readyRef = useRef(onReady);
  useLayoutEffect(() => {
    readyRef.current = onReady;
  });
  useLayoutEffect(() => {
    if (!waiting && ref.current) readyRef.current?.(ref.current);
  }, [waiting, change]);

  const words = waiting || read.error ? [] : inWords(file, diff);
  const places = diff?.places ?? [];
  return (
    <div
      ref={ref}
      className={`${diffStyles.root} ${styles.root}`}
      role="group"
      aria-label={`Preview of the changes in ${pathLabel(path)}`}
    >
      {waiting ? (
        <LoadingLine text="Loading preview…" />
      ) : read.error ? (
        <ErrorLine error={read.error} />
      ) : null}
      {words.length > 0 ? (
        <div className={styles.words}>
          {words.map((part, i) => (
            <Fragment key={i}>{part}</Fragment>
          ))}
        </div>
      ) : null}
      {places.length > 0 ? (
        <div className={`${diffStyles.lines} ${styles.lines}`} tabIndex={0}>
          <div className={styles.places} data-places>
            {places.map((lines, p) => (
              <div key={p} className={styles.place}>
                {lines.map((line, l) => (
                  <div key={l} className={diffStyles.line} data-kind={line.kind}>
                    <span className="visually-hidden">
                      {line.kind === 'added'
                        ? `Added line ${line.newLine}: `
                        : `Removed line ${line.oldLine}: `}
                    </span>
                    <span className={diffStyles.gutter}>
                      <span className={diffStyles.sign}>
                        <DiffSign kind={line.kind === 'added' ? 'added' : 'removed'} />
                      </span>
                    </span>
                    <span className={`${diffStyles.text} ${styles.text}`}>{line.text}</span>
                    {line.noEol ? (
                      <span className={diffStyles.noEol} title="No newline at end of file">
                        <Icon name="no-newline" />
                        <span className="visually-hidden">No newline at end of file</span>
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {waiting ? null : (
        <div className={styles.end}>
          <button
            type="button"
            className={styles.open}
            title={diff?.more ? 'Open the whole diff' : undefined}
            onClick={onOpen}
          >
            {file.submodule
              ? 'Show its commits'
              : diff?.more
                ? changedLines(diff.more, 'more ')
                : 'Open the diff'}
          </button>
          {diff && diff.respaced > 0 && places.length > 0 ? (
            <span
              className={styles.respaced}
              title="Only whitespace at their start or end changed. VS Code’s diff editor leaves those out too (diffEditor.ignoreTrimWhitespace)."
            >
              {diff.respaced.toLocaleString()} only in whitespace
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

const changedLines = (count: number, more = '') =>
  `${count.toLocaleString()} ${more}changed line${count === 1 ? '' : 's'}`;

/** What a change is beyond its lines, or in place of them: empty when its lines say it all. */
function inWords(file: ChangedFile, diff: Diff | undefined): ReactNode[] {
  const { status, oldPath, submodule } = file;
  const made = status === 'A' ? 'New' : status === 'D' ? 'Deleted' : undefined;
  if (submodule) return [made ? `${made} submodule.` : 'Submodule: another commit of it is recorded.'];
  if (status === 'T') return ['It became another kind of file, such as a symbolic link.'];
  const binary = file.binary || diff?.without === 'binary';
  const large = diff?.without === 'tooLarge';
  const lines = (diff?.places.length ?? 0) > 0;
  const respaced = !lines && (diff?.respaced ?? 0) > 0;
  const words: ReactNode[] = [];
  if (made) words.push(`${made} ${binary ? 'binary ' : lines || large || respaced ? '' : 'empty '}file.`);
  else {
    if (oldPath) words.push(status === 'C' ? 'Copied from ' : 'Renamed from ', inlinePath(oldPath), '.');
    if (diff?.modes) words.push(` Mode changed from ${diff.modes.from} to ${diff.modes.to}.`);
    if (binary) words.push(' Binary file.');
    else if (!lines && !large && !respaced)
      words.push(words.length > 0 ? ' No line changed.' : 'No line changed.');
  }
  if (large) {
    const count = file.additions + file.deletions;
    words.push(` Too large to preview${count > 0 ? `: ${changedLines(count)}` : ''}.`);
  }
  if (respaced) words.push(' Only whitespace at the start or end of lines changed.');
  return words;
}
