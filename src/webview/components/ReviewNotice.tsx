import type { ReactNode } from 'react';
import type { NoticeLevel } from '../../shared/operations';
import { Icon } from './Icon';
import { inlinePath } from './PathText';
import styles from './ReviewNotice.module.css';

const icons = { info: 'info', warning: 'warning', danger: 'error' } as const;

/** The caller owns grouping, announcements and order. The notice owns severity,
 * emphasis and geometry. Informational guidance stays on the dialog background. */
export function ReviewNotice({
  as: Tag = 'div',
  level,
  headline,
  children,
  alert,
  loading,
}: {
  as?: 'li' | 'div';
  level: NoticeLevel;
  headline?: string;
  children?: ReactNode;
  alert?: boolean;
  loading?: boolean;
}) {
  return (
    <Tag
      className={styles.notice}
      data-level={level}
      data-variant={level === 'info' ? 'guidance' : 'band'}
      role={alert ? 'alert' : undefined}
    >
      <Icon name={loading ? 'loading' : icons[level]} spin={loading} />
      <div>
        {headline && <strong>{inlinePath(headline)}</strong>}
        {children}
      </div>
    </Tag>
  );
}
