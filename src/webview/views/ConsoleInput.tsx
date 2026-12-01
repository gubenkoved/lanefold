import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { parseCommandLine } from '../../shared/commandLine';
import { NO_WALK, walkHistory, type HistoryWalk } from '../../shared/consoleHistory';
import { Icon } from '../components/Icon';
import { noteTypedCommand, useTypedCommands } from '../state/consoleHistory';
import { runTyped, useOperations } from '../state/operations';
import { useApp } from '../state/store';
import { CONSOLE_TAB_ID } from '../state/tabs';
import { useFocusWhenShown } from '../state/viewFocus';
import styles from './ConsoleInput.module.css';

export interface ConsoleInputProps {
  /** A command was sent off: the console shows its entry, whatever it was filtered down to. */
  readonly onRun: () => void;
  /** It ran to its end, or was refused. */
  readonly onSettled: () => void;
}

/**
 * The console's input line: a git command to run in the repository shown, typed after a fixed
 * `git`. Enter runs it; ↑ and ↓ walk the commands typed there before.
 */
export function ConsoleInput({ onRun, onSettled }: ConsoleInputProps) {
  const repoId = useApp((state) => state.activeRepoId);
  // With several repositories open, the line says which one the command runs in.
  const repoName = useApp((state) =>
    state.repos.length > 1 ? state.repos.find((repo) => repo.id === state.activeRepoId)?.name : undefined,
  );
  const shown = useApp((state) => state.tabs.activeTabId === CONSOLE_TAB_ID);
  const running = useOperations((state) => !!state.typed);
  const history = useTypedCommands(repoId);
  const [text, setText] = useState('');
  const [walk, setWalk] = useState<HistoryWalk>(NO_WALK);
  /** Why the line did not run (it needs a shell, another operation is running). */
  const [refusal, setRefusal] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const refusalId = useId();

  useFocusWhenShown('console', shown, () => {
    inputRef.current?.focus();
    return document.activeElement === inputRef.current;
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (running || !repoId) return;
    const parsed = parseCommandLine(text);
    if (!parsed.ok) {
      setRefusal(parsed.error);
      // The part it is about, selected: typing over it, or around it, is the way on.
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(parsed.at, parsed.end);
      return;
    }
    if (parsed.args.length === 0) return;
    setRefusal(undefined);
    onRun();
    const result = await runTyped(text);
    onSettled();
    if (!result) return;
    if (result.status === 'refused') {
      // Not run: the line stays, to run again.
      setRefusal(result.message);
      return;
    }
    noteTypedCommand(repoId, text);
    setText('');
    setWalk(NO_WALK);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (running) return;
    const step = walkHistory(history, walk, text, event.key === 'ArrowUp' ? 'older' : 'newer');
    if (!step) return;
    setWalk(step.walk);
    setText(step.text);
    setRefusal(undefined);
  };

  return (
    <form
      className={styles.form}
      aria-label="Run a git command"
      onSubmit={(event) => void submit(event)}
      // Toasts keep clear of it: the next command is typed while the last one's is still up.
      data-keep-clear
    >
      {refusal ? (
        <p id={refusalId} className={styles.refusal} role="alert">
          <Icon name="error" />
          <span>{refusal}</span>
        </p>
      ) : null}
      <div className={styles.line}>
        <label className={styles.field} data-invalid={refusal ? true : undefined}>
          {repoName ? (
            <span className={styles.repo} title={`Runs in ${repoName}`}>
              {repoName}
            </span>
          ) : null}
          <span className={styles.prompt} aria-hidden="true">
            git
          </span>
          <input
            ref={inputRef}
            className={styles.input}
            value={text}
            aria-label={repoName ? `Git command to run in ${repoName}` : 'Git command to run'}
            aria-invalid={refusal ? true : undefined}
            aria-describedby={refusal ? refusalId : undefined}
            placeholder="Type a command for git to run, then press Enter"
            readOnly={running}
            aria-busy={running || undefined}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => {
              setText(event.target.value);
              setWalk(NO_WALK);
              setRefusal(undefined);
            }}
            onKeyDown={onKeyDown}
          />
        </label>
        <button type="submit" className={styles.run} disabled={running || text.trim() === ''}>
          {running ? <Icon name="loading" spin /> : <Icon name="play" />}
          {running ? 'Running…' : 'Run'}
        </button>
      </div>
    </form>
  );
}
