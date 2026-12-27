import { Icon } from './Icon';
import styles from './LoadingState.module.css';

/** The only content of a view or pane. Use LoadingLine inside a populated view. */
export function LoadingState({ text }: { text: string }) {
  return (
    <div className={styles.root} role="status">
      <Icon name="loading" spin />
      <span>{text}</span>
    </div>
  );
}
