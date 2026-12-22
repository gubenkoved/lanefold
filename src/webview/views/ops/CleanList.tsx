import { useMemo, useState } from 'react';
import type { CleanPreview } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import sheet from './OperationSheet.module.css';
import { inlinePath, pathLabel } from '../../components/PathText';
import styles from './CleanList.module.css';

const PAGE = 50;

function CleanFolder({
  path,
  files,
  added,
}: {
  path: string;
  files: readonly string[];
  added: ReadonlySet<string>;
}) {
  // Put new paths in the first page even in a very large ignored directory.
  const ordered = useMemo(() => {
    if (!added.size || files.length <= 5) return files;
    const fresh: string[] = [];
    const others: string[] = [];
    for (const name of files) (added.has(path + name) ? fresh : others).push(name);
    return fresh.length ? fresh.concat(others) : files;
  }, [files, added, path]);
  const [open, setOpen] = useState(() => files.some((name) => added.has(path + name)));
  const [limit, setLimit] = useState(PAGE);
  const folders = useMemo(() => files.filter((name) => name.endsWith('/')).length, [files]);
  const count = files.length - folders;
  const label = [
    count && (count === 1 ? '1 file' : count.toLocaleString() + ' files'),
    folders && (folders === 1 ? '1 empty folder' : folders.toLocaleString() + ' empty folders'),
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <li className={styles.folder}>
      <button
        type="button"
        className={styles.entry}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={pathLabel(path)}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        <Icon name="folder" />
        <span className={styles.path}>{inlinePath(path)}</span>
        <span className={styles.note}>{label}</span>
      </button>
      {open ? (
        <ul className={styles.children} aria-label={pathLabel(path)}>
          {ordered.slice(0, limit).map((name) => (
            <li key={name} className={styles.entry} title={pathLabel(path + name)}>
              <Icon name={name.endsWith('/') ? 'folder' : 'file'} />
              <span className={styles.path}>{inlinePath(name)}</span>
              {added.has(path + name) ? <span className={styles.fresh}>New since review</span> : null}
            </li>
          ))}
          {limit < files.length ? (
            <li>
              <button type="button" className={styles.entry} onClick={() => setLimit(limit + PAGE)}>
                Show {Math.min(PAGE, files.length - limit)} more
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * What a clean would delete, as git lists it: files, and folders that go with all they hold. A
 * long list shows its first entries and counts the rest. A worktree's also says which are
 * changed, untracked or submodules.
 */
export function CleanList({ preview }: { preview: CleanPreview }) {
  const { entries, total, changed, submodules } = preview;
  const added = useMemo(() => new Set(preview.added), [preview.added]);
  if (total === 0) return null;
  const worktree = changed !== undefined || submodules !== undefined;
  const note = (entry: string) =>
    !worktree
      ? entry.endsWith('/')
        ? 'empty folder'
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
          const children = preview.folders?.find((item) => item.path === entry)?.children;
          if (children?.length)
            return <CleanFolder key={entry} path={entry} files={children} added={added} />;
          const said = note(entry);
          return (
            <li key={entry} className={styles.entry} title={pathLabel(entry)}>
              <Icon name={folder ? 'folder' : 'file'} />
              <span className={styles.path}>{inlinePath(entry)}</span>
              {added.has(entry) ? <span className={styles.fresh}>New since review</span> : null}
              {said ? <span className={styles.note}>{said}</span> : null}
            </li>
          );
        })}
        {more > 0 ? <li className={styles.more}>and {more.toLocaleString()} more</li> : null}
      </ul>
    </section>
  );
}
