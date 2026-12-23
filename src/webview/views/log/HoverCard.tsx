import { useMemo } from 'react';
import type { CommitDetails } from '../../../shared/models';
import { useGraphColumns } from '../../graph/columnMenus';
import { absoluteTime, committedByOther, isWorkingTreeSha, relativeLong, shortSha } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { fetchCommitDetails, useQuery } from '../../state/queries';
import { totals } from './FileList';
import type { CardHold, HoverTarget } from './graphHover';
import { Avatar, RefPills } from './parts';
import { SignatureLine } from './Signature';
import { useCardPosition } from './useCardPosition';
import styles from './HoverCard.module.css';

const BODY_LINES = 8;

/** Commit summary shown while the pointer rests on a graph row. */
export function HoverCard({
  repoId,
  model,
  target,
  repository,
  hold,
}: {
  repoId: string;
  model: LogModel;
  target: HoverTarget;
  /** The commit's repository, named in a log of several. */
  repository?: { readonly name: string; readonly color: string };
  /** Keeps the card while the pointer is on it. */
  hold?: CardHold;
}) {
  const host = useHost();
  const sha = target.row < model.rowCount ? model.sha(target.row) : undefined;
  const meta = sha ? model.metaOf(sha) : undefined;
  const details = useQuery<CommitDetails>(sha && meta ? `${repoId}:${sha}` : undefined, () =>
    fetchCommitDetails(host.rpc, repoId, sha!),
  );

  const off = useGraphColumns((state) => state.columns.hidden);

  const { rect } = target;
  const anchor = useMemo(
    () => new DOMRect(rect.left + Math.min(72, rect.width / 4), rect.top, 0, rect.height),
    [rect],
  );
  const ref = useCardPosition(anchor, 4);

  if (!sha || !meta || isWorkingTreeSha(sha)) return null;
  const current = details.data?.sha === sha ? details.data : undefined;
  const bodyLines = current?.body.split('\n') ?? [];
  const body = bodyLines.slice(0, BODY_LINES).join('\n').trim();
  const refs = model.refsAt(target.row) ?? [];
  const stats = current ? totals(current.files) : undefined;
  const committedApart = committedByOther(meta) || meta.committerTime !== meta.authorTime;

  return (
    <div ref={ref} className={`${styles.card} ${hold ? styles.held : ''}`} role="tooltip" {...hold}>
      {repository ? (
        <div className={styles.repository}>
          <span className={styles.repositoryDot} style={{ background: repository.color }} />
          {repository.name}
        </div>
      ) : null}
      <div className={styles.subject}>{meta.subject}</div>
      {body ? (
        <pre className={styles.body}>
          {body}
          {bodyLines.length > BODY_LINES ? '\n…' : ''}
        </pre>
      ) : null}
      <div className={styles.meta}>
        <Avatar name={meta.author} email={meta.authorEmail} size={18} />
        <span className={styles.author}>{meta.author}</span>
        <span className={styles.muted}>
          {relativeLong(meta.authorTime)} · {absoluteTime(meta.authorTime)}
        </span>
      </div>
      {/* What the columns switched on show in short, in full: no tooltip says it besides the card. */}
      {committedApart && !(off.includes('committer') && off.includes('committed')) ? (
        <div className={styles.meta}>
          <Avatar name={meta.committer} email={meta.committerEmail} size={18} />
          <span className={styles.muted}>
            committed by {meta.committer} · {relativeLong(meta.committerTime)} ·{' '}
            {absoluteTime(meta.committerTime)}
          </span>
        </div>
      ) : null}
      {meta.signed && !off.includes('signature') ? (
        <SignatureLine repoId={repoId} kind="commit" object={sha} />
      ) : null}
      <div className={styles.footer}>
        <span className={styles.sha}>{shortSha(sha, 10)}</span>
        {stats ? (
          <span className={styles.muted}>
            {current!.files.length} file{current!.files.length === 1 ? '' : 's'}
            <span className={styles.plus}> +{stats.additions}</span>
            <span className={styles.minus}> −{stats.deletions}</span>
          </span>
        ) : null}
        {meta.parents.length > 1 ? <span className={styles.muted}>merge</span> : null}
      </div>
      {refs.length > 0 ? <RefPills refs={refs} /> : null}
    </div>
  );
}
