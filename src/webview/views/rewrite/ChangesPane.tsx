/* What the commits selected in the history editor changed, to decide what to do with them. */

import type { CommitDetails } from '../../../shared/models';
import { useHost } from '../../hostContext';
import { knowsCommitDetails, readCommitDetails, useQuery } from '../../state/queries';
import { settle } from '../../state/settle';
import { openAllDiffs, openFileDiff } from '../log/diffActions';
import { FileList, totals, TreeToggle } from '../log/FileList';
import { fileMenu, openFileEntry } from '../log/fileMenus';
import { ActionButton, ErrorLine, LoadingLine, Section } from '../log/parts';
import { usePreviews } from '../log/usePreviews';
import { changesTitle, type ShownCommit } from './changes';
import styles from './ChangesPane.module.css';

/** With more commits selected only the first ones are read: all of a long history is no answer. */
const MOST = 10;

export function ChangesPane({
  repoId,
  commits,
}: {
  repoId: string;
  /** The selected commits, as the list has them. */
  commits: readonly ShownCommit[];
}) {
  if (commits.length === 0) return <p className={styles.note}>Select a commit to see what it changed.</p>;
  return (
    // Another commit starts at its first file, however far the last one was scrolled.
    <div key={commits.length === 1 ? commits[0]!.commit.sha : 'several'} className={styles.pane}>
      {commits.slice(0, MOST).map((shown) => (
        <CommitChanges key={shown.commit.sha} repoId={repoId} shown={shown} />
      ))}
      {commits.length > MOST ? (
        <p className={styles.note}>
          Showing the first {MOST} of {commits.length} selected commits.
        </p>
      ) : null}
    </div>
  );
}

/** One commit: its title at once, its files once it has been selected for a moment. */
function CommitChanges({ repoId, shown }: { repoId: string; shown: ShownCommit }) {
  const { rpc } = useHost();
  const { commit, title, note } = shown;
  const { sha } = commit;
  const { data, error } = useQuery<CommitDetails>(`${repoId}:${sha}`, async (signal, show) => {
    // Held down, an arrow key passes many commits: only the one it stops at is read.
    if (!knowsCommitDetails(repoId, sha)) await settle(signal);
    return readCommitDetails(rpc, repoId, sha, signal, show);
  });
  const previews = usePreviews(repoId, data?.diffBase, sha);
  const files = data?.files ?? [];
  return (
    <Section
      title={
        <span className={styles.title} title={commit.message}>
          {title || <em>No message</em>}
        </span>
      }
      count={data && files.length}
      stats={data && totals(files)}
      actions={
        <>
          <TreeToggle />
          <ActionButton
            icon="diff-multiple"
            label="Open all"
            collapsible
            title="Open all changes in a multi-file diff"
            disabled={files.length === 0}
            onClick={() => openAllDiffs(rpc, repoId, changesTitle(commit), files, data?.diffBase, sha)}
          />
        </>
      }
    >
      {note ? <p className={styles.note}>{note}</p> : null}
      {data ? (
        <FileList
          files={files}
          emptyText="This commit changes no files."
          expansion={previews}
          onOpen={(file) => openFileDiff(rpc, repoId, file, data.diffBase, sha)}
          onContextMenu={(file, at) =>
            // Only what looks at it: the repository is changed by applying the arrangement.
            fileMenu(file, at, () => openFileDiff(rpc, repoId, file, data.diffBase, sha), [
              openFileEntry(repoId, file.path),
            ])
          }
        />
      ) : error ? (
        <ErrorLine error={error} />
      ) : (
        <div className={styles.loading}>
          <LoadingLine text="Loading changes…" />
        </div>
      )}
    </Section>
  );
}
