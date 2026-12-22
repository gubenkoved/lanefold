import type { ReactNode } from 'react';
import styles from './PathText.module.css';

// Count CRLF pairs together. A run of bare CRs must leave the next CRLF intact.
const controls = /((?:\r\n)+|\n+|(?:\r(?!\n))+|\t+)/g;
const names = {
  LF: 'line feed',
  CR: 'carriage return',
  CRLF: 'carriage return and line feed',
  TAB: 'tab',
};

function describe(run: string) {
  const code = run.startsWith('\r\n') ? 'CRLF' : run[0] === '\n' ? 'LF' : run[0] === '\r' ? 'CR' : 'TAB';
  const count = code === 'CRLF' ? run.length / 2 : run.length;
  const label =
    count === 1
      ? names[code]
      : code === 'CRLF'
        ? `${count} carriage return and line feed pairs`
        : `${count} ${names[code]}s`;
  return { code, count, label };
}

/** Single-line alternative for tooltips and accessible names. Never pass it back to Git. */
export function pathLabel(text: string): string {
  return text.replace(controls, (run) => ` (${describe(run).label}) `);
}

/** Display only. The original string remains the path for actions, selection and copying. */
export function inlinePath(text: string): ReactNode {
  if (!/[\n\r\t]/.test(text)) return text;
  return text.split(controls).map((part, index) => {
    if (index % 2 === 0) return part;
    const { code, count, label } = describe(part);
    return (
      <span key={index} title={label}>
        <span className={styles.marker} aria-hidden="true">
          {code}
          {count > 1 ? (
            <>
              <svg width="9" height="9" viewBox="0 0 9 9">
                <path
                  d="M2 2l5 5m0-5L2 7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                />
              </svg>
              {count}
            </>
          ) : null}
        </span>
        <span className="visually-hidden"> ({label}) </span>
      </span>
    );
  });
}
