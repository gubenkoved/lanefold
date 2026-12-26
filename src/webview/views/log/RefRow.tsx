import type { MouseEvent } from 'react';
import type { Span } from '../../../shared/searchMatch';
import { tagMark } from '../../../shared/tagMarks';
import { Count } from '../../components/Count';
import { Icon } from '../../components/Icon';
import { MarkedLine } from '../../components/Marked';
import { SyncCount } from '../../components/SyncCount';
import { goneText } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';
import { runOperation } from '../../state/operations';
import type { Row } from './branchRows';
import { useCommitColor } from './parts';
import { refTitle } from './upstreams';
import type { RefShown } from './viewRefs';
import { treeIndent } from './treeIndent';
import styles from './BranchesPane.module.css';

/*
 * A branch, remote branch or tag in the branches pane, and a folder of them. Two things are told
 * apart: being chosen (the row's background), which is what a menu or key acts on, and being
 * shown in the view (the eye, the name's color).
 */

/** What a click on a row's eye does, for this many branches. */
export interface EyeState extends RefShown {
  /** How many it shows or hides: every branch chosen, when the row is one of them. */
  readonly count: number;
  /** The view's own choice was overridden here: the eye stays in sight. */
  readonly stays: boolean;
}

/** A folder's: `showing` of its branches are shown, `apart` of them hidden or added by hand. */
export interface FolderEye extends EyeState {
  readonly showing: number;
  readonly apart: number;
}

/** A button of a row: in sight on the row pointed at or in focus, or always when it says something. */
function RowButton({
  icon,
  label,
  stays,
  on,
  fixed,
  onClick,
}: {
  icon: string;
  label: string;
  stays: boolean;
  on?: boolean;
  fixed?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.rowAction}
      data-stays={stays}
      data-on={on}
      tabIndex={-1}
      aria-label={label}
      aria-disabled={fixed || undefined}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        if (!fixed) onClick();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Icon name={icon} />
    </button>
  );
}

/** Shows or hides what the row stands for. From the keyboard, Space does; the row says "checked". */
function Eye({ eye, onToggle }: { eye: EyeState; onToggle: () => void }) {
  const them = eye.count > 1 ? ` these ${eye.count.toLocaleString()}` : '';
  return (
    <RowButton
      icon={eye.shown ? 'eye' : 'eye-closed'}
      label={eye.fixed ?? `${eye.shown ? 'Hide' : 'Show'}${them} in this view`}
      stays={eye.stays}
      fixed={!!eye.fixed}
      onClick={onToggle}
    />
  );
}

/**
 * A name with the folders it is in ("docs/onboarding"): they are quieter, and in a narrow pane
 * they give way first, so that the end of the name can be read.
 */
function Name({ text, marks }: { text: string; marks?: readonly Span[] }) {
  const slash = marks ? -1 : text.lastIndexOf('/');
  if (slash < 0) return <MarkedLine text={text} marks={marks} />;
  return (
    <span className={styles.path}>
      {/* Read out in one piece, as in MarkedLine. */}
      <span className="visually-hidden">{text}</span>
      {/* A letter and the dots stay, however little room there is (but no gap after a short one). */}
      <span
        className={styles.folders}
        style={{ minWidth: `min(1.6em, ${slash * 0.4}em)` }}
        aria-hidden="true"
      >
        {text.slice(0, slash)}
      </span>
      <span className={styles.last} aria-hidden="true">
        <span className={styles.slash}>/</span>
        {text.slice(slash + 1)}
      </span>
    </span>
  );
}

interface RowProps {
  readonly focused: boolean;
  /** Among the branches chosen: menus, Space and Delete act on all of them. */
  readonly chosen: boolean;
  readonly eye: EyeState;
  readonly onClick: (event: MouseEvent<HTMLElement>) => void;
  readonly onMenu: (event: MouseEvent<HTMLElement>) => void;
  readonly onToggleShown: () => void;
}

