import type { MouseEvent } from 'react';
import { Icon } from './Icon';
import styles from './IconButton.module.css';

export interface IconButtonProps {
  readonly icon: string;
  /** Accessible label; also the tooltip. */
  readonly label: string;
  readonly onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Something is set out of the ordinary: it has the color of an option that is on. */
  readonly pressed?: boolean;
  /**
   * What the button shows and hides is in sight. That is nothing special: it stays quiet, and its
   * icon says it (the filled side of a pane).
   */
  readonly open?: boolean;
  readonly disabled?: boolean;
  readonly small?: boolean;
  readonly spin?: boolean;
  readonly className?: string;
}

export function IconButton({
  icon,
  label,
  onClick,
  onContextMenu,
  pressed,
  open,
  disabled,
  small,
  spin,
  className,
}: IconButtonProps) {
  return (
    <button
      type="button"
      className={[styles.button, small ? styles.small : '', className ?? ''].join(' ')}
      title={label}
      aria-label={label}
      aria-pressed={pressed ?? open}
      data-open={open}
      disabled={disabled}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <Icon name={icon} spin={spin} />
    </button>
  );
}
