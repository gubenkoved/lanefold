import type { SheetState } from '../../state/operationSheet';
import { ReviewDetails } from './ReviewDetails';
import { ReviewNotice } from '../../components/ReviewNotice';
import { PlanNotices } from './PlanNotices';
import { ResetNotices } from './ResetNotices';
import { Icon } from '../../components/Icon';
import { closeSheet, runOperation, useOperations } from '../../state/operations';
import { addRemote } from '../../state/remotes';
import { rebaseInteractively } from '../../state/rewrite';
import { useApp } from '../../state/store';
import { openLinkedRepository } from '../log/submodules';
import { inlinePath, pathLabel } from '../../components/PathText';
import { type SheetReview, carryCheckout } from './sheetReview';
import { PlanEffects, PlanCommands, PushDestinations } from './PlanPreview';
import { OperationFields } from './fields/OperationFields';
import { ReviewChanges, ReviewFiles, CleanChanges } from './ReviewChanges';
import styles from './OperationSheet.module.css';

/** Keep the same form mounted across replans so drafts, focus and disclosure state survive. */
export function ReviewBody({
  sheet,
  review,
  compact,
}: {
  sheet: SheetState;
  review: SheetReview;
  compact: boolean;
}) {
  const { plan, operation } = sheet;
  const { blocked, errors, listed, soft } = review;
  const destinations = plan?.pushDestinations ? (
    <PushDestinations destinations={plan.pushDestinations} />
  ) : null;
  // Keep the editable target and rename fields anchored while the choice of remote changes.
  const destinationAfterFields = sheet.form || operation.kind === 'deleteBranch';
  const messageFirst = carryCheckout(plan);
  const compareAfterSwitch = messageFirst && !!plan?.carryOver?.untracked;
  const reset = operation.kind === 'reset' ? operation : undefined;
  /** It asks for the way on first (or goes on with a pull): the push as such would not run. */
  const notThisPush = !!plan?.diverged && !!plan.blocked;
  // Never show the command or the files of the mode chosen before.
  const outdated = !!reset && sheet.busy && !sheet.running;
  // Keep the branch input and discard checkbox anchored as the proposed command changes.
  const summary =
    operation.kind === 'removeWorktree' && (operation.missing || plan?.detachedReview)
      ? operation.path
      : messageFirst
        ? (plan?.commands.find((command) => command.args[0] === 'switch')?.explanation ?? plan?.summary)
        : plan?.summary;
  const description = summary ? (
    <p className={styles.summary} data-dimmed={blocked || undefined}>
      {inlinePath(summary)}
    </p>
  ) : null;

  const fields = <OperationFields operation={operation} plan={plan} errors={errors} repoId={sheet.repoId} />;
  return (
    <>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <h2 className={styles.title} title={reset && compact ? pathLabel(review.title) : undefined}>
            {inlinePath(review.title)}
          </h2>
          {/* A reset says what it risks right under its mode, which changes it. */}
          {plan?.destructive && !reset ? (
            <span className={styles.badge}>{plan.risk ?? 'Rewrites or discards'}</span>
          ) : null}
          {sheet.busy && !reset ? <Icon name="loading" spin className={styles.spinner} /> : null}
        </div>
        {!compact ? description : null}
      </header>
      <div className={styles.body} data-busy={sheet.busy}>
        {compact && !reset ? description : null}

        <ReviewChanges sheet={sheet} />
        {!destinationAfterFields ? destinations : null}
        {!messageFirst ? fields : null}
        {destinationAfterFields ? destinations : null}
        {reset ? (
          <ResetNotices sheet={sheet} mode={reset.mode} />
        ) : sheet.cleanChanged && plan && !blocked ? (
          <CleanChanges additions={plan.clean?.added?.length ?? 0} notices={listed} />
        ) : listed.length > 0 ? (
          <PlanNotices notices={listed} soft={soft} />
        ) : null}

        {messageFirst ? fields : null}
        {/* In a small panel, the mode and its risks come first. */}
        {compact && reset ? description : null}
        <Remedies sheet={sheet} />
        {/* A reset's description says where the branch goes. */}
        {plan && !blocked && !compareAfterSwitch && !reset && !notThisPush && <PlanEffects plan={plan} />}
        {outdated ? null : <ReviewFiles sheet={sheet} blocked={blocked} />}
        {/* A rebase replays the commits as they are; arranged first, some can be left out. */}
        {plan && !blocked && operation.kind === 'rebase' && !sheet.running ? (
          <div className={styles.remedy}>
            <button
              type="button"
              title={
                plan.rebase?.options.keepMerges && plan.rebase.merges > 0
                  ? 'Open the commits in the history editor: drop, squash or reorder them, then rebase. Arranged, they are replayed in a straight line: the merges are not kept'
                  : 'Open the commits in the history editor: drop, squash or reorder them, then rebase'
              }
              onClick={() => {
                const { onto, start, exec, prefer, dates, signoff } = operation;
                closeSheet();
                void rebaseInteractively(onto, start, { exec, replay: { prefer, dates, signoff } });
              }}
            >
              <Icon name="list-ordered" /> Arrange commits first…
            </button>
          </div>
        ) : null}
        {/* Never offer to copy the unrestricted commit that the squash review just blocked. */}
        {outdated ? (
          <p className={styles.summary}>Updating Git commands…</p>
        ) : notThisPush ? null : plan &&
          !(blocked && operation.kind === 'merge' && operation.strategy === 'squash') ? (
          compareAfterSwitch ? (
            <ReviewDetails label="Git commands">
              {!blocked && <PlanEffects plan={plan} />}
              <PlanCommands plan={plan} blocked={blocked} />
            </ReviewDetails>
          ) : (
            <PlanCommands plan={plan} blocked={blocked} />
          )
        ) : null}
        {sheet.error && !reset ? (
          <ReviewNotice level="danger" alert>
            {inlinePath(sheet.error)}
          </ReviewNotice>
        ) : null}
      </div>
    </>
  );
}

function Remedies({ sheet }: { sheet: SheetState }) {
  const { plan, repoId, operation } = sheet;
  const folder = plan?.worktree;
  return (
    <>
      {plan?.needsRemote ? (
        <div className={styles.remedy}>
          <button
            type="button"
            onClick={() => {
              addRemote([], {
                // Then back to what needed it, with the remote in place.
                onDone: (result) => {
                  // Fetching the remote can take a while, with the sheet closed meanwhile: only if
                  // nothing else was opened since.
                  if (result.status !== 'done' || useOperations.getState().sheet) return;
                  if (useApp.getState().activeRepoId === repoId)
                    void runOperation(operation, { review: true, repoId });
                },
              });
            }}
          >
            <Icon name="add" /> Add remote…
          </button>
        </div>
      ) : null}
      {folder ? (
        <div className={styles.remedy}>
          <button
            type="button"
            title={folder}
            onClick={() => {
              closeSheet();
              void openLinkedRepository(repoId, folder);
            }}
          >
            <Icon name="folder-opened" /> Open its worktree
          </button>
        </div>
      ) : null}
    </>
  );
}
