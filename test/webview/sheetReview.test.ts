import { describe, expect, it } from 'vitest';
import type { Operation, OperationPlan } from '../../src/shared/operations';
import { canRequestConfirmation, canPressRun, type SheetState } from '../../src/webview/state/operationSheet';
import { deriveReview } from '../../src/webview/views/ops/sheetReview';

function sheet(
  operation: Operation,
  changes: Partial<SheetState> = {},
  plan: Partial<OperationPlan> = {},
): SheetState {
  return {
    repoId: 'repo',
    operation,
    busy: false,
    form: true,
    plan: {
      id: 'id',
      operation,
      title: 'Title',
      summary: 'Summary',
      commands: [],
      changes: [],
      notices: [],
      destructive: false,
      undo: { takes: 'all' },
      ...plan,
    },
    ...changes,
  };
}

const create: Operation = { kind: 'createBranch', name: '', at: 'HEAD' };

describe('reviewing a plan', () => {
  it('distinguishes a failed plan from one still being prepared', () => {
    const pending = sheet(create, { busy: true, plan: undefined });
    expect(deriveReview(pending, 'review').title).toBe('Preparing…');
    expect(deriveReview({ ...pending, busy: false, error: 'Branch unavailable' }, 'review')).toMatchObject({
      title: 'Could not prepare the operation',
      disabled: true,
    });
  });

  it('lets Enter reveal a required field without offering to run an incomplete plan', () => {
    const form = sheet(
      create,
      {},
      { blocked: true, notices: [{ field: 'name', level: 'danger', missing: true, text: 'Enter a name.' }] },
    );
    expect(canRequestConfirmation(form)).toBe(true);
    expect(deriveReview(form, 'notice')).toMatchObject({
      errors: { name: { id: 'notice-0', soft: true } },
      listed: [],
      blocked: false,
      disabled: true,
      announcement: '',
    });
    expect(deriveReview({ ...form, attempts: 1 }, 'notice')).toMatchObject({
      errors: { name: { soft: false } },
      listed: [],
      blocked: true,
      disabled: true,
      notPossible: false,
      announcement: 'Enter a name.',
    });
  });

  it('keeps a blocker visible when its optional field is hidden', () => {
    const notice = { field: 'exec', level: 'danger', text: 'Invalid command.' } as const;
    const plan = { blocked: true, notices: [notice] };
    const rebase = { kind: 'rebase', onto: 'main' } as const;
    expect(deriveReview(sheet(rebase, {}, plan), 'review')).toMatchObject({
      errors: {},
      listed: [notice],
      notPossible: true,
      disabled: true,
      announcement: notice.text,
    });
    expect(deriveReview(sheet({ ...rebase, exec: '' }, {}, plan), 'review')).toMatchObject({
      errors: { exec: { text: notice.text } },
      listed: [],
      notPossible: false,
      disabled: true,
    });
  });
});

describe('confirming the current plan', () => {
  it('requires fresh consent to changed file lists for both shortcuts and clicks', () => {
    for (const state of [
      sheet({ kind: 'clean' }, { cleanChanged: true }),
      sheet({ kind: 'commit', message: 'Update' }, { stagingChanges: [] }),
    ]) {
      expect(canRequestConfirmation(state)).toBe(false);
      expect(canPressRun(state)).toBe(false);
      expect(canPressRun({ ...state, cleanAccepted: true, stagingAccepted: true })).toBe(true);
    }
  });

  it('refuses to queue operations whose targets need a fresh review', () => {
    for (const state of [
      sheet({ kind: 'clean' }, { busy: true }),
      sheet({ kind: 'removeWorktree', path: 'folder' }, { busy: true }),
      sheet({ kind: 'push' }, { busy: true, destinationsChanged: true }),
      sheet(create, { busy: true, running: true }),
    ]) {
      expect(canRequestConfirmation(state)).toBe(false);
      expect(canPressRun(state)).toBe(false);
    }
  });

  it('can queue input during planning but keeps Reset disabled until the new plan is ready', () => {
    expect(canPressRun(sheet(create, { busy: true }))).toBe(true);
    const reset = sheet({ kind: 'reset', mode: 'hard', to: 'HEAD' }, { busy: true });
    expect(canRequestConfirmation(reset)).toBe(true);
    expect(canPressRun(reset)).toBe(false);
    expect(deriveReview({ ...reset, busy: false, held: true }, 'review')).toMatchObject({
      disabled: false,
      announcement: expect.stringContaining('Not run yet'),
    });
  });
});
