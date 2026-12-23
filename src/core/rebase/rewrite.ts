import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RefsSnapshot } from '../../shared/models';
import {
  groupRewrite,
  groupMessage,
  groupTip,
  layoutTodo,
  staysInPlace,
  type FileList,
  type RebaseSetup,
  type RebaseStart,
  type ReplayOptions,
  type RewriteCommit,
  type RewriteEntry,
  type RewriteRange,
  type RewriteSimulation,
  type RewriteStep,
} from '../../shared/rewrite';
import { lookIntoMerges, MAX_NAMED_FILES, type MergeCommit } from './mergeChanges';
import { displayRev } from '../../shared/oid';
import { revisions } from '../git/args';
import { INTERNAL_IDENTITY } from '../git/identity';
import { resolveCommit } from '../git/queries';
import type { Repository } from '../repo/repository';
import { mergeBaseOf, rebaseStarts, resolveStart, startName } from './setup';

/** The most commits the history editor takes at once. */
export const MAX_REWRITE_COMMITS = 1000;
/** Beyond this many commits after the first change, the dry run is skipped (too slow to be live). */
const MAX_SIMULATED_STEPS = 300;

/** A commit of the range plus its tree (for the dry run). */
export interface RangeCommit extends RewriteCommit {
  readonly tree: string;
}

export interface Range extends RewriteRange {
  readonly commits: readonly RangeCommit[];
  /** The merge commits of the range: a rebase replays none of them. */
  readonly mergeCommits?: readonly string[];
}

const rangeRevs = (base: string | null) => (base ? revisions('HEAD', `^${base}`) : revisions('HEAD'));

/**
 * The commits after `base` up to HEAD, oldest first, with full messages. `base` must be an
 * ancestor of HEAD (or `null` for the whole history). Counts merges instead of listing them.
 */
export function readRewriteRange(
  repo: Repository,
  base: string | null,
  limit = MAX_REWRITE_COMMITS,
): Promise<Range | undefined> {
  return readCommits(repo, base, base, limit);
}

/** The commits of a range that git lists for a rebase: not those made of what a merge changed. */
export function listedCommits(range: Pick<Range, 'commits'>): RangeCommit[] {
  return range.commits.filter((commit) => !commit.fromMerge);
}

/**
 * The commits of HEAD that `exclude` lacks (every commit, without one), as git's rebase lists
 * them: oldest first, and without the merge commits, whose commits follow one another instead.
 * It is the walk git's own todo comes from, so the order is the order git replays them in.
 * Where a merge changed something itself, a commit of just that stands in its place (git does
 * not list it: see {@link listedCommits}). `base` is what the range says it starts after.
 */
