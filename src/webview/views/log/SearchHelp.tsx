import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { expressionTokens } from '../../../shared/searchExpression';
import { Icon } from '../../components/Icon';
import type { LogModel } from '../../graph/logModel';
import { useHelpMode } from './searchMode';
import { useSearchValues } from './searchValues';
import styles from './LogToolbar.module.css';

const operators = [
  ['@', 'Author name or email'],
  ['#', 'Commit hash'],
  ['message:', 'Commit message'],
  ['file:', 'Changes to a path'],
  ['changed:', 'Text added or removed'],
  ['authored:', 'Author date or range'],
  ['committed:', 'Commit date or range'],
  ['contributor:', 'Exact Statistics contributor'],
  ['committer:', 'Committer name or email'],
  ['branch:', 'Reachable from a branch'],
  ['exclude:', 'Omit a branch’s history'],
  ['is:', 'Merge or nonmerge'],
  ['fetched:last', 'What the last fetch brought'],
  ['AND', 'Match both searches'],
  ['OR', 'Match either search'],
  ['NOT', 'Exclude matching commits'],
  ['()', 'Group searches'],
  ['after:', 'Git commit date, since'],
  ['before:', 'Git commit date, until'],
  ['hotspot:', 'File including earlier names'],
  ['folder:', 'Top-level folder'],
  ['counted:', 'Line counting window'],
].map(([token, label]) => ({ token: token!, label: label! }));

/** Locate the token at the caret, including a partially quoted argument. */
export function termAt(text: string, caret: number, regex = false) {
  for (const { start, raw, kind } of expressionTokens(text, regex)) {
    if (kind !== 'term') continue;
    const end = start + raw.length;
    if (start >= caret || end < caret) continue;
    const token = text.slice(start, caret);
    const split = token.indexOf(':');
    const key = split > 0 ? token.slice(0, split).toLowerCase() : token.startsWith('@') ? '@' : '';
    const partial = token.slice(key === '@' ? 1 : split + 1).replace(/^"|"$/g, '');
    return { start, end, key, partial, token };
  }
  return { start: caret, end: caret, key: '', partial: '', token: '' };
}

