import { useRef, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';

/**
 * The buttons of a radio group: one tab stop, arrow keys, Home and End move the choice, and focus
 * with it. Gives the props of the button at an index; the group itself takes `role="radiogroup"`.
 * Without a `value` nothing is chosen yet: the first is where the group is entered, and in a
 * review the way on (see `useSheetDialog`). One that is `disabled` cannot be chosen.
 */
export function useRadioGroup<T extends string>(
  options: readonly { readonly value: T; readonly disabled?: boolean }[],
  value: T | undefined,
  onChange: (value: T) => void,
) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = options.findIndex((option) => option.value === value);
  const current =
    chosen >= 0
      ? chosen
      : Math.max(
          0,
          options.findIndex((option) => !option.disabled),
        );
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const enabled = options.map((_, i) => i).filter((i) => !options[i]!.disabled);
    const at = enabled.indexOf(index);
    let next: number | undefined;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = enabled[(at + 1) % enabled.length];
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      next = enabled[(at - 1 + enabled.length) % enabled.length];
    else if (event.key === 'Home') next = enabled[0];
    else if (event.key === 'End') next = enabled.at(-1);
    else return;
    event.preventDefault();
    if (next === undefined || next === index) return;
    // What the choice brings may take focus as it appears (a field to fill in): that is for one who
    // clicked. The arrow keys stay in the group, or they could not get past this choice.
    flushSync(() => onChange(options[next]!.value));
    buttons.current[next]?.focus();
  };
  return (index: number) => ({
    ref: (element: HTMLButtonElement | null) => {
      buttons.current[index] = element;
    },
    type: 'button' as const,
    role: 'radio' as const,
    'aria-checked': options[index]!.value === value,
    'data-way-on': (value === undefined && index === current) || undefined,
    tabIndex: index === current ? 0 : -1,
    onClick: () => {
      if (!options[index]!.disabled) onChange(options[index]!.value);
    },
    onKeyDown: (event: KeyboardEvent) => onKeyDown(event, index),
  });
}