async function readCommits(
  repo: Repository,
  base: string | null,
  exclude: string | null,
  limit: number,
): Promise<Range | undefined> {
  const head = await repo.head();
  if (!head.sha) return undefined;
  const revs = rangeRevs(exclude);
  const list = (extra: string[]) =>
    repo.git(['rev-list', ...extra, ...revs], {
      readOnly: true,
      background: true,
      label: 'Commits to edit',
    });
  const count = async (extra: string[]) => Number((await list(['--count', ...extra])).stdout.trim()) || 0;
  const [total, merges] = await Promise.all([count(['--no-merges']), count(['--merges'])]);
  if (total > limit)
    return { base, head: head.sha, branch: head.branch, commits: [], merges, tooMany: total };
  // With the merges, to know where each one stood. Git sorts the commits before it leaves any
  // out, so without the merges this is the order it replays them in.
  const { stdout } = await repo.git(
    [
      'log',
      '--reverse',
      '--topo-order',
      '--date=raw',
      '-z',
      '--format=%H%x00%P%x00%T%x00%aN%x00%aE%x00%at%x00%an%x00%ae%x00%ad%x00%B',
      ...revs,
    ],
    { readOnly: true, background: true, label: 'Commits to edit' },
  );
  const fields = stdout.split('\0');
  const read: (RangeCommit & { readonly author: MergeCommit['author'] })[] = [];
  for (let i = 0; i + 9 < fields.length; i += 10) {
    const message = fields[i + 9]!.replace(/\s+$/, '');
    read.push({
      sha: fields[i]!.trim(),
      parents: fields[i + 1]!.split(' ').filter(Boolean),
      tree: fields[i + 2]!,
      authorName: fields[i + 3]!,
      authorEmail: fields[i + 4]!,
      authorTime: Number(fields[i + 5]) || 0,
      author: { name: fields[i + 6]!, email: fields[i + 7]!, date: fields[i + 8]! },
      subject: message.split('\n', 1)[0] ?? '',
      message,
    });
  }
  const mergeCommits = read.filter((commit) => commit.parents.length > 1);
  const range = { base, head: head.sha, branch: head.branch, merges };
  if (mergeCommits.length === 0) return { ...range, commits: read.map(({ author: _, ...commit }) => commit) };
  // Which commits came in through a merge. The branch's own line has no more commits in the
  // range than the range has.
  const [mainline, looks] = await Promise.all([
    list(['--first-parent', `--max-count=${total + merges}`]).then(
      (result) => new Set(result.stdout.split('\n').filter(Boolean)),
    ),
    lookIntoMerges(repo, mergeCommits),
  ]);
  const changes = 'changes' in looks ? looks.changes : undefined;
  const commits: RangeCommit[] = [];
  for (const { author: _, ...commit } of read) {
    const side = mainline.has(commit.sha) ? {} : { side: true as const };
    if (commit.parents.length <= 1) {
      commits.push({ ...commit, ...side });
      continue;
    }
    // A merge is left out. What it changed itself takes its place.
    const change = changes?.get(commit.sha);
    if (!change) continue;
    const { merge, files, fileCount, lines, message } = change;
    commits.push({
      ...commit,
      ...side,
      sha: change.commit,
      parents: [change.parent],
      subject: message,
      message,
      fromMerge: { merge, files, fileCount, ...(lines ? { lines } : {}) },
    });
  }
  return {
    ...range,
    commits,
    mergeCommits: mergeCommits.map((commit) => commit.sha),
    ...('unchecked' in looks
      ? { mergesUnchecked: looks.unchecked }
      : looks.resolved.length > 0
        ? { mergesResolved: looks.resolved.length }
        : {}),
  };
}

/** Beyond this many commits on the target's side, they are not compared patch by patch. */
const MAX_COMPARED_COMMITS = 2000;

/** What a rebase range is read with, besides its target. */
export interface RebaseRangeOptions {
  /** Where to start; without it, after where the branch and the target part. */
  readonly start?: RebaseStart;
  /** The repository's refs: with them, the range names the commits it could start after. */
  readonly refs?: RefsSnapshot;
  /**
   * Without a `start`: start after the commit Lanefold is sure the older ones are not the
   * branch's own (needs `refs`), and say why. Else it starts where the two part.
   */
  readonly auto?: boolean;
  readonly limit?: number;
}

/**
 * The commits a rebase of HEAD onto `onto` replays: those `onto` lacks (every commit, when they
 * share no history), or only those after a chosen start, with the ones `onto` already has as
 * other commits marked. When HEAD already contains `onto` and its commits after it are a
 * straight line, there is nothing to move: the range is an ordinary edit of those commits (no
 * `onto`). With a merge among them the rebase lays them out in a straight line, as git does.
 * Throws when `onto` names no commit, or the start cannot be one (a {@link StartProblem}).
 */
export async function readRebaseRange(
  repo: Repository,
  onto: string,
  options: RebaseRangeOptions = {},
): Promise<Range | undefined> {
  const head = await repo.head();
  if (!head.sha) return undefined;
  const sha = await resolveCommit(repo, onto);
  if (!sha) throw new Error(`${displayRev(onto)} is not a commit.`);
  const parted = await mergeBaseOf(repo, head.sha, sha);
  const offered = options.refs
    ? await rebaseStarts(repo, options.refs, head.sha, { rev: onto, sha }, parted)
    : undefined;
  const picked = !options.start && options.auto ? offered?.suggested : undefined;
  const resolved = await resolveStart(
    repo,
    head.sha,
    sha,
    picked ? { kind: 'after', rev: picked.rev } : options.start,
    { branch: head.branch ?? 'HEAD', target: displayRev(onto) },
    parted,
  );
  const { mergeBase, base } = resolved;
  // Read from what git is given, the target or the commit to start after: with several merge
  // bases, one of them does not bound the range.
  const range = await readCommits(
    repo,
    base,
    resolved.start ? base : sha,
    options.limit ?? MAX_REWRITE_COMMITS,
  );
  if (!range || (!resolved.start && mergeBase === sha && range.merges === 0)) return range;
  const target = { rev: onto, sha };
  const rebase: RebaseSetup = {
    mergeBase,
    start: resolved.start && {
      sha: base!,
      rev: startName(options.refs, base!, resolved.start.sha === base ? resolved.start.rev : undefined),
    },
    leftOut: resolved.leftOut,
    auto: resolved.start ? picked?.why : undefined,
    starts: offered?.starts ?? [],
  };
  // What HEAD holds already has none of its commits as another commit.
  if (range.commits.length === 0 || mergeBase === sha) return { ...range, onto: target, rebase };
  return { ...range, onto: target, rebase, alreadyThere: await alreadyThere(repo, sha, head.sha) };
}

