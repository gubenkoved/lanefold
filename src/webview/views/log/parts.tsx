import { Fragment, useMemo, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { linkMessage, type Autolink, type CodeHost } from '../../../shared/codeHosts';
import type { RefInfo } from '../../../shared/models';
import { within, type SearchMatcher, type Span } from '../../../shared/searchMatch';
import { Count } from '../../components/Count';
import { Icon } from '../../components/Icon';
import { Marked } from '../../components/Marked';
import { pointOf, type MenuPoint } from '../../components/Menu';
import { useRadioGroup } from '../../components/radioGroup';
import type { SegmentOption } from '../../components/Segmented';
import { toast } from '../../components/Toast';
import { initials, shortSha, stringHash } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';
import { avatarColor } from '../../graph/palette';
import { laneColor } from '../../graph/repoColors';
import { useHost } from '../../hostContext';
import { openLink } from '../../state/codeHosts';
import { copyText } from '../../state/queries';
import { usePalette, useThemeKind } from '../../state/theme';
import styles from './parts.module.css';

const noop = () => () => undefined;
const NO_MARKS: readonly Span[] = [];

/** Re-renders when the model changes (rows streamed in, metadata loaded). */
export function useModelVersion(model: LogModel | undefined): number {
  return useSyncExternalStore(
    model ? (listener) => model.subscribe(listener) : noop,
    () => model?.version ?? 0,
  );
}

/** Re-renders only when the model's loading phase changes. */
export function useModelPhase(model: LogModel | undefined): LogModel['phase'] | undefined {
  return useSyncExternalStore(model ? (listener) => model.subscribe(listener) : noop, () => model?.phase);
}

export function Avatar({ name, email, size = 20 }: { name: string; email: string; size?: number }) {
  const kind = useThemeKind();
  return (
    <span
      className={styles.avatar}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.42),
        background: avatarColor(stringHash(email.toLowerCase()), kind),
      }}
      title={`${name} <${email}>`}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export async function copyWithToast(text: string, what: string): Promise<void> {
  if (await copyText(text))
    toast(`Copied ${what}`, { kind: 'success', detail: text.length > 80 ? undefined : text });
  else toast(`Could not copy ${what}`, { kind: 'error' });
}

/**
 * A commit message (or part of one) with its web addresses and issue references as links: they
 * read as the text around them until pointed at. `host`: whose issues `#12` names; `marks`: what
 * a search matched in it.
 */
export function MessageText({
  text,
  host,
  autolinks,
  marks = NO_MARKS,
}: {
  text: string;
  host: CodeHost | undefined;
  autolinks: readonly Autolink[];
  marks?: readonly Span[];
}) {
  const { rpc } = useHost();
  const parts = useMemo(() => {
    const linked = [];
    let at = 0;
    for (const part of linkMessage(text, host, autolinks)) {
      linked.push({ ...part, marks: within(marks, at, at + part.text.length) });
      at += part.text.length;
    }
    return linked;
  }, [text, host, autolinks, marks]);
  return parts.map((part, index) =>
    part.url ? (
      <a
        key={index}
        className={styles.messageLink}
        href={part.url}
        title={part.url}
        onClick={(event) => {
          event.preventDefault();
          openLink(rpc, part.url!);
        }}
      >
        <Marked text={part.text} marks={part.marks} />
      </a>
    ) : (
      <Fragment key={index}>
        <Marked text={part.text} marks={part.marks} />
      </Fragment>
    ),
  );
}

