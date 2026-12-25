import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from 'react';
import type { CodeHost } from '../../../shared/codeHosts';
import type { Span } from '../../../shared/searchMatch';
import { Icon } from '../../components/Icon';
import { useHost } from '../../hostContext';
import { openLink } from '../../state/codeHosts';
import { hostIcon, linkOn, remotesAmong } from './codeLinks';
import type { Containment } from './ContainedIn';
import { copyWithToast, ShaChip } from './parts';
import { positionCard } from './useCardPosition';
import styles from './HashCard.module.css';

/** How long the pointer rests on the hash before the card opens, and may stray before it closes. */
const OPEN_DELAY_MS = 350;
const CLOSE_DELAY_MS = 250;

/**
 * A commit's hash (a click copies it) that, pointed at or reached with the keyboard, offers the
 * commit on its code host: open it there or copy its link, once a remote is known to have it.
 */
export function HashCard({
  sha,
  hosts,
  containment,
  marks,
}: {
  sha: string;
  /** The repository's code hosts (not empty), in the order links prefer them. */
  hosts: readonly CodeHost[];
  containment: Containment;
  /** What a search matched in the hash. */
  marks?: readonly Span[];
}) {
  const { rpc } = useHost();
  // Open for this commit: another one selected, its card waits to be asked for.
  const [openFor, setOpenFor] = useState<string>();
  const open = openFor === sha;
  const rootRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Focus coming back to the hash as the card closes: it does not open the card again. */
  const returning = useRef(false);
  const id = useId();

  const later = (next: boolean, delay: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpenFor(next ? sha : undefined), delay);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    const reference = rootRef.current;
    const card = cardRef.current;
    if (!open || !reference || !card) return;
    return positionCard(reference, card, 'bottom-start', 4);
  }, [open]);

  const close = (refocus: boolean) => {
    clearTimeout(timer.current);
    setOpenFor(undefined);
    if (!refocus) return;
    returning.current = true;
    rootRef.current?.querySelector('button')?.focus();
    returning.current = false;
  };
  const onFocus = (event: FocusEvent) => {
    // Reached with the keyboard: what pointing at it offers.
    if (
      !returning.current &&
      event.target === event.currentTarget.firstElementChild &&
      event.target.matches(':focus-visible')
    )
      later(true, 0);
  };
  const onBlur = (event: FocusEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) later(false, 0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      close(true);
    }
  };

  const link = containment.containing
    ? linkOn(hosts, remotesAmong(containment.containing), { kind: 'commit', sha })
    : undefined;
  const preferred = link && 'host' in link ? link.host : hosts[0]!;
  return (
    <span
      ref={rootRef}
      className={styles.root}
      onPointerEnter={() => later(true, open ? 0 : OPEN_DELAY_MS)}
      onPointerLeave={() => {
        // Not while the keyboard is in the card: its focus would be lost.
        if (!cardRef.current?.contains(document.activeElement)) later(false, CLOSE_DELAY_MS);
      }}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      <ShaChip sha={sha} marks={marks} />
      {open ? (
        <div ref={cardRef} className={styles.card} role="group" aria-labelledby={`${id}-hash`}>
          <div id={`${id}-hash`} className={styles.hash}>
            <span className={styles.visuallyHidden}>Commit </span>
            {sha}
          </div>
          {link && 'url' in link ? (
            <>
              <button
                type="button"
                className={styles.action}
                title={link.url}
                onClick={() => {
                  openLink(rpc, link.url);
                  close(false);
                }}
              >
                <Icon name={hostIcon(link.host)} />
                <span>Open on {link.host.name}</span>
                <span className={styles.aside}>{link.host.repository}</span>
              </button>
              <button
                type="button"
                className={styles.action}
                onClick={() => {
                  void copyWithToast(link.url, 'link');
                  close(true);
                }}
              >
                <Icon name="link" />
                <span>Copy link</span>
              </button>
            </>
          ) : (
            <p className={styles.note}>
              {link ? (
                <>
                  <Icon name="cloud-upload" /> {link.reason}
                </>
              ) : containment.error ? (
                <>
                  <Icon name="info" /> Where it is pushed is not known: {containment.error}
                </>
              ) : (
                <>
                  <Icon name="loading" spin /> Looking for it on {preferred.name}…
                </>
              )}
            </p>
          )}
          <button
            type="button"
            className={styles.action}
            onClick={() => {
              void copyWithToast(sha, 'hash');
              close(true);
            }}
          >
            <Icon name="copy" />
            <span>Copy hash</span>
          </button>
        </div>
      ) : null}
    </span>
  );
}
