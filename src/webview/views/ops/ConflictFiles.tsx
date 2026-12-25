import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type { ConflictFile, ConflictSide, ConflictsLeft, OpState } from '../../../shared/operations';
import { errorText } from '../../bridge/errorText';
import { Icon } from '../../components/Icon';
import { openMenu } from '../../components/Menu';
import { inlinePath, pathLabel } from '../../components/PathText';
import { toast } from '../../components/Toast';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { count, onConflicts, reopenConflicts, sayCopies } from './conflictActions';
import { useRowRoom } from './conflictRoom';
import { ConflictsLeftQuestion } from './ConflictsLeft';
import { SubmoduleConflictRow, type ConflictSides } from './SubmoduleConflict';
import styles from './ConflictFiles.module.css';
import banner from './OpBanner.module.css';

/** What a settled file has now, in words. */
export function settledText(file: ConflictFile, sides: ConflictSides): string {
  const { settled, submodule, missing } = file;
  const recorded = submodule?.recorded ? shortSha(submodule.recorded) : '';
  if (settled === 'ours' || settled === 'theirs') {
    const [name, version] =
      settled === 'ours'
        ? [sides.currentShort, sides.currentVersion]
        : [sides.incomingShort, sides.incomingVersion];
    if (missing === settled) return `removed, as in ${name}`;
    return recorded ? `${version}, ${recorded}` : version;
  }
  if (settled === 'removed') return 'removed';
  if (submodule) return `records ${recorded}`;
  return file.marked > 0 ? `resolved with ${count(file.marked, 'conflict')} marked` : 'merged by hand';
}

/** What is left to do in an open file, in words. */
export function openText(file: ConflictFile, sides: ConflictSides): string {
  const { marked, missing, added, binary } = file;
  if (marked > 0) return `${count(marked, 'place')} left`;
  if (missing === 'both') return 'removed on both sides';
  if (missing)
    return `${added ? 'not' : 'removed'} in ${missing === 'ours' ? sides.currentShort : sides.incomingShort}`;
  return binary ? 'binary file' : 'no places left';
}

/** The second click of a double click: what the first one did may have put another button here. */
const again = (event: MouseEvent) => event.detail > 1;

/** Takes one side for every file that is still open, chosen from a menu. */
export function TakeOneSide({
  state,
  sides,
  className,
  onTake,
}: {
  state: OpState;
  sides: ConflictSides;
  className?: string;
  onTake: (side: ConflictSide, paths: readonly string[]) => void;
}) {
  const open = state.conflicts;
  if (open.length < 2) return null;
  const settled = (state.files?.length ?? 0) - open.length;
  const others =
    settled === 0
      ? ''
      : settled === 1
        ? ', and leaves the settled one as it is'
        : `, and leaves the ${settled} settled ones as they are`;
  const hint = `Settles the ${open.length} open files${others}. Reopen brings a conflict back.`;
  return (
    <button
      type="button"
      className={className}
      aria-haspopup="menu"
      onClick={(event) =>
        openMenu(
          event.currentTarget,
          (['ours', 'theirs'] as const).map((side) => ({
            id: side,
            label: `${side === 'ours' ? sides.current : sides.incoming} in ${settled > 0 ? 'the' : 'all'} ${open.length} ${settled > 0 ? 'files left' : 'files'}`,
            hint,
            onSelect: () => onTake(side, open),
          })),
        )
      }
    >
      Take one side for all <Icon name="chevron-down" />
    </button>
  );
}

/**
 * The files git stopped on. A click takes a side and settles the file: its row stays where it is
 * and says what the file has now, with the way back. All it shows is what git's index says.
 */
