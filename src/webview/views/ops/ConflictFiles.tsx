import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type {
  ConflictFile,
  ConflictSide,
  ConflictsLeft,
  OpState,
  SubmoduleConflict,
} from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import { openMenu, pointOf, type MenuEntry } from '../../components/Menu';
import { inlinePath, pathLabel } from '../../components/PathText';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { useFocusWhenShown } from '../../state/viewFocus';
import { showSubmoduleCommits } from '../log/submodules';
import {
  count,
  onConflicts,
  openConflicted,
  openMergeEditor,
  recordCommit,
  reopenConflicts,
  takeSide,
} from './conflictActions';
import { onlyToConfirm, resolveEntries, type ConflictChoices } from './conflictMenu';
import { sideLabels, type ConflictSides } from './conflictSides';
import { ConflictsLeftQuestion } from './ConflictsLeft';
import styles from './ConflictFiles.module.css';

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
  if (marked > 0) return count(marked, 'conflict');
  if (missing === 'both') return 'removed on both sides';
  if (missing)
    return `${added ? 'not' : 'removed'} in ${missing === 'ours' ? sides.currentShort : sides.incomingShort}`;
  return binary ? 'binary file' : 'no conflicts left';
}

/** The second click of a double click: what the first one did may have put another button here. */
const again = (event: MouseEvent) => event.detail > 1;

/**
 * The files git stopped on, among the uncommitted changes. Each has one button: the ways to settle
 * it, or the way back. A row stays where it is once its file is settled, and says what the file has
 * now. All it shows is what git's index says.
 */
