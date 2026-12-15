import { computePosition, flip, offset, shift, type Placement } from '@floating-ui/dom';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { RefInfo, TagDetails, TagRemoteInfo } from '../../../shared/models';
import { names } from '../../../shared/tagMarks';
import type { HostRpc } from '../../bridge/host';
import { Icon } from '../../components/Icon';
import { absoluteTime, relativeLong, shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { useQuery, type QueryState } from '../../state/queries';
import type { CardHold } from './graphHover';
import { Avatar } from './parts';
import { SignatureLine } from './Signature';
import styles from './TagCard.module.css';

/** Lines of a tag's message a hover shows, and a commit's details before "Show all". */
const CARD_LINES = 8;
const NOTE_LINES = 10;

/**
 * Tags as the views name them, numbered: a tag's details are read once for each (a view that
 * reads its refs again names the tags anew, and one moved or made again meanwhile is read again).
 */
const refIds = new WeakMap<RefInfo, number>();
let lastRefId = 0;
const details = new WeakMap<RefInfo, Promise<TagDetails>>();

function refId(ref: RefInfo): number {
  let id = refIds.get(ref);
  if (id === undefined) refIds.set(ref, (id = ++lastRefId));
  return id;
}

/** A tag's name as its repository has it (a log of several repositories labels its pills). */
function tagName(tag: RefInfo): string {
  return tag.name.startsWith('refs/tags/') ? tag.name.slice('refs/tags/'.length) : tag.short;
}

function fetchTagDetails(rpc: HostRpc, repoId: string, tag: RefInfo): Promise<TagDetails> {
  let known = details.get(tag);
  if (!known) {
    known = rpc.call('tag.details', { repoId, name: tagName(tag) });
    details.set(tag, known);
    known.catch(() => details.delete(tag));
  }
  return known;
}

/**
 * What an annotated tag says about itself (its tagger, date and message), and what the remotes
 * have of a tag, asked for when the tag is looked at. A lightweight tag the remotes' tags say
 * nothing of (none's are known) has nothing to read: the host is not asked.
 */
export function useTagDetails(repoId: string, tag: RefInfo | undefined): QueryState<TagDetails> {
  const { rpc } = useHost();
  return useQuery<TagDetails>(
    tag && (tag.annotated || tag.remotes) ? `${repoId}\0${refId(tag)}` : undefined,
    () => fetchTagDetails(rpc, repoId, tag!),
  );
}

/**
 * Where a tag is, of the remotes whose tags are known, and as of when: in one line when no remote
 * has it (made here, not pushed); else a line for each remote.
 */
function TagRemotes({ name, remotes }: { name: string; remotes: readonly TagRemoteInfo[] }) {
  const asOf = (at: number) => (
    <span className={styles.muted} title={absoluteTime(at / 1000)}>
      as of {relativeLong(at / 1000)}
    </span>
  );
  if (remotes.every((remote) => remote.has === 'none' && !remote.stale)) {
    const shown = remotes.map((remote) => remote.remote);
    return (
      <div className={styles.remotes}>
        <div className={styles.remote}>
          <Icon name="arrow-up" className={styles.onlyHere} />
          <span>
            {shown.length === 1
              ? `Only here: not on ${shown[0]} yet`
              : `Only here: on none of ${names(shown)}`}
          </span>
          {asOf(Math.min(...remotes.map((remote) => remote.at!)))}
        </div>
      </div>
    );
  }
  return (
    <div className={styles.remotes}>
      {remotes.map((remote) => (
        <div key={remote.remote} className={styles.remote}>
          {remote.has === 'unknown' ? (
            <span>
              {remote.remote} · {remote.stale ? 'Check failed' : 'Not checked'}
            </span>
          ) : remote.has === 'same' ? (
            <>
              <Icon name="cloud" />
              <span>On {remote.remote}</span>
            </>
          ) : remote.has === 'other' ? (
            <>
              <Icon name="warning" className={styles.differs} />
              <span>
                {remote.remote} has another {name}
                {remote.commit ? `, on ${shortSha(remote.commit)}` : ''}
              </span>
            </>
          ) : (
            <>
              <Icon name="circle-slash" />
              <span>Not on {remote.remote}</span>
            </>
          )}
          {remote.at !== undefined ? asOf(remote.at) : null}
          {remote.stale && remote.at !== undefined ? (
            <span className={styles.differs}>Last check failed</span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** A message's first `limit` lines (trailing blank lines dropped), and how many lines it has. */
function clip(message: string, limit: number): { readonly text: string; readonly lines: number } {
  const lines = message.trimEnd().split('\n');
  return { text: lines.slice(0, limit).join('\n'), lines: lines.length };
}

/** What a lightweight tag is, where one is named. */
const LIGHTWEIGHT = 'A name for this commit: it has no message or tagger of its own.';

/**
 * What a tag is and says: annotated or lightweight; for an annotated one, who tagged, when, the
 * message, and what its signature is worth if it has one. `lines`: how much of the message shows. In a pane
 * (`inPane`, not a hover) the rest is offered, and a lightweight tag takes one line.
 */
export function TagSummary({
  repoId,
  tag,
  lines,
  inPane,
}: {
  repoId: string;
  tag: RefInfo;
  lines: number;
  inPane?: boolean;
}) {
  const query = useTagDetails(repoId, tag);
  const [all, setAll] = useState(false);
  const data = query.data?.annotated && query.data.name === tagName(tag) ? query.data : undefined;
  const remotes = query.data?.name === tagName(tag) ? query.data.remotes : undefined;
  const message = data?.message ? clip(data.message, all ? Infinity : lines) : undefined;
  // The tag's own date, known before its details are (an annotated tag's ref carries it).
  const time = data?.time ?? (tag.annotated ? tag.date : undefined);
  return (
    <div className={styles.tag}>
      <div className={styles.head}>
        <Icon name="tag" />
        <strong className={styles.name}>{tag.short}</strong>
        <span className={styles.kind} title={tag.annotated || !inPane ? undefined : LIGHTWEIGHT}>
          {tag.annotated ? 'annotated tag' : 'lightweight tag'}
        </span>
      </div>
      {!tag.annotated ? (
        inPane ? null : (
          <div className={styles.plain}>{LIGHTWEIGHT}</div>
        )
      ) : (
        <>
          <div className={styles.tagger}>
            {data?.tagger !== undefined ? (
              <>
                <Avatar name={data.tagger} email={data.taggerEmail ?? ''} size={18} />
                <strong className={styles.person}>{data.tagger || data.taggerEmail}</strong>
              </>
            ) : null}
            {time !== undefined ? (
              <span className={styles.muted} title={absoluteTime(time)}>
                tagged {relativeLong(time)}
              </span>
            ) : null}
            {!data && !query.error ? (
              <span className={styles.muted}>
                <Icon name="loading" spin /> Reading the tag…
              </span>
            ) : null}
          </div>
          {data?.signed && data.object ? (
            <SignatureLine repoId={repoId} kind="tag" object={data.object} />
          ) : null}
          {query.error && !data ? (
            <div className={styles.plain}>
              <Icon name="error" /> Its message could not be read: {query.error}
            </div>
          ) : null}
          {message?.text ? (
            <pre className={styles.message}>
              {message.text}
              {message.lines > lines && !inPane ? '\n…' : ''}
            </pre>
          ) : data ? (
            <div className={styles.plain}>It has no message.</div>
          ) : null}
          {inPane && message && message.lines > lines ? (
            <button type="button" className={styles.more} aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show less' : `Show all ${message.lines} lines`}
            </button>
          ) : null}
        </>
      )}
      {remotes && remotes.length > 0 ? <TagRemotes name={tagName(tag)} remotes={remotes} /> : null}
    </div>
  );
}

/** Where a tag is pointed at: the pill or row it is shown for. */
export interface TagHoverTarget {
  readonly tag: RefInfo;
  readonly rect: DOMRect;
}

/** A tag's details beside its pill or row, while the pointer (or the keyboard) rests on it. */
export function TagCard({
  repoId,
  tag,
  rect,
  placement = 'bottom-start',
  id,
  hold,
}: TagHoverTarget & {
  repoId: string;
  placement?: Placement;
  /** For `aria-describedby` on what the card describes. */
  id?: string;
  /** Keeps the card while the pointer is on it (shown from the graph). */
  hold?: CardHold;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ x: number; y: number }>();
  const query = useTagDetails(repoId, tag);
  useLayoutEffect(() => {
    if (!ref.current) return;
    void computePosition({ getBoundingClientRect: () => rect }, ref.current, {
      strategy: 'fixed',
      placement,
      middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
    }).then(({ x, y }) => setPosition({ x, y }));
    // Placed again once the details are in: the card grows.
  }, [rect, placement, query.data, query.error]);
  return (
    <div
      ref={ref}
      id={id}
      className={`${styles.card} ${hold ? styles.held : ''}`}
      role="tooltip"
      {...hold}
      style={{
        left: position?.x ?? -9999,
        top: position?.y ?? -9999,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <TagSummary repoId={repoId} tag={tag} lines={CARD_LINES} />
    </div>
  );
}

/** How long the pointer or the keyboard rests on a tag before its card shows. */
const REST_MS = 500;

/**
 * A card for the tag the pointer or the keyboard rests on, in a list of refs: `rest` when it
 * arrives at one (an element to place the card by; `pointer`: it is the pointer that did),
 * `leave` when it goes. `hide` takes the card away where it no longer is by its tag (the list
 * scrolled): one that was about to show still does, where the tag is then.
 */
export function useTagHover(): {
  readonly target: TagHoverTarget | undefined;
  readonly id: string;
  readonly rest: (tag: RefInfo, element: Element | null, pointer?: boolean) => void;
  readonly leave: () => void;
  readonly hide: () => void;
} {
  const [target, setTarget] = useState<TagHoverTarget>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  useEffect(() => () => clearTimeout(timer.current), []);
  const hide = useCallback(() => setTarget(undefined), []);
  const leave = useCallback(() => {
    clearTimeout(timer.current);
    setTarget(undefined);
  }, []);
  const rest = useCallback((tag: RefInfo, element: Element | null, pointer = false) => {
    clearTimeout(timer.current);
    // Still on the tag whose card shows (the pointer came to where the keyboard was): it stays.
    setTarget((current) => (element && current?.tag === tag ? current : undefined));
    if (!element) return;
    timer.current = setTimeout(() => {
      // The list may have scrolled meanwhile: the pointer must still be on the tag it came to.
      if (!element.isConnected || (pointer && !element.matches(':hover'))) return;
      setTarget({ tag, rect: element.getBoundingClientRect() });
    }, REST_MS);
  }, []);
  return { target, id, rest, leave, hide };
}

/**
 * The tags at a commit, each with what it says, where the commit's details list its refs. Tags
 * of another repository on the same commit (a log of several) are told in that one's own rows.
 */
export function TagNotes({ repoId, refs }: { repoId: string; refs: readonly RefInfo[] }) {
  const tags = refs.filter((ref) => ref.kind === 'tag' && ref.short === tagName(ref));
  if (tags.length === 0) return null;
  return (
    <ul className={styles.notes} aria-label="Tags at this commit">
      {tags.map((tag) => (
        <li key={tag.name} className={styles.note}>
          <TagSummary repoId={repoId} tag={tag} lines={NOTE_LINES} inPane />
        </li>
      ))}
    </ul>
  );
}