export function ConflictFiles({
  repoId,
  state,
  sides,
}: {
  repoId: string;
  state: OpState;
  sides: ConflictSides;
}) {
  const host = useHost();
  const files = state.files;
  const list = useRef<HTMLUListElement>(null);
  useRowRoom(list, files, sides);
  const id = useId();
  // A file to mark as resolved that still has conflicts marked: its row asks first, until the
  // file is settled.
  const [asked, setAsked] = useState<ConflictsLeft>();
  if (asked && !files?.some((file) => file.path === asked.path && (!file.settled || file.changedSince)))
    setAsked(undefined);

  // The button that was pressed goes once its file is settled: the focus goes on to the same button
  // of the next open file. In a file that was opened again, or staged again, it stays in the row.
  const pressed = useRef<{ readonly file: ConflictFile; readonly act: string }>(undefined);
  useLayoutEffect(() => {
    const from = pressed.current;
    if (!from || !files) return;
    const at = files.findIndex((file) => file.path === from.file.path);
    const now = files[at];
    if (!now || (now.settled === from.file.settled && now.changedSince === from.file.changedSince)) return;
    pressed.current = undefined;
    if (document.activeElement && document.activeElement !== document.body) return;
    const next =
      now.settled && !from.file.settled
        ? [...files.slice(at + 1), ...files.slice(0, at)].find((file) => !file.settled)
        : now;
    const row = next && list.current?.querySelector(`[data-path="${CSS.escape(next.path)}"]`);
    const button =
      row?.querySelector<HTMLElement>(`[data-act="${from.act}"]:enabled`) ??
      row?.querySelector<HTMLElement>('[data-act]:enabled');
    button?.focus();
  }, [files]);
  const press = (file: ConflictFile, act: string) => {
    pressed.current = { file, act };
  };

  const take = (file: ConflictFile, side: ConflictSide) => {
    press(file, side);
    void onConflicts(repoId, [file.path], 'Could not take that side', async () =>
      sayCopies((await host.rpc.call('conflict.take', { repoId, paths: [file.path], side })).copies),
    );
  };
  const reopen = (file: ConflictFile) => {
    press(file, 'ours');
    void reopenConflicts(repoId, [file.path]);
  };
  const mark = (file: ConflictFile, anyway = false) => {
    press(file, 'resolved');
    void onConflicts(repoId, [file.path], 'Could not mark it resolved', async () => {
      const { left } = await host.rpc.call('conflict.markResolved', { repoId, paths: [file.path], anyway });
      if (left[0]) setAsked(left[0]);
      return left.length === 0;
    });
  };
  const openFile = (path: string) => void host.rpc.call('file.open', { repoId, path });
  const openEditor = (path: string) =>
    void host.rpc
      .call('conflict.mergeEditor', {
        repoId,
        path,
        current: { title: sides.currentName, detail: sides.currentTitle },
        incoming: { title: sides.incomingName, detail: sides.incomingTitle },
      })
      .catch((error: unknown) =>
        toast('Could not open the merge editor', { kind: 'error', detail: errorText(error) }),
      );

  return (
    <ul ref={list} className={styles.list}>
      {files?.map((file, index) => {
        const { path, settled } = file;
        const submodule = settled ? undefined : state.submodules?.find((entry) => entry.path === path);
        if (submodule)
          return (
            <SubmoduleConflictRow
              key={path}
              repoId={repoId}
              kind={state.kind}
              conflict={submodule}
              sides={sides}
              onPress={(act) => press(file, act)}
            />
          );
        return (
          <ConflictRow
            key={path}
            id={`${id}${index}`}
            file={file}
            sides={sides}
            asked={asked?.path === path ? asked : undefined}
            onOpen={openFile}
            onMerge={openEditor}
            onTake={take}
            onReopen={reopen}
            onMark={mark}
            onAnswered={() => setAsked(undefined)}
          />
        );
      })}
    </ul>
  );
}

