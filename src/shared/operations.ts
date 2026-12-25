/**
 * Repository-changing operations: what the webview can ask for, how a plan describes it before
 * anything runs, and what the journal records so every operation can be undone.
 */

import type { BranchesOf, FetchChoice, FetchChoicePreview } from './fetchChoice';
import type { LineSelection } from './hunks';
import type { FileList, MergeChange, RebaseSetup, RebaseStart, ReplayOptions, RewriteEntry } from './rewrite';

export type ResetMode = 'soft' | 'mixed' | 'keep' | 'hard';
export type MergeStrategy = 'auto' | 'no-ff' | 'ff-only' | 'squash';
/** A side of a merge: the branch merged into, or what is merged in. */
export type MergePreference = 'current' | 'incoming';
/** How a pull combines local and incoming commits. */
export type PullMode = 'ff-only' | 'rebase' | 'merge';
/** What a clean deletes: untracked files, ignored ones too, or only ignored ones. */
export type CleanScope = 'untracked' | 'all' | 'ignored';

export type Operation =
  /** Switch to a local branch, a remote branch (creating a tracking branch) or a commit. */
  | {
      readonly kind: 'checkout';
      readonly target: string;
      readonly detach?: boolean;
      readonly trackAs?: string;
      /**
       * Carry uncommitted changes that are in the way over to the target ("smart checkout"):
       * they are stashed, the switch is made, and they are restored there. With neither this nor
       * `leave`, the plan carries them if they all fit there (`OperationPlan.yourChanges`).
       */
      readonly carry?: boolean;
      /** Leave them where they are now instead: they stay on the stash list. */
      readonly leave?: boolean;
    }
  /** `carry` and `leave`: as for a checkout, when it switches to the new branch. */
  | {
      readonly kind: 'createBranch';
      readonly name: string;
      readonly at: string;
      readonly checkout?: boolean;
      readonly carry?: boolean;
      readonly leave?: boolean;
    }
  /** Tell git who you are (user.name, user.email): for every repository, or just this one. */
  | { readonly kind: 'setIdentity'; readonly name: string; readonly email: string; readonly global: boolean }
  | {
      readonly kind: 'deleteBranch';
      readonly name: string;
      readonly force?: boolean;
      /** Also delete its upstream from the remote (`git push --delete`), which Undo cannot bring back. */
      readonly remote?: boolean;
    }
  /**
   * Delete several local branches at once (those whose upstream is gone, say). The one checked
   * out, and those checked out in other worktrees, stay. Undo brings them all back.
   */
  | { readonly kind: 'deleteBranches'; readonly names: readonly string[] }
  /**
   * Delete a branch from its remote (`git push --delete`), named by its remote branch here
   * (“origin/feature”), which goes too: only if it is still where it was last fetched.
   */
  | { readonly kind: 'deleteRemoteBranch'; readonly name: string }
  /**
   * Delete several branches from their remote (one remote for all), named as `deleteRemoteBranch`
   * names them: each only if it is still where it was last fetched. The others go all the same.
   */
  | { readonly kind: 'deleteRemoteBranches'; readonly names: readonly string[] }
  /**
   * Make a local branch track a remote branch (“origin/feature”): pull and push go there. Without
   * `upstream`, it stops tracking the one it has.
   */
  | { readonly kind: 'setUpstream'; readonly branch: string; readonly upstream?: string }
  | {
      readonly kind: 'renameBranch';
      readonly from: string;
      readonly to: string;
      /**
       * Also rename its upstream on the remote: push it there under the new name (tracking that),
       * then delete the old name there. Undo cannot take that part back.
       */
      readonly remote?: boolean;
    }
  /** Point a branch that is not checked out at another commit (`git branch --force`). */
  | { readonly kind: 'moveBranch'; readonly name: string; readonly to: string }
  | { readonly kind: 'createTag'; readonly name: string; readonly at: string; readonly message?: string }
  | { readonly kind: 'deleteTag'; readonly name: string }
  /** Delete several tags at once, here only. Undo brings them all back. */
  | { readonly kind: 'deleteTags'; readonly names: readonly string[] }
  /**
   * Point a tag at another commit (`git tag -f`). An annotated tag is made again there, with its
   * message and with you as the tagger; Undo puts the old tag object back.
   */
  | { readonly kind: 'moveTag'; readonly name: string; readonly to: string }
  /** Move the current branch (or detached HEAD) to a commit. */
  | { readonly kind: 'reset'; readonly to: string; readonly mode: ResetMode }
  /**
   * Add commits that undo these. `carry`: uncommitted changes in the way are set aside first and
   * brought back after (as a checkout carries them).
   */
  | {
      readonly kind: 'revert';
      readonly commits: readonly string[];
      readonly carry?: boolean;
      /**
       * Stop before committing (`-n`): what undoes all the commits is left staged, and nothing
       * is in progress afterwards. Not with `carry`.
       */
      readonly noCommit?: boolean;
    }
  | {
      readonly kind: 'cherryPick';
      readonly commits: readonly string[];
      readonly recordOrigin?: boolean;
      /** Uncommitted changes in the way are set aside first and brought back after. */
      readonly carry?: boolean;
      /**
       * Stop before committing (`-n`): the changes of all the commits are left staged, and
       * nothing is in progress afterwards. Not with `carry` or `recordOrigin`.
       */
      readonly noCommit?: boolean;
    }
  | {
      readonly kind: 'merge';
      readonly source: string;
      readonly strategy: MergeStrategy;
      readonly message?: string;
      /**
       * Stop before committing (`--no-commit`): the merge is left in progress with its result
       * staged, to conclude or abort. A squash leaves its changes staged, with nothing in
       * progress. Not for a fast-forward, which makes no commit.
       */
      readonly noCommit?: boolean;
      /**
       * Where both sides changed the same lines, whose are kept without stopping: those of the
       * branch merged into (`-X ours`) or those of what is merged in (`-X theirs`; the other way
       * round than in a rebase). Without it, git stops on the conflict.
       */
      readonly prefer?: MergePreference;
      /** Merge although the two have no commit in common (`--allow-unrelated-histories`). */
      readonly allowUnrelated?: boolean;
    }
  /** Replay the current branch onto another commit. */
  | ({
      readonly kind: 'rebase';
      readonly onto: string;
      /** Where to start: without it, after where the branch and `onto` part. */
      readonly start?: RebaseStart;
      /**
       * Also move the other local branches that point at replayed commits (`--update-refs`).
       * Without it, as git is set to (`rebase.updateRefs`).
       */
      readonly updateRefs?: boolean;
      /**
       * What becomes of merge commits among the replayed ones: left out, their commits laid out
       * in a straight line, or made again (`--rebase-merges`). Without it, as git is set to
       * (`rebase.rebaseMerges`).
       */
      readonly merges?: 'flatten' | 'keep';
      /**
       * Laying merges out in a straight line: leave out what they changed themselves, as git's
       * own rebase does. Without it, each such change is kept as a commit of its own.
       */
      readonly dropMergeChanges?: boolean;
      /**
       * A command to run after each replayed commit (`--exec`): the rebase stops where it fails.
       * With one, a branch that already contains `onto` is not moved: the command runs on its
       * commits as they are.
       */
      readonly exec?: string;
    } & ReplayOptions)
  /**
   * Edit the history of the current branch after `base` (interactive rebase): reorder, squash,
   * fix up, reword, stop to edit, or drop commits. `entries` lists every commit of base..HEAD
   * exactly once, oldest first, in the order they are to be applied.
   */
  | ({
      readonly kind: 'rewrite';
      /** The commit the edited history starts after; `null` edits from the root commit. */
      readonly base: string | null;
      /**
       * Rebase as well: replay the arranged commits onto this revision. `base` is then the commit
       * the rebase starts after, among those this revision lacks; `null`: where the branch and
       * this revision part (their merge base).
       */
      readonly onto?: string;
      readonly entries: readonly RewriteEntry[];
      /** Also move other local branches that point into the edited history (`--update-refs`). */
      readonly updateRefs?: boolean;
      /** A command to run after each resulting commit (`exec` lines): git stops where it fails. */
      readonly exec?: string;
    } & ReplayOptions)
  /**
   * Put the staged changes into a commit of the current branch's recent history (after its
   * last merge), keeping that commit's message: only the new “fixup!” commit is folded in.
   * Undo brings the changes back as staged.
   */
  | { readonly kind: 'amendInto'; readonly commit: string }
  /** Record the staged changes as a new commit (or amend the last one). */
  | {
      readonly kind: 'commit';
      readonly message: string;
      /** Commit & Push starts on this branch and tip, even if the view changes. */
      readonly pushFrom?: { readonly branch?: string; readonly head?: string };
      readonly amend?: boolean;
      /** Add a "Signed-off-by" trailer. */
      readonly signoff?: boolean;
      /** Do not run the pre-commit and commit-msg hooks (--no-verify). */
      readonly noVerify?: boolean;
      /** Someone else as the author, as “Name <email>” (--author); you stay the committer. */
      readonly author?: string;
      /** People to credit, each as “Name <email>”: “Co-authored-by” trailers end the message. */
      readonly coAuthors?: readonly string[];
      /** Commit even with nothing staged (--allow-empty). */
      readonly allowEmpty?: boolean;
      /** With `amend`: make the commit yours, as of now (--reset-author). */
      readonly resetAuthor?: boolean;
    }
  /**
   * Set uncommitted changes aside on the stash list; the working tree goes back to HEAD (or to
   * what is staged, with `keepIndex`).
   */
  | {
      readonly kind: 'stashPush';
      readonly message?: string;
      /** Untracked files too (--include-untracked). */
      readonly includeUntracked?: boolean;
      /** Leave the staged changes in place (--keep-index). */
      readonly keepIndex?: boolean;
      /** Only the staged changes (--staged). */
      readonly stagedOnly?: boolean;
      /** Only these files. */
      readonly paths?: readonly string[];
    }
  /**
   * Bring a stash's changes back (`stash` is its commit). `pop` also removes it from the list
   * when it applies cleanly; `index` restores which changes were staged.
   */
  | { readonly kind: 'stashApply'; readonly stash: string; readonly pop?: boolean; readonly index?: boolean }
  /** Remove a stash from the list (Undo puts it back). */
  | { readonly kind: 'stashDrop'; readonly stash: string }
  /**
   * Start a branch from a stash (`stash` is its commit): the branch is created at the commit the
   * stash was made on and checked out, the stash's changes come back there, and the stash leaves
   * the list (`git stash branch`).
   */
  | { readonly kind: 'stashBranch'; readonly stash: string; readonly name: string }
  /**
   * Put a stash that left the list back on it (`commit` is the stash's commit, found again
   * among the lost commits): on top, under the name it had (`git stash store`).
   */
  | { readonly kind: 'stashStore'; readonly commit: string }
  /**
   * Throw away uncommitted changes to files (unstaged edits; untracked files are deleted). A
   * snapshot is taken first, so Undo brings them back.
   */
  | { readonly kind: 'discard'; readonly paths: readonly string[] }
  /** Put files back as they were in a commit (working tree only; Undo brings the current ones back). */
  | { readonly kind: 'restoreFiles'; readonly source: string; readonly paths: readonly string[] }
  /**
   * Stop tracking files or folders (`git rm --cached`): they stay on disk, and are staged as
   * deleted. With `ignore`, each is also added to .gitignore unless a rule covers it already.
   */
  | { readonly kind: 'stopTracking'; readonly paths: readonly string[]; readonly ignore?: boolean }
  /**
   * Delete what git does not track from the working tree (`git clean -d`): untracked files and
   * folders (the default), ignored ones too (`all`), or only ignored ones. Undo brings the
   * untracked files back; ignored ones are gone for good.
   */
  | { readonly kind: 'clean'; readonly what?: CleanScope }
  /**
   * Copy one commit's changes to some files into the working tree and index — or, with
   * `reverse`, take them back out (`git diff <commit>^ <commit> -- <paths> | git apply --3way`).
   */
  | {
      readonly kind: 'applyFileChanges';
      readonly commit: string;
      readonly paths: readonly string[];
      readonly reverse?: boolean;
    }
  /**
   * Apply a patch file: its changes to the working tree and index (`git apply --3way`), or, with
   * `commit`, the commits it holds onto the current branch (`git am --3way`).
   */
  | { readonly kind: 'applyPatch'; readonly file: string; readonly commit?: boolean }
  /**
   * Throw away some unstaged changes of a file: hunks or lines of the diff `diff.hunks` showed
   * with `fingerprint` (refused if the file changed since). A snapshot is taken first, so Undo
   * brings them back.
   */
  | {
      readonly kind: 'discardLines';
      readonly path: string;
      readonly fingerprint: string;
      readonly selection: LineSelection;
    }
  /**
   * Download from a remote (or all remotes); local branches do not move. `tags`: every tag there
   * too (`--tags`), not only those on the commits it downloads.
   */
  | {
      readonly kind: 'fetch';
      readonly remote?: string;
      readonly prune?: boolean;
      readonly tags?: boolean;
      /** One branch of `remote`, by its name there: also one that its fetches leave out. */
      readonly branch?: string;
      /** With `branch`: fetches bring it from now on, where the choice of what they bring allows. */
      readonly keep?: boolean;
      /**
       * Several branches instead, of one remote or more: also those that its fetches leave out. One
       * that a remote no longer has does not stop the others.
       */
      readonly branches?: readonly BranchesOf[];
    }
  /**
   * Bring the current branch up to date with its upstream. Without `mode`, as git is set to
   * (`pull.ff`, `branch.<name>.rebase`, `pull.rebase`); with none of them set, forward only, or
   * with a rebase that is reviewed first when the branch has commits of its own.
   */
  | {
      readonly kind: 'pull';
      readonly mode?: PullMode;
      /** Another remote branch to bring in instead of the upstream (“origin/feature”). */
      readonly from?: string;
    }
  /**
   * Publish a branch (default: the current one) to a remote. `force` replaces what the remote
   * has, but only if it is still what the plan showed (--force-with-lease with that commit).
   */
  | {
      readonly kind: 'push';
      readonly branch?: string;
      /** A follow-up push is valid only for the commit just made and its original destination. */
      readonly afterCommit?: { readonly head: string; readonly destination: string };
      readonly remote?: string;
      readonly setUpstream?: boolean;
      /**
       * Replace the remote branch, with a lease. Where it has commits this one lacks, `false` is to
       * pull them first; left out, the plan chooses the way that fits, if one does
       * (`OperationPlan.diverged`).
       */
      readonly force?: boolean;
      /** Also push annotated tags that point at the pushed commits (--follow-tags). */
      readonly tags?: boolean;
      /** Skip the local pre-push hook for this branch push only (--no-verify). */
      readonly noVerify?: boolean;
      /**
       * The branch's name on the remote, when it is neither its upstream's nor its own: a branch
       * created there, or another one moved. The branch's upstream stays, unless `setUpstream`.
       */
      readonly to?: string;
      /** Push the branch's commits up to this one only; the newer ones stay local. */
      readonly upTo?: string;
    }
  /**
   * Start finding the commit that introduced a bug: `bad` has it, the `good` commits do not.
   * With `run`, that command decides right away (see `bisectRun`).
   */
  | {
      readonly kind: 'bisectStart';
      readonly bad: string;
      readonly good: readonly string[];
      readonly run?: string;
    }
  /** Tell bisect how a commit (default: the one checked out) behaves. */
  | { readonly kind: 'bisectMark'; readonly verdict: 'good' | 'bad' | 'skip'; readonly commit?: string }
  /**
   * Let a command decide for the bisect in progress (`git bisect run`): a shell runs it on each
   * commit git checks out, and how it exits marks the commit: 0 good, 125 cannot be tested
   * (skip), anything else up to 127 bad. It runs until the first bad commit is found, the
   * command cannot be run, or it is stopped; the bisect then stays in progress where it is.
   */
  | { readonly kind: 'bisectRun'; readonly command: string }
  /**
   * Check a branch out in a new working tree (a separate folder sharing this repository):
   * an existing `branch`, or a `newBranch` created at `at`.
   */
  | {
      readonly kind: 'addWorktree';
      readonly path: string;
      readonly branch?: string;
      readonly newBranch?: string;
      readonly at?: string;
    }
  /**
   * Delete a working tree's folder. git refuses while it has uncommitted changes or untracked
   * files, or a submodule checked out: `force` deletes those with it (`--force`), for good.
   */
  | {
      readonly kind: 'removeWorktree';
      /** Forget only this registration. Never delete a folder that has returned. */
      readonly missing?: true;
      readonly path: string;
      readonly force?: boolean;
      /** A branch saves the reviewed commits only. Discard authorizes their loss, independently of files. */
      readonly detached?: {
        readonly review: string;
      } & ({ readonly branch: string } | { readonly discard: true });
    }
  /**
   * Check out, in submodules (these `paths`, or all), the commits this repository records for
   * them; `init` also clones those not initialized yet, `recursive` their own submodules too.
   */
  | {
      readonly kind: 'updateSubmodules';
      readonly paths?: readonly string[];
      readonly init?: boolean;
      readonly recursive?: boolean;
    }
  /** Clone a repository into a folder of this one and record it as a submodule (staged). */
  | { readonly kind: 'addSubmodule'; readonly url: string; readonly path: string; readonly branch?: string }
  /** Copy submodule URLs from .gitmodules into the settings (after .gitmodules changed them). */
  | { readonly kind: 'syncSubmodules'; readonly paths?: readonly string[] }
  /** Remove submodules' checkouts; they stay recorded here, uninitialized. */
  | { readonly kind: 'deinitSubmodules'; readonly paths: readonly string[] }
  /**
   * Publish a tag (or, without `name`, every local tag) to a remote; with `replace`, the tag
   * `name` takes the place of the remote's own tag of that name (which a push leaves).
   */
  | { readonly kind: 'pushTag'; readonly name?: string; readonly remote?: string; readonly replace?: boolean }
  /** Delete a tag from a remote (the local tag stays). */
  | { readonly kind: 'deleteRemoteTag'; readonly name: string; readonly remote?: string }
  /**
   * A git command typed in the Git Console: `args` is what follows `git`, split as a shell would
   * split it (there is no shell). It runs as it is, whatever it does. The branches, tags and
   * files it changes in this repository are journaled like any operation's; what it changes
   * elsewhere (a remote, another folder, git's settings) is not Undo's to take back.
   */
  | { readonly kind: 'runGit'; readonly args: readonly string[] }
  /** Continue, skip or abort the operation in progress (merge, rebase, cherry-pick, revert). */
  | {
      readonly kind: 'continue';
      /** For a merge: the message of the merge commit, instead of the one git prepared. */
      readonly message?: string;
    }
  | { readonly kind: 'skip' }
  | { readonly kind: 'abort' }
  /** Add a remote (`git remote add`); with `fetch`, download its branches right away. */
  | { readonly kind: 'addRemote'; readonly name: string; readonly url: string; readonly fetch?: boolean }
  /** Rename a remote: its remote branches and the upstreams of branches tracking it follow. */
  | { readonly kind: 'renameRemote'; readonly from: string; readonly to: string }
  /** Remove a remote and its remote branches; branches tracking it lose their upstream. */
  | { readonly kind: 'removeRemote'; readonly name: string }
  /** Point a remote at another URL; with `push`, only where its pushes go. */
  | { readonly kind: 'setRemoteUrl'; readonly name: string; readonly url: string; readonly push?: boolean }
  /**
   * Which of a remote's branches this repository fetches and keeps a copy of (see FetchChoice);
   * the copies of the others leave it. Nothing changes on the remote.
   */
  | ({
      readonly kind: 'chooseFetched';
      readonly remote: string;
      /**
       * To fetch these as well, and leave the rest as it is: the copies of branches fetched once
       * stay, and the review says what still leaves out any of these.
       */
      readonly wanted?: readonly string[];
    } & FetchChoice)
  /**
   * At a history edit's stop on a commit to split, when it is still whole (git got there outside
   * Lanefold, or stopped on a conflict first): put its changes back in the working tree,
   * uncommitted, to be committed in parts.
   */
  | { readonly kind: 'startSplit' };

