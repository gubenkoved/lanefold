import type { SheetState } from '../../state/operationSheet';
import { useEffect, useRef } from 'react';
import { closeSheet, confirmSheet } from '../../state/operations';

/** Stay mounted while closed so focus can return to the control that opened the sheet. */
export function useSheetDialog(sheet: SheetState | undefined) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const plan = sheet?.plan;
  const revision =
    sheet?.stagingChanges || sheet?.destinationsChanged || sheet?.cleanChanged ? plan?.id : undefined;
  useEffect(() => {
    // A user reading the commands lower down must see the new warning, including on a second refresh.
    if (revision) dialogRef.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'start' });
  }, [revision]);
  useEffect(() => {
    if (!sheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // The target picker handles its own Escape, Enter and Tab.
      if (event.target instanceof Element && event.target.closest('[data-lf-picker]')) return;
      // Enter that confirms an input method's word (Japanese, Chinese…) is not a submit.
      if (event.isComposing || event.keyCode === 229) return;
      // The Enter that opened this review, held a little long, must not answer it as well.
      if (event.repeat && event.key === 'Enter' && !(event.target instanceof HTMLTextAreaElement)) {
        event.preventDefault();
        return;
      }
      const dialog = dialogRef.current;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSheet();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void confirmSheet();
      } else if (event.key === 'Enter' && (event.target as HTMLElement).dataset?.wayOn !== undefined) {
        // Only Space, a click or the arrows choose, as with any radio button or checkbox.
        event.preventDefault();
      } else if (event.key === 'Enter' && (event.target as HTMLElement).dataset?.submit !== undefined) {
        event.preventDefault();
        // What takes something away is not run from a field: Enter goes to its button first.
        const run = dialog?.querySelector<HTMLElement>('[data-primary]:enabled');
        if (sheet.plan?.destructive && run) run.focus();
        else void confirmSheet();
      } else if (event.key === 'Tab' && dialog) {
        // A modal keeps focus inside: Tab wraps around its controls.
        const focusable = [
          ...dialog.querySelectorAll<HTMLElement>(
            'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex="0"]',
          ),
        ];
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        const active = document.activeElement;
        const inside = !!active && dialog.contains(active);
        if (!inside || (event.shiftKey && active === first) || (!event.shiftKey && active === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [sheet]);

  // A review starts on what one came for: its text field, else, once the plan arrives, the button
  // that runs it, or Cancel when it takes something away (and in a Reset). A checkbox, or a list
  // with nothing chosen, gets the focus only where that is the way on: Space, which presses a
  // button, would tick it instead.
  const open = !!sheet;
  const ready = !!plan && !sheet?.busy;
  const destructive = plan?.destructive;
  const returnFocus = useRef<HTMLElement | null>(null);
  // What had focus last outside the sheet: a field can take focus as the sheet mounts, before
  // the effect below runs (and before the sheet's ref is set).
  const outside = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && !event.target.closest('[data-operation-sheet]'))
        outside.current = event.target;
    };
    window.addEventListener('focusin', onFocusIn);
    return () => window.removeEventListener('focusin', onFocusIn);
  }, []);
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    returnFocus.current =
      active instanceof HTMLElement && !active.closest('[data-operation-sheet]') ? active : outside.current;
    return () => {
      const target = returnFocus.current;
      const active = document.activeElement;
      // Still in the sheet while it animates away: it goes back too (else it ends up nowhere).
      const leaving = !!active?.closest('[data-operation-sheet]');
      if (target?.isConnected && (!active || active === document.body || leaving))
        target.focus({ preventScroll: true });
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const element = dialogRef.current;
    if (!element) return;
    const active = document.activeElement;
    if (active && element.contains(active) && active !== element) return;
    const find = (selector: string) => element.querySelector<HTMLElement>(selector);
    const target =
      (element.hasAttribute('data-reset') ? find('[data-cancel]') : null) ??
      find('input:not([type="checkbox"], :disabled), textarea:not(:disabled)') ??
      find('[data-way-on]:not(:disabled)') ??
      (ready && !destructive ? find('[data-primary]:enabled') : null) ??
      (ready ? find('[data-cancel]') : null) ??
      element;
    target.focus({ preventScroll: true });
  }, [open, ready, destructive]);
  useEffect(() => {
    // It takes something away since the repository changed: not with the Enter meant for before.
    const dialog = dialogRef.current;
    if (destructive && dialog?.querySelector('[data-primary]') === document.activeElement)
      dialog?.querySelector<HTMLElement>('[data-cancel]')?.focus({ preventScroll: true });
  }, [destructive]);
  // Asked to run what cannot run: the field that is wrong gets focus, to be put right, or the list
  // in which nothing is chosen yet.
  const attempts = sheet?.attempts ?? 0;
  useEffect(() => {
    if (attempts === 0) return;
    const find = (selector: string) => dialogRef.current?.querySelector<HTMLElement>(selector);
    const wrong = find('[aria-invalid="true"]') ?? find('[role="radio"][data-way-on]');
    if (wrong && document.activeElement !== wrong) wrong.focus();
  }, [attempts]);

  return dialogRef;
}
