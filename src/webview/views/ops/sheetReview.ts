import { type Operation, type OperationPlan, type PlanNotice } from '../../../shared/operations';
import { canPressRun, type SheetState } from '../../state/operationSheet';

/** What a plan says about a field: why its value will not do (or, on an untouched form, what it needs). */
export interface FieldError {
  /** The message’s element (the field is described by it). */
  readonly id: string;
  readonly text: string;
  /** Only what is missing, on a form not filled in yet: a hint, not an error. */
  readonly soft: boolean;
}

export type FieldErrors = Readonly<Record<string, FieldError>>;

/** The text fields a form shows, by the names plan notices use for them. */
function fieldNames(operation: Operation): readonly string[] {
  switch (operation.kind) {
    case 'removeWorktree':
    case 'createBranch':
    case 'createTag':
    case 'stashBranch':
      return ['name'];
    case 'setIdentity':
      return ['name', 'email'];
    case 'renameBranch':
    case 'renameRemote':
      return ['to'];
    case 'addWorktree':
      return operation.newBranch !== undefined ? ['path', 'newBranch'] : ['path'];
    case 'addSubmodule':
      return ['url', 'path', 'branch'];
    case 'bisectStart':
      return ['bad', 'good', 'run'];
    case 'bisectRun':
      return ['command'];
    case 'merge':
      return ['allowUnrelated'];
    case 'addRemote':
      return ['name', 'url'];
    case 'setRemoteUrl':
      return ['url'];
    case 'chooseFetched':
      return ['patterns'];
    case 'rebase':
      return operation.exec !== undefined ? ['exec'] : [];
    case 'push':
      return operation.to !== undefined ? ['to'] : [];
    default:
      return [];
  }
}

/** Which way to go on has to be chosen first (or is a pull before the push): this runs nothing. */
export function runsNothingYet(plan: OperationPlan | undefined): boolean {
  return !!plan?.blocked && (!!plan.diverged || (!!plan.yourChanges && !plan.yourChanges.way));
}

/** The state layer owns execution. This determines what the current review shows
 * while an edit is pending, including when a blocked plan still needs a field. */
export function deriveReview(sheet: SheetState, noticeId: string) {
  const { plan } = sheet;
  /** A form not filled in yet (and not asked to run): what it still needs is a hint, not an error. */
  const pristine =
    !sheet.attempts &&
    ((sheet.form && !sheet.edited) ||
      (!!plan?.detachedReview && sheet.operation.kind === 'removeWorktree' && !sheet.operation.detached));
  const soft = (notice: PlanNotice) => pristine && !!notice.missing && notice.level === 'danger';
  // What the plan says about the form's fields shows at the field (and describes it).
  const shownFields = fieldNames(sheet.operation);
  const errors: Record<string, FieldError> = {};
  plan?.notices.forEach((notice, index) => {
    if (notice.field && shownFields.includes(notice.field) && !errors[notice.field])
      errors[notice.field] = { id: `${noticeId}-${index}`, text: notice.text, soft: soft(notice) };
  });
  const listed = plan?.notices.filter((notice) => !notice.field || !shownFields.includes(notice.field)) ?? [];
  // Blocked for real (not just waiting for input): it reads as such, and says nothing will happen.
  // (The plan on screen counts: while the next one is coming, the sheet does not flicker.)
  const blocked = !!plan?.blocked && plan.notices.some((n) => n.level === 'danger' && !soft(n));
  // A block that no field explains: the run button says so instead of naming the action.
  const notPossible = blocked && !sheet.busy && listed.some((n) => n.level === 'danger');
  /** Read out once (politely) when it changes: why it cannot run, or that it was not run yet. */
  const announcement = sheet.held
    ? 'Not run yet: look over what changed, then run it.'
    : blocked
      ? (plan.notices.find((n) => n.level === 'danger')?.text ?? '')
      : '';

  const title = plan?.title ?? (sheet.error ? 'Could not prepare the operation' : 'Preparing…');
  return { title, soft, errors, listed, blocked, notPossible, announcement, disabled: !canPressRun(sheet) };
}
export type SheetReview = ReturnType<typeof deriveReview>;
