import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { parseIdentity } from '../../../shared/commitMessage';
import type { OpState, SplitState } from '../../../shared/operations';
import { create } from 'zustand';
import { ReviewNotice } from '../../components/ReviewNotice';
import { Icon } from '../../components/Icon';
import { toast } from '../../components/Toast';
import { useHost } from '../../hostContext';
import { indexSettled, useIndexChanges } from '../../state/indexChanges';
import { followMessage, keepMessage } from '../../state/keptMessage';
import { continueWith, editMergeMessage, useMergeMessage } from '../../state/mergeMessage';
import { pushCommitted, runOperation, useOperations } from '../../state/operations';
import { fetchCommitDetails } from '../../state/queries';
import { describeOperation, patchNotApplied } from '../ops/OpBanner';
import styles from './CommitBox.module.css';
import { authorOf, choiceLabels, CommitOptions, NO_CHOICES, type CommitChoices } from './CommitOptions';

interface Draft extends CommitChoices {
  readonly message: string;
  readonly amend: boolean;
  readonly signoff: boolean;
  /** “More options” is unfolded. */
  readonly more: boolean;
  /** A hook refused the last commit asked for: what happened, and what the hook printed. */
  readonly refusal?: { readonly message: string; readonly output?: string };
}

/** An edit counts even if someone retypes the same message or reselects an option. */
interface StoredDraft {
  readonly values: Draft;
  readonly edits: Partial<Record<keyof Draft, symbol>>;
  /** The last commit's message, as ticking Amend put it in the empty box. */
  readonly prefilled?: string;
}

// Sign off is sticky. The other choices are for one commit only.
const ONE_COMMIT = { message: '', amend: false, more: false, ...NO_CHOICES };
const EMPTY: StoredDraft = { values: { ...ONE_COMMIT, signoff: false }, edits: {} };
const useDrafts = create<{ drafts: Readonly<Record<string, StoredDraft>> }>(() => ({ drafts: {} }));

function currentDraft(repoId: string): StoredDraft {
  return useDrafts.getState().drafts[repoId] ?? EMPTY;
}

function saveDraft(repoId: string, draft: StoredDraft): void {
  useDrafts.setState((state) => ({ drafts: { ...state.drafts, [repoId]: draft } }));
  // Only what someone wrote is kept: the message that came with Amend goes with it, and the
  // options are for one commit.
  const { message } = draft.values;
  keepMessage(repoId, message === draft.prefilled ? '' : message);
}

/** The message as it was kept, or as it is written in another view. */
function showMessage(repoId: string, message: string): void {
  const { values, edits } = currentDraft(repoId);
  saveDraft(repoId, { values: { ...values, message }, edits: { ...edits, message: Symbol() } });
}

function updateDraft(repoId: string, patch: Partial<Draft>): StoredDraft {
  const current = currentDraft(repoId);
  const edits = { ...current.edits };
  for (const key of Object.keys(patch) as (keyof Draft)[]) edits[key] = Symbol();
  const next = { ...current, values: { ...current.values, ...patch }, edits };
  saveDraft(repoId, next);
  return next;
}

/** Completion belongs to the submitted fields, even if the form has been closed and reopened. */
function clearSubmitted(repoId: string, submitted: StoredDraft): void {
  const current = currentDraft(repoId);
  const reset: Partial<typeof ONE_COMMIT> = { ...ONE_COMMIT };
  for (const key of Object.keys(ONE_COMMIT) as (keyof typeof ONE_COMMIT)[]) {
    if (submitted.edits[key] !== current.edits[key]) delete reset[key];
  }
  updateDraft(repoId, reset);
}

export interface CommitBoxProps {
  /** Inspecting an inline diff in a short file list. */
  readonly inspecting?: boolean;
  readonly repoId: string;
  readonly branch?: string;
  /** The current HEAD commit (for amending), if any. */
  readonly head?: string;
  readonly staged: number;
  readonly conflicted: number;
  /** The file lists are being read again after a change: the counts may be behind. */
  readonly refreshing?: boolean;
  /** Setting the changes aside instead of committing them, and why that cannot be done now, if so. */
  readonly stash: { readonly run: () => void; readonly blocked?: string };
}