export type OperationKind = Operation['kind'];

/** One git invocation of a plan, with what its flags mean. */
export interface PlannedCommand {
  readonly args: readonly string[];
  /** Reads the previous command's output (`git diff … | git apply …`). */
  readonly pipe?: boolean;
  /** Runs if this command fails, to put back what the steps before it set aside. */
  readonly onFailure?: readonly string[];
  /** Runs instead if this command fails without leaving conflicts; the operation goes on. */
  readonly fallback?: readonly string[];
  /** Plain-language explanation of what this command does. */
  readonly explanation: string;
  /** Explanations of the notable flags, in order. */
  readonly flags: readonly { readonly flag: string; readonly meaning: string }[];
}

export type NoticeLevel = 'info' | 'warning' | 'danger';

export interface PlanNotice {
  readonly level: NoticeLevel;
  /** Complete message, including any headline, for plain text and announcements. */
  readonly text: string;
  /** Leading part of the message to emphasize on its own line. */
  readonly headline?: string;
  /** Separate detail lines when the location and instructions each need their own line. */
  readonly lines?: readonly string[];
  /** Complete list when the notice summarizes only some of the affected files. */
  readonly paths?: readonly string[];
  /** The form field it is about (“name”, “url”…): the sheet shows it there and marks the field. */
  readonly field?: string;
  /** Blocked only for want of input: on a form not filled in yet, it reads as a hint. */
  readonly missing?: boolean;
  /** What merges changed themselves and the arrangement leaves out: the entries to keep it with. */
  readonly mergeChanges?: readonly string[];
  /** Worth saying only as long as no dry run tells how it goes. */
  readonly untilPredicted?: true;
}