/**
 * The range of a history edit: the commits after `base`, or with `onto` those a rebase onto it
 * replays. There `base` is the commit to start after (`null`: where the two part), unless
 * `options.start` says where.
 */
export function readRange(
  repo: Repository,
  base: string | null,
  onto?: string,
  options: RebaseRangeOptions = {},
): Promise<Range | undefined> {
  if (!onto) return readRewriteRange(repo, base);
  const start: RebaseStart | undefined =
    options.start ?? (base !== null ? { kind: 'after', rev: base } : undefined);
  return readRebaseRange(repo, onto, { ...options, start });
}

/** Commits of `head` whose changes `onto` already has, as another commit with the same patch. */
async function alreadyThere(repo: Repository, onto: string, head: string): Promise<string[]> {
  try {
    const ahead = await repo.git(['rev-list', '--count', ...revisions(onto, `^${head}`)], {
      readOnly: true,
      background: true,
      label: 'Commits to compare',
    });
    if ((Number(ahead.stdout.trim()) || 0) > MAX_COMPARED_COMMITS) return [];
    const { stdout } = await repo.git(
      ['rev-list', '--cherry-mark', '--right-only', '--no-merges', ...revisions(`${onto}...${head}`)],
      { readOnly: true, background: true, label: 'Commits already there' },
    );
    return stdout
      .split('\n')
      .filter((line) => line.startsWith('='))
      .map((line) => line.slice(1).trim());
  } catch {
    // Only a hint: without it every commit starts out picked.
    return [];
  }
}

async function internalCommit(repo: Repository, tree: string, parents: string[], message: string) {
  const { stdout } = await repo.git(
    ['commit-tree', '--no-gpg-sign', ...parents.flatMap((p) => ['-p', p]), '-F', '-', tree],
    { env: INTERNAL_IDENTITY, stdin: message, background: true, label: 'History edit' },
  );
  return stdout.trim();
}

/**
 * Creates the carrier commits that hold the new messages: same tree as the group's last
 * commit, that commit as parent, the message as the only content. Applied with `fixup -C`,
 * a carrier changes no file and replaces the message, keeping the original author.
 */
export async function createCarriers(
  repo: Repository,
  entries: readonly RewriteEntry[],
  messageOf: (sha: string) => string | undefined,
): Promise<Map<string, string>> {
  /** Group head → carrier. */
  const carriers = new Map<string, string>();
  for (const group of groupRewrite(entries)) {
    if (!group.newMessage) continue;
    const tip = groupTip(group);
    carriers.set(
      group.head.sha,
      await internalCommit(repo, `${tip}^{tree}`, [tip], `${groupMessage(group, messageOf)}\n`),
    );
  }
  return carriers;
}

// eslint-disable-next-line no-control-regex
const TODO_LINE = /^(?:(?:pick|edit|drop|fixup(?: -C)?) [0-9a-f]{40,64}|exec [^\n\r\u0000]+)$/;

export interface RebaseScript {
  /** Node (or Electron in node mode) to run the sequence editor with. */
  readonly node: string;
  readonly sequenceEditor: string;
}

/**
 * The environment that makes git run Lanefold's sequence editor: through git's shell, with the
 * paths in variables so they are never re-parsed, and ELECTRON_RUN_AS_NODE reaching only this
 * command (not hooks).
 */
