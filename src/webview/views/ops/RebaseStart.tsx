import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Operation, RebasePreview } from '../../../shared/operations';
import { displayRev } from '../../../shared/oid';
import type { RebaseStart, StartChoice } from '../../../shared/rewrite';
import { Segmented } from '../../components/Segmented';
import { shortSha } from '../../graph/format';
import sheet from './fields/controls.module.css';
import styles from './RebaseStart.module.css';

/** How many branches to start after are offered by name; any commit can be chosen in the list. */
const MAX_NAMED = 3;

const commits = (count: number) => `${count.toLocaleString()} commit${count === 1 ? '' : 's'}`;

/** How a start is offered: by the branch there, or by what happened there. */
function startLabel(choice: StartChoice): string {
  if (choice.kind === 'fork-point') return 'After the fork point';
  if (choice.kind === 'was') return `After old ${choice.ref ?? displayRev(choice.rev)}`;
  return `After ${choice.rev}`;
}

/**
 * Which commits a rebase replays: all the target lacks, those after a branch it was built on, or
 * those from a commit chosen in the list (`git rebase --onto <target> <start>`).
 */
export function RebaseStartField({
  operation,
  preview,
  onChange,
}: {
  operation: Extract<Operation, { kind: 'rebase' }>;
  preview: RebasePreview;
  onChange: (start: RebaseStart) => void;
}) {
  const id = useId();
  // "Choose…" opens the list before anything is chosen in it.
  const [choosing, setChoosing] = useState(false);
  const target = displayRev(operation.onto);
  // Those with a reason to start there first; the one the rebase starts after is always among them.
  const ranked = [...preview.starts].sort((a, b) => Number(!!b.why) - Number(!!a.why));
  const started = preview.start && ranked.find((choice) => choice.sha === preview.start!.sha);
  const named = [...(started ? [started] : []), ...ranked.filter((choice) => choice !== started)]
    .slice(0, MAX_NAMED)
    .sort((a, b) => b.replayed - a.replayed);
  const chosen = started;
  const value = chosen ? `after:${chosen.sha}` : preview.start || choosing ? 'choose' : 'all';
  const replayed = preview.total - preview.leftOut;
  // Why it starts there: what Lanefold found, for a start it picked or one that was offered.
  const reason = preview.start ? (preview.auto ?? chosen?.why) : undefined;
  const hint = preview.start
    ? `${reason ? `${reason} ` : ''}Only the ${commits(replayed)} after ${preview.start.rev} ${replayed === 1 ? 'is' : 'are'} replayed: the ${commits(preview.leftOut)} before ${replayed === 1 ? 'it' : 'them'} ${preview.leftOut === 1 ? 'is' : 'are'} left out.`
    : choosing
      ? 'Click the oldest commit to replay: the ones below it are left out.'
      : `Every commit ${target} lacks is replayed.`;
  // What speaks for another start, while it is not the one chosen.
  const others = named.filter((choice) => choice.why && choice !== chosen);
  return (
    <div className={sheet.field}>
      <span className={sheet.fieldLabel} id={`${id}-label`}>
        Commits
      </span>
      <Segmented
        label="Commits"
        labelledBy={`${id}-label`}
        describedBy={`${id}-hint`}
        value={value}
        options={[
          { value: 'all', label: `All since ${target} · ${preview.total.toLocaleString()}` },
          ...named.map((choice) => ({
            value: `after:${choice.sha}`,
            label: `${startLabel(choice)} · ${choice.replayed.toLocaleString()}`,
            title: choice.why,
          })),
          { value: 'choose', label: 'Choose…' },
        ]}
        onChange={(next) => {
          setChoosing(next === 'choose');
          if (next === 'all') onChange({ kind: 'all' });
          else if (next !== 'choose') {
            const choice = named.find((candidate) => `after:${candidate.sha}` === next);
            if (choice) onChange({ kind: 'after', rev: choice.rev });
          }
        }}
        size="large"
        className={sheet.segmented}
      />
      <span className={sheet.hint} id={`${id}-hint`}>
        {hint}
      </span>
      {others.map((choice) => (
        <span key={choice.sha} className={sheet.hint}>
          {startLabel(choice)}: {choice.why}
        </span>
      ))}
      {value !== 'all' ? <StartList preview={preview} target={target} onChange={onChange} /> : null}
    </div>
  );
}

/**
 * The commits the target lacks, newest first. One of them is where the rebase starts: it and the
 * commits above it are replayed, the ones below the line are left out.
 */
function StartList({
  preview,
  target,
  onChange,
}: {
  preview: RebasePreview;
  target: string;
  onChange: (start: RebaseStart) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const rows = preview.commits;
  // The oldest commit that is replayed: the last one above the line.
  let oldest = -1;
  rows.forEach((commit, index) => {
    if (!commit.out) oldest = index;
  });
  const more = preview.total - rows.length;
  const choose = (index: number) => {
    const parent = rows[index]?.parent;
    onChange(parent ? { kind: 'after', rev: parent } : { kind: 'all' });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (delta === 0) return;
    event.preventDefault();
    const options = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const at = options.indexOf(document.activeElement as HTMLElement);
    options[Math.min(options.length - 1, Math.max(0, at + delta))]?.focus();
  };
  return (
    <div
      ref={listRef}
      className={styles.list}
      role="listbox"
      aria-label={`Commits ${target} lacks, newest first: the oldest one to replay is chosen`}
      onKeyDown={onKeyDown}
    >
      {rows.map((commit, index) => (
        <div
          key={commit.sha}
          role="option"
          aria-selected={index === oldest}
          aria-label={`${commit.subject}${commit.out ? ', left out' : ''}`}
          tabIndex={index === Math.max(oldest, 0) ? 0 : -1}
          className={styles.row}
          data-out={commit.out ? '' : undefined}
          data-start={index === oldest ? '' : undefined}
          title={
            commit.out
              ? 'Left out. Click to start the rebase from this commit'
              : 'Replayed. Click to make it the oldest commit that is'
          }
          onClick={() => choose(index)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            choose(index);
          }}
        >
          <code className={styles.sha}>{shortSha(commit.sha)}</code>
          <span className={styles.subject}>{commit.subject}</span>
          {index === oldest ? <span className={styles.mark}>starts here</span> : null}
          {commit.out && index === oldest + 1 ? <span className={styles.mark}>left out</span> : null}
        </div>
      ))}
      {more > 0 ? <div className={styles.more}>… {commits(more)} older</div> : null}
    </div>
  );
}