/** A predicted ref move ("main: a1b2c3 → d4e5f6"). `undefined` means absent (created/deleted). */
export interface RefChange {
  readonly ref: string;
  readonly from?: string;
  readonly to?: string;
  /** The ref moves to commits the operation creates ("merge commit", "2 new commits"). */
  readonly toNew?: string;
}

export interface OperationPlan {
  readonly id: string;
  readonly operation: Operation;
  /** "Merge feature/login into main". */
  readonly title: string;
  /** One or two sentences on what will happen. */
  readonly summary: string;
  readonly commands: readonly PlannedCommand[];
  readonly notices: readonly PlanNotice[];
  /** Can lose work or rewrite history (always confirmed, unless confirmations are off). */
  readonly destructive: boolean;
  /** What Undo does with it once it ran. */
  readonly undo: UndoReach;
  /** Refs the plan expects to move. */
  readonly changes: readonly RefChange[];
  /** Untracked and ignored paths a hard reset would replace, in display order. */
  readonly resetFiles?: readonly string[];
  /** Commits that will no longer be on any branch or tag (still recoverable with Undo). */
  readonly orphaned?: number;
  /** Identifies this detached worktree and the exact commits no branch or tag keeps. */
  readonly detachedReview?: string;
  /** Conflicts git will stop on, predicted without touching the working tree. */
  readonly conflicts?: { readonly predicted: boolean; readonly files: readonly string[] };
  /** The plan cannot run as is (the reason is in a 'danger' notice). */
  readonly blocked?: boolean;
  /** Local changes in the way, including any untracked paths a stash cannot merge. */
  readonly carryOver?: { readonly files: readonly string[]; readonly untracked?: readonly string[] };
  /** History editing: what git will be told to do, and what comes out. */
  readonly rewrite?: RewritePreview;
  /** A plain rebase: its commits and where it starts. */
  readonly rebase?: RebasePreview;
  /** Available fetch targets when the review can switch between remotes. */
  readonly fetchRemotes?: readonly string[];
  /** A pull: how it brings the incoming commits in, and what decided that. */
  readonly pull?: PullPreview;
  /** Choosing what a remote's fetches bring: what stays here and what leaves. */
  readonly fetched?: FetchChoicePreview;
  /** The branch on the server and, when mapped, its full local tracking ref. */
  readonly syncTarget?: { readonly remote: string; readonly branch: string; readonly tracking?: string };
  /** A push to another branch: where it goes, to show and change. */
  readonly push?: PushPreview;
  /** All effective push URLs, in Git's order, with credentials hidden. */
  readonly pushDestinations?: {
    readonly remote: string;
    readonly urls: readonly string[];
    readonly separate: boolean;
  };
  /** A merge: its two sides and how they stand to each other. */
  readonly merge?: MergePreview;
  /** Blocked because the repository has no remote: adding one is the way on. */
  readonly needsRemote?: boolean;
  /** What the button that runs it says (“Delete branch”, “Force push”). */
  readonly action?: string;
  /** What makes it destructive, in a few words (“Discards changes”): the sheet’s badge. */
  readonly risk?: string;
  /** Blocked whatever the form says (the branch already has the commit): its fields do nothing. */
  readonly impossible?: boolean;
  /** Blocked because the branch is checked out in this worktree: opening it there is the way on. */
  readonly worktree?: string;
  /**
   * A branch deletion or rename: the branch’s upstream (“origin/feature”), which it can delete
   * from the remote, or rename there, too.
   */
  readonly remoteBranch?: string;
  /** A rename: the remote of {@link remoteBranch} (“origin”). */
  readonly upstreamRemote?: string;
  /** A clean, or a worktree removal git would refuse unless forced: what it would delete. */
  readonly clean?: CleanPreview;
  /** A push to a branch with commits the one pushed lacks: which they are, and the ways on. */
  readonly diverged?: DivergedPush;
  /** A switch with uncommitted changes in its way: what can become of them. */
  readonly yourChanges?: YourChanges;
}

