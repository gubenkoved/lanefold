/**
 * What Lanefold remembers of a repository's rebases, to start the next one from: where each
 * branch was rebased onto, the options last chosen, and the commands run after each commit.
 * Never where a rebase started or which side won its conflicts: those belong to one rebase.
 */

import type { Operation } from './operations';

type RebaseOperation = Extract<Operation, { kind: 'rebase' }>;

/** The options of a rebase worth starting the next one with. */
export type RememberedOptions = Pick<RebaseOperation, 'updateRefs' | 'merges' | 'dates' | 'signoff'>;

export interface RebaseMemory {
  /** The revision each branch was last rebased onto. */
  readonly targets: Readonly<Record<string, string>>;
  readonly options: RememberedOptions;
  /**
   * Commands run after each commit (or to decide a bisect), the latest first: offered when one
   * is typed, never run unasked.
   */
  readonly execHistory: readonly string[];
}

export const NO_REBASE_MEMORY: RebaseMemory = { targets: {}, options: {}, execHistory: [] };

/** Where a repository's memory is stored (the host keeps it per workspace). */
export const rebaseMemoryKey = (repoId: string): string => `rebase:${repoId}`;

const MAX_COMMANDS = 8;
const MAX_TARGETS = 200;

const text = (value: unknown): value is string => typeof value === 'string' && value !== '';

function pickOptions(value: Partial<Record<keyof RememberedOptions, unknown>>): RememberedOptions {
  return {
    ...(typeof value.updateRefs === 'boolean' ? { updateRefs: value.updateRefs } : {}),
    ...(value.merges === 'keep' || value.merges === 'flatten' ? { merges: value.merges } : {}),
    ...(value.dates === 'author' || value.dates === 'now' ? { dates: value.dates } : {}),
    ...(value.signoff === true ? { signoff: true } : {}),
  };
}

/** A stored value as a memory: whatever is not as expected is left out. */
export function parseRebaseMemory(value: unknown): RebaseMemory {
  if (typeof value !== 'object' || value === null) return NO_REBASE_MEMORY;
  const stored = value as { targets?: unknown; options?: unknown; execHistory?: unknown };
  const targets: Record<string, string> = {};
  if (typeof stored.targets === 'object' && stored.targets !== null)
    for (const [branch, rev] of Object.entries(stored.targets)) if (text(rev)) targets[branch] = rev;
  return {
    targets,
    options: typeof stored.options === 'object' && stored.options !== null ? pickOptions(stored.options) : {},
    execHistory: Array.isArray(stored.execHistory)
      ? stored.execHistory.filter(text).slice(0, MAX_COMMANDS)
      : [],
  };
}

/**
 * The memory after a rebase ran. `options`: what was chosen for it, as the next one starts
 * (an option left alone is forgotten); without them, the options stay as they were.
 */
export function rememberRebase(
  memory: RebaseMemory,
  rebase: {
    readonly onto: string;
    readonly branch?: string;
    readonly exec?: string;
    readonly options?: RememberedOptions;
  },
): RebaseMemory {
  const targets = { ...memory.targets };
  if (rebase.branch) {
    // The latest last: when there are too many, the oldest go.
    delete targets[rebase.branch];
    targets[rebase.branch] = rebase.onto;
  }
  const command = rebase.exec?.trim();
  return {
    targets: Object.fromEntries(Object.entries(targets).slice(-MAX_TARGETS)),
    options: rebase.options ? pickOptions(rebase.options) : memory.options,
    execHistory: command
      ? [command, ...memory.execHistory.filter((other) => other !== command)].slice(0, MAX_COMMANDS)
      : memory.execHistory,
  };
}

/**
 * The memory after a command was run for something else than a rebase (to decide a bisect): it
 * is offered wherever a command is typed, like those run after each commit.
 */
export function rememberCommand(memory: RebaseMemory, command: string): RebaseMemory {
  const typed = command.trim();
  if (!typed) return memory;
  return {
    ...memory,
    execHistory: [typed, ...memory.execHistory.filter((other) => other !== typed)].slice(0, MAX_COMMANDS),
  };
}

/**
 * A rebase with the remembered options where it says nothing itself, and which ones those are.
 * What the operation says wins; what neither says is as git is set to.
 */
export function withRemembered(
  operation: RebaseOperation,
  memory: RebaseMemory,
): { readonly operation: RebaseOperation; readonly remembered: readonly (keyof RememberedOptions)[] } {
  const remembered = (Object.keys(memory.options) as (keyof RememberedOptions)[]).filter(
    (key) => operation[key] === undefined && memory.options[key] !== undefined,
  );
  if (remembered.length === 0) return { operation, remembered };
  const added = Object.fromEntries(remembered.map((key) => [key, memory.options[key]]));
  return { operation: { ...operation, ...added }, remembered };
}