export function sequenceEditorEnv(script: RebaseScript): Record<string, string> {
  return {
    GIT_SEQUENCE_EDITOR: 'ELECTRON_RUN_AS_NODE=1 "$LANEFOLD_NODE" "$LANEFOLD_SEQ"',
    LANEFOLD_NODE: script.node,
    LANEFOLD_SEQ: script.sequenceEditor,
  };
}

/**
 * Runs `git rebase -i <args>` with Lanefold's sequence editor, which installs the planned todo
 * after checking that git is about to rebase exactly `expected` (oldest first).
 */
export async function runPlannedRebase(
  repo: Repository,
  script: RebaseScript,
  options: {
    readonly args: readonly string[];
    readonly expected: readonly string[];
    readonly entries: readonly RewriteEntry[];
    /** A command to run after each resulting commit. */
    readonly exec?: string;
    readonly messageOf: (sha: string) => string | undefined;
    readonly env: Record<string, string>;
    readonly label: string;
    readonly info: Record<string, unknown>;
  },
): Promise<void> {
  const carriers = await createCarriers(repo, options.entries, options.messageOf);
  const layout = layoutTodo(
    options.entries,
    (group) => carriers.get(group.head.sha) ?? '',
    options.expected,
    options.exec,
  );
  // git would stop on a line it cannot parse, mid-rebase: never hand it one.
  const bad = layout.lines.find((line) => !TODO_LINE.test(line));
  if (bad !== undefined) throw new Error(`Internal error: unexpected todo line “${bad}”.`);
  const planPath = join(tmpdir(), `lanefold-rebase-${randomUUID()}.json`);
  await writeFile(
    planPath,
    JSON.stringify({
      ...options.info,
      expected: options.expected,
      lines: layout.lines,
      anchors: layout.anchors,
    }),
  );
  try {
    await repo.git(['rebase', ...options.args], {
      label: options.label,
      env: {
        ...options.env,
        ...sequenceEditorEnv(script),
        LANEFOLD_REBASE_PLAN: planPath,
        // No step needs a message from an editor (new messages come from carriers).
        GIT_EDITOR: 'true',
      },
    });
  } finally {
    await rm(planPath, { force: true });
  }
}

/**
 * After a finished history edit: which commit each original commit became. Pairs the plan's
 * groups with the new commits of base..HEAD (oldest first) and checks that each pair has the
 * same author and author date. `undefined` when they do not line up (e.g. a step was skipped).
 * A split commit became its parts plus what was left (which kept its author and date): it maps
 * to that last one.
 */
export async function mapRewritten(
  repo: Repository,
  base: string | null,
  groups: readonly (readonly string[])[],
  authorOf: (sha: string) => { name: string; time: number } | undefined,
  splits: readonly string[] = [],
): Promise<Record<string, string> | undefined> {
  const { stdout } = await repo.git(
    ['log', '--reverse', '-z', '--format=%H%x00%aN%x00%at', ...rangeRevs(base)],
    {
      readOnly: true,
      background: true,
      label: 'Map rewritten commits',
    },
  );
  const fields = stdout.split('\0');
  const commits: { sha: string; name: string; time: number }[] = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    commits.push({ sha: fields[i]!.trim(), name: fields[i + 1]!, time: Number(fields[i + 2]) });
  }
  if (splits.length === 0 && commits.length !== groups.length) return undefined;
  const split = new Set(splits);
  const by = (sha: string | undefined) => {
    const author = sha ? authorOf(sha) : undefined;
    return (commit: { name: string; time: number }) =>
      !!author && author.name === commit.name && author.time === commit.time;
  };
  const map: Record<string, string> = {};
  let next = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!;
    let at = next;
    if (split.has(group[0]!)) {
      // What was left of it, after its parts; with nothing left, its last part (the one before
      // the next group's commit).
      const rest = commits.findIndex((commit, index) => index >= next && by(group[0])(commit));
      const following = groups[i + 1]
        ? commits.findIndex((commit, index) => index > next && by(groups[i + 1]![0])(commit))
        : commits.length;
      at = rest >= 0 ? rest : following - 1;
      if (at < next) return undefined;
    } else if (!commits[at] || !by(group[0])(commits[at]!)) return undefined;
    for (const sha of group) map[sha] = commits[at]!.sha;
    next = at + 1;
  }
  return next === commits.length ? map : undefined;
}