/**
 * What a clean would delete, as `git clean -n` lists it, or what a forced worktree removal would
 * (its uncommitted changes, untracked files and submodules checked out): the review shows it.
 */
export interface CleanPreview {
  /** Clean can remove a whole folder in a single step. Paths inside it are relative to that folder. */
  readonly folders?: readonly { readonly path: string; readonly children: readonly string[] }[];
  /** Paths newly included since the previous review. An empty list still requires fresh approval. */
  readonly added?: readonly string[];
  /** The complete worktree review, including contents beyond the visible entries. */
  readonly fingerprint?: string;
  /** Files, and folders (ending in “/”) that go with all they hold; the first ones of a long list. */
  readonly entries: readonly string[];
  /** How many there are in all. */
  readonly total: number;
  /** A worktree's: the entries that are tracked files with uncommitted changes (the rest are untracked). */
  readonly changed?: readonly string[];
  /** A worktree's: the entries that are submodules checked out, which go with their repositories. */
  readonly submodules?: readonly string[];
  /** Includes checked-out submodules beyond the preview limit, for deletion consent. */
  readonly submoduleCount?: number;
}

/** A merge's two sides, for the choices its review offers. */
export interface MergePreview {
  /** The branch merged into ("HEAD" when it is detached). */
  readonly branch: string;
  /** What is merged in, as the review names it. */
  readonly source: string;
  /** Ancestry permits a fast-forward. Git settings and the chosen mode decide the actual ref change. */
  readonly fastForward: boolean;
  /** The two have no commit in common: git merges them only when told to. */
  readonly unrelated: boolean;
  /**
   * The way git takes by itself: nobody can tell where a setting cannot be read, or where an
   * annotated tag can force a merge commit; it takes none where its settings refuse the merge.
   */
  readonly own: 'no-ff' | 'ff-only' | 'unknown' | 'none';
  /** The git setting that says so, if one does. */
  readonly setting?: string;
  /** Git's settings rule out a squash here. */
  readonly noSquash?: true;
}

