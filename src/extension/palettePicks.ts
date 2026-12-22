import * as vscode from 'vscode';
import { displayRev } from '../shared/oid';
import { branchRevision, type BranchChoice } from '../core/repo/branchChoices';
import type { CommitChoice, MergeSources, TagChoice } from '../core/repo/commandChoices';
import type { Repository } from '../core/repo/repository';
import type { StashEntry } from '../shared/models';
import { stashChoice, type CheckoutChoice } from '../shared/paletteCommands';
import { age, item as branchItem } from './quickPicks';

/*
 * The pickers of the commands that merge, cherry-pick, check out and apply a stash (those of the
 * commands on branches are in quickPicks).
 */

/** A branch, tag or commit in a picker: `value` is what picking it stands for. */
interface ValueItem<T> extends vscode.QuickPickItem {
  readonly value?: T;
}

const separator = <T>(label: string): ValueItem<T> => ({ label, kind: vscode.QuickPickItemKind.Separator });

function section<T>(items: ValueItem<T>[], label: string, list: readonly ValueItem<T>[]): void {
  if (list.length > 0) items.push(separator(label), ...list);
}

const branchItems = (choices: readonly BranchChoice[]): ValueItem<string>[] =>
  choices.map((choice) => ({ ...branchItem(choice), value: branchRevision(choice) }));

const tagItem = (tag: TagChoice): vscode.QuickPickItem => ({
  label: `$(tag) ${tag.name}`,
  description: tag.time ? age(tag.time) : undefined,
});

const commitItem = (commit: CommitChoice): vscode.QuickPickItem => ({
  label: `$(git-commit) ${commit.subject}`,
  description: `${commit.sha.slice(0, 8)} · ${commit.author} · ${age(commit.time)}`,
});

/**
 * A picker of one item that also takes what is typed when it names none of them (a commit hash,
 * any revision). Resolves the item, the text typed, or undefined if dismissed.
 */
function pickOrType<T>(
  title: string,
  placeholder: string,
  items: readonly ValueItem<T>[],
): Promise<ValueItem<T> | string | undefined> {
  const quickPick = vscode.window.createQuickPick<ValueItem<T>>();
  quickPick.title = title;
  quickPick.placeholder = placeholder;
  quickPick.matchOnDescription = true;
  quickPick.matchOnDetail = true;
  quickPick.items = items;
  return new Promise((resolve) => {
    quickPick.onDidAccept(() => {
      resolve(quickPick.selectedItems[0] ?? (quickPick.value.trim() || undefined));
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      resolve(undefined);
      quickPick.dispose();
    });
    quickPick.show();
  });
}

/**
 * Picks what to merge into the checked-out branch: the branches used recently first, then the
 * other local branches by latest commit, the remote branches, and the tags, newest first. Any
 * other revision (a commit hash) can be typed. Resolves the revision, or undefined if dismissed.
 */
export async function pickMergeSource(repo: Repository, sources: MergeSources): Promise<string | undefined> {
  const items: ValueItem<string>[] = [];
  section(items, 'Recent', branchItems(sources.recent));
  section(items, 'Branches', branchItems(sources.branches));
  section(items, 'Remote branches', branchItems(sources.remotes));
  section(
    items,
    'Tags',
    sources.tags.map((tag) => ({ ...tagItem(tag), value: `refs/tags/${tag.name}` })),
  );
  const picked = await pickOrType(
    `Merge into ${sources.current ?? 'HEAD'} — ${repo.name}`,
    'A branch or tag, or type any revision (a commit hash) and press Enter',
    items,
  );
  return typeof picked === 'string' ? picked : picked?.value;
}

/**
 * Picks where to cherry-pick from: a branch (its commits are picked next), in the order
 * {@link pickMergeSource} lists them, or a commit typed by its hash, which is picked as it is.
 */
export async function pickCherryPickSource(
  repo: Repository,
  sources: MergeSources,
): Promise<{ readonly branch: string } | { readonly commit: string } | undefined> {
  const items: ValueItem<string>[] = [];
  section(items, 'Recent', branchItems(sources.recent));
  section(items, 'Branches', branchItems(sources.branches));
  section(items, 'Remote branches', branchItems(sources.remotes));
  const picked = await pickOrType(
    `Cherry-pick onto ${sources.current ?? 'HEAD'} (1/2): from which branch? — ${repo.name}`,
    'A branch to pick commits from, or type a commit hash and press Enter',
    items,
  );
  if (typeof picked === 'string') return { commit: picked };
  return picked?.value ? { branch: picked.value } : undefined;
}

