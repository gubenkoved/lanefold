import { useId, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { inlinePath } from '../../components/PathText';
import styles from './ReviewDetails.module.css';

/** Also used by Reset, where the trigger stays in the header while the details scroll. */
export function DisclosureButton({
  expanded,
  onChange,
  controls,
  label,
  disabled,
  children,
}: {
  expanded: boolean;
  onChange: (expanded: boolean) => void;
  controls: string;
  label?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={styles.toggle}
      aria-label={label}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      disabled={disabled}
      onClick={() => onChange(!expanded)}
    >
      <Icon name={expanded ? 'chevron-down' : 'chevron-right'} />
      <span>{children}</span>
    </button>
  );
}

export function ReviewDetails({ label, children }: { label: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <>
      <DisclosureButton expanded={expanded} controls={id} onChange={setExpanded}>
        {label}
      </DisclosureButton>
      {expanded && (
        <div id={id} className={styles.details}>
          {children}
        </div>
      )}
    </>
  );
}

export function ReviewPaths({ paths }: { paths: readonly string[] }) {
  return (
    <ul className={styles.paths}>
      {paths.map((path) => (
        <li key={path}>
          <bdi>{inlinePath(path)}</bdi>
        </li>
      ))}
    </ul>
  );
}
