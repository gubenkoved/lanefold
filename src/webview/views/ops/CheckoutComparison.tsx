import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CheckoutChoice, CheckoutReview } from '../../../shared/operations';
import { errorText } from '../../bridge/errorText';
import { ReviewNotice } from '../../components/ReviewNotice';
import { Icon } from '../../components/Icon';
import { compareSavedFiles, report, useOperations } from '../../state/operations';
import { hostRpc } from '../../state/store';
import { diffLines } from '../compare/rewriteText';
import styles from './CheckoutComparison.module.css';
import sheet from './OperationSheet.module.css';

export function CheckoutComparison() {
  const current = useOperations((state) => state.comparison);
  return current ? (
    <Comparison
      key={current.review.entryId + current.review.state.worktree + current.review.state.index}
      {...current}
    />
  ) : null;
}

const labels = { local: 'Local', destination: 'Destination', combined: 'Combined' };

function Comparison({ review, repoId }: { review: CheckoutReview; repoId: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [active, setActive] = useState(0);
  const [choices, setChoices] = useState(new Map<number, CheckoutChoice>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const { files, entryId, state } = review;
  const file = files[active]!;
  const { path, destination, local } = file;
  const choice = choices.get(active);
  const multi = files.length > 1;
  const next = files.findIndex((_, i) => !choices.has(i));
  const text = destination !== undefined && local !== undefined;
  const lines = useMemo(
    () =>
      text && destination.split('\n', 401).length <= 400 && local.split('\n', 401).length <= 400
        ? diffLines(destination, local)
        : undefined,
    [destination, local, text],
  );
  const choose = (value: CheckoutChoice) => setChoices((previous) => new Map(previous).set(active, value));
  const combine = (value: string) => choose({ path, take: 'combined', text: value });
  const close = () => useOperations.setState({ comparison: undefined });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>('[data-later]')?.focus();
    return () => element.close();
  }, []);
  async function apply() {
    if (next >= 0) {
      setActive(next);
      return;
    }
    setBusy(true);
    try {
      const result = await hostRpc().call('op.applyCheckoutReview', {
        repoId,
        entryId,
        state,
        choices: files.map((_, i) => choices.get(i)!),
      });
      if (result.status !== 'done') {
        setError(result.message);
        setStale(result.errorKind === 'stale');
      } else {
        if (useOperations.getState().comparison?.review === review) close();
        report(result, undefined, repoId);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className={`${sheet.dialog} ${styles.dialog}`}
      aria-labelledby="compare-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <header className={sheet.header}>
        <h2 className={sheet.title} id="compare-title">
          Compare saved files
        </h2>
        <p className={sheet.summary}>
          Checked out <bdi>{review.to}</bdi>.{' '}
          {multi ? 'Your original copies stay' : 'Your original copy stays'} in the stash.
        </p>
      </header>
      <div className={styles.body} inert={busy}>
        {multi && (
          <div className={styles.files}>
            {files.map((f, i) => {
              const picked = choices.get(i);
              return (
                <button key={f.path} aria-pressed={i === active} onClick={() => setActive(i)}>
                  <Icon name="file" />
                  <bdi>{f.path}</bdi>
                  <span>{picked ? labels[picked.take] : 'Choose'}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className={styles.path}>
          <Icon name={text ? 'file-code' : 'file-media'} />
          <bdi>{path}</bdi>
          {multi && (
            <span>
              {choices.size} of {files.length} chosen
            </span>
          )}
        </div>
        {file.edited && (
          <ReviewNotice level="info">
            This file changed after checkout. Compare your current edit with the saved copy.
          </ReviewNotice>
        )}
        <div className={styles.pair} key={active}>
          {(['destination', 'local'] as const).map((take) => {
            const left = take === 'destination';
            return (
              <section key={take}>
                <h3>
                  {left ? (file.edited ? 'Current edit on' : 'Destination') : 'Local saved from'}{' '}
                  <bdi>{left ? review.to : review.from}</bdi>
                </h3>
                <pre tabIndex={0}>
                  {!text
                    ? `${left ? file.destinationBytes : file.localBytes} bytes`
                    : lines
                      ? lines
                          .filter((line) => line.kind !== (left ? 'added' : 'removed'))
                          .map((line, i) => (
                            <span key={i} data-changed={line.kind !== 'same' || undefined}>
                              {line.text}
                            </span>
                          ))
                      : file[take]}
                </pre>
                <button
                  className={sheet.cancel}
                  aria-pressed={choice?.take === take}
                  onClick={() => choose({ path, take })}
                >
                  {left ? (file.edited ? 'Keep current edit' : 'Keep destination') : 'Use local copy'}
                </button>
              </section>
            );
          })}
        </div>
        {!text ? (
          <ReviewNotice level="info">Binary or large file. Choose one complete version.</ReviewNotice>
        ) : choice?.take === 'combined' ? (
          <div className={styles.edit}>
            <label htmlFor="combined-file">Combined result</label>
            <button onClick={() => combine(destination)}>
              {file.edited ? 'Start from current edit' : 'Start from destination'}
            </button>
            <button onClick={() => combine(local)}>Start from local</button>
            <textarea
              id="combined-file"
              spellCheck={false}
              value={choice.text}
              onChange={(event) => combine(event.target.value)}
            />
            Edit the result above. It will be saved as an unstaged change.
          </div>
        ) : (
          <button className={styles.combine} onClick={() => combine(destination)}>
            <Icon name="edit" />
            <span>Combine manually…</span>
          </button>
        )}
        {choice?.take === 'local' && (
          <ReviewNotice level="info">
            Your saved version will replace the file on disk as an unstaged change.
          </ReviewNotice>
        )}
        {review.separateUndo && (
          <ReviewNotice level="info">
            Other changes were made after checkout. Undo will restore only the files applied here.
          </ReviewNotice>
        )}
      </div>
      {error && (
        <div className={styles.error}>
          <ReviewNotice level="danger" alert>
            {error}
          </ReviewNotice>
        </div>
      )}
      <footer className={`${sheet.footer} ${styles.footer}`}>
        <button className={sheet.cancel} data-later disabled={busy} onClick={close}>
          Review later
        </button>
        {stale ? (
          <button className={sheet.run} onClick={() => void compareSavedFiles(repoId, entryId)}>
            Refresh comparison
          </button>
        ) : (
          <button className={sheet.run} disabled={busy || !choice || !!error} onClick={() => void apply()}>
            {multi && next >= 0 ? 'Next file' : multi ? 'Apply choices' : 'Apply choice'}
          </button>
        )}
      </footer>
    </dialog>
  );
}
