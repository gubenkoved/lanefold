import { useMemo } from 'react';
import type { CommitDetails } from '../../../shared/models';
import { Marked } from '../../components/Marked';
import { useGraphColumns } from '../../graph/columnMenus';
import { absoluteTime, committedByOther, isWorkingTreeSha, relativeLong, shortSha } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';
import type { FoundCommits } from '../../graph/searchMarks';
import { useHost } from '../../hostContext';
import { fetchCommitDetails, useQuery } from '../../state/queries';
import { totals } from './FileList';
import type { CardHold, HoverTarget } from './graphHover';
import { Avatar, RefPills } from './parts';
import { SignatureLine } from './Signature';
import { useCardPosition } from './useCardPosition';
import styles from './HoverCard.module.css';

const BODY_LINES = 8;

/** Commit summary shown while the pointer rests on a commit's message, or on the graph beside it. */
export function HoverCard({
  repoId,
  model,
  target,
  repository,
  search,
  hold,
}: {
  repoId: string;
  model: LogModel;
  target: HoverTarget;
  /** The commit's repository, named in a log of several. */
  repository?: { readonly name: string; readonly color: string };
  /** What the log's search found: a commit it found shows where. */
  search?: FoundCommits;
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

  // Beside the pointer, clear of its arrow, with the top edge at the pointer's height.
  const ref = useCardPosition(target.rect, 16, 'right-start');

  const current = details.data?.sha === sha ? details.data : undefined;
  const found = sha && search?.shas.has(sha) ? search.marks.matcher : undefined;
  const body = useMemo(() => {
    const lines = current?.body.split('\n') ?? [];
    // The lines around what a search matched, where the first ones do not have it.
    const at = found ? lines.findIndex((line) => found.message(line).length > 0) : -1;
    const from = at < BODY_LINES ? 0 : Math.min(at - 2, lines.length - BODY_LINES);
    const text = lines
      .slice(from, from + BODY_LINES)
      .join('\n')
      .trim();
    return {
      text,
      marks: found?.message(text),
      before: from > 0 ? '…\n' : '',
      after: from + BODY_LINES < lines.length ? '\n…' : '',
    };
  }, [current, found]);

  if (!sha || !meta || isWorkingTreeSha(sha)) return null;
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
      <div className={styles.subject}>
        <Marked text={meta.subject} marks={found?.message(meta.subject)} />
      </div>
      {body.text ? (
        <pre className={styles.body}>
          {body.before}
          <Marked text={body.text} marks={body.marks} />
          {body.after}
        </pre>
      ) : null}
      <div className={styles.meta}>
        <Avatar name={meta.author} email={meta.authorEmail} size={18} />
        <span className={styles.author}>
          <Marked text={meta.author} marks={found?.author(meta.author, meta.authorEmail).name} />
        </span>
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
        <span className={styles.sha}>
          <Marked text={shortSha(sha, 10)} marks={found?.hash(sha)} />
        </span>
        {stats ? (
          <span className={styles.muted}>
            {current!.files.length} file{current!.files.length === 1 ? '' : 's'}
            <span className={styles.plus}> +{stats.additions}</span>
            <span className={styles.minus}> −{stats.deletions}</span>
          </span>
        ) : null}
        {meta.parents.length > 1 ? <span className={styles.muted}>merge</span> : null}
      </div>
      {refs.length > 0 ? <RefPills refs={refs} matches={found?.ref} /> : null}
    </div>
  );
}