/** Message, amend and sign-off, and the buttons that commit (and push). */
export function CommitBox(props: CommitBoxProps) {
  const opState = useOperations((state) => state.opState);
  // Splitting a commit: each part is an ordinary commit (the banner continues the history edit).
  if (opState?.split?.opened && !opState.running) return <NewCommitBox {...props} split={opState.split} />;
  // While git is stopped in a merge, pick, revert or rebase, committing means going on with it.
  if (opState?.kind && opState.kind !== 'bisect' && !opState.running)
    return <ContinueBox repoId={props.repoId} state={opState} stash={props.stash} />;
  return <NewCommitBox {...props} />;
}

/** Beside the buttons that commit. */
function StashButton({ stash: { run, blocked } }: Pick<CommitBoxProps, 'stash'>) {
  return (
    <button
      type="button"
      className={`${styles.secondary} ${styles.stash}`}
      title={blocked ?? 'Stash these changes: set them aside on the stash list (git stash push)'}
      aria-label="Stash…"
      disabled={!!blocked}
      onClick={run}
    >
      <Icon name="git-stash" />
    </button>
  );
}

/** Concludes the step git stopped at: the merge commit's message can be edited first. */
function ContinueBox({
  repoId,
  state,
  stash,
}: { state: OpState } & Pick<CommitBoxProps, 'repoId' | 'stash'>) {
  const busy = useOperations((s) => !!s.starting || !!s.running);
  // The message follows git's until edited (a new stop starts from git's again).
  const message = useMergeMessage(repoId, state);
  // The files are listed above, and the banner says what git is stopped in.
  const conflicted = state.conflicts.length;
  const listed = !!state.files?.length;
  const { icon, title, detail } = describeOperation(state);
  const merge = state.kind === 'merge';
  const changes = state.changes ? state.changes.staged + state.changes.unstaged : 0;
  const label = merge
    ? 'Conclude merge'
    : state.editStop
      ? changes > 0 && !state.cancelsOut
        ? 'Amend & continue'
        : 'Continue'
      : `Continue ${state.kind === 'am' ? 'applying' : state.kind}`;
  const reason =
    conflicted > 0
      ? `Resolve ${conflicted} file${conflicted === 1 ? '' : 's'} first`
      : patchNotApplied(state)
        ? 'The patch did not apply: stage its changes by hand, or skip it'
        : merge && !message.trim()
          ? 'Write a message for the merge commit'
          : undefined;
  const run = () => {
    if (reason || busy) return;
    void runOperation(continueWith(repoId, state));
  };
  // Stopped at a commit to split that is still whole: it can be taken apart from here too.
  const splittable = !!state.split && !state.split.opened && conflicted === 0;
  return (
    <form
      className={[styles.box, styles.continue].join(' ')}
      data-waiting={listed && conflicted > 0 ? '' : undefined}
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        run();
      }}
      // A key held down as the last file is settled must not conclude the step as well.
      onKeyDown={(event) => {
        if (event.repeat && event.target instanceof HTMLButtonElement && /^(Enter| )$/.test(event.key))
          event.preventDefault();
      }}
    >
      {listed ? null : (
        <div className={styles.opHead}>
          <Icon name={icon} />
          <span className={styles.opTitle}>{title}</span>
        </div>
      )}
      {detail && !listed ? <div className={styles.opDetail}>{detail}</div> : null}
      {merge ? (
        <textarea
          className={styles.message}
          value={message}
          rows={Math.min(8, Math.max(3, message.split('\n').length + 1))}
          placeholder="Message of the merge commit (Ctrl+Enter concludes the merge)"
          aria-label="Merge commit message"
          spellCheck
          onChange={(event) => editMergeMessage(repoId, state, event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              run();
            }
          }}
        />
      ) : state.message ? (
        <div className={styles.prepared} title="The message git uses for this commit">
          {state.message.split('\n')[0]}
        </div>
      ) : null}
      <div className={styles.buttons}>
        {splittable ? (
          <button
            type="button"
            className={styles.primary}
            disabled={busy}
            title="Put its changes back in the working tree, uncommitted, to commit them in parts"
            onClick={() => void runOperation({ kind: 'startSplit' })}
          >
            <Icon name="split-vertical" />
            Split
          </button>
        ) : null}
        <button
          type="submit"
          data-way-on
          className={splittable ? styles.secondary : styles.primary}
          disabled={!!reason || busy}
          title={reason ?? (splittable ? 'Keep it whole and go on' : undefined)}
        >
          <Icon name={merge ? 'git-merge' : 'debug-continue'} />
          {label}
        </button>
        <StashButton stash={stash} />
      </div>
      {reason ? (
        // (How many files are left is said by the banner already.)
        <div className={styles.reason} role={listed && conflicted > 0 ? undefined : 'status'}>
          <Icon name={conflicted > 0 ? 'warning' : 'info'} /> {reason}
        </div>
      ) : null}
    </form>
  );
}

