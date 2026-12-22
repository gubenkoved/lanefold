import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { displayRev } from '../../../shared/oid';
import type { Operation, OperationPlan, ResetMode } from '../../../shared/operations';
import { DirectionArrow, Icon } from '../../components/Icon';
import { inlinePath, pathLabel } from '../../components/PathText';
import { Segmented } from '../../components/Segmented';
import { editSheet } from '../../state/operations';
import { DisclosureButton, ReviewPaths } from './ReviewDetails';
import { noticeDetail, ReviewNotice } from './ReviewNotice';
import styles from './ResetReview.module.css';

const modes = [
  {
    value: 'soft',
    label: 'Soft',
    title: 'Keep your files. Changes from the commits left behind become staged.',
  },
  { value: 'mixed', label: 'Mixed', title: 'Keep your files. Changes become unstaged.' },
  { value: 'keep', label: 'Keep', title: 'Update files, stopping if local changes would be overwritten.' },
  { value: 'hard', label: 'Hard', title: 'Match the target and discard local changes.' },
] as const;

export function resetAction(mode: ResetMode) {
  return `${modes.find((option) => option.value === mode)!.label} reset`;
}

/** Keep long names out of the action and the mode's layout, including while replanning. */
export function ResetReview({
  operation,
  plan,
  pending,
  error,
  children,
}: {
  operation: Extract<Operation, { kind: 'reset' }>;
  plan?: OperationPlan;
  pending: boolean;
  error?: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const commands = useRef<HTMLDivElement>(null);
  const detailsId = useId();
  const hint = useId();
  const change = plan?.changes[0];
  const detached = change?.ref === 'HEAD';
  const branch = change?.ref.replace(/^refs\/heads\//, '');
  const target = displayRev(change?.to ?? operation.to);
  const name = plan?.resetTarget;
  const destination = name && name !== target ? name : undefined;
  const route = `${detached ? 'Current revision' : 'Current branch'} ${branch ?? ''}, reset to ${destination ? destination + ' at ' : ''}${change?.to ?? operation.to}`;
  const mode = modes.find((option) => option.value === operation.mode)!;
  // The target stays the same. Never show the previous mode's consequences or command.
  const notices = pending ? [] : (plan?.notices ?? []);
  const risks = notices.filter((n) => n.level !== 'info');
  // Lead with the blocking reason or the changes at risk, ahead of any branch warnings.
  const first = error ? undefined : (risks.find((n) => n.level === 'danger') ?? risks[0]);
  const headline = error || first?.headline || first?.text;
  const detail = first?.headline ? noticeDetail(first) : undefined;
  const blocked = !!error || (plan?.blocked && !pending);
  const guidance = notices
    .filter((n) => n.level === 'info')
    .map((n) => n.text)
    .join(' ');
  // The selected mode keeps its accessible description even when warnings need the space.
  const showHint = risks.length < 3;
  useLayoutEffect(() => {
    if (details) commands.current?.scrollIntoView({ block: 'start' });
    else if (body.current) body.current.scrollTop = 0;
  }, [details, pending]);

  return (
    <>
      <header className={styles.title}>
        <h2>{detached ? 'Reset HEAD' : 'Reset branch'}</h2>
        <DisclosureButton
          label="Git commands and details"
          expanded={details}
          controls={detailsId}
          disabled={!plan}
          onChange={setDetails}
        >
          Git commands
        </DisclosureButton>
      </header>
      <div className={styles.body} ref={body}>
        <button
          type="button"
          className={styles.branch}
          aria-label={pathLabel(route)}
          disabled={!change}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          title={route}
        >
          <Icon name={detached ? 'target' : 'git-branch'} />
          <span className={styles.name}>{branch ?? 'Current branch'}</span>
          <DirectionArrow />
          {destination ? <strong className={styles.name}>{destination}</strong> : null}
          <code>{target}</code>
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
        </button>
        {expanded ? (
          <div className={styles.target}>
            <div>
              {detached ? 'Current revision' : 'Current branch'} <strong>{branch}</strong>
            </div>
            Target <strong>{destination}</strong> <code>{change?.to ?? operation.to}</code>
          </div>
        ) : null}
        <div className={styles.choice}>
          <Segmented
            label="Mode"
            describedBy={hint}
            value={operation.mode}
            options={modes}
            size="large"
            disabled={!!plan?.impossible}
            onChange={(value) => {
              if (value === operation.mode) return;
              setDetails(false);
              editSheet({ ...operation, mode: value });
            }}
          />
        </div>
        <div className={styles.hint} hidden={!showHint} id={hint}>
          {mode.title}
        </div>
        <div className={styles.messages} aria-live="polite" aria-atomic="true">
          {pending ? (
            <ReviewNotice
              variant="guidance"
              level="info"
              loading
              headline={`Checking the ${mode.label} reset…`}
            />
          ) : null}
          {headline ? (
            <ReviewNotice variant="band" level={blocked ? 'danger' : 'warning'} headline={headline}>
              {detail ? <div>{inlinePath(detail)}</div> : null}
              {risks.map((notice, index) =>
                notice === first ? null : <div key={index}>{inlinePath(notice.text)}</div>,
              )}
            </ReviewNotice>
          ) : null}
          {!pending && !error && guidance ? (
            <ReviewNotice variant="guidance" level="info">
              {inlinePath(guidance)}
            </ReviewNotice>
          ) : null}
        </div>
        {details ? (
          <div className={styles.details} ref={commands} id={detailsId}>
            {pending ? (
              'Updating Git commands…'
            ) : (
              <>
                {children}
                {plan?.resetFiles?.length ? (
                  <section>
                    <h3>Files to replace ({plan.resetFiles.length})</h3>
                    <ReviewPaths paths={plan.resetFiles} />
                  </section>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
    </>
  );
}