/** Remembers dry-run results across plans: applying commit C onto tree T always gives the same. */
export class SimulationCache {
  private readonly merges = new Map<string, { tree: string; files?: string[] }>();
  /** Tree → a commit with that tree (merge-tree takes commits before git 2.45). */
  private readonly commits = new Map<string, string>();

  /** `how`: what else the result depends on (a side preferred where both changed a line). */
  merge(tree: string, commit: string, how = ''): { tree: string; files?: string[] } | undefined {
    return this.merges.get(`${how}${tree}:${commit}`);
  }

  setMerge(tree: string, commit: string, result: { tree: string; files?: string[] }, how = ''): void {
    if (this.merges.size > 20_000) this.merges.clear();
    this.merges.set(`${how}${tree}:${commit}`, result);
  }

  commitFor(tree: string): string | undefined {
    return this.commits.get(tree);
  }

  setCommit(tree: string, commit: string): void {
    if (this.commits.size > 20_000) this.commits.clear();
    this.commits.set(tree, commit);
  }
}

/**
 * Dry-runs a plan step by step with `git merge-tree --write-tree --merge-base`: each commit is
 * applied (as a cherry-pick would) onto the tree the previous steps produced. Nothing touches
 * the working tree, the index or any ref; the intermediate states are dangling commits.
 * After the first conflict the outcome depends on how it is resolved, so later steps are
 * 'unknown'.
 */
export async function simulateRewrite(
  repo: Repository,
  range: Range,
  entries: readonly RewriteEntry[],
  cache: SimulationCache,
  signal?: AbortSignal,
  /** The side whose lines git keeps where both changed the same ones (the rebase's `-X`). */
  prefer?: ReplayOptions['prefer'],
): Promise<RewriteSimulation> {
  const features = repo.runner.features;
  if (!features.mergeTreeMergeBase) return { supported: false, skipped: 'git', steps: [] };
  // Each commit is merged onto what was replayed so far, which is "ours" as in the rebase itself.
  const strategy = prefer === 'target' ? 'ours' : prefer === 'branch' ? 'theirs' : undefined;
  if (strategy && !features.mergeTreeStrategyOption) return { supported: false, skipped: 'git', steps: [] };
  const bySha = new Map(range.commits.map((commit) => [commit.sha, commit]));
  const groups = groupRewrite(entries);
  const heads = new Set(groups.map((group) => group.head));
  const order = groups.flatMap((group) => [group.head, ...group.members]);
  if (order.length > MAX_SIMULATED_STEPS) return { supported: false, skipped: 'size', steps: [] };

  const emptyTree = await treeFor(repo, '');
  const treeOfCommit = async (sha: string | undefined): Promise<string> => {
    if (!sha) return emptyTree;
    const known = bySha.get(sha)?.tree;
    if (known) return known;
    // With --verify: without it, rev-parse prints "--end-of-options" back before the tree.
    const { stdout } = await repo.git(['rev-parse', '-q', '--verify', ...revisions(`${sha}^{tree}`)], {
      readOnly: true,
      background: true,
    });
    return stdout.trim();
  };
  const commitWithTree = async (tree: string): Promise<string> => {
    let commit = cache.commitFor(tree);
    if (!commit) {
      commit = await internalCommit(repo, tree, [], 'lanefold dry run\n');
      cache.setCommit(tree, commit);
    }
    return commit;
  };

  // A rebase replays onto its target; an edit in place, onto the commit it starts after.
  const start = range.onto?.sha ?? range.base;
  let current = await treeOfCommit(start ?? undefined);
  if (start) cache.setCommit(current, start);
  const steps: RewriteStep[] = [];
  let blocked = false;
  // What the commit being put together starts from. When a commit folded in takes it back to
  // that, git stops: it does not leave an empty commit unasked.
  let below = current;
  const cancels = (entry: RewriteEntry, tree: string) =>
    !heads.has(entry) && tree === below && tree !== current;
  for (const entry of order) {
    if (heads.has(entry)) below = current;
    if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    const commit = bySha.get(entry.sha);
    if (!commit || blocked) {
      steps.push({ sha: entry.sha, status: 'unknown' });
      continue;
    }
    const parentTree = await treeOfCommit(commit.parents[0]);
    const startedEmpty = parentTree === commit.tree;
    if (current === parentTree) {
      // Exactly where it was made: it applies as is.
      steps.push({ sha: entry.sha, status: cancels(entry, commit.tree) ? 'cancels' : 'clean' });
      current = commit.tree;
      cache.setCommit(commit.tree, commit.sha);
      continue;
    }
    let result = cache.merge(current, commit.sha, strategy);
    if (!result) {
      const base = commit.parents[0] ?? (await commitWithTree(emptyTree));
      const ours = await commitWithTree(current);
      const merged = await repo.git(
        [
          'merge-tree',
          '--write-tree',
          '--name-only',
          '--no-messages',
          `--merge-base=${base}`,
          ...(strategy ? ['-X', strategy] : []),
          ...revisions(ours, commit.sha),
        ],
        { readOnly: true, background: true, label: 'Predict history edit', okExitCodes: [0, 1] },
      );
      const lines = merged.stdout.split('\n');
      result =
        merged.exitCode === 0
          ? { tree: lines[0]!.trim() }
          : { tree: lines[0]!.trim(), files: lines.slice(1).filter(Boolean) };
      cache.setMerge(current, commit.sha, result, strategy);
    }
    if (result.files) {
      steps.push({ sha: entry.sha, status: 'conflict', files: result.files });
      blocked = true;
      continue;
    }
    steps.push({
      sha: entry.sha,
      status: cancels(entry, result.tree)
        ? 'cancels'
        : result.tree === current && !startedEmpty
          ? 'empty'
          : 'clean',
    });
    current = result.tree;
  }
  if (blocked || range.merges === 0 || !staysInPlace(range)) return { supported: true, steps };
  return {
    supported: true,
    steps,
    differing: await differingFiles(repo, await treeOfCommit(range.head), current),
  };
}

