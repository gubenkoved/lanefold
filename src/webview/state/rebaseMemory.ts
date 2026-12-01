import { create } from 'zustand';
import type { Operation } from '../../shared/operations';
import {
  NO_REBASE_MEMORY,
  parseRebaseMemory,
  rebaseMemoryKey,
  rememberCommand,
  rememberRebase,
  withRemembered,
  type RebaseMemory,
  type RememberedOptions,
} from '../../shared/rebaseMemory';
import { hostRpc } from './store';

type RebaseOperation = Extract<Operation, { kind: 'rebase' }>;

interface MemoryStore {
  /** What is remembered of each repository's rebases, once read (the host keeps it). */
  readonly byRepo: Readonly<Record<string, RebaseMemory>>;
  /** The options the rebase being set up took from memory (to say so, and to take them back). */
  readonly applied?: { readonly repoId: string; readonly options: readonly (keyof RememberedOptions)[] };
}

const useRebaseMemory = create<MemoryStore>(() => ({ byRepo: {} }));

/** What is remembered of a repository's rebases (read from the host the first time). */
async function load(repoId: string): Promise<RebaseMemory> {
  const known = useRebaseMemory.getState().byRepo[repoId];
  if (known) return known;
  const memory = await hostRpc()
    .call('storage.get', { key: rebaseMemoryKey(repoId) })
    .then(parseRebaseMemory)
    .catch(() => NO_REBASE_MEMORY);
  useRebaseMemory.setState((state) => ({ byRepo: { ...state.byRepo, [repoId]: memory } }));
  return memory;
}

function store(repoId: string, memory: RebaseMemory): void {
  useRebaseMemory.setState((state) => ({ byRepo: { ...state.byRepo, [repoId]: memory } }));
  void hostRpc()
    .call('storage.set', { key: rebaseMemoryKey(repoId), value: memory })
    .catch(() => undefined);
}

/**
 * A rebase as it is set up to start: with the options chosen last time where it sets none
 * itself. Which ones those are is kept, for the review to say.
 */
export async function withRebaseMemory(repoId: string, operation: RebaseOperation): Promise<RebaseOperation> {
  const { operation: started, remembered } = withRemembered(operation, await load(repoId));
  useRebaseMemory.setState({
    applied: remembered.length > 0 ? { repoId, options: remembered } : undefined,
  });
  return started;
}

/**
 * A rebase ran: where the branch was rebased onto, the command run after each commit, and (for
 * one set up in the review) the options chosen are what the next one starts from.
 */
export function noteRebase(
  repoId: string,
  rebase: {
    readonly onto: string;
    readonly branch?: string;
    readonly exec?: string;
    readonly options?: RememberedOptions;
  },
): void {
  void load(repoId).then((memory) => store(repoId, rememberRebase(memory, rebase)));
  useRebaseMemory.setState({ applied: undefined });
}

/**
 * A command was run to decide a bisect: it is offered the next time a command is typed, for a
 * bisect or a rebase.
 */
export function noteCommand(repoId: string, command: string): void {
  void load(repoId).then((memory) => store(repoId, rememberCommand(memory, command)));
}

/** Forgets what was remembered of a repository's rebases. */
export function forgetRebases(repoId: string): void {
  store(repoId, NO_REBASE_MEMORY);
  useRebaseMemory.setState({ applied: undefined });
}

/** The options the rebase being set up for `repoId` took from memory. */
export function useRememberedOptions(repoId: string | undefined): readonly (keyof RememberedOptions)[] {
  const applied = useRebaseMemory((state) => state.applied);
  return repoId && applied?.repoId === repoId ? applied.options : NO_OPTIONS;
}

const NO_OPTIONS: readonly (keyof RememberedOptions)[] = [];
const NO_COMMANDS: readonly string[] = [];

/** The commands run after each commit of earlier rebases of `repoId`, the latest first. */
export function useExecHistory(repoId: string | undefined): readonly string[] {
  return useRebaseMemory((state) => (repoId ? state.byRepo[repoId]?.execHistory : undefined)) ?? NO_COMMANDS;
}

/** Reads a repository's memory ahead of its use (the command field offers earlier commands). */
export function primeRebaseMemory(repoId: string): void {
  void load(repoId);
}
