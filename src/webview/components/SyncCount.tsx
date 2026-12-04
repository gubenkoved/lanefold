import { Icon } from './Icon';
import styles from './SyncCount.module.css';

export interface SyncCountProps {
  /** `up`: here and not on the remote yet (to push); `down`: on the remote and not here (to pull). */
  readonly direction: 'up' | 'down';
  /** Omit for a bare mark (a tag that is only here). */
  readonly count?: number;
  /** Said on hover and to screen readers, e.g. "2 commits to push". */
  readonly title: string;
  readonly className?: string;
}

/** An ahead or behind mark: a small vector arrow and its count, in the colour of what it means. */
export function SyncCount({ direction, count, title, className }: SyncCountProps) {
  return (
    <span
      className={[styles.sync, direction === 'up' ? styles.up : styles.down, className ?? '']
        .filter(Boolean)
        .join(' ')}
      title={title}
      data-sync={direction}
    >
      <Icon name={direction === 'up' ? 'arrow-small-up' : 'arrow-small-down'} className={styles.arrow} />
      {count === undefined ? null : <span className={styles.count}>{count}</span>}
      <span className="visually-hidden">{title}</span>
    </span>
  );
}
