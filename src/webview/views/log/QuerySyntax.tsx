import { useLayoutEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from 'react';
import { create } from 'zustand';
import { searchTerms } from '../../../shared/searchTerms';
import { expressionTokens } from '../../../shared/searchExpression';
import type { MenuEntry } from '../../components/Menu';
import styles from './LogToolbar.module.css';

const choices = [
  ['fields', 'Fields only'],
  ['values', 'Fields and values'],
  ['typed', 'By value type'],
  ['plain', 'Plain text'],
] as const;
type Style = (typeof choices)[number][0];
const defaultStyle: Style = 'fields';
const storageKey = 'lanefold.queryColors';

function stored(): Style {
  try {
    const saved = localStorage.getItem(storageKey);
    return choices.find(([id]) => id === saved)?.[0] ?? defaultStyle;
  } catch {
    return defaultStyle;
  }
}

const useStyle = create<{ style: Style }>(() => ({ style: stored() }));

export function queryColorMenu(): MenuEntry {
  return {
    kind: 'submenu',
    id: 'query-colors',
    label: 'Query colors',
    entries: choices.map(([id, label]) => ({
      id,
      label,
      checked: useStyle.getState().style === id,
      onSelect: () => {
        useStyle.setState({ style: id });
        try {
          localStorage.setItem(storageKey, id);
        } catch {
          /* current session only */
        }
      },
    })),
  };
}

function valueType(key: string) {
  switch (key) {
    case 'authored':
    case 'committed':
    case 'after':
    case 'before':
    case 'counted':
      return 'date';
    case 'hash':
    case 'branch':
    case 'exclude':
    case 'is':
    case 'fetched':
      return 'ref';
    default:
      return 'string';
  }
}

/** Whitespace, delimiters, escape sequences and letter case are the user's own.
 * Do not describe a value as valid just because the field is understood. */
function decorate(text: string, regex: boolean) {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const { start, raw, kind } of expressionTokens(text, regex)) {
    if (kind !== 'term') {
      if (start > end) parts.push(text.slice(end, start));
      parts.push(
        <span key={start} data-part="operator">
          {raw}
        </span>,
      );
      end = start + raw.length;
      continue;
    }
    const { key, prefix, open } = searchTerms(raw).next().value!;
    if (!key) continue;
    if (start > end) parts.push(text.slice(end, start));
    parts.push(
      <span key={start} data-part="field">
        {raw.slice(0, prefix)}
      </span>,
    );
    const value = raw.slice(prefix);
    if (open) parts.push(value);
    else if (value) {
      const kind = valueType(key);
      const pieces = kind === 'date' ? value.split(/(\.\.|[<>]=?)/) : [value];
      parts.push(
        <span key={'v' + start} data-part={kind}>
          {pieces.map((piece, i) =>
            i % 2 ? (
              <span data-part="operator" key={i}>
                {piece}
              </span>
            ) : (
              piece
            ),
          )}
        </span>,
      );
    }
    end = start + raw.length;
  }
  if (!parts.length) return null;
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

/** The actual input owns editing, selection and the clipboard. The layer beneath it
 * only paints glyphs. Switch back to native painting for IME, bidirectional runs,
 * forced colours and very large pasted queries. Never write the caret or input scroll. */
export function useQuerySyntax(input: RefObject<HTMLInputElement | null>, text: string, regex: boolean) {
  const style = useStyle((s) => s.style);
  const layer = useRef<HTMLSpanElement>(null);
  const [composing, setComposing] = useState(false);
  const enabled =
    style !== 'plain' &&
    !composing &&
    text.length <= 4096 &&
    !/[\u0590-\u08ff\u200f\u202a-\u202e\u2066-\u2069\ufb1d-\ufdff\ufe70-\ufeff]/u.test(text);
  const parts = useMemo(() => (enabled ? decorate(text, regex) : null), [enabled, text, regex]);
  const sync = () => {
    if (layer.current && input.current) layer.current.scrollLeft = input.current.scrollLeft;
  };
  useLayoutEffect(sync, [parts, input]);
  return {
    layer: parts && (
      <span ref={layer} aria-hidden="true" className={styles.syntax} data-syntax={style}>
        {parts}
      </span>
    ),
    props: {
      onCompositionStart: () => setComposing(true),
      onCompositionEnd: () => setComposing(false),
      onScroll: sync,
    },
  };
}
