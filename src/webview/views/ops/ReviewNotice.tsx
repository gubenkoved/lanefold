import type { ReactNode } from 'react';
import type { NoticeLevel, PlanNotice } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import { inlinePath } from '../../components/PathText';
import { ReviewDetails, ReviewPaths } from './ReviewDetails';
import styles from './ReviewNotice.module.css';

const icons = { info: 'info', warning: 'warning', danger: 'error' } as const;

/** The caller owns grouping, announcements and order. The notice owns severity,
 * emphasis and geometry. Keep the existing panels for reviews still awaiting migration. */
export function ReviewNotice({
  as: Tag = 'div',
  level,
  variant,
  headline,
  children,
  alert,
  loading,
}: {
  as?: 'li' | 'div';
  level: NoticeLevel;
  variant: 'band' | 'guidance' | 'panel';
  headline?: string;
  children?: ReactNode;
  alert?: boolean;
  loading?: boolean;
}) {
  return (
    <Tag
      className={styles.notice}
      data-level={level}
      data-variant={variant}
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

export function noticeDetail({ headline, text }: PlanNotice) {
  return headline ? text.slice(headline.length).trimStart() : text;
}

export function PlanNotices({
  notices,
  plainInfo,
  soft,
}: {
  notices: readonly PlanNotice[];
  plainInfo: boolean;
  soft: (notice: PlanNotice) => boolean;
}) {
  return (
    <ul className={styles.list}>
      {notices.map((notice, index) => {
        // An untouched required field reads as guidance until the first attempt.
        const level = soft(notice) ? 'info' : notice.level;
        const guidance = level === 'info' && (plainInfo || !!notices[index - 1]?.headline);
        return (
          <ReviewNotice
            as="li"
            key={index}
            level={level}
            variant={notice.headline ? 'band' : guidance ? 'guidance' : 'panel'}
            headline={notice.headline}
          >
            {notice.lines
              ? notice.lines.map((line, i) => <div key={i}>{inlinePath(line)}</div>)
              : inlinePath(noticeDetail(notice))}
            {notice.paths?.length ? (
              <div className={styles.files}>
                <ReviewDetails label={`Show all ${notice.paths.length} files`}>
                  <ReviewPaths paths={notice.paths} />
                </ReviewDetails>
              </div>
            ) : null}
          </ReviewNotice>
        );
      })}
    </ul>
  );
}