export function RefRow({
  row,
  model,
  focused,
  chosen,
  current,
  atSelection,
  eye,
  favorite,
  elsewhere,
  describedBy,
  onClick,
  onMenu,
  onRest,
  onToggleShown,
  onToggleFavorite,
}: RowProps & {
  row: Extract<Row, { type: 'ref' }>;
  model: LogModel | undefined;
  current: boolean;
  /** It is on a commit selected in the graph. */
  atSelection: boolean;
  favorite: boolean;
  /** Checked out in another worktree (its folder). */
  elsewhere?: string;
  /** The card that tells of the row while it shows (a tag's details). */
  describedBy?: string;
  /** A tag's row: the pointer came to rest on it (its element), or left (null). */
  onRest?: (element: Element | null) => void;
  onToggleFavorite: () => void;
}) {
  const { ref } = row;
  const color = useCommitColor(model, ref.target);
  const icon =
    ref.kind === 'tag' ? 'tag' : ref.kind === 'remote' ? 'cloud' : current ? 'check' : 'git-branch';
  // A tag not pushed, or one a remote has another of: the others need no mark.
  const mark = ref.kind === 'tag' ? tagMark(ref) : undefined;
  // Under Favorites the heading says it: the star comes up to take the branch out.
  const underFavorites = row.id.startsWith('favorites:');
  const place = atSelection ? 'on the commit selected in the graph' : undefined;
  return (
    <div
      id={`branch-row-${row.id}`}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-selected={chosen}
      aria-checked={eye.shown}
      aria-current={current || undefined}
      aria-describedby={describedBy}
      aria-description={onRest && !describedBy ? place : undefined}
      className={styles.row}
      data-ref
      data-focused={focused}
      data-shown={eye.shown}
      data-current={current}
      data-at-selection={atSelection || undefined}
      style={{ paddingLeft: treeIndent(row.depth * 12, 23) }}
      // A tag's card says more than a tooltip would.
      title={
        onRest
          ? undefined
          : [refTitle(ref), place, row.again && 'listed again below'].filter(Boolean).join(' · ')
      }
      onPointerEnter={onRest && ((event) => onRest(event.currentTarget))}
      onPointerLeave={onRest && (() => onRest(null))}
      onClick={onClick}
      onDoubleClick={(event) => {
        // With a modifier, two clicks choose twice.
        if (ref.isHead || event.ctrlKey || event.metaKey || event.shiftKey) return;
        void runOperation(
          ref.kind === 'tag'
            ? { kind: 'checkout', target: ref.name, detach: true }
            : { kind: 'checkout', target: ref.short },
        );
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event);
      }}
    >
      <Icon
        name={icon}
        className={styles.refIcon}
        style={color && eye.shown ? { ['--c' as string]: color } : undefined}
      />
      <span className={styles.name}>
        <Name text={row.label} marks={row.marks} />
      </span>
      {elsewhere ? (
        <Icon name="multiple-windows" className={styles.elsewhere} title={`Checked out in ${elsewhere}`} />
      ) : null}
      {ref.gone ? (
        <Icon
          name={ref.unfetched ? 'debug-disconnect' : 'warning'}
          className={ref.unfetched ? styles.elsewhere : styles.gone}
          title={`${ref.upstream} ${goneText(ref)}`}
        />
      ) : null}
      {mark?.kind === 'differs' ? <Icon name="warning" className={styles.gone} title={mark.title} /> : null}
      {mark?.kind === 'onlyHere' ? <SyncCount direction="up" title={mark.title} /> : null}
      {ref.ahead ? (
        <SyncCount
          direction="up"
          count={ref.ahead}
          title={`${ref.ahead} commit${ref.ahead === 1 ? '' : 's'} to push`}
        />
      ) : null}
      {ref.behind ? (
        <SyncCount
          direction="down"
          count={ref.behind}
          title={`${ref.behind} commit${ref.behind === 1 ? '' : 's'} to pull`}
        />
      ) : null}
      <span className={styles.rowActions}>
        <RowButton
          icon={favorite ? 'star-full' : 'star-empty'}
          label={favorite ? 'Remove from favorites' : 'Add to favorites'}
          stays={favorite && !underFavorites}
          on={favorite}
          onClick={onToggleFavorite}
        />
        <Eye eye={eye} onToggle={onToggleShown} />
      </span>
    </div>
  );
}

/** A folder: the branches whose names start with its path. */
export function FolderRow({
  row,
  focused,
  chosen,
  eye,
  onClick,
  onMenu,
  onToggleShown,
}: RowProps & {
  row: Extract<Row, { type: 'folder' }>;
  eye: FolderEye;
}) {
  const total = row.refs.length;
  const some = eye.apart > 0 && eye.apart < total;
  return (
    <div
      id={`branch-row-${row.id}`}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={row.expanded}
      aria-selected={chosen}
      className={styles.folder}
      data-focused={focused}
      data-shown={eye.showing > 0}
      style={{ paddingLeft: treeIndent(row.depth * 12, 6) }}
      title={row.remote ? `${row.remote}/${row.path}` : row.path}
      onClick={onClick}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event);
      }}
    >
      <Icon name={row.expanded ? 'chevron-down' : 'chevron-right'} className={styles.chevron} />
      <Icon name={row.expanded ? 'folder-opened' : 'folder'} className={styles.folderIcon} />
      <span className={styles.name}>
        <Name text={row.label} />
      </span>
      {/* How many it holds; where the view was told otherwise for some, how many it shows. */}
      <Count
        className={styles.count}
        title={some ? `This view shows ${eye.showing} of its ${total} branches` : undefined}
      >
        {some ? `${eye.showing.toLocaleString()} of ${total.toLocaleString()}` : total}
      </Count>
      <span className={styles.rowActions}>
        <Eye eye={eye} onToggle={onToggleShown} />
      </span>
    </div>
  );
}