/** A rebase's commits, for choosing where it starts: the review shows them. */
export interface RebasePreview extends RebaseSetup {
  /** The branch being rebased ("HEAD" when it is detached). */
  readonly branch: string;
  /** The commits the target lacks, newest first; `out`: older than the start, left out. */
  readonly commits: readonly {
    readonly sha: string;
    readonly subject: string;
    /** Its first parent: starting after it makes this commit the oldest one replayed. */
    readonly parent?: string;
    readonly out?: true;
  }[];
  /** How many the target lacks (more than `commits` holds, for a long branch). */
  readonly total: number;
  /** Merge commits among the commits that are replayed. */
  readonly merges: number;
  /**
   * Laying them out in a straight line: what they changed themselves, which can be kept as
   * commits of its own (`parent` has the files of the merge as git makes it).
   */
  readonly mergeChanges?: readonly (MergeChange & {
    readonly sha: string;
    readonly parent: string;
    readonly subject: string;
  })[];
  /** Laying them out where they are, dry-run: the files that end up other than they are now. */
  readonly differing?: FileList;
  /** Other local branches at replayed commits: they move along, or stay on the old commits. */
  readonly movable: readonly string[];
  /** What the rebase does where the operation says nothing: as asked, else as git is set to. */
  readonly options: { readonly updateRefs: boolean; readonly keepMerges: boolean };
}

/** How a pull brings the incoming commits in, for the review to show and change. */
export interface PullPreview {
  /** As the operation asks; else as git is set to; else forward only, or see `undecided`. */
  readonly mode: PullMode;
  /** The git setting that decided it (“pull.rebase”), where the operation names no mode. */
  readonly setting?: string;
  /**
   * Neither the operation nor git's settings say how, and the branch has commits of its own:
   * git itself refuses to choose then, so what Lanefold suggests is reviewed first (a rebase onto
   * the branch's upstream; a merge of another branch).
   */
  readonly undecided?: true;
}

/** Where a push to another branch goes, for the review to show and change. */
export interface PushPreview {
  /** The local branch pushed. */
  readonly branch: string;
  /** The remote it goes to: as asked, else its upstream's, else origin (or the first one). */
  readonly remote: string;
  /** The repository's remotes, to choose another one from. */
  readonly remotes: readonly string[];
  /** Branches of the remote, as last fetched, whose names hold what was typed (a few, to offer). */
  readonly branches: readonly string[];
}

