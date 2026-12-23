import { useState } from 'react';
import type { RefsSnapshot } from '../../../shared/models';
import { Elapsed } from '../../components/Elapsed';
import { useFetching, useFetchProgress, type Fetching } from '../../state/fetching';
import { fetchDescription, fetchStatus } from '../../state/fetchText';
import styles from './BranchesPane.module.css';

/**
 * The fetch running in a repository, until the branches it brought are listed: the history (with
 * its refs) loads again a moment after git is done, and until then nothing says that a remote
 * was fetched.
 */
export function useFetchUntilListed(repoId: string, refs: RefsSnapshot | undefined): Fetching | undefined {
  const fetching = useFetching(repoId);
  const [last, setLast] = useState<{ fetching: Fetching; refs: RefsSnapshot | undefined }>();
  if (fetching) {
    if (last?.fetching !== fetching || last.refs !== refs) setLast({ fetching, refs });
    return fetching;
  }
  if (!last) return undefined;
  if (last.refs !== refs || last.fetching.repoId !== repoId) {
    setLast(undefined);
    return undefined;
  }
  return last.fetching;
}

/** What stands in for the branches of a remote being fetched for the first time: how far it is. */
export function FetchStatus({ fetching }: { fetching: Fetching }) {
  const { repoId, remote, since } = fetching;
  const progress = useFetchProgress(repoId) ?? { remote, stage: 'finishing' as const, elapsedMs: 0 };
  const { percent } = progress;
  const description = fetchDescription(progress);
  return (
    <>
      <span className={styles.fetchText} title={description}>
        {fetchStatus(progress)}
      </span>
      <Elapsed since={since} className={styles.fetchTime} />
      {percent === undefined ? null : (
        <span
          className={styles.fetchBar}
          role="progressbar"
          aria-label={description}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: `${percent}%` }} />
        </span>
      )}
    </>
  );
}
