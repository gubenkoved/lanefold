import type { HostRpc } from '../bridge/host';
import { forgetSignatures } from '../graph/signatures';
import { REFRESH_EVENT } from './store';

let watching = false;

/**
 * Forgets the signatures checked so far on a refresh, and those of a repository whose settings
 * change (keys and trust are set up outside the repository, so the verdicts may no longer hold).
 */
export function watchSignatures(rpc: HostRpc): void {
  if (watching) return;
  watching = true;
  window.addEventListener(REFRESH_EVENT, () => forgetSignatures());
  rpc.on('repo.changed', ({ repoId, kinds }) => {
    if (kinds.includes('config')) forgetSignatures(repoId);
  });
}
