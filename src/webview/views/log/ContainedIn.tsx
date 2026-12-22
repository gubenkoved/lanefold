import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { RefInfo, RefsSnapshot } from '../../../shared/models';
import { Icon } from '../../components/Icon';
import type { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { useQuery, useRepoVersion } from '../../state/queries';
import { orderBranches } from './viewRefs';
import styles from './ContainedIn.module.css';

/** Pills listed per kind before the rest fold into "N more". */
const FIRST = 6;
/** How long (ms) a commit stays selected before git is asked: stepping through commits asks nothing. */
const SETTLE_MS = 150;
const CACHE_SIZE = 200;

const REF_ICONS = { head: 'check', branch: 'git-branch', remote: 'cloud', tag: 'tag' } as const;

/** Answers per commit, valid while the refs they were read with are the view's refs. */
const cache = new Map<string, { readonly refs: RefsSnapshot; readonly containing: readonly RefInfo[] }>();

function remember(key: string, refs: RefsSnapshot, containing: readonly RefInfo[]): void {
  cache.delete(key);
  cache.set(key, { refs, containing });
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
}

function settle(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, SETTLE_MS);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function Pills({
  label,
  refs,
  onReveal,
  firstTitle,
}: {
  label: string;
  refs: readonly RefInfo[];
  onReveal: (sha: string) => void;
  /** The first pill's tooltip, when it means something more than its name. */
  firstTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? refs : refs.slice(0, FIRST);
  return (
    <>
      <dt className={styles.label}>
        {label}
        <span className={styles.count}>{refs.length.toLocaleString()}</span>
      </dt>
      <dd className={styles.refs}>
        {shown.map((ref, index) => (
          <button
            key={ref.name}
            type="button"
            className={styles.ref}
            data-kind={ref.isHead ? 'head' : ref.kind}
            title={index === 0 && firstTitle ? `${ref.short}: ${firstTitle}` : `Go to ${ref.short}`}
            aria-label={`Go to ${ref.short}`}
            onClick={() => onReveal(ref.target)}
          >
            <Icon name={REF_ICONS[ref.isHead ? 'head' : ref.kind]} />
            <span className={styles.refText}>{ref.short}</span>
          </button>
        ))}
        {refs.length > FIRST ? (
          <button type="button" className={styles.more} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Fewer' : `${(refs.length - FIRST).toLocaleString()} more`}
          </button>
        ) : null}
      </dd>
    </>
  );
}

/** The refs known to contain a commit, without asking git (undefined: not known for these refs). */
export function knownContainment(
  repoId: string,
  sha: string,
  refs: RefsSnapshot,
): readonly RefInfo[] | undefined {
  const known = cache.get(`${repoId}\0${sha}`);
  return known?.refs === refs ? known.containing : undefined;
}

/** The refs that contain a commit, once git has said (see {@link useContainedIn}). */
export interface Containment {
  readonly containing?: readonly RefInfo[];
  readonly error?: string;
}

/**
 * The branches, remote branches and tags whose history holds a commit. git is asked once the
 * selection settles, and answers are kept while the view's refs stay as they were.
 */
export function useContainedIn(repoId: string, model: LogModel, sha: string): Containment {
  const host = useHost();
  const version = useRepoVersion(host.rpc, repoId);
  const key = `${repoId}\0${sha}`;
  const snapshot = model.refs;
  const known = cache.get(key);
  const cached = known?.refs === snapshot ? known.containing : undefined;
  const query = useQuery(cached ? undefined : `${key}\0${version}`, async (signal) => {
    await settle(signal);
    const containing = await host.rpc.call('commit.containedIn', { repoId, sha }, { signal });
    remember(key, snapshot, containing);
    return { sha, containing };
  });
  return {
    containing: cached ?? (query.data?.sha === sha ? query.data.containing : undefined),
    error: query.error,
  };
}

/**
 * The branches, remote branches and tags whose history holds a commit: where a change has got
 * to (merged into the trunk yet? in which release first?). Choosing one goes to its commit.
 */
export function ContainedIn({
  model,
  containment,
  onReveal,
  children,
}: {
  model: LogModel;
  containment: Containment;
  onReveal: (sha: string) => void;
  /** A ref pointing directly at the selected commit. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { containing, error } = containment;
  const group = useRef<HTMLDivElement>(null);
  // In a short pane the first branch can be below the header's scroll edge.
  useLayoutEffect(() => {
    if (open) group.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  // Git returns tags oldest first. Sort the branches only when their names are requested.
  const tags = containing?.filter((ref) => ref.kind === 'tag') ?? [];
  const branchCount = (containing?.length ?? 0) - tags.length;
  const label = [
    branchCount && `${branchCount.toLocaleString()} ${branchCount === 1 ? 'branch' : 'branches'}`,
    tags.length && `${tags.length.toLocaleString()} ${tags.length === 1 ? 'tag' : 'tags'}`,
  ]
    .filter(Boolean)
    .join(', ');
  const status = error
    ? `Could not list branches and tags: ${error}`
    : containing
      ? 'No branches or tags'
      : 'Finding branches and tags…';
  const branches = open && containing ? orderBranches(containing, model.refs.trunk) : [];
  return (
    <div ref={group}>
      <div className={styles.summary}>
        {children}
        {label ? (
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open}
            title={`Contained in ${label}`}
            onClick={() => setOpen(!open)}
          >
            <Icon name={branchCount ? 'git-branch' : 'tag'} />
            <span className={styles.refText}>{label}</span>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} />
          </button>
        ) : (
          <span className={styles.quiet} title={status}>
            <Icon name={error ? 'error' : containing ? 'info' : 'loading'} spin={!containing && !error} />
            <span className={styles.refText}>{status}</span>
          </span>
        )}
      </div>
      {open && label ? (
        <dl className={styles.root} aria-label="Branches and tags that contain this commit">
          {branches.length > 0 ? <Pills label="Branches" refs={branches} onReveal={onReveal} /> : null}
          {tags.length > 0 ? (
            <Pills
              label="Tags"
              refs={tags}
              onReveal={onReveal}
              firstTitle="the oldest tag that contains this commit"
            />
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}
