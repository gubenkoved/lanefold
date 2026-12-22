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
  const danger = notices.find((n) => n.level === 'danger');
  const warning = !!error || !!danger || notices.some((n) => n.level === 'warning');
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
        <div className={styles.hint} hidden={!notices.length && !pending} id={hint}>
          {mode.title}
        </div>
        <div
          className={styles.review}
          data-level={error || (plan?.blocked && !pending) ? 'danger' : warning ? 'warning' : 'info'}
          aria-live="polite"
          aria-atomic="true"
        >
          <Icon name={pending ? 'loading' : warning ? 'warning' : 'info'} spin={pending} />
          <div>
            {pending ? <strong>Checking the {mode.label} reset…</strong> : null}
            {error ? <strong>{error}</strong> : null}
            {danger ? <strong>{inlinePath(danger.text)}</strong> : null}
            {notices.map((notice, index) =>
              notice === danger ? null : <div key={index}>{inlinePath(notice.text)}</div>,
            )}
            {!pending && !error && !notices.length ? mode.title : null}
          </div>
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