/** A file git stopped on: what is left to do in it, or what it was settled with. */
function ConflictRow({
  id,
  file,
  sides,
  asked,
  onOpen,
  onMerge,
  onTake,
  onReopen,
  onMark,
  onAnswered,
}: {
  /** Of its path, which says what its buttons are about. */
  id: string;
  file: ConflictFile;
  sides: ConflictSides;
  /** It was to be marked as resolved, but has conflicts marked still. */
  asked?: ConflictsLeft;
  onOpen: (path: string) => void;
  onMerge: (path: string) => void;
  onTake: (file: ConflictFile, side: ConflictSide) => void;
  onReopen: (file: ConflictFile) => void;
  onMark: (file: ConflictFile, anyway?: boolean) => void;
  onAnswered: () => void;
}) {
  const { path, settled } = file;
  const attention = !!settled && (file.marked > 0 || !!file.changedSince);
  const done = !!settled && !attention;
  const gone = settled === 'removed' || (!!settled && file.missing === settled);
  const text = settled
    ? `${settledText(file, sides)}${file.changedSince ? ', changed since' : ''}`
    : openText(file, sides);
  return (
    <li className={banner.file} data-path={path} data-settled={settled}>
      <Icon name={done ? 'pass' : 'warning'} className={done ? styles.settled : banner.conflictIcon} />
      <button
        type="button"
        id={id}
        className={banner.path}
        data-conflict-file
        disabled={!!file.submodule || gone}
        title={
          settled
            ? 'Open the file'
            : `Resolve in the 3-way merge editor: ${sides.currentTitle.toLowerCase()} and ${sides.incomingTitle.toLowerCase()}, side by side`
        }
        onClick={() => (settled ? onOpen(path) : onMerge(path))}
      >
        {inlinePath(path)}
      </button>
      {asked ? (
        <ConflictsLeftQuestion
          file={asked}
          inRow
          onOpen={() => {
            onAnswered();
            onOpen(path);
          }}
          onMark={() => onMark(file, true)}
          onCancel={() => {
            // The buttons come back: the focus goes to the one that asked.
            const row = document.activeElement?.closest('li');
            flushSync(onAnswered);
            row?.querySelector<HTMLElement>('[data-act="resolved"]')?.focus();
          }}
        />
      ) : settled ? (
        <>
          <span className={attention ? styles.attention : styles.state} title={text}>
            {text}
          </span>
          <span className={banner.actions}>
            {file.changedSince ? (
              <button
                type="button"
                className={banner.small}
                data-act="resolved"
                aria-describedby={id}
                title="The file was changed after it was settled, and what is staged lacks that: stage the file as it is now"
                onClick={(event) => again(event) || onMark(file)}
              >
                Stage it again
              </button>
            ) : null}
            <button
              type="button"
              className={banner.small}
              data-act="reopen"
              aria-describedby={id}
              title={`Bring the conflict back as git left it${
                (settled === 'edited' && !file.submodule) || file.changedSince
                  ? '; the file as it is now is kept beside it, as .orig'
                  : ''
              }`}
              onClick={(event) => again(event) || onReopen(file)}
            >
              Reopen
            </button>
          </span>
        </>
      ) : (
        <>
          <span className={styles.state} title={text}>
            {text}
          </span>
          {/* Right-aligned; on a line of their own when the banner is narrow. */}
          <span className={banner.actions}>
            <button
              type="button"
              className={[banner.small, banner.iconOnly].join(' ')}
              title={file.marked > 0 ? 'Open the file with its conflict markers' : 'Open the file'}
              aria-label={`Open ${pathLabel(path)}${file.marked > 0 ? ' with its conflict markers' : ''}`}
              disabled={file.missing === 'both'}
              onClick={() => onOpen(path)}
            >
              <Icon name="go-to-file" />
            </button>
            {file.marked === 0 && !file.missing && !file.binary ? (
              <button
                type="button"
                className={[banner.small, banner.iconOnly].join(' ')}
                title="Bring back the conflict markers; the file as it is now is kept beside it, as .orig"
                aria-label={`Bring back the conflict markers in ${pathLabel(path)}`}
                onClick={(event) => again(event) || onReopen(file)}
              >
                <Icon name="refresh" />
              </button>
            ) : null}
            {file.missing === 'both' ? (
              <button
                type="button"
                className={banner.small}
                data-act="ours"
                aria-describedby={id}
                title="Neither side has the file any more: leave it out, and it is resolved"
                onClick={(event) => again(event) || onTake(file, 'ours')}
              >
                Leave it out
              </button>
            ) : (
              (['ours', 'theirs'] as const).map((side) => {
                const [label, title] =
                  side === 'ours'
                    ? [sides.current, sides.currentTitle]
                    : [sides.incoming, sides.incomingTitle];
                const none = file.missing === side;
                return (
                  <button
                    key={side}
                    type="button"
                    className={[banner.small, styles.side].join(' ')}
                    data-act={side}
                    aria-describedby={id}
                    title={`${label}. ${title}: ${none ? 'it has no such file, so the file is deleted' : 'the file gets it whole'}, and is resolved. Reopen brings the conflict back`}
                    onClick={(event) => again(event) || onTake(file, side)}
                  >
                    {none ? `${label}: delete` : label}
                  </button>
                );
              })
            )}
            <button
              type="button"
              className={[banner.small, file.marked === 0 ? banner.resolve : ''].join(' ')}
              data-act="resolved"
              aria-describedby={id}
              title="Stage the file as it is now: it is resolved"
              onClick={(event) => again(event) || onMark(file)}
            >
              <Icon name="check" /> Mark resolved
            </button>
          </span>
        </>
      )}
    </li>
  );
}
