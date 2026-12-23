import type { ResetMode } from '../../../shared/operations';

export const RESET_MODES: readonly { value: ResetMode; label: string; detail: string }[] = [
  {
    value: 'soft',
    label: 'Soft',
    detail: 'Keep your files. Changes from the commits left behind become staged.',
  },
  { value: 'mixed', label: 'Mixed', detail: 'Keep your files. Changes become unstaged.' },
  { value: 'keep', label: 'Keep', detail: 'Update files, stopping if local changes would be overwritten.' },
  { value: 'hard', label: 'Hard', detail: 'Match the target and discard local changes.' },
];

export function resetModeLabel(mode: ResetMode): string {
  return RESET_MODES.find((option) => option.value === mode)!.label;
}