export interface RewritePreview {
  /** The rebase todo git follows; `<message: …>` stands for the commits carrying new messages. */
  readonly todo: string;
  /** Number of commits before (`merges` are not among them) and after. */
  readonly before: number;
  readonly after: number;
  /** Merge commits that are laid out in a straight line. */
  readonly merges?: number;
  /** Commits that get new hashes (from the first change on). */
  readonly rewritten: number;
  /** Rewritten commits already on a remote. Publishing them requires a force push. */
  readonly published?: number;
  /** Other branches and tags that point into the rewritten commits (short names). */
  readonly strandedRefs: readonly string[];
  /** Branches `--update-refs` will move along (short names). */
  readonly updatedRefs: readonly string[];
  /** Commits split at a stop: each becomes one or more commits, so `after` is a minimum. */
  readonly splits?: number;
}

/** HEAD and refs at one moment (what Undo restores). */
export interface RefState {
  /** Branch HEAD is on (short name), or undefined when detached/unborn. */
  readonly branch?: string;
  readonly head?: string;
  /** Full ref name → object ID, for local branches, tags and the stash. */
  readonly refs: Readonly<Record<string, string>>;
}

/** The index and working tree, fingerprinted to tell whether anything changed. */
export interface WorkState {
  /** Hash of `git ls-files --stage` (paths, modes, contents and conflict stages). */
  readonly index: string;
  /** The working tree as a tree object, untracked (not ignored) files included. */
  readonly worktree: string;
}

/** What an operation did to the stash list. */
export interface StashChange {
  /** The stash it made (Undo removes it again). */
  readonly created?: string;
  /**
   * A stash it removed, with its reflog subject (Undo puts it back on the list). `below`: how
   * many older stashes the list held under it, which is where Undo puts it back (on top, when
   * not known).
   */
  readonly removed?: { readonly sha: string; readonly subject: string; readonly below?: number };
}

export interface CheckoutFile {
  readonly edited: boolean;
  readonly path: string;
  readonly destination?: string;
  readonly local?: string;
  readonly destinationBytes: number;
  readonly localBytes: number;
}

export type CheckoutChoice = { readonly path: string } & (
  { readonly take: 'local' | 'destination' } | { readonly take: 'combined'; readonly text: string }
);

export interface CheckoutReview {
  readonly entryId: string;
  readonly from: string;
  readonly to: string;
  readonly files: readonly CheckoutFile[];
  readonly separateUndo: boolean;
  readonly state: WorkState;
}

export interface JournalEntry {
  /** Regular files saved separately while switching, awaiting comparison. */
  readonly checkoutReview?: readonly string[];
  readonly id: string;
  readonly title: string;
  readonly kind: OperationKind | 'undo' | 'redo';
  readonly time: number;
  readonly before: RefState;
  readonly after: RefState;
  /** Commit holding the working tree and index from before a destructive operation. */
  readonly snapshot?: string;
  /** Undo and Redo move HEAD and the index only. The pre-reset index is the
   * snapshot's parent when staged changes existed, otherwise the old HEAD. */
  readonly mixedReset?: boolean;
  /** Only these files are restored from the snapshot on Undo (a discard of some files). */
  readonly paths?: readonly string[];
  /** Git mode and content hash after the operation. Null means absent, an omitted path could not be verified. */
  readonly pathsAfter?: Readonly<Partial<Record<string, string | null>>>;
  /**
   * Files and folders it stopped tracking: Undo puts them back in the index as the snapshot has
   * them, if none of them is tracked again by then.
   */
  readonly stoppedTracking?: readonly string[];
  /** It deleted untracked files (a clean): Undo brings back those of the snapshot that are gone. */
  readonly cleaned?: boolean;
  /** Stash list changes (Undo reverses them). */
  readonly stash?: StashChange;
  /** The index and working tree as the operation left them: Undo restores the snapshot only if they still are. */
  readonly afterFiles?: WorkState;
  /**
   * HEAD moved under an index and working tree that stayed as they were (a typed command that
   * committed what was staged, say): Undo and Redo move it without touching them.
   */
  readonly keepFiles?: boolean;
  /**
   * The settings of branches it deleted (`branch.<name>.<key>`: their upstream, mostly), which git
   * deletes with them: Undo puts them back with the branches.
   */
  readonly branchSettings?: Readonly<Record<string, readonly (readonly [string, string])[]>>;
  /**
   * The commit the branch's new commits sit on, where the operation says so: what a rebase
   * replayed it onto, or where an edit of its history started. A comparison with the branch as
   * it was before tells each side's own commits by it.
   */
  readonly onto?: string;
  /** What an edit of history made of the commits it replaced: such a comparison names it. */
  readonly fates?: CommitFates;
}

/** What an edit of history made of its commits (those that stayed the same commit are not listed). */
export interface CommitFates {
  /** The commit each one became, or was folded into. */
  readonly became: Readonly<Record<string, string>>;
  /** Those that were folded into another commit. */
  readonly folded: readonly string[];
  /** Those that were split: `became` has the last part. */
  readonly split: readonly string[];
  /** Those that were left out, unless the commit they were replayed onto has their changes. */
  readonly dropped: readonly string[];
}

/** A branch whose commits an operation replaced with new ones (a rebase, a history edit, an amend). */
export interface RewrittenBranch {
  /** The branch (short name); undefined when HEAD was detached. */
  readonly branch?: string;
  /** Its commit before and after. */
  readonly before: string;
  readonly after: string;
  /** The commit its new commits sit on, when the operation had a target (see {@link JournalEntry.onto}). */
  readonly onto?: string;
}

export type OperationStatus = 'done' | 'conflicts' | 'stopped' | 'failed' | 'refused';

export interface StagingChange {
  readonly path: string;
  readonly kind: 'added' | 'updated' | 'unstaged';
}

/** One result label, or both endpoints of a change shown with a direction indicator. */
export type OperationChange = string | { readonly from: string; readonly to: string };

