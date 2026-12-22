import { Icon } from './Icon';
import styles from './ArrowKey.module.css';

export interface ArrowShortcut {
  readonly arrow: 'up' | 'down' | 'left' | 'right';
  readonly alt?: boolean;
}

/** The keyboard direction can differ from the command icon, e.g. Right goes to a parent. */
export function ArrowKey({ arrow, alt }: ArrowShortcut) {
  return (
    <>
      {alt && (
        <>
          <span aria-hidden="true">Alt+ </span>
          <span className="visually-hidden">Alt plus </span>
        </>
      )}
      <kbd className={styles.key}>
        <Icon name={`arrow-${arrow}`} />
        <span className="visually-hidden">{arrow[0]!.toUpperCase() + arrow.slice(1)} arrow</span>
      </kbd>
    </>
  );
}
