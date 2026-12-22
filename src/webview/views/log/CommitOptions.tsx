import { useEffect, useId, useRef, useState } from 'react';
import { formatIdentity, parseIdentity } from '../../../shared/commitMessage';
import { Icon } from '../../components/Icon';
import { openPicker, type PickerItem } from '../../components/Picker';
import { useHost } from '../../hostContext';
import styles from './CommitOptions.module.css';

/** The rarer choices of a commit: made for one commit, then back to none. */
export interface CommitChoices {
  /** Do not run the pre-commit and commit-msg hooks. */
  readonly noVerify: boolean;
  /** Commit even with nothing staged. */
  readonly allowEmpty: boolean;
  /** With Amend: make the commit one's own. */
  readonly resetAuthor: boolean;
  /** Someone else as the author, as typed (“Name <email>”); '' for oneself. */
  readonly author: string;
  /** People to credit, each “Name <email>”. */
  readonly coAuthors: readonly string[];
}

export const NO_CHOICES: CommitChoices = {
  noVerify: false,
  allowEmpty: false,
  resetAuthor: false,
  author: '',
  coAuthors: [],
};

/** The author a commit is made with: none while it is made one's own, or left empty. */
export function authorOf(choices: CommitChoices, amend: boolean): string {
  return amend && choices.resetAuthor ? '' : choices.author.trim();
}

/** Overrides to name on the folded form. Skip hooks has its own persistent label. */
export function choiceLabels(choices: CommitChoices, amend: boolean): string[] {
  const author = authorOf(choices, amend);
  const count = choices.coAuthors.length;
  const labels: string[] = [];
  if (choices.allowEmpty) labels.push('Allow empty');
  if (amend && choices.resetAuthor) labels.push('Make me the author');
  if (author) labels.push(`Author: ${nameOf(author)}`);
  if (count) labels.push(`${count} co-author${count === 1 ? '' : 's'}`);
  return labels;
}

const nameOf = (identity: string) => parseIdentity(identity)?.name ?? identity;

/**
 * The form under “More options” in the commit box: skip hooks, allow an empty commit, another
 * author, co-authors and, when amending, making the commit one's own. Authors of the
 * repository's recent commits are offered, read when a field that offers them is first used.
 */
export function CommitOptions({
  repoId,
  choices,
  amend,
  onChange,
}: {
  repoId: string;
  choices: CommitChoices;
  amend: boolean;
  onChange: (change: Partial<CommitChoices>) => void;
}) {
  const host = useHost();
  const id = useId();
  const [authors, setAuthors] = useState<readonly string[]>([]);
  const loading = useRef<Promise<readonly string[]> | undefined>(undefined);
  // Reading them walks the newest commits of every branch: no longer wanted once the form is
  // folded away, the read is cancelled.
  const reader = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    reader.current = controller;
    return () => controller.abort();
  }, []);
  /** The recent authors, read once (without them, a name can still be typed). */
  const load = () =>
    (loading.current ??= host.rpc.call('commit.authors', { repoId }, { signal: reader.current?.signal }).then(
      (list) => {
        setAuthors(list);
        return list;
      },
      () => [],
    ));

  const mine = amend && choices.resetAuthor;
  const author = authorOf(choices, amend);
  const badAuthor = author !== '' && !parseIdentity(author);

  const pickCoAuthors = async (anchor: HTMLElement) => {
    const known = await load();
    // Folded away meanwhile: there is nothing to pick for any more.
    if (!anchor.isConnected) return;
    // Those credited already stay in the list, also when they were typed in.
    const names = [...new Set([...choices.coAuthors, ...known])];
    openPicker(anchor, {
      title: 'Co-authors',
      placeholder: 'Filter, or type “Name <email>”',
      items: names.map((identity): PickerItem => {
        const parsed = parseIdentity(identity);
        return {
          value: identity,
          label: parsed?.name ?? identity,
          description: parsed?.email,
          icon: 'person',
        };
      }),
      multi: true,
      selected: choices.coAuthors,
      applyLabel: 'Credit',
      custom: (text) => {
        const parsed = parseIdentity(text);
        return parsed
          ? {
              value: formatIdentity(parsed),
              label: parsed.name,
              description: parsed.email,
              icon: 'person-add',
            }
          : undefined;
      },
      onPick: (coAuthors) => onChange({ coAuthors }),
    });
  };

  return (
    <div className={styles.options} role="group" aria-label="More options">
      <div className={styles.checks}>
        <label className={styles.check} title="Do not run the pre-commit and commit-msg hooks (--no-verify)">
          <input
            type="checkbox"
            checked={choices.noVerify}
            onChange={(event) => onChange({ noVerify: event.target.checked })}
          />
          Skip hooks
        </label>
        <label className={styles.check} title="Commit even with nothing staged (--allow-empty)">
          <input
            type="checkbox"
            checked={choices.allowEmpty}
            onChange={(event) => onChange({ allowEmpty: event.target.checked })}
          />
          Allow an empty commit
        </label>
        {amend ? (
          <label
            className={styles.check}
            title="The amended commit gets you as its author, as of now (--reset-author)"
          >
            <input
              type="checkbox"
              checked={choices.resetAuthor}
              onChange={(event) => onChange({ resetAuthor: event.target.checked })}
            />
            Make me the author
          </label>
        ) : null}
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-author`}>
          Author
        </label>
        <input
          id={`${id}-author`}
          className={styles.input}
          value={mine ? '' : choices.author}
          placeholder={mine ? 'You, as of now' : 'Someone else: Name <email>'}
          disabled={mine}
          spellCheck={false}
          list={authors.length > 0 ? `${id}-authors` : undefined}
          aria-invalid={badAuthor || undefined}
          aria-describedby={badAuthor ? `${id}-author-error` : undefined}
          title="Who wrote the changes, when that is not you (--author). You stay the committer."
          onFocus={() => void load()}
          onChange={(event) => onChange({ author: event.target.value })}
        />
        {authors.length > 0 ? (
          <datalist id={`${id}-authors`}>
            {authors.map((identity) => (
              <option key={identity} value={identity} />
            ))}
          </datalist>
        ) : null}
      </div>
      {badAuthor ? (
        <div id={`${id}-author-error`} className={styles.error}>
          <Icon name="error" /> Write the author as “Name &lt;email&gt;”.
        </div>
      ) : null}
      <div className={styles.field}>
        <span className={styles.label} id={`${id}-co`}>
          Co-authors
        </span>
        <div className={styles.people} role="group" aria-labelledby={`${id}-co`}>
          {choices.coAuthors.map((identity) => (
            <span key={identity} className={styles.person} title={identity}>
              <span className={styles.personName}>{nameOf(identity)}</span>
              <button
                type="button"
                className={styles.remove}
                aria-label={`Remove ${nameOf(identity)}`}
                title="Remove"
                onClick={() =>
                  onChange({ coAuthors: choices.coAuthors.filter((other) => other !== identity) })
                }
              >
                <Icon name="close" />
              </button>
            </span>
          ))}
          <button
            type="button"
            className={styles.add}
            title="Credit people with “Co-authored-by” lines at the end of the message"
            onClick={(event) => void pickCoAuthors(event.currentTarget)}
          >
            <Icon name="add" />
            {choices.coAuthors.length > 0 ? 'Change…' : 'Add…'}
          </button>
        </div>
      </div>
    </div>
  );
}
