import { Fragment, memo, useMemo, type ReactNode } from 'react';
import type { Span } from '../../shared/searchMatch';
import { tokenizeCommand, type CommandToken } from '../../shared/shell';
import { MarkedLine } from './Marked';
import { inlinePath } from './PathText';
import styles from './CommandLine.module.css';

export interface CommandLineProps {
  readonly args: readonly string[];
  /** Wrap long commands (between words) instead of truncating with an ellipsis. */
  readonly wrap?: boolean;
  /** Empty arguments are fields not filled in yet: shown as a faint ellipsis, not as ''. */
  readonly placeholders?: boolean;
  readonly className?: string;
  /** What a filter matched in the command as a whole (see formatCommand). */
  readonly marks?: readonly Span[];
}

/** A git command rendered with theme-aware syntax highlighting. */
export const CommandLine = memo(function CommandLine({
  args,
  wrap,
  placeholders,
  className,
  marks,
}: CommandLineProps) {
  const tokens = useMemo(() => tokenizeCommand(args), [args]);
  if (marks?.length && !wrap)
    return (
      <span className={[styles.line, className ?? ''].join(' ')}>
        <MarkedLine text={tokens.map((token) => token.text).join(' ')} marks={marks}>
          {(piece, at) => partOf(tokens, at, at + piece.length)}
        </MarkedLine>
      </span>
    );
  return (
    <span className={[styles.line, wrap ? styles.wrap : '', className ?? ''].join(' ')}>
      {tokens.map((token, index) => {
        const pending = placeholders && token.text === "''";
        return (
          <Fragment key={index}>
            {/* Between the words: where a wrapped command breaks. */}
            {index > 0 ? ' ' : null}
            <span className={[styles.word, pending ? styles.pending : styles[token.kind]].join(' ')}>
              {pending ? '…' : token.kind === 'path' ? inlinePath(token.text) : token.text}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
});

/** The words of a command from one place in it to another, in their colors. */
function partOf(tokens: readonly CommandToken[], from: number, to: number): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = 0;
  const take = (text: string, show: (part: string) => ReactNode) => {
    const part = text.slice(Math.max(0, from - at), Math.max(0, to - at));
    if (part) parts.push(show(part));
    at += text.length;
  };
  tokens.forEach((token, index) => {
    if (index > 0) take(' ', (space) => space);
    take(token.text, (part) => (
      <span key={index} className={styles[token.kind]}>
        {token.kind === 'path' ? inlinePath(part) : part}
      </span>
    ));
  });
  return parts;
}
