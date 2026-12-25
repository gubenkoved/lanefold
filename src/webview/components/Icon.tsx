import type { CSSProperties } from 'react';

export interface IconProps {
  /** Codicon name, e.g. "git-branch", or a drawing of Lanefold's own (styles/icons.css). */
  readonly name: string;
  /** Its mirror image. */
  readonly mirrored?: boolean;
  readonly spin?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly title?: string;
}

export function Icon({ name, mirrored, spin, className, style, title }: IconProps) {
  const classes = ['codicon', `codicon-${name}`, spin ? 'codicon-modifier-spin' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <span
      className={classes}
      style={mirrored ? { ...style, transform: 'scaleX(-1)' } : style}
      title={title}
      aria-hidden={title ? undefined : true}
    />
  );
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

/** One round dash per space, centred in its cell without a DOM node per character. */
export function SpaceDots({ count }: { count: number }) {
  return (
    <svg aria-hidden="true" width="100%" height="12">
      <line
        x1="0"
        x2="100%"
        y1="6"
        y2="6"
        pathLength={count}
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray="0 1"
        strokeDashoffset="0.5"
      />
    </svg>
  );
}

export function DiffSign({ kind }: { kind: 'added' | 'removed' }) {
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
      <path
        d={kind === 'added' ? 'M2 6H10 M6 2V10' : 'M2 6H10'}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
