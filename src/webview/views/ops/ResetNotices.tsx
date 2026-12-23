import { useLayoutEffect, useRef } from 'react';
import type { ResetMode } from '../../../shared/operations';
import { inlinePath } from '../../components/PathText';
import { ReviewNotice } from '../../components/ReviewNotice';
import type { SheetState } from '../../state/operationSheet';
import { noticeDetail } from './PlanNotices';
import { resetModeLabel } from './resetModes';
import styles from './OperationSheet.module.css';

/**
 * What a reset leaves behind or discards, as one warning: the reason it cannot run or the changes
 * at risk first. While the plan for another mode is on its way, nothing of the last one is said.
 */
export function ResetNotices({ sheet, mode }: { sheet: SheetState; mode: ResetMode }) {
  const { plan, error } = sheet;
  const pending = sheet.busy && !sheet.running;
  const notices = pending ? [] : (plan?.notices ?? []);
  const risks = notices.filter((notice) => notice.level !== 'info');
  const first = error ? undefined : (risks.find((notice) => notice.level === 'danger') ?? risks[0]);
  const headline = error || first?.headline || first?.text;
  const detail = first?.headline ? noticeDetail(first) : undefined;
  const blocked = !!error || (plan?.blocked && !pending);
  const guidance = notices
    .filter((notice) => notice.level === 'info')
    .map((notice) => notice.text)
    .join(' ');

  const box = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  // What is below stays in place while the next plan is on its way.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    if (pending) element.style.minHeight = `${height.current}px`;
    else {
      element.style.minHeight = '';
      height.current = element.offsetHeight;
    }
  }, [pending, plan, error]);
  // A mode chosen in a scrolled review shows what it does from the start.
  useLayoutEffect(() => {
    box.current?.parentElement?.scrollTo({ top: 0 });
  }, [mode]);

  return (
    <div className={styles.resetNotices} ref={box} aria-live="polite" aria-atomic="true">
      {pending ? (
        <ReviewNotice level="info" loading headline={`Checking the ${resetModeLabel(mode)} reset…`} />
      ) : null}
      {headline ? (
        <ReviewNotice level={blocked ? 'danger' : 'warning'} headline={headline}>
          {detail ? <div>{inlinePath(detail)}</div> : null}
          {risks.map((notice, index) =>
            notice === first ? null : <div key={index}>{inlinePath(notice.text)}</div>,
          )}
        </ReviewNotice>
      ) : null}
      {!pending && !error && guidance ? (
        <ReviewNotice level="info">{inlinePath(guidance)}</ReviewNotice>
      ) : null}
    </div>
  );
}
