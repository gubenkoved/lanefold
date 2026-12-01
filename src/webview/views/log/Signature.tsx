import { describeSignature, type SignatureStatus, type SignatureTone } from '../../../shared/signature';
import type { HostRpc } from '../../bridge/host';
import { Icon } from '../../components/Icon';
import { useHost } from '../../hostContext';
import { useQuery, useRepoVersion } from '../../state/queries';
import { REFRESH_EVENT } from '../../state/store';
import styles from './Signature.module.css';

/** How long (ms) a commit stays selected before its signature is checked: stepping through commits checks none. */
const SETTLE_MS = 150;
const CACHE_SIZE = 300;

/**
 * Verdicts by repository and object: a commit or a tag never changes, and a check runs GnuPG or
 * ssh-keygen. One that could not be checked is asked again next time (the key may be there by
 * then); a refresh, or a change of the repository's settings, forgets them all (keys and trust
 * are set up outside the repository, so the verdicts may no longer hold).
 */
const verdicts = new Map<string, SignatureStatus>();
let listening = false;

function forgetWhenSettingsChange(rpc: HostRpc): void {
  if (listening) return;
  listening = true;
  window.addEventListener(REFRESH_EVENT, () => verdicts.clear());
  rpc.on('repo.changed', ({ repoId, kinds }) => {
    if (!kinds.includes('config')) return;
    for (const key of [...verdicts.keys()]) if (key.startsWith(`${repoId}\0`)) verdicts.delete(key);
  });
}

function settle(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, SETTLE_MS);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * The check of a signed commit's or tag's signature (`object`: its full ID), started once it has
 * been looked at for a moment, and stopped when it no longer is. `error`: the check itself
 * could not be asked for.
 */
export function useSignature(
  repoId: string,
  kind: 'commit' | 'tag',
  object: string,
): { readonly status?: SignatureStatus; readonly error?: string } {
  const { rpc } = useHost();
  forgetWhenSettingsChange(rpc);
  const version = useRepoVersion(rpc, repoId, ['config']);
  const key = `${repoId}\0${object}`;
  const known = verdicts.get(key);
  const query = useQuery(known ? undefined : `${key}\0${version}`, async (signal) => {
    await settle(signal);
    const status = await rpc.call('signature.verify', { repoId, kind, object }, { signal });
    if (status.verdict !== 'unknown') {
      verdicts.delete(key);
      verdicts.set(key, status);
      while (verdicts.size > CACHE_SIZE) verdicts.delete(verdicts.keys().next().value as string);
    }
    return { object, status };
  });
  return {
    status: known ?? (query.data?.object === object ? query.data.status : undefined),
    error: query.error,
  };
}

const ICONS: Record<SignatureTone, string> = {
  good: 'workspace-trusted',
  warning: 'warning',
  problem: 'error',
  unknown: 'workspace-unknown',
};

/**
 * What a signed commit's or tag's signature is worth, in a line: checked when the line shows,
 * for this one commit or tag. A signature that cannot be checked says why here, never in a toast.
 */
export function SignatureLine({
  repoId,
  kind,
  object,
}: {
  repoId: string;
  kind: 'commit' | 'tag';
  object: string;
}) {
  const { status, error } = useSignature(repoId, kind, object);
  if (!status && !error)
    return (
      <span className={styles.signature} data-tone="unknown">
        <Icon name="loading" spin />
        <span>Signed · checking the signature…</span>
      </span>
    );
  const wording = describeSignature(status ?? { verdict: 'unknown', reason: error }, kind);
  return (
    <span className={styles.signature} data-tone={wording.tone} title={wording.detail}>
      <Icon name={ICONS[wording.tone]} />
      <span>{wording.text}</span>
    </span>
  );
}
