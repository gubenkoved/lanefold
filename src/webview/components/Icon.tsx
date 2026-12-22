import type { CSSProperties } from 'react';

export interface IconProps {
  /** Codicon name, e.g. "git-branch". */
  readonly name: string;
  readonly spin?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly title?: string;
}

export function Icon({ name, spin, className, style, title }: IconProps) {
  const classes = ['codicon', `codicon-${name}`, spin ? 'codicon-modifier-spin' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return <span className={classes} style={style} title={title} aria-hidden={title ? undefined : true} />;
}

/** Inline direction between two labels. The surrounding control names both endpoints. */
export function DirectionArrow({ both = false }: { both?: boolean } = {}) {
  return (
    <svg aria-hidden="true" width="19" height="16" viewBox="0 0 19 16" fill="none">
      <path
        d={
          both
            ? 'M1.75 8H17 M12.5 3.5 17 8 12.5 12.5 M6.25 3.5 1.75 8 6.25 12.5'
            : 'M1.75 8H17 M12.5 3.5 17 8 12.5 12.5'
        }
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