/** A commit hash that copies itself on click (`marks`: what a search matched in it). */
export function ShaChip({
  sha,
  length = 8,
  marks,
}: {
  sha: string;
  length?: number;
  marks?: readonly Span[];
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={styles.sha}
      title="Copy commit hash"
      onClick={() => {
        void copyText(sha).then((ok) => {
          if (!ok) return;
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      <span>
        <Marked text={shortSha(sha, length)} marks={marks} />
      </span>
    </button>
  );
}

/** Lane color of a commit in the model (falls back to the muted foreground). */
export function useCommitColor(model: LogModel | undefined, sha: string): string | undefined {
  const palette = usePalette();
  if (!model) return undefined;
  const row = model.rowOf(sha);
  if (row < 0 || row >= model.layout.rowsDone) return undefined;
  return laneColor(palette, model.layout.nodeColor[row] ?? 0);
}

/** A clickable commit reference: lane-colored dot, short hash and subject. */
export function CommitChip({
  model,
  sha,
  subject,
  onClick,
  title,
}: {
  model: LogModel | undefined;
  sha: string;
  subject?: string;
  onClick?: () => void;
  title?: string;
}) {
  const color = useCommitColor(model, sha);
  const text = subject ?? model?.metaOf(sha)?.subject;
  return (
    <button
      type="button"
      className={styles.commitChip}
      onClick={onClick}
      disabled={!onClick}
      title={title ?? (text ? `${shortSha(sha)} ${text}` : sha)}
    >
      <span className={styles.dot} style={{ background: color ?? 'var(--lf-fg-muted)' }} />
      <span className={styles.chipSha}>{shortSha(sha)}</span>
      {text ? <span className={styles.chipSubject}>{text}</span> : null}
    </button>
  );
}

export function RefPills({
  refs,
  matches,
}: {
  refs: readonly RefInfo[];
  /** Marks the one a search named. */
  matches?: SearchMatcher['ref'];
}) {
  if (refs.length === 0) return null;
  return (
    <span className={styles.refs}>
      {refs.map((ref) => (
        <span
          key={ref.name}
          className={[
            styles.ref,
            ref.kind === 'tag' ? styles.refTag : '',
            ref.isHead ? styles.refHead : '',
          ].join(' ')}
          title={ref.name}
        >
          <Icon
            name={
              ref.kind === 'tag'
                ? 'tag'
                : ref.kind === 'remote'
                  ? 'cloud'
                  : ref.isHead
                    ? 'check'
                    : 'git-branch'
            }
          />
          <span className={styles.refText}>
            {matches?.(ref.short) ? <mark>{ref.short}</mark> : ref.short}
          </span>
        </span>
      ))}
    </span>
  );
}

/**
 * What a block shows, one of a few, in place of its title: tabs like the app's own, the chosen one
 * with a line on the edge of the heading. A radio group to the keyboard, as `Segmented` is.
 */
export function SectionTabs<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
}) {
  const radio = useRadioGroup(options, value, onChange);
  return (
    <div className={styles.sectionTabs} role="radiogroup" aria-label={label}>
      {options.map((option, index) => (
        <button key={option.value} {...radio(index)} title={option.title} disabled={option.disabled}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A titled block in the details pane, with optional count and actions. In place of a title,
 * `SectionTabs` choose what the block shows and name it as well: the numbers are then at the end,
 * as right after the last tab they would read as that one's, and no tab moves as they change.
 * Lines git is still counting say so where their numbers will be.
 */
export function Section({
  title,
  count,
  stats,
  actions,
  group,
  onMenu,
  children,
}: {
  title: ReactNode;
  count?: number;
  stats?: { additions: number; deletions: number; uncounted?: boolean };
  actions?: ReactNode;
  /** Which of several lists this is (`data-group`): code can then find it and focus its title. */
  group?: string;
  /** Opens the menu of the whole block: a right click on its heading, or Shift+F10 in it. */
  onMenu?: (at: MenuPoint) => void;
  children: ReactNode;
}) {
  return (
    <section className={styles.section} data-group={group}>
      <header
        className={styles.sectionHeader}
        data-tabs={typeof title === 'string' ? undefined : true}
        onContextMenu={
          onMenu &&
          ((event) => {
            event.preventDefault();
            onMenu({ ...pointOf(event), about: event.currentTarget.parentElement! });
          })
        }
        onKeyDown={
          onMenu &&
          ((event) => {
            if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            onMenu({ x: rect.left + 12, y: rect.bottom, about: event.currentTarget.parentElement! });
          })
        }
      >
        {typeof title === 'string' ? (
          <span className={styles.sectionTitle} data-title tabIndex={group ? -1 : undefined}>
            {title}
          </span>
        ) : (
          title
        )}
        {count !== undefined ? <Count>{count}</Count> : null}
        {stats?.uncounted ? (
          <span className={styles.counting} title="Counting lines…">
            <Icon name="loading" spin />
            <span>Counting lines…</span>
          </span>
        ) : stats && (stats.additions > 0 || stats.deletions > 0) ? (
          <span className={styles.stats}>
            {stats.additions > 0 ? (
              <span className={styles.plus}>+{stats.additions.toLocaleString()}</span>
            ) : null}
            {stats.deletions > 0 ? (
              <span className={styles.minus}>−{stats.deletions.toLocaleString()}</span>
            ) : null}
          </span>
        ) : null}
        {actions ? <div className={styles.sectionActions}>{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** A small text button for section headers ("Open all changes"). */
export function ActionButton({
  icon,
  label,
  onClick,
  disabled,
  primary,
  quiet,
  collapsible,
  title,
}: {
  icon?: string;
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  primary?: boolean;
  /** No box around it: it stands beside the button for what is done most. */
  quiet?: boolean;
  /** Hide the label in a narrow header. A lone action can keep it longer. */
  collapsible?: boolean | 'narrow';
  title?: string;
}) {
  const collapse = collapsible === 'narrow' ? styles.narrow : styles.collapsible;
  return (
    <button
      type="button"
      className={[
        styles.action,
        primary ? styles.primary : '',
        quiet ? styles.quiet : '',
        collapsible && icon ? collapse : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={onClick}
      disabled={disabled}
      title={title ?? label}
      aria-label={label}
    >
      {icon ? <Icon name={icon} /> : null}
      <span>{label}</span>
    </button>
  );
}

export function Notice({ icon = 'info', children }: { icon?: string; children: ReactNode }) {
  return (
    <div className={styles.notice}>
      <Icon name={icon} />
      <span>{children}</span>
    </div>
  );
}

export function LoadingLine({ text = 'Loading…' }: { text?: string }) {
  return (
    <div className={styles.loading}>
      <Icon name="loading" spin /> {text}
    </div>
  );
}

export function ErrorLine({ error }: { error: string }) {
  return (
    <div className={styles.error}>
      <Icon name="error" /> {error}
    </div>
  );
}