/** The files that differ between two trees, the first {@link MAX_NAMED_FILES} by name. */
export async function differingFiles(repo: Repository, from: string, to: string): Promise<FileList> {
  if (from === to) return { files: [], fileCount: 0 };
  const { stdout } = await repo.git(
    [
      'diff-tree',
      '-r',
      '-z',
      '--name-only',
      '--no-renames',
      '--no-ext-diff',
      '--ignore-submodules=none',
      ...revisions(from, to),
    ],
    { readOnly: true, background: true, label: 'Files that change' },
  );
  const files = stdout.split('\0').filter(Boolean);
  return { files: files.slice(0, MAX_NAMED_FILES), fileCount: files.length };
}

/**
 * Dry-runs folding the staged changes into `target`, a commit of `range`: a commit with the
 * index's tree on top of HEAD (dangling, like the other dry-run states) is folded in right
 * after `target` as a fixup, and the commits after it are replayed.
 */
export async function simulateAmendInto(
  repo: Repository,
  range: Range,
  target: string,
): Promise<RewriteSimulation> {
  if (!repo.runner.features.mergeTreeMergeBase) return { supported: false, skipped: 'git', steps: [] };
  const { stdout } = await repo.git(['write-tree'], { background: true, label: 'Predict amend' });
  const tree = stdout.trim();
  const staged = await internalCommit(repo, tree, [range.head], 'lanefold dry run\n');
  const commits: RangeCommit[] = [
    ...range.commits,
    {
      sha: staged,
      parents: [range.head],
      tree,
      authorName: INTERNAL_IDENTITY.GIT_AUTHOR_NAME,
      authorEmail: INTERNAL_IDENTITY.GIT_AUTHOR_EMAIL,
      authorTime: 0,
      subject: 'lanefold dry run',
      message: 'lanefold dry run',
    },
  ];
  const entries: RewriteEntry[] = range.commits.flatMap((commit) =>
    commit.sha === target
      ? [
          { sha: commit.sha, action: 'pick' as const },
          { sha: staged, action: 'fixup' as const },
        ]
      : [{ sha: commit.sha, action: 'pick' as const }],
  );
  const simulation = await simulateRewrite(repo, { ...range, commits }, entries, new SimulationCache());
  // The staged changes are part of the target's step.
  return {
    ...simulation,
    steps: simulation.steps.map((step) => (step.sha === staged ? { ...step, sha: target } : step)),
  };
}

async function treeFor(repo: Repository, content: ''): Promise<string> {
  const { stdout } = await repo.git(['hash-object', '-t', 'tree', '--stdin'], {
    stdin: content,
    readOnly: true,
    background: true,
  });
  return stdout.trim();
}
