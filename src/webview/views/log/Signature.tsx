import { describeSignature, type SignatureStatus, type SignatureTone } from '../../../shared/signature';
import { Icon } from '../../components/Icon';
import { rememberSignatures, signatureOf } from '../../graph/signatures';
import { useHost } from '../../hostContext';
import { useQuery, useRepoVersion } from '../../state/queries';
import { watchSignatures } from '../../state/signatures';
import styles from './Signature.module.css';

/** How long (ms) a commit stays selected before its signature is checked: stepping through commits checks none. */
const SETTLE_MS = 150;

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
 * could not be asked for. A commit or a tag never changes, so a verdict is kept; one that could not
 * be checked is asked again next time (the key may be there by then).
 */
export function useSignature(
  repoId: string,
  kind: 'commit' | 'tag',
  object: string,
): { readonly status?: SignatureStatus; readonly error?: string } {
  const { rpc } = useHost();
  watchSignatures(rpc);
  const version = useRepoVersion(rpc, repoId, ['config']);
  const key = `${repoId}\0${object}`;
  const last = signatureOf(repoId, object);
  const known = last?.verdict === 'unknown' ? undefined : last;
  const query = useQuery(known ? undefined : `${key}\0${version}`, async (signal) => {
    await settle(signal);
    const status = await rpc.call('signature.verify', { repoId, kind, object }, { signal });
    rememberSignatures(repoId, [{ object, status }]);
    return { object, status };
  });
  return {
    // One that could not be checked keeps saying why while it is asked again.
    status: known ?? (query.data?.object === object ? query.data.status : last),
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
