import type { PlanNotice } from '../../../shared/operations';
import { inlinePath } from '../../components/PathText';
import { ReviewNotice } from '../../components/ReviewNotice';
import { ReviewDetails, ReviewPaths } from './ReviewDetails';
import styles from './PlanNotices.module.css';

export function noticeDetail({ headline, text }: PlanNotice) {
  return headline ? text.slice(headline.length).trimStart() : text;
}

export function PlanNotices({
  notices,
  soft,
}: {
  notices: readonly PlanNotice[];
  soft: (notice: PlanNotice) => boolean;
}) {
  return (
    <ul className={styles.list}>
      {notices.map((notice, index) => {
        // An untouched required field reads as guidance until the first attempt.
        const level = soft(notice) ? 'info' : notice.level;
        return (
          <ReviewNotice as="li" key={index} level={level} headline={notice.headline}>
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
