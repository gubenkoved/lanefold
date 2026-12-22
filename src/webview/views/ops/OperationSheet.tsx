import type { SheetState } from '../../state/operationSheet';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useEffect, useId, useMemo, useState } from 'react';
import { Icon } from '../../components/Icon';
import { closeSheet, confirmSheet, useOperations } from '../../state/operations';
import { pathLabel } from '../../components/PathText';
import { ResetReview, resetAction } from './ResetReview';
import { type SheetReview, deriveReview } from './sheetReview';
import { PlanEffects, PlanCommands } from './PlanPreview';
import { ReviewBody } from './ReviewBody';
import { useSheetDialog } from './useSheetDialog';
import styles from './OperationSheet.module.css';

function useViewport(query: string) {
  const media = useMemo(() => matchMedia(query), [query]);
  const [matches, setMatches] = useState(media.matches);
  useEffect(() => {
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [media]);
  return matches;
}

/** Review sheet: inputs, effects, warnings and the exact commands, before anything runs. */
export function OperationSheet() {
  const sheet = useOperations((state) => state.sheet);
  // Put the description in the scrollable body when a tall header would hide the actions.
  const narrow = useViewport('(max-width: 480px)');
  const short = useViewport('(max-height: 320px)');
  const compact = short || (narrow && sheet?.operation.kind === 'removeWorktree');

  const dialogRef = useSheetDialog(sheet);
  const noticeId = useId();
  const review = sheet && deriveReview(sheet, noticeId);
  const plan = sheet?.plan;
  const reset = sheet?.operation.kind === 'reset' ? sheet.operation : undefined;
  return (
    <AnimatePresence>
      {sheet && review ? (
        <motion.div
          className={styles.backdrop}
          data-lf-sheet
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) closeSheet();
          }}
        >
          <motion.div
            ref={dialogRef}
            className={styles.dialog}
            role="dialog"
            aria-modal="true"
            aria-label={pathLabel(reset ? (plan?.title ?? 'Reset') : review.title)}
            data-operation-sheet
            data-compact-header={(compact && !reset) || undefined}
            data-reset={reset ? true : undefined}
            tabIndex={-1}
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 520, damping: 40 }}
          >
            {reset ? (
              <ResetReview
                operation={reset}
                plan={plan}
                pending={sheet.busy && !sheet.running}
                error={sheet.error}
              >
                {plan && <PlanCommands plan={plan} blocked={review.blocked} />}
                {plan && !review.blocked && <PlanEffects plan={plan} />}
              </ResetReview>
            ) : (
              <ReviewBody sheet={sheet} review={review} compact={compact} />
            )}
            <div className={styles.live} aria-live="polite">
              {review.announcement}
            </div>
            <ReviewFooter sheet={sheet} review={review} />
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function actionLabel({ operation, plan, stagingChanges }: SheetState) {
  if (operation.kind === 'reset') return resetAction(operation.mode);
  if (stagingChanges && operation.kind === 'commit' && operation.pushFrom) return 'Commit & Push';
  const count = plan?.pushDestinations?.urls.length ?? 0;
  if (plan?.action === 'Push' && count > 1) return count === 2 ? 'Push to both' : `Push to all ${count}`;
  return plan?.action ?? 'Run';
}

function ReviewFooter({ sheet, review }: { sheet: SheetState; review: SheetReview }) {
  const { plan } = sheet;
  const present = useIsPresent();
  return (
    <footer
      className={styles.footer}
      data-push={plan?.pushDestinations ? true : undefined}
      data-leaving={!present || undefined}
    >
      {sheet.held ? (
        <span className={styles.held} role="note">
          <Icon name="warning" /> Not run yet: look over what changed, then run it.
        </span>
      ) : (
        <span className={styles.keys}>
          <kbd>Esc</kbd> cancel · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> run
        </span>
      )}
      <button
        type="button"
        className={styles.cancel}
        data-cancel
        onClick={closeSheet}
        disabled={!!sheet.running}
        title={sheet.running ? 'Git is running it: wait for it to finish' : undefined}
      >
        Cancel
      </button>
      <button
        type="button"
        data-primary
        className={[styles.run, plan?.destructive ? styles.danger : ''].join(' ')}
        disabled={review.disabled}
        aria-busy={sheet.queued || sheet.running ? true : undefined}
        onClick={() => void confirmSheet()}
      >
        {sheet.queued || sheet.running ? <Icon name="loading" spin /> : null}
        {review.notPossible ? 'Not possible' : actionLabel(sheet)}
      </button>
    </footer>
  );
}
