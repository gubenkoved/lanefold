import type { Operation, OperationPlan, OperationResult } from '../../shared/operations';

/** An operation being reviewed in the preview sheet. */
export interface SheetState {
  readonly repoId: string;
  readonly operation: Operation;
  readonly plan?: OperationPlan;
  /** A stale commit needs an explicit acknowledgement of this replacement plan. */
  readonly stagingChanges?: NonNullable<OperationResult['revisedCommit']>['changes'];
  readonly stagingAccepted?: boolean;
  /** A stopped Clean must never inherit approval or a queued click from the old list. */
  readonly cleanChanged?: boolean;
  readonly cleanAccepted?: boolean;
  /** A push was stopped before the first step. Keep the warning with its refreshed URLs. */
  readonly destinationsChanged?: boolean;
  /** Planning or running. */
  readonly busy: boolean;
  /** Running: the sheet cannot be cancelled now (git is at work). */
  readonly running?: boolean;
  readonly error?: string;
  /** The operation needs input (branch name, mode…) before it can run. */
  readonly form: boolean;
  /** The form was changed since the sheet opened (until then, missing input is no error yet). */
  readonly edited?: boolean;
  /**
   * Run was asked for while the plan was being refreshed (Enter right after typing): it runs as
   * soon as the plan for the latest input is there — unless that one cannot run, or puts more at
   * risk than the plan on screen did (then it is shown to be looked at first).
   */
  readonly queued?: { readonly risk?: string; readonly conflicts: boolean };
  /**
   * How often Run was asked for although the plan could not run: what it lacks reads as an
   * error from then on, not a hint (and the field it is about gets focus).
   */
  readonly attempts?: number;
  /** A queued run needs another confirmation after the fresh review arrives. */
  readonly held?: boolean;
}

/** A shortcut can ask for field validation even when the button is disabled.
 * During replanning it can queue an attempt, except for reviews that require
 * fresh consent. Reset always holds a queued attempt for another confirmation. */
export function canRequestConfirmation(sheet: SheetState): boolean {
  if (sheet.running) return false;
  if (sheet.stagingChanges && !sheet.stagingAccepted) return false;
  if (sheet.cleanChanged && !sheet.cleanAccepted) return false;
  if (!sheet.busy) return true;
  return (
    sheet.operation.kind !== 'removeWorktree' &&
    sheet.operation.kind !== 'clean' &&
    !sheet.destinationsChanged
  );
}

export function canPressRun(sheet: SheetState): boolean {
  if (!canRequestConfirmation(sheet)) return false;
  if (sheet.busy) return sheet.operation.kind !== 'reset';
  // “Pull first” is no push: the button opens the pull.
  return !!sheet.plan && (!sheet.plan.blocked || sheet.plan.diverged?.way === 'pull');
}
