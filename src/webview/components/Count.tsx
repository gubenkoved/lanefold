import type { ReactNode } from 'react';
import styles from './Count.module.css';

export interface CountProps {
  /** A number, or words with one ("2 of 3"). */
  readonly children: ReactNode;
  readonly title?: string;
  readonly className?: string;
}

/**
 * How many there are of what it follows: a heading, a folder, a tab. The same everywhere, as it
 * says the same thing. Commits to push and pull have their arrow instead (`SyncCount`).
 */
export function Count({ children, title, className }: CountProps) {
  return (
    <span className={[styles.count, className].filter(Boolean).join(' ')} title={title} data-lf-count>
      {typeof children === 'number' ? children.toLocaleString() : children}
    </span>
  );
}
