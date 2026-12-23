import { useId, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { inlinePath } from '../../components/PathText';
import styles from './ReviewDetails.module.css';

function DisclosureButton({
  expanded,
  onChange,
  controls,
  children,
}: {
  expanded: boolean;
  onChange: (expanded: boolean) => void;
  controls: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={styles.toggle}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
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