export function ConflictFiles({
  repoId,
  state,
  more,
}: {
  repoId: string;
  state: OpState;
  /** What the menu of a row has besides (the file's changes, its history). */
  more: (path: string) => readonly MenuEntry[];
}) {
  const host = useHost();
  const { files, submodules, kind } = state;
  const sides = sideLabels(state);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  // A file to mark as resolved that still has conflicts marked: its row asks first, until the
  // file is settled.
  const [asked, setAsked] = useState<ConflictsLeft>();
  if (asked && !files?.some((file) => file.path === asked.path && (!file.settled || file.changedSince)))
    setAsked(undefined);

  const focusFile = (file: ConflictFile | undefined): boolean => {
    const row = file && list.current?.querySelector(`[data-path="${CSS.escape(file.path)}"]`);
    const button = row?.querySelector<HTMLElement>('[data-act]');
    // In a tab left behind it is not on screen: the list of the tab in front takes the focus.
    if (!button?.checkVisibility()) return false;
    button.focus();
    return true;
  };
  // After git stopped, and when the list was asked for: the next file to settle.
  useFocusWhenShown('conflicts', true, () => focusFile(files?.find((file) => !file.settled) ?? files?.[0]));

  // The button that was pressed goes once its file is settled: the focus goes on to the next open
  // file. In a file that was opened again, or staged again, it stays in the row.
  const pressed = useRef<ConflictFile>(undefined);
  useLayoutEffect(() => {
    const from = pressed.current;
    if (!from || !files) return;
    const at = files.findIndex((file) => file.path === from.path);
    const now = files[at];
    if (!now || (now.settled === from.settled && now.changedSince === from.changedSince)) return;
    pressed.current = undefined;
    if (document.activeElement && document.activeElement !== document.body) return;
    focusFile(
      now.settled && !from.settled
        ? [...files.slice(at + 1), ...files.slice(0, at)].find((file) => !file.settled)
        : now,
    );
  }, [files]);

  const mark = (file: ConflictFile, anyway = false) => {
    pressed.current = file;
    void onConflicts(repoId, [file.path], 'Could not mark it resolved', async () => {
      const { left } = await host.rpc.call('conflict.markResolved', { repoId, paths: [file.path], anyway });
      if (left[0]) setAsked(left[0]);
      return left.length === 0;
    });
  };
  const choicesFor = (file: ConflictFile, submodule: SubmoduleConflict | undefined): ConflictChoices => {
    const { path } = file;
    return {
      openEditor: () => openMergeEditor(repoId, path, sides),
      openFile: () => openConflicted(repoId, path),
      take: (side: ConflictSide) => {
        pressed.current = file;
        void (submodule ? recordCommit(repoId, kind, submodule, side) : takeSide(repoId, path, side));
      },
      mark: () => mark(file),
      reopen: () => {
        pressed.current = file;
        void reopenConflicts(repoId, [path]);
      },
      compare: () =>
        void showSubmoduleCommits(repoId, path, { from: submodule?.ours, to: submodule?.theirs }),
    };
  };

  return (
    <ul
      ref={list}
      className={styles.list}
      data-conflict-list
      aria-label="Files with conflicts"
      // Held down, a key presses once: the focus goes on from file to file.
      onKeyDown={(event) => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      }}
    >
      {files?.map((file, index) => {
        const { path } = file;
        const submodule = file.settled ? undefined : submodules?.find((entry) => entry.path === path);
        return (
          <ConflictRow
            key={path}
            id={`${id}${index}`}
            file={file}
            submodule={submodule}
            sides={sides}
            choices={choicesFor(file, submodule)}
            more={more}
            asked={asked?.path === path ? asked : undefined}
            onMarkAnyway={() => mark(file, true)}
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
  submodule,
  sides,
  choices,
  more,
  asked,
  onMarkAnyway,
  onAnswered,
}: {
  /** Of its name, which says what its button is about. */
  id: string;
  file: ConflictFile;
  /** It is a submodule that is still open: a commit to choose, not text to merge. */
  submodule?: SubmoduleConflict;
  sides: ConflictSides;
  choices: ConflictChoices;
  more: (path: string) => readonly MenuEntry[];
  /** It was to be marked as resolved, but has conflicts marked still. */
  asked?: ConflictsLeft;
  onMarkAnyway: () => void;
  onAnswered: () => void;
}) {
  const { path, settled, changedSince } = file;
  const slash = path.lastIndexOf('/') + 1;
  const attention = !!settled && (file.marked > 0 || !!changedSince);
  const done = !!settled && !attention;
  const ready = onlyToConfirm(file);
  const gone = settled === 'removed' || (!!settled && file.missing === settled);
  // Settled, there is the way back; changed since, it has to be staged once more.
  const canReopen = !!settled && !changedSince;
  const text = settled
    ? `${settledText(file, sides)}${changedSince ? ', changed since' : ''}`
    : openText(file, sides);
  const entries = () => resolveEntries(file, submodule, sides, choices);
  const [action, tip] = submodule
    ? [choices.compare, 'Compare the commits of the two sides']
    : settled || file.missing || file.binary
      ? [choices.openFile, 'Open the file']
      : [
          choices.openEditor,
          `Resolve in the 3-way merge editor: ${sides.currentTitle.toLowerCase()} and ${sides.incomingTitle.toLowerCase()}, side by side`,
        ];
  return (
    <li
      className={styles.row}
      data-path={path}
      data-settled={settled}
      data-asked={asked ? '' : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        const reopen: MenuEntry = {
          id: 'reopen',
          icon: 'refresh',
          label: 'Bring back the conflicts',
          onSelect: choices.reopen,
        };
        openMenu(pointOf(event), [
          { kind: 'title', label: path },
          ...(canReopen ? [reopen] : entries()),
          { kind: 'separator' },
          ...more(path),
        ]);
      }}
    >
      <Icon
        name={file.submodule ? 'file-submodule' : done ? 'pass' : ready ? 'circle-large' : 'warning'}
        className={done ? styles.settled : ready ? styles.ready : styles.open}
      />
      <button
        type="button"
        id={id}
        className={styles.file}
        data-conflict-file
        aria-label={pathLabel(path)}
        disabled={
          (!!file.submodule && (!submodule?.ours || !submodule.theirs)) || gone || file.missing === 'both'
        }
        title={`${pathLabel(path)}\n${tip}`}
        onClick={(event) => again(event) || action()}
      >
        {inlinePath(path.slice(slash))}
      </button>
      {slash > 0 ? (
        // (Part of the button's name already.)
        <span className={styles.dir} title={pathLabel(path)} aria-hidden>
          {inlinePath(path.slice(0, slash - 1))}
        </span>
      ) : null}
      {asked ? (
        <ConflictsLeftQuestion
          file={asked}
          inRow
          onOpen={() => {
            onAnswered();
            choices.openFile();
          }}
          onMark={onMarkAnyway}
          onCancel={() => {
            // The button comes back: the focus goes to it.
            const row = document.activeElement?.closest('li');
            flushSync(onAnswered);
            row?.querySelector<HTMLElement>('[data-act]')?.focus();
          }}
        />
      ) : (
        <>
          {submodule ? (
            <span className={styles.commits}>
              {shortSha(submodule.ours) || 'removed'}
              <Icon name="arrow-both" className={styles.between} />
              <span className="visually-hidden"> and </span>
              {shortSha(submodule.theirs) || 'removed'}
            </span>
          ) : (
            <span className={attention ? styles.attention : styles.state} title={text}>
              {text}
            </span>
          )}
          {canReopen ? (
            <button
              key="reopen"
              type="button"
              className={styles.back}
              data-act="reopen"
              aria-describedby={id}
              title={`Bring the conflict back as git left it${
                settled === 'edited' && !file.submodule
                  ? '; the file as it is now is kept beside it, as .orig'
                  : ''
              }`}
              onClick={(event) => again(event) || choices.reopen()}
            >
              Reopen
            </button>
          ) : (
            <button
              key="resolve"
              type="button"
              className={styles.resolve}
              data-act="resolve"
              data-lf-opener="row"
              aria-haspopup="menu"
              aria-describedby={id}
              onClick={(event) =>
                again(event) || openMenu(event.currentTarget, [{ kind: 'title', label: path }, ...entries()])
              }
            >
              Resolve <Icon name="chevron-down" />
            </button>
          )}
        </>
      )}
    </li>
  );
}