function NewCommitBox({
  inspecting,
  repoId,
  branch,
  head,
  staged,
  conflicted,
  refreshing,
  stash,
  split,
}: CommitBoxProps & {
  /** Splitting this commit: the box commits its next part (no amending, no pushing mid-edit). */
  readonly split?: SplitState;
}) {
  const host = useHost();
  const stored = useDrafts((state) => state.drafts[repoId] ?? EMPTY);
  const draft = split ? { ...stored.values, amend: false } : stored.values;
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => followMessage(host, repoId, (message) => showMessage(repoId, message)), [host, repoId]);
  // Not while another operation is planned or run (a double click would commit twice).
  const busy = useOperations((state) => !!state.starting || !!state.running);
  // Right after staging, the counts trail git for a moment: until they catch up, a commit is not
  // refused on their word (git is asked when it runs).
  const staging = useIndexChanges((state) => (state.pending[repoId] ?? 0) > 0);
  const settled = !staging && !refreshing;
  const author = authorOf(draft, draft.amend);
  const badAuthor = author !== '' && !parseIdentity(author);
  // An empty commit, when allowed, needs nothing staged.
  const nothing = staged === 0 && !draft.allowEmpty;
  const canCommit =
    !busy &&
    conflicted === 0 &&
    !badAuthor &&
    (draft.amend ? !!head : (!nothing || !settled) && draft.message.trim().length > 0);
  const part = split ? split.parts.length + 1 : 0;
  const reason =
    conflicted > 0
      ? 'Resolve the conflicts first'
      : badAuthor
        ? 'Write the author as “Name <email>”'
        : !draft.amend && nothing && settled
          ? 'Stage the changes to commit first'
          : !draft.amend && !draft.message.trim()
            ? 'Write a commit message'
            : undefined;
  const chosen = choiceLabels(draft, draft.amend);
  const count = chosen.length + Number(draft.noVerify);
  const setOptions = (change: Partial<CommitChoices>) => updateDraft(repoId, { ...change, more: true });
  const formRef = useRef<HTMLFormElement>(null);
  const [showForm, setShowForm] = useState(false);
  const foldedRef = useRef<HTMLButtonElement>(null);
  const foldable = inspecting && !split;
  if (!foldable && showForm) setShowForm(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionsId = useId();
  const optionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (draft.refusal && optionsRef.current) optionsRef.current.scrollTop = 0;
  }, [draft.refusal]);
  const closeOptions = () => {
    updateDraft(repoId, { more: false });
    triggerRef.current?.focus({ preventScroll: true });
  };

  // Reveal the file list when returning to it. The co-author picker lives outside
  // this pane and needs its anchor to stay mounted until the picker closes.
  useEffect(() => {
    const form = formRef.current;
    const pane = form?.closest<HTMLElement>('[data-worktree]');
    if (!draft.more || !form || !pane) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !form.contains(event.target)) updateDraft(repoId, { more: false });
    };
    pane.addEventListener('focusin', outside);
    pane.addEventListener('pointerdown', outside);
    return () => {
      pane.removeEventListener('focusin', outside);
      pane.removeEventListener('pointerdown', outside);
    };
  }, [repoId, draft.more]);

  const toggleAmend = async (amend: boolean) => {
    // The message that came with Amend goes with it, unless it was edited: a new commit is not to
    // start with the last one's.
    const untouched = !amend && !!draft.message && draft.message === stored.prefilled;
    const requested = updateDraft(repoId, { amend, ...(untouched ? { message: '' } : {}) });
    // Amending starts from the last commit's message, like `git commit --amend`.
    if (amend && head && !draft.message.trim()) {
      try {
        const details = await fetchCommitDetails(host.rpc, repoId, head);
        const { edits, values } = currentDraft(repoId);
        if (edits.amend !== requested.edits.amend || edits.message !== requested.edits.message) return;
        // A prefill belongs to the original amend even if it arrives after submission.
        const message = details.body ? `${details.subject}\n\n${details.body}` : details.subject;
        saveDraft(repoId, { values: { ...values, message }, edits, prefilled: message });
      } catch {
        // Keep the box empty: an empty message keeps the last one anyway.
      }
    }
  };

  const commit = async (andPush: boolean) => {
    if (!canCommit) {
      if (reason) toast(reason);
      return;
    }
    const message = draft.message;
    if (!draft.amend && nothing) {
      // The counts have not caught up yet: wait for git to finish staging, then ask it.
      await indexSettled(repoId);
      const tree = await host.rpc.call('repo.workingTree', { repoId }).catch(() => undefined);
      if (!tree?.staged) {
        toast('Stage the changes to commit first');
        return;
      }
    }
    // What an earlier try was refused for is said anew if this one is refused too.
    if (draft.refusal) updateDraft(repoId, { refusal: undefined });
    void runOperation(
      {
        kind: 'commit',
        message,
        ...(andPush && !split ? { pushFrom: { branch, head } } : {}),
        amend: draft.amend,
        signoff: draft.signoff,
        // Only what is chosen: a commit without options is the commit it always was.
        ...(draft.noVerify ? { noVerify: true } : {}),
        ...(author ? { author } : {}),
        ...(draft.coAuthors.length > 0 ? { coAuthors: draft.coAuthors } : {}),
        ...(draft.allowEmpty ? { allowEmpty: true } : {}),
        ...(draft.amend && draft.resetAuthor ? { resetAuthor: true } : {}),
      },
      {
        repoId,
        onDone: (result) => {
          if (result.errorKind === 'hookRejected') {
            // What the hook printed stays in view, next to the option that gets past it.
            updateDraft(repoId, {
              refusal: { message: result.message, output: result.hookOutput },
              more: true,
            });
            return;
          }
          if (result.status !== 'done') return;
          clearSubmitted(repoId, stored);
          if (andPush && !split) pushCommitted(repoId, branch, result);
        },
      },
    );
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // Enter in a field (the author's) takes what was typed or suggested: it does not commit.
    // The Commit button does, and Ctrl+Enter in the message.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.type === 'text') return;
    void commit(false);
  };

  if (foldable && !showForm && !draft.more) {
    return (
      <div className={styles.folded}>
        <span>{staged} staged</span>
        <button
          ref={foldedRef}
          type="button"
          className={styles.more}
          aria-expanded={false}
          onClick={() => {
            setShowForm(true);
            requestAnimationFrame(() => textRef.current?.focus());
          }}
        >
          Commit message <Icon name="chevron-up" />
        </button>
      </div>
    );
  }

  const verb = draft.amend ? 'Amend' : 'Commit';
  const detail = draft.amend ? ' last commit' : staged > 0 ? ` ${staged} file${staged === 1 ? '' : 's'}` : '';
  const label = verb + detail;
  return (
    <form
      ref={formRef}
      className={styles.box}
      onSubmit={onSubmit}
      aria-label="Commit"
      onKeyDown={(event) => {
        if (draft.more && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeOptions();
        }
      }}
    >
      {split ? (
        <div className={styles.splitHead}>
          <Icon name="split-vertical" />
          <span className={styles.opTitle} title={split.message}>
            Part {part} of {split.commit.slice(0, 8)} “{split.subject}”
          </span>
          <button
            type="button"
            className={styles.link}
            title="Start from the message of the commit being split"
            onClick={() => {
              updateDraft(repoId, { message: split.message });
              textRef.current?.focus();
            }}
          >
            Original message
          </button>
        </div>
      ) : null}
      <textarea
        ref={textRef}
        className={styles.message}
        value={draft.message}
        rows={Math.min(8, Math.max(3, draft.message.split('\n').length + 1))}
        placeholder={
          split
            ? `Message of part ${part} (Ctrl+Enter commits)`
            : draft.amend
              ? 'Message (empty keeps the last one)'
              : branch && !head
                ? `Message of the first commit on ${branch} (Ctrl+Enter commits)`
                : `Commit message${branch ? ` for ${branch}` : ''} (Ctrl+Enter commits)`
        }
        aria-label="Commit message"
        spellCheck
        onChange={(event) => updateDraft(repoId, { message: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void commit(event.shiftKey);
          }
        }}
      />
      <div className={styles.row}>
        {split ? null : (
          <label
            className={styles.option}
            title="Replace the last commit with one that also has the staged changes"
          >
            <input
              type="checkbox"
              checked={draft.amend}
              disabled={!head}
              onChange={(event) => void toggleAmend(event.target.checked)}
            />
            Amend
          </label>
        )}
        <label className={styles.option} title="Add a “Signed-off-by” line with your name">
          <input
            type="checkbox"
            checked={draft.signoff}
            onChange={(event) => updateDraft(repoId, { signoff: event.target.checked })}
          />
          Sign off
        </label>
        <button
          type="button"
          ref={triggerRef}
          className={styles.more}
          aria-expanded={draft.more}
          aria-controls={draft.more ? optionsId : undefined}
          aria-label={`More options${count && !draft.more ? ` ${count} chosen` : ''}`}
          title="Skip hooks, another author, co-authors, an empty commit"
          onClick={() => updateDraft(repoId, { more: !draft.more })}
        >
          {draft.more && draft.noVerify ? <span className={styles.hooks}>Skip hooks</span> : null}
          <Icon name={draft.more ? 'chevron-down' : 'chevron-right'} />
          Options
        </button>
        {foldable && !draft.more ? (
          <button
            type="button"
            className={styles.fold}
            aria-label="Fold commit message"
            title="Fold commit message"
            onClick={() => {
              setShowForm(false);
              requestAnimationFrame(() => foldedRef.current?.focus());
            }}
          >
            <Icon name="chevron-down" />
          </button>
        ) : null}
      </div>
      {draft.more ? (
        <div className={styles.optionsPanel} ref={optionsRef} id={optionsId} key={repoId}>
          <div className={styles.optionsHead}>
            <strong>Commit options</strong>
            <button type="button" className={styles.link} onClick={closeOptions}>
              Done
            </button>
          </div>
          {draft.refusal ? (
            <div className={styles.refusal} role="group" aria-label="The hook’s refusal">
              <ReviewNotice level="danger">
                <div className={styles.refusalHead}>
                  <span>{draft.refusal.message}</span>
                  <button
                    type="button"
                    className={styles.dismiss}
                    aria-label="Dismiss"
                    title="Dismiss"
                    onClick={() => updateDraft(repoId, { refusal: undefined })}
                  >
                    <Icon name="close" />
                  </button>
                </div>
                {draft.refusal.output ? (
                  // It scrolls: focusable, so the keyboard can scroll it too.
                  <pre className={styles.printed} tabIndex={0} aria-label="What the hook printed">
                    {draft.refusal.output}
                  </pre>
                ) : null}
              </ReviewNotice>
            </div>
          ) : null}
          <CommitOptions repoId={repoId} choices={draft} amend={draft.amend} onChange={setOptions} />
        </div>
      ) : count || draft.refusal ? (
        <div className={styles.chosen} title={chosen.join(', ')}>
          {draft.noVerify ? <span className={styles.hooks}>Skip hooks</span> : null}
          {draft.refusal ? <span>Hook refused</span> : null}
          {chosen.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
      ) : null}
      {!branch && head && !split ? (
        // Detached HEAD: a commit made here is kept only by HEAD until a branch points at it.
        <div className={styles.detached} role="note">
          <Icon name="warning" />
          <span>Not on a branch: the commit will belong to no branch.</span>
          <button
            type="button"
            className={styles.link}
            onClick={() => void runOperation({ kind: 'createBranch', name: '', at: head, checkout: true })}
          >
            Create a branch…
          </button>
        </div>
      ) : null}
      <div className={styles.buttons}>
        <button
          type="submit"
          className={styles.primary}
          disabled={!canCommit}
          aria-label={label}
          title={reason ?? `${label} (Ctrl+Enter)`}
        >
          <Icon name="check" />
          <span>
            {verb}
            <span className={styles.commitDetail}>{detail}</span>
          </span>
        </button>
        {split ? null : (
          <button
            type="button"
            className={styles.secondary}
            disabled={!canCommit}
            title={reason ?? 'Commit, then push (Ctrl+Shift+Enter)'}
            onClick={() => void commit(true)}
          >
            <Icon name="arrow-up" /> {draft.amend ? 'Amend & Push' : 'Commit & Push'}
          </button>
        )}
        <StashButton stash={stash} />
      </div>
    </form>
  );
}
