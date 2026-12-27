import { create } from 'zustand';

/** Where the choice is kept, for the views opened later. */
const KEY = 'lanefold.flag.searchFilter';

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

const useStore = create<{ readonly filter: boolean }>(() => ({ filter: stored() }));

function setFilter(filter: boolean): void {
  useStore.setState({ filter });
  try {
    localStorage.setItem(KEY, filter ? '1' : '0');
  } catch {
    // Not persisted; fine.
  }
}

/**
 * Whether a search leaves only the commits it finds (else it dims the others): one choice for
 * every view, those already open too.
 */
export function useSearchFilter(): readonly [boolean, (filter: boolean) => void] {
  return [useStore((state) => state.filter), setFilter];
}

const HELP_KEY = 'lanefold.searchHelp';
type SearchHelp = 'automatic' | 'manual' | 'off';
function storedHelp(): SearchHelp {
  try {
    const saved = localStorage.getItem(HELP_KEY);
    if (saved === 'manual' || saved === 'off') return saved;
  } catch {
    /* storage unavailable */
  }
  return 'automatic';
}
export const useHelpMode = create<{ mode: SearchHelp }>(() => ({ mode: storedHelp() }));
export function setHelpMode(mode: SearchHelp) {
  useHelpMode.setState({ mode });
  try {
    localStorage.setItem(HELP_KEY, mode);
  } catch {
    /* current session only */
  }
}
