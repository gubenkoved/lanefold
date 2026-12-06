import { computePosition, flip, offset, shift } from '@floating-ui/dom';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { RefInfo } from '../../../shared/models';
import { Icon } from '../../components/Icon';
import { SyncCount } from '../../components/SyncCount';
import { absoluteTime, relativeLong } from '../../graph/format';
import type { PillTarget, StashMark } from '../../graph/GraphView';
import type { CardHold } from './graphHover';
import { TagCard } from './TagCard';
import { upstreamText } from './upstreams';
import styles from './PillCard.module.css';

/**
 * The card by a pill of the graph, for what it stands for: a branch, a remote-tracking branch, a
 * tag (its own card), a detached HEAD, the pills "+N" stands for, or the stashes made on a commit.
 */
export function PillCard({
  pill,
  rect,
  hold,
  refs,
  repoIdOf,
}: {
  pill: PillTarget;
  rect: DOMRect;
  hold?: CardHold;
  /** The repository's refs: which local branches track a remote one. */
  refs?: readonly RefInfo[];
  /** The repository a tag is read from. */
  repoIdOf: (ref: RefInfo) => string;
}) {
  if (pill.kind === 'ref' && pill.ref.kind === 'tag')
    return <TagCard repoId={repoIdOf(pill.ref)} tag={pill.ref} rect={rect} hold={hold} />;
  return (
    <Card rect={rect} hold={hold}>
      {pill.kind === 'ref' ? (
        <BranchSummary branch={pill.ref} upstream={pill.upstream} refs={refs} />
      ) : pill.kind === 'head' ? (
        <DetachedHead />
      ) : pill.kind === 'more' ? (
        <MorePills pills={pill.pills} />
      ) : (
        <Stashes stash={pill.stash} />
      )}
    </Card>
  );
}

