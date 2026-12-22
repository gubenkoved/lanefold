import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { displayRev } from '../../../shared/oid';
import type { Operation, OperationPlan, ResetMode } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import { inlinePath } from '../../components/PathText';
import { Segmented } from '../../components/Segmented';
import { editSheet } from '../../state/operations';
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
  const disclosure = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const change = plan?.changes[0];
  const detached = change?.ref === 'HEAD';
  const branch = change?.ref.replace(/^refs\/heads\//, '');
  const target = displayRev(change?.to ?? operation.to);
  const name = plan?.resetTarget;
  const mode = modes.find((option) => option.value === operation.mode)!;
  // The target stays the same. Never show the previous mode's consequences or command.
  const notices = pending ? [] : (plan?.notices ?? []);
  const risks = notices.filter((n) => n.level !== 'info');
  // Lead with the blocking reason or the changes at risk, ahead of any branch warnings.
  const first = error ? undefined : (risks.find((n) => n.level === 'danger') ?? risks[0]);
  const headline = error || first?.text;
  const blocked = !!error || (plan?.blocked && !pending);
  const guidance = notices.length
    ? notices
        .filter((n) => n.level === 'info')
        .map((n) => n.text)
        .join(' ')
    : mode.title;
  // Leave room for the consequences and the command disclosure in a crowded review.
  // Mode still has its accessible description when the hint is hidden.
  const showHint = pending || (notices.length > 0 && risks.length < 3);
  useLayoutEffect(() => {
    if (details) disclosure.current?.scrollIntoView({ block: 'start' });
  }, [details, pending]);

  return (
    <>
      <header className={styles.title}>
        <h2>{detached ? 'Reset HEAD' : 'Reset branch'}</h2>
        <span className={styles.label}>Target</span>
        {name && name !== target ? <strong title={name}>{name}</strong> : null}
        <code title={change?.to ?? operation.to}>{target}</code>
      </header>
      <div className={styles.body}>
        <button
          type="button"
          className={styles.branch}
          aria-label={
            branch ? `${detached ? 'Current revision' : 'Current branch'} ${branch}` : 'Current branch'
          }
          disabled={!change}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          title={branch}
        >
          <Icon name={detached ? 'target' : 'git-branch'} />
          <span className={styles.name}>{branch ?? 'Current branch'}</span>
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
        </button>
        {expanded && name ? (
          <div className={styles.target}>
            Target <strong>{name}</strong> <code>{change?.to}</code>
          </div>
        ) : null}
        <div className={styles.choice}>
          <span>Mode</span>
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
            <div className={styles.review} data-level="info">
              <Icon name="loading" spin />
              <strong>Checking the {mode.label} reset…</strong>
            </div>
          ) : null}
          {headline ? (
            <div className={styles.review} data-level={blocked ? 'danger' : 'warning'}>
              <Icon name={blocked ? 'error' : 'warning'} />
              <div>
                <strong>{inlinePath(headline)}</strong>
                {risks.map((notice, index) =>
                  notice === first ? null : <div key={index}>{inlinePath(notice.text)}</div>,
                )}
              </div>
            </div>
          ) : null}
          {!pending && !error && guidance ? (
            <div className={styles.review} data-level="info">
              <Icon name="info" />
              <div>{guidance}</div>
            </div>
          ) : null}
        </div>
        {plan ? (
          <button
            ref={disclosure}
            type="button"
            className={styles.toggle}
            aria-expanded={details}
            onClick={() => setDetails(!details)}
          >
            <Icon name={details ? 'chevron-down' : 'chevron-right'} /> Git commands and details
          </button>
        ) : null}
        {details ? (
          <div className={styles.details}>{pending ? 'Updating Git commands…' : children}</div>
        ) : null}
      </div>
    </>
  );
}
