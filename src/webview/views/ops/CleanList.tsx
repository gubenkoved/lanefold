import type { CleanPreview } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import sheet from './OperationSheet.module.css';
import styles from './CleanList.module.css';

/**
 * What a clean would delete, as git lists it: files, and folders that go with all they hold. A
 * long list shows its first entries and counts the rest.
 */
export function CleanList({ preview }: { preview: CleanPreview }) {
  const { entries, total } = preview;
  if (total === 0) return null;
  const more = total - entries.length;
  return (
    <section className={sheet.section}>
      <h3 className={sheet.sectionTitle}>What is deleted</h3>
      {/* It scrolls: focusable, so the keyboard can scroll it too. */}
      <ul className={styles.list} tabIndex={0} aria-label="What is deleted">
        {entries.map((entry) => {
          const folder = entry.endsWith('/');
          return (
            <li key={entry} className={styles.entry} title={entry}>
              <Icon name={folder ? 'folder' : 'file'} />
              <span className={styles.path}>{entry}</span>
              {folder ? <span className={styles.note}>and all it holds</span> : null}
            </li>
          );
        })}
        {more > 0 ? <li className={styles.more}>and {more.toLocaleString()} more</li> : null}
      </ul>
    </section>
  );
}
