import { Fragment, type ReactNode } from 'react';
import { pieces, within, type Span } from '../../shared/searchMatch';
import styles from './Marked.module.css';

/*
 * What a search or a filter matched, marked in the text it is in. Every place that finds things by
 * what was typed shows it with these (the graph's rows, which are not React's, do the same).
 */

export interface MarkedProps {
  readonly text: string;
  readonly marks: readonly Span[] | undefined;
  /** Shows a piece of the text, which starts at `at` in it (as it is, unless given). */
  readonly children?: (piece: string, at: number) => ReactNode;
}

const asItIs = (piece: string): ReactNode => piece;

/**
 * A text with the parts that matched marked. `marks` are those of a longer text where this one is a
 * part of it, from `from` on.
 */
export function Marked({
  text,
  marks,
  from = 0,
  children = asItIs,
}: MarkedProps & { readonly from?: number }) {
  if (!marks?.length) return children(text, 0);
  let at = 0;
  const parts: ReactNode[] = [];
  for (const piece of pieces(text, within(marks, from, from + text.length))) {
    const shown = children(piece.text, at);
    parts.push(piece.mark ? <mark key={at}>{shown}</mark> : <Fragment key={at}>{shown}</Fragment>);
    at += piece.text.length;
  }
  return parts;
}

/**
 * The same for a text on one line. Where it is too long for its place, its first match stays in
 * sight: what comes after gives way, then what comes before.
 */
export function MarkedLine({ text, marks, children = asItIs }: MarkedProps) {
  const first = marks?.[0];
  if (!first) return children(text, 0);
  const [start, end] = first;
  const rest = text.slice(end);
  return (
    <span className={styles.line}>
      {/* Read out in one piece: in parts, a name would be read with gaps in it. */}
      <span className="visually-hidden">{text}</span>
      {start > 0 ? (
        <span className={styles.before} aria-hidden="true">
          {children(text.slice(0, start), 0)}
        </span>
      ) : null}
      <span className={styles.match} aria-hidden="true">
        <mark>{children(text.slice(start, end), start)}</mark>
      </span>
      {rest ? (
        <span className={styles.after} data-long={rest.length > 2 || undefined} aria-hidden="true">
          <Marked text={rest} marks={within(marks, end, text.length)}>
            {(piece, at) => children(piece, end + at)}
          </Marked>
        </span>
      ) : null}
    </span>
  );
}