export function useSearchHelp(
  input: RefObject<HTMLInputElement | null>,
  model: LogModel | undefined,
  text: string,
  onText: (value: string) => void,
  regex: boolean,
) {
  const mode = useHelpMode((s) => s.mode);
  const id = useId();
  const [edited, setEdited] = useState<string>();
  const [caret, setCaret] = useState(0);
  const [state, setState] = useState<'closed' | 'auto' | 'requested' | 'dismissed'>('closed');
  const [more, setMore] = useState(false);
  const [dates, setDates] = useState(false);
  const term = useMemo(() => termAt(text, caret, regex), [text, caret, regex]);
  const pending = useRef<number | null>(null);
  useLayoutEffect(() => {
    const position = pending.current;
    pending.current = null;
    if (position !== null && input.current === document.activeElement)
      input.current?.setSelectionRange(position, position);
  });
  const enabled = state === 'requested' || (state === 'auto' && mode === 'automatic');
  // A tab or a fetch can replace the query without typing. Keep the arrow keys
  // available for navigating those results, even if an old caret fits the new text.
  const contextual =
    enabled && mode !== 'off' && (state === 'requested' || (edited === text && caret === term.end));
  const date = term.key === 'authored' || term.key === 'committed';
  const complete =
    (date && (term.partial.length >= 10 || /^(?:[<>]=?)?\d{4}-\d{1,2}-\d/.test(term.partial))) ||
    (term.token.length > 1 && term.token.endsWith('"'));
  const key = contextual && !complete ? term.key : '';
  const calendar = !!key && date;
  const choices = useSearchValues(model, key, term.partial);
  // A complete value leaves arrow keys to the graph and Ctrl+Space to the next filter.
  const values = choices.some((item) => item.token === term.token) ? [] : choices;
  const prefix = term.token.toLowerCase();
  const suggestions =
    contextual && !term.key && prefix.length >= 2
      ? operators
          .filter((op) => op.token.startsWith(prefix) || (op.token === '@' && 'author:'.startsWith(prefix)))
          .map((op) => (op.token === '@' ? { ...op, token: 'author:' } : op))
      : [];
  const items = key && values.length ? values : suggestions.length ? suggestions : operators;
  const full = items === operators;
  const reference = state === 'requested' && full && !calendar;
  const visible =
    full && !more
      ? items.slice(
          0,
          operators.findIndex((item) => item.token === 'after:'),
        )
      : items;
  const open = enabled && (reference || !text.trim() || !full || calendar);
  const close = () => {
    setState('dismissed');
    setDates(false);
  };
  const focus = () => {
    input.current?.focus();
  };
  const show = () => {
    focus();
    setCaret(input.current?.selectionStart ?? text.length);
    setState('requested');
  };
  const insert = (token: string) => {
    const start = reference ? (input.current?.selectionStart ?? text.length) : term.start;
    const end = reference ? (input.current?.selectionEnd ?? start) : term.end;
    const before = text.slice(0, start);
    const after = text.slice(end);
    const group = token === '()';
    const logical = token === 'AND' || token === 'OR' || token === 'NOT';
    const selection = group ? text.slice(start, end) : '';
    const left =
      before + (before && !/[\s(]$/.test(before) ? ' ' : '') + (group ? '(' + selection + ')' : token);
    const space = (logical || after) && !/^[\s)]/.test(after) ? ' ' : '';
    const next = left + space + after;
    const position = group && !selection ? left.length - 1 : left.length + (logical ? space.length : 0);
    setEdited(next);
    onText(next);
    focus();
    setCaret(position);
    setDates(false);
    const argument = token.endsWith(':') || token === '@';
    setState(argument && mode !== 'off' ? (state === 'requested' ? 'requested' : 'auto') : 'dismissed');
    pending.current = position;
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey && event.code === 'Space') {
      if (open) close();
      else show();
      return true;
    }
    if (!open) return false;
    if (event.key === 'Escape') {
      close();
      return true;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const buttons = document.getElementById(id)?.querySelectorAll('button');
      if (!buttons?.length) return false;
      buttons[event.key === 'ArrowDown' ? 0 : buttons.length - 1]?.focus();
      return true;
    }
    return false;
  };
  const panel = open ? (
    <div
      role="group"
      id={id}
      className={styles.hints}
      aria-label="Search operators"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
          focus();
          return;
        }
        if (event.target instanceof HTMLInputElement) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const choices = Array.from(event.currentTarget.querySelectorAll('button'));
          const next =
            choices.indexOf(event.target as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1);
          if (choices[next]) choices[next].focus();
          else focus();
        }
      }}
    >
      <div className={styles.hintsTitle}>
        {calendar
          ? (key === 'authored' ? 'Author date' : 'Commit date') + ' in your time zone'
          : full
            ? 'Search messages and authors, or add a filter'
            : 'Insert a filter'}
      </div>
      {calendar && dates ? (
        <Calendar onApply={(value) => insert(key + ':' + value)} />
      ) : (
        <>
          {(!calendar || !full) &&
            visible.map((op, i) => (
              <button
                type="button"
                key={op.token + i}
                className={styles.hint}
                data-break={
                  (full && ['authored:', 'branch:', 'AND', 'after:', 'hotspot:'].includes(op.token)) ||
                  undefined
                }
                data-value={(!full && !!key) || undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(op.token)}
              >
                <span className={styles.token}>{calendar ? op.token.slice(key.length + 1) : op.token}</span>
                <span>{op.label}</span>
              </button>
            ))}
          {full && !calendar && (
            <button
              type="button"
              className={styles.pickDates}
              aria-expanded={more}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setMore(!more)}
            >
              <Icon name={more ? 'chevron-up' : 'chevron-down'} />
              {more ? 'Fewer filters' : 'More filters'}
            </button>
          )}
          {calendar && (
            <button
              type="button"
              className={styles.pickDates}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setDates(true)}
            >
              <Icon name="calendar" />
              Choose dates…
            </button>
          )}
        </>
      )}
    </div>
  ) : null;
  return {
    show,
    close,
    controls: open ? id : undefined,
    panel,
    keyDown,
    focus: () => {
      if (state === 'closed') setState('auto');
    },
    blur: () => {
      setState('closed');
      setEdited(undefined);
      setMore(false);
      setDates(false);
    },
    move: (position: number) => {
      setCaret(position);
    },
    type: (position: number, value: string) => {
      setEdited(value);
      setCaret(position);
      setDates(false);
      setState(state === 'requested' && mode === 'manual' ? 'requested' : 'auto');
    },
  };
}

function Calendar({ onApply }: { onApply: (value: string) => void }) {
  const first = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => first.current?.focus(), []);
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  return (
    <form
      className={styles.dateFields}
      onSubmit={(event) => {
        event.preventDefault();
        onApply(through && through !== from ? from + '..' + through : from);
      }}
    >
      <label>
        From
        <input
          ref={first}
          type="date"
          required
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        />
      </label>
      <label>
        Through
        <input type="date" min={from} value={through} onChange={(event) => setThrough(event.target.value)} />
      </label>
      <button type="submit">Apply</button>
    </form>
  );
}