/** A card below `rect`, kept in the window; with `hold`, it stays while the pointer is on it. */
function Card({ rect, hold, children }: { rect: DOMRect; hold?: CardHold; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ x: number; y: number }>();
  useLayoutEffect(() => {
    if (!ref.current) return;
    void computePosition({ getBoundingClientRect: () => rect }, ref.current, {
      strategy: 'fixed',
      placement: 'bottom-start',
      middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
    }).then(({ x, y }) => setPosition({ x, y }));
  }, [rect]);
  return (
    <div
      ref={ref}
      className={`${styles.card} ${hold ? styles.held : ''}`}
      role="tooltip"
      {...hold}
      style={{
        left: position?.x ?? -9999,
        top: position?.y ?? -9999,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      {children}
    </div>
  );
}

function Head({ icon, name, kind }: { icon: string; name: string; kind: string }) {
  return (
    <div className={styles.head}>
      <Icon name={icon} />
      <strong className={styles.name}>{name}</strong>
      <span className={styles.kind}>{kind}</span>
    </div>
  );
}

const commits = (count: number) => `${count} commit${count === 1 ? '' : 's'}`;

/**
 * A branch: local (with how it stands with its upstream, `upstream` when the pill stands for that
 * one too) or remote-tracking (with the local branches that track it), and its last commit's date.
 */
function BranchSummary({
  branch,
  upstream,
  refs,
}: {
  branch: RefInfo;
  upstream?: RefInfo;
  refs?: readonly RefInfo[];
}) {
  const ahead = branch.ahead ?? 0;
  const behind = branch.behind ?? 0;
  const trackedBy =
    branch.kind === 'remote'
      ? (refs ?? []).filter((ref) => ref.kind === 'branch' && ref.upstream === branch.short)
      : [];
  return (
    <div className={styles.summary}>
      {branch.kind === 'remote' ? (
        <Head icon="cloud" name={branch.short} kind="remote-tracking branch" />
      ) : (
        <Head
          icon={branch.isHead ? 'check' : 'git-branch'}
          name={branch.short}
          kind={branch.isHead ? 'current branch' : 'local branch'}
        />
      )}
      {branch.kind === 'remote' ? (
        <>
          <div className={styles.line}>
            <Icon name="cloud" />
            <span>
              {branch.remote
                ? `Where ${branch.remote} had it at the last fetch`
                : 'Where its remote had it at the last fetch'}
            </span>
          </div>
          {trackedBy.length > 0 ? (
            <div className={styles.line}>
              <Icon name="git-branch" />
              <span>
                Tracked by <strong>{trackedBy.map((ref) => ref.short).join(', ')}</strong>
              </span>
            </div>
          ) : null}
        </>
      ) : !branch.upstream ? (
        <div className={styles.line}>
          <Icon name="circle-slash" />
          <span>Local only: it tracks no remote branch</span>
        </div>
      ) : branch.gone ? (
        <div className={styles.line}>
          <Icon name="warning" className={styles.warning} />
          <span>
            Tracks <strong>{branch.upstream}</strong>, which is gone from its remote
          </span>
        </div>
      ) : (
        <div className={styles.line}>
          <Icon name="cloud" />
          <span>
            {upstream || (!ahead && !behind) ? 'In sync with ' : 'Tracks '}
            <strong>{branch.upstream}</strong>
          </span>
          {ahead ? (
            <span className={styles.sync}>
              <SyncCount direction="up" count={ahead} title={`${commits(ahead)} to push`} />
              <span aria-hidden="true">to push</span>
            </span>
          ) : null}
          {behind ? (
            <span className={styles.sync}>
              <SyncCount direction="down" count={behind} title={`${commits(behind)} to pull`} />
              <span aria-hidden="true">to pull</span>
            </span>
          ) : null}
        </div>
      )}
      {branch.date ? (
        <div className={styles.muted}>
          Last commit {relativeLong(branch.date)} · {absoluteTime(branch.date)}
        </div>
      ) : null}
    </div>
  );
}

function DetachedHead() {
  return (
    <div className={styles.summary}>
      <Head icon="git-commit" name="HEAD" kind="detached" />
      <div className={styles.plain}>
        No branch is checked out: HEAD is this commit itself. Commits made here belong to no branch until one
        is made for them.
      </div>
    </div>
  );
}

/** The pills that did not fit on the row, each in a line. */
function MorePills({ pills }: { pills: readonly PillTarget[] }) {
  return (
    <ul className={styles.list} aria-label="More refs on this commit">
      {pills.map((pill) =>
        pill.kind === 'ref' ? (
          <li key={pill.ref.name} className={styles.item}>
            <Icon
              name={
                pill.ref.kind === 'tag'
                  ? 'tag'
                  : pill.ref.kind === 'remote'
                    ? 'cloud'
                    : pill.ref.isHead
                      ? 'check'
                      : 'git-branch'
              }
            />
            <strong className={styles.name}>{pill.ref.short}</strong>
            <span className={styles.kind}>{refStanding(pill.ref, pill.upstream)}</span>
          </li>
        ) : pill.kind === 'head' ? (
          <li key="head" className={styles.item}>
            <Icon name="git-commit" />
            <strong className={styles.name}>HEAD</strong>
            <span className={styles.kind}>detached</span>
          </li>
        ) : null,
      )}
    </ul>
  );
}

/** What a ref is, or how it stands, in a few words. */
function refStanding(ref: RefInfo, upstream: RefInfo | undefined): string {
  if (ref.kind === 'tag') return ref.annotated ? 'annotated tag' : 'tag';
  if (ref.kind === 'remote') return 'remote-tracking branch';
  if (upstream) return `in sync with ${upstream.short}`;
  return upstreamText(ref) ?? 'local only';
}

/** The stashes made on a commit: the heading, then a line for each. */
function Stashes({ stash }: { stash: StashMark }) {
  const [heading, ...lines] = stash.title.split('\n');
  return (
    <div className={styles.summary}>
      <div className={styles.head}>
        <Icon name="git-stash" />
        <strong className={styles.name}>{heading}</strong>
      </div>
      <ul className={styles.list}>
        {lines.map((line, index) => (
          <li key={index} className={styles.plain}>
            {line}
          </li>
        ))}
      </ul>
      <div className={styles.muted}>
        A click shows the newest in the Stashes tab; a right click, their menu.
      </div>
    </div>
  );
}
