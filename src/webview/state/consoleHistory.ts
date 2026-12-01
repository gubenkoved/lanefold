import { useEffect } from 'react';
import { create } from 'zustand';
import { consoleHistoryKey, parseConsoleHistory, rememberCommand } from '../../shared/consoleHistory';
import { hostRpc } from './store';

interface HistoryStore {
  /** The commands typed in each repository's console, once read (the host keeps them). */
  readonly byRepo: Readonly<Record<string, readonly string[]>>;
}

const useHistory = create<HistoryStore>(() => ({ byRepo: {} }));

const NONE: readonly string[] = [];

/** Reads a repository's typed commands from the host (once). */
async function load(repoId: string): Promise<readonly string[]> {
  const known = useHistory.getState().byRepo[repoId];
  if (known) return known;
  const stored = await hostRpc()
    .call('storage.get', { key: consoleHistoryKey(repoId) })
    .then(parseConsoleHistory)
    .catch(() => NONE);
  // Read twice at once (the input and a command just run), the first answer stands.
  const history = useHistory.getState().byRepo[repoId] ?? stored;
  useHistory.setState((state) => ({ byRepo: { ...state.byRepo, [repoId]: history } }));
  return history;
}

/** A command was run in a repository's console: ↑ offers it there from now on. */
export function noteTypedCommand(repoId: string, command: string): void {
  void load(repoId).then((history) => {
    const next = rememberCommand(history, command);
    if (next === history) return;
    useHistory.setState((state) => ({ byRepo: { ...state.byRepo, [repoId]: next } }));
    void hostRpc()
      .call('storage.set', { key: consoleHistoryKey(repoId), value: next })
      .catch(() => undefined);
  });
}

/** The commands typed in a repository's console before, oldest first (empty until read). */
export function useTypedCommands(repoId: string | undefined): readonly string[] {
  const history = useHistory((state) => (repoId ? state.byRepo[repoId] : undefined));
  useEffect(() => {
    if (repoId && !history) void load(repoId);
  }, [repoId, history]);
  return history ?? NONE;
}