/**
 * Picks commits of `source` to cherry-pick: the latest ones the checked-out branch lacks, as
 * `load` reads them (it is stopped if the picker is dismissed first), with boxes to tick; Enter
 * with none ticked takes the commit the list is on. An older commit can be typed by its hash.
 * Resolves their hashes; none when `source` has nothing the branch lacks (and says so);
 * undefined if dismissed.
 */
export function pickCommitsToPick(
  source: string,
  onto: string | undefined,
  load: (
    signal: AbortSignal,
  ) => Promise<{ readonly commits: readonly CommitChoice[]; readonly more: boolean }>,
): Promise<string[] | undefined> {
  const into = onto ?? 'HEAD';
  const quickPick = vscode.window.createQuickPick<ValueItem<string>>();
  quickPick.title = `Cherry-pick onto ${into} (2/2): which commits of ${displayRev(source)}?`;
  quickPick.placeholder = 'Reading the commits…';
  quickPick.canSelectMany = true;
  quickPick.matchOnDescription = true;
  quickPick.busy = true;
  const loading = new AbortController();
  return new Promise((resolve, reject) => {
    quickPick.onDidAccept(() => {
      const ticked = quickPick.selectedItems.flatMap((item) => (item.value ? [item.value] : []));
      // With none ticked: a hash that was typed, else the commit the list is on, else whatever
      // was typed (another revision).
      const typed = quickPick.value.trim();
      const one = /^[0-9a-f]{4,64}$/i.test(typed) ? typed : (quickPick.activeItems[0]?.value ?? typed);
      const commits = ticked.length > 0 ? ticked : one ? [one] : [];
      // Enter on nothing at all keeps the picker open.
      if (commits.length === 0) return;
      resolve(commits);
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      loading.abort();
      resolve(undefined);
      quickPick.dispose();
    });
    quickPick.show();
    load(loading.signal).then(
      ({ commits, more }) => {
        if (loading.signal.aborted) return;
        if (commits.length === 0) {
          resolve([]);
          quickPick.hide();
          void vscode.window.showInformationMessage(
            `Lanefold: ${into} already has every commit of ${displayRev(source)}.`,
          );
          return;
        }
        quickPick.items = commits.map((commit) => ({ ...commitItem(commit), value: commit.sha }));
        quickPick.placeholder = more
          ? `Tick commits (the latest ${commits.length} are listed), or type the hash of an older one, and press Enter`
          : 'Tick the commits to pick and press Enter';
        quickPick.busy = false;
      },
      (error: unknown) => {
        if (loading.signal.aborted) return;
        reject(error instanceof Error ? error : new Error(String(error)));
        quickPick.hide();
      },
    );
  });
}

/**
 * Picks what to check out that is not a branch (Switch Branch… has those): a tag, the newest
 * first, or one of the latest commits of the checked-out branch. Anything else can be typed (a
 * commit hash, `HEAD~3`).
 */
export async function pickCheckoutTarget(
  repo: Repository,
  tags: readonly TagChoice[],
  commits: readonly CommitChoice[],
): Promise<CheckoutChoice | undefined> {
  const items: ValueItem<CheckoutChoice>[] = [];
  section(
    items,
    'Tags',
    tags.map((tag) => ({ ...tagItem(tag), value: { tag: `refs/tags/${tag.name}` } })),
  );
  section(
    items,
    'Recent commits',
    commits.map((commit) => ({ ...commitItem(commit), value: { commit: commit.sha } })),
  );
  const picked = await pickOrType(
    `Check out — ${repo.name}`,
    'A tag or a commit, or type any revision (a commit hash, HEAD~3) and press Enter',
    items,
  );
  return typeof picked === 'string' ? { typed: picked } : picked?.value;
}

/** Picks a stash to apply or pop, the newest first, each with its message, branch and age. */
export async function pickStash(
  repo: Repository,
  entries: readonly StashEntry[],
  verb: 'Apply' | 'Pop',
): Promise<StashEntry | undefined> {
  const picked = await vscode.window.showQuickPick(
    entries.map((entry): ValueItem<StashEntry> => {
      const { title, description, detail } = stashChoice(entry);
      return { label: `$(git-stash) ${title}`, description, detail, value: entry };
    }),
    {
      title: `${verb} stash — ${repo.name}`,
      placeHolder: 'Type to find a stash',
      matchOnDescription: true,
      matchOnDetail: true,
    },
  );
  return picked?.value;
}