export interface OperationResult {
  /** Clean stopped before deletion. This replacement plan needs a fresh review. */
  readonly revisedClean?: OperationPlan;
  /** A refused commit or amend. The paths compare the original review with this exact replacement. */
  readonly revisedCommit?: { readonly plan: OperationPlan; readonly changes: readonly StagingChange[] };
  readonly status: OperationStatus;
  /** Destination identity from before Commit & Push. Null if none was configured, absent if unsafe. */
  readonly pushDestination?: string | null;
  /** Refused before the first command because the reviewed destinations could not be verified. */
  readonly destinationsChanged?: boolean;
  readonly title: string;
  /** What happened, for the toast ("main moved to 1a2b3c4"). */
  readonly message: string;
  /** Visual equivalent of the complete message. The message itself is always in words. */
  readonly changes?: readonly OperationChange[];
  /** The journal entry (present when something changed and can be undone). */
  readonly entry?: JournalEntry;
  readonly conflicts?: readonly string[];
  /** Typed git error kind (e.g. 'dirtyWorkTree') and the files involved. */
  readonly errorKind?: string;
  readonly files?: readonly string[];
  /** What a hook printed when it refused the commit (`errorKind` is 'hookRejected'). */
  readonly hookOutput?: string;
  /** History editing: old commit → the commit it became (squashed commits map to their group's). */
  readonly rewritten?: Readonly<Record<string, string>>;
  /** It replaced commits of the branch with new ones: the two can be compared as a rewrite. */
  readonly rewrote?: RewrittenBranch;
  /** What was done, for the toast of a finished operation (“Deleted branch x”); `title` names it. */
  readonly outcome?: string;
  /** It left HEAD detached at this commit (on no branch): worth explaining, and a branch there. */
  readonly detached?: string;
  /** An Undo that Redo can take back (the toast offers it). */
  readonly redoable?: boolean;
  /** It came back to a branch that changes were left on: the toast offers to bring them back. */
  readonly waiting?: WaitingChanges;
  /** How many commits a fetch or a pull brought from the remotes: the toast offers to show them. */
  readonly fetched?: number;
}

/**
 * What a fetch is doing: the remote counts and compresses what it will send, git receives it and
 * puts it together (unpacking, resolving), then checks it and writes the branches (finishing).
 * Nothing is known yet while it is starting: git is still connecting, or the remote is silent.
 */
export type FetchStage =
  'starting' | 'counting' | 'compressing' | 'receiving' | 'unpacking' | 'resolving' | 'finishing';

/** A fetch that is running in a repository, and how far it is. */
export interface FetchProgress {
  /** The remote; undefined when all of them are fetched (git then says nothing of how far it is). */
  readonly remote?: string;
  /** How long it has been running (the host's clock may differ from the view's). */
  readonly elapsedMs: number;
  readonly stage: FetchStage;
  /** Of the stage, when git knows how much there is. */
  readonly percent?: number;
  readonly done?: number;
  readonly total?: number;
  /** How much was downloaded, and how fast, in git's words ("342.10 MiB", "8.10 MiB/s"). */
  readonly received?: string;
  readonly rate?: string;
}

export type OperationInProgress = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | 'am';

/** An operation git stopped in the middle of (conflicts or an edit stop). */
export interface OpState {
  readonly kind?: OperationInProgress;
  /** Rebase progress (1-based step) and total. */
  readonly step?: number;
  readonly total?: number;
  /** The commit being applied (cherry-pick, revert, rebase) or merged in. */
  readonly commit?: string;
  readonly commitSubject?: string;
  /** Branch being rebased / merged into, and what onto / from. */
  readonly branch?: string;
  readonly onto?: string;
  /** A branch or tag at `commit` (what is merged or picked), to name the incoming side by. */
  readonly incomingRef?: string;
  /** A branch or tag at `onto` (what a rebase replays onto), to name that side by. */
  readonly ontoRef?: string;
  /** The message git prepared for the commit that concludes the step (merge, pick, revert). */
  readonly message?: string;
  /** A rebase's original commits: those replayed already and those still to come (in order). */
  readonly steps?: { readonly done: readonly string[]; readonly todo: readonly string[] };
  readonly conflicts: readonly string[];
  /** Git stopped so the commit can be amended (rebase `edit`), not because of a conflict. */
  readonly editStop?: boolean;
  /**
   * With `editStop`: nobody asked for the stop. Folded into the commit below it, `commit` undoes
   * all of that one, and git does not leave an empty commit unasked.
   */
  readonly cancelsOut?: boolean;
  /**
   * A rebase step git could not carry out, for a reason other than a conflict (a file it could
   * not write, say). The step is still to do, and what it wrote before failing is in the working
   * tree. `reason` is git's account in plain words, when Lanefold ran the step.
   */
  readonly failedStep?: { readonly commit: string; readonly subject?: string; readonly reason?: string };
  /**
   * A rebase stopped by a command it ran after a commit (`exec`), which failed or left changes
   * behind. `rescheduled`: the command is next again, so continuing runs it once more.
   */
  readonly failedExec?: {
    readonly command: string;
    readonly rescheduled: boolean;
    /** The commit it ran after. */
    readonly commit?: string;
    readonly subject?: string;
  };
  /** The rebase was started by Lanefold's history editor. */
  readonly historyEdit?: boolean;
  /** Lanefold is running this operation right now (git's state files are mid-flight). */
  readonly running?: string;
  /** The operation Lanefold started that stopped here (a pull, an amend…): it names the stop. */
  readonly started?: { readonly kind: OperationKind; readonly title: string };
  /** At an edit stop: uncommitted changes (Continue amends staged ones into the commit). */
  readonly changes?: { readonly staged: number; readonly unstaged: number; readonly untracked: number };
  /** A history edit stopped at a commit it splits. */
  readonly split?: SplitState;
  /** While bisecting: what is known so far. */
  readonly bisect?: BisectState;
  /** The conflicts over submodules (also in `conflicts`): a commit to choose, not text to merge. */
  readonly submodules?: readonly SubmoduleConflict[];
  /** The files git stopped on, by path: the open ones (`conflicts`) and those settled since. */
  readonly files?: readonly ConflictFile[];
  /**
   * With no operation in progress: what was applied and left the conflicts (undefined: not known,
   * it was done outside Lanefold).
   */
  readonly applied?: AppliedChanges;
}

/** Changes applied on top of the files, without an operation of git's to continue or abort. */
export type AppliedChanges = 'stash' | 'carried' | 'patch';

