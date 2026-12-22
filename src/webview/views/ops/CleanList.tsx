import type { CleanPreview } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import sheet from './OperationSheet.module.css';
import { inlinePath, pathLabel } from '../../components/PathText';
import styles from './CleanList.module.css';

/**
 * What a clean would delete, as git lists it: files, and folders that go with all they hold. A
 * long list shows its first entries and counts the rest. A worktree's also says which are
 * changed, untracked or submodules.
 */
export function CleanList({ preview }: { preview: CleanPreview }) {
  const { entries, total, changed, submodules } = preview;
  if (total === 0) return null;
  const worktree = changed !== undefined || submodules !== undefined;
  const note = (entry: string) =>
    !worktree
      ? entry.endsWith('/')
        ? 'and all it holds'
        : undefined
      : changed?.includes(entry)
        ? 'changed'
        : submodules?.includes(entry)
          ? 'submodule, with its repository'
          : entry.endsWith('/')
            ? 'untracked, and all it holds'
            : 'untracked';
  const more = total - entries.length;
  return (
    <section className={sheet.section}>
      <h3 className={sheet.sectionTitle}>What is deleted</h3>
      {/* It scrolls: focusable, so the keyboard can scroll it too. */}
      <ul className={styles.list} tabIndex={0} aria-label="What is deleted">
        {entries.map((entry) => {
          const folder = entry.endsWith('/');
          const said = note(entry);
          return (
            <li key={entry} className={styles.entry} title={pathLabel(entry)}>
              <Icon name={folder ? 'folder' : 'file'} />
              <span className={styles.path}>{inlinePath(entry)}</span>
              {said ? <span className={styles.note}>{said}</span> : null}
            </li>
          );
        })}
        {more > 0 ? <li className={styles.more}>and {more.toLocaleString()} more</li> : null}
      </ul>
    </section>
  );
}