/** The sides of a conflict: HEAD's version ('ours') and the incoming one ('theirs'). */
export type ConflictSide = 'ours' | 'theirs';

/** A file git stopped on: still open, or settled (staged). */
export interface ConflictFile {
  readonly path: string;
  /** What it was settled with: a side's version (or its deletion), a deletion, or anything else. */
  readonly settled?: ConflictSide | 'removed' | 'edited';
  /** The conflicts still marked in it: on disk while it is open, in what is staged once settled. */
  readonly marked: number;
  /** Settled, and changed on disk since: what is staged lacks that. */
  readonly changedSince?: boolean;
  /** The side that has no such file. */
  readonly missing?: ConflictSide | 'both';
  /** Neither side changed a common version: one of them, or both, added the file. */
  readonly added?: boolean;
  readonly binary?: boolean;
  /** It is a submodule; `recorded`: the commit it was settled with. */
  readonly submodule?: { readonly recorded?: string };
}

/** A conflict over a submodule: the commit each side records for it, and the one checked out. */
export interface SubmoduleConflict {
  readonly path: string;
  /** The current side's commit (undefined: that side removed it). */
  readonly ours?: string;
  /** The incoming side's commit (undefined: that side removed it). */
  readonly theirs?: string;
  /** The commit checked out in its folder (undefined: not checked out). */
  readonly checkedOut?: string;
}

/** A history edit stopped at a commit it splits into parts. */
export interface SplitState {
  /** The original commit being split. */
  readonly commit: string;
  readonly subject: string;
  /** Its full message: a starting point for the parts, and what is left at the end gets it. */
  readonly message: string;
  /**
   * Its changes are back in the working tree, uncommitted (HEAD is on its parent, or on the last
   * part). False while it is still whole: git got there outside Lanefold, or stopped on a conflict.
   */
  readonly opened: boolean;
  /** The parts committed so far, oldest first. */
  readonly parts: readonly { readonly sha: string; readonly subject: string }[];
}

/** A bisect in progress: the commits marked, what is left to test, and the result once found. */
export interface BisectState {
  /** The newest commit marked bad. */
  readonly bad?: string;
  readonly good: readonly string[];
  readonly skipped: readonly string[];
  /** Commits that may still be the first bad one (newest first; at most a few thousand). */
  readonly suspects: readonly string[];
  /** How many there are in all. */
  readonly remaining: number;
  /** About how many more tests it takes. */
  readonly steps: number;
  /** The commit checked out for testing. */
  readonly current?: string;
  readonly currentSubject?: string;
  /** Found: the first bad commit. */
  readonly firstBad?: string;
  readonly firstBadSubject?: string;
  /** Where `git bisect reset` returns to (a branch name or commit). */
  readonly start?: string;
  /** A command is deciding right now (`git bisect run`): it can be stopped. */
  readonly running?: { readonly command: string };
}

export interface UndoInfo {
  readonly checkoutReview?: { readonly stash: string; readonly entryId: string };
  /** Title of the operation Undo would revert, if any. */
  readonly undo?: string;
  readonly redo?: string;
}

/** A file that still has conflicts marked in it, and how many. */
export interface ConflictsLeft {
  readonly path: string;
  readonly conflicts: number;
}

/**
 * What stands in the way of a push: commits on the remote that the branch lacks. There are two
 * ways on, to replace them or to pull them first.
 */
export interface DivergedPush {
  /** The branch here, and whether it is checked out (else it has to be, to pull into it). */
  readonly local: string;
  readonly checkedOut: boolean;
  /** The remote, and its branch the push goes to. */
  readonly remote: string;
  readonly branch: string;
  /** The remote branch to pull from (“origin/feature”), where that is not the upstream. */
  readonly from?: string;
  /** How many commits it has that the branch here lacks. */
  readonly total: number;
  /**
   * How many of them were never in the branch here: somebody else's. The others were rewritten
   * or dropped here. Undefined when git keeps no record of what the branch had before.
   */
  readonly unseen?: number;
  /** The branch here has commits of its own (else it only lost some). */
  readonly ahead: boolean;
  /** The first few of them, those never in the branch here before the others. */
  readonly commits: readonly {
    readonly sha: string;
    readonly subject: string;
    readonly author: string;
    /** Author date (seconds since the epoch). */
    readonly time: number;
    readonly unseen: boolean;
  }[];
  /** By its name, others build on it (main, release/…): nothing is chosen in advance. */
  readonly shared: boolean;
  /** The way chosen: asked for, else the one that fits (none, when that cannot be told). */
  readonly way?: 'replace' | 'pull';
}

/**
 * Uncommitted changes some of which are in the way of a switch to another branch. There are two
 * ways on, for all of them: to take them along, or to leave them where they are.
 */
export interface YourChanges {
  /** Where they are: the branch, else the commit checked out (its short name). */
  readonly from: string;
  readonly onBranch: boolean;
  /** How many files were changed, with those that are not in the way. */
  readonly total: number;
  /** The files that would conflict, taken along. Undefined when git cannot tell that before. */
  readonly conflicts?: readonly string[];
  /** Untracked files the target has too: git cannot merge those, they are to be compared after. */
  readonly compare: readonly string[];
  /** Those among them that cannot be compared (a link, a folder): they cannot be taken along. */
  readonly stuck: readonly string[];
  /** The way chosen: asked for, else to take them if they all fit. */
  readonly way?: 'take' | 'leave';
}

/** Uncommitted changes that were left on the branch now checked out, in a stash. */
export interface WaitingChanges {
  readonly stash: string;
  /** How many files they are in. */
  readonly files: number;
}

/**
 * What Undo does with an operation once it ran: takes back all of it, a part (what it changes
 * elsewhere stays), or nothing. `text` says it where those few words are not enough.
 */
export type UndoReach =
  | { readonly takes: 'all' | 'none'; readonly text?: string }
  | { readonly takes: 'part'; readonly text: string };

/** What is to be done takes something away that Undo does not bring back. */
export const isFinal = (plan: OperationPlan): boolean => plan.destructive && plan.undo.takes !== 'all';
