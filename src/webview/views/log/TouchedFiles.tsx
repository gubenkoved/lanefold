import type { ChangedFile } from '../../../shared/models';
import { Icon } from '../../components/Icon';
import { pathLabel } from '../../components/PathText';
import { openMenu } from '../../components/Menu';
import { isWorkingTreeSha, shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { fetchCommitDetails, useQuery } from '../../state/queries';
import type { DetailsPaneProps } from './DetailsPane';
import { openFileDiff, sideLabel } from './diffActions';
import { FileList, TreeToggle } from './FileList';
import { fileMenu, openFileEntry } from './fileMenus';
import { ErrorLine, LoadingLine, Section } from './parts';
import { ShortDiff } from './ShortDiff';
import { useExpansion } from './usePreviews';
import styles from './DetailsPane.module.css';

interface Edit {
  readonly file: ChangedFile;
  readonly base: string | undefined;
  readonly target: string;
}

const LIMIT = 60;

/** A union of paths, never a sum of diffstats. Each edit keeps its own status, paths and base. */
export function TouchedFiles({
  repoId,
  selection,
  model,
  scope,
  revision,
}: DetailsPaneProps & { revision: string }) {
  const { rpc } = useHost();
  const result = useQuery(`${repoId}:${revision}`, async (signal) => {
    const edits = new Map<string, Edit[]>();
    const selected = selection.slice(0, LIMIT);
    const changes = await Promise.all(
      selected.map(async (sha) => {
        if (isWorkingTreeSha(sha)) {
          const base = model.refs.head.sha;
          const files = await rpc.call('diff.files', { repoId, base, target: 'WORKTREE' }, { signal });
          return { base, target: 'WORKTREE', files };
        }
        const commit = await fetchCommitDetails(rpc, repoId, sha, signal);
        return { base: commit.diffBase, target: sha, files: commit.files };
      }),
    );
    for (const { base, target, files } of changes) {
      for (const file of files) {
        const list = edits.get(file.path) ?? [];
        list.push({ file, base, target });
        edits.set(file.path, list);
      }
    }
    const files = [...edits.values()]
      .map((list) => list[0]!.file)
      .sort((a, b) => a.path.localeCompare(b.path));
    return { edits, files };
  });
  const data = result.loading ? undefined : result.data;
  const entries = (file: ChangedFile) => data?.edits.get(file.path) ?? [];
  const open = ({ file, base, target }: Edit) => openFileDiff(rpc, repoId, file, base, target);
  const expansion = useExpansion(repoId, (file, onReady) => (
    <div className={styles.edits}>
      {entries(file).map((edit) => {
        const { target, file: change } = edit;
        const subject = target === 'WORKTREE' ? 'Uncommitted changes' : model.metaOf(target)?.subject;
        return (
          <div key={target}>
            <button
              type="button"
              className={styles.edit}
              onClick={() => open(edit)}
              title={pathLabel(
                `Open ${file.path}${change.oldPath ? ' (renamed from ' + change.oldPath + ')' : ''} between ${sideLabel(edit.base)} and ${sideLabel(target)}`,
              )}
            >
              <span className={styles.editStatus}>{change.status}</span>
              <span className={styles.editSha}>{target === 'WORKTREE' ? '' : shortSha(target)}</span>
              <span className={styles.editSubject}>{subject}</span>
              {change.binary ? (
                'binary'
              ) : (
                <>
                  {change.additions ? <span className={styles.plus}>+{change.additions}</span> : null}
                  {change.deletions ? <span className={styles.minus}>−{change.deletions}</span> : null}
                </>
              )}
              <Icon name="go-to-file" />
            </button>
            <ShortDiff
              {...edit}
              repoId={repoId}
              revision={target === 'WORKTREE' ? revision : undefined}
              onOpen={() => open(edit)}
              onReady={onReady}
            />
          </div>
        );
      })}
    </div>
  ));
  return (
    <Section title="Files" count={data?.files.length} actions={<TreeToggle />}>
      {selection.length > LIMIT ? (
        <div className={styles.empty}>Showing only the first {LIMIT} selected changes.</div>
      ) : null}
      {data ? (
        <FileList
          pathsOnly
          files={data.files}
          expansion={expansion}
          onOpen={expansion.toggle}
          onContextMenu={(file, at) =>
            fileMenu(
              file,
              at,
              () => {
                const list = entries(file);
                if (list.length === 1) open(list[0]!);
                else
                  openMenu(at, [
                    { kind: 'header', label: `${file.path} changed in`, name: file.path },
                    ...list.map((edit) => ({
                      id: edit.target,
                      label:
                        edit.target === 'WORKTREE'
                          ? 'Uncommitted changes'
                          : (model.metaOf(edit.target)?.subject ?? shortSha(edit.target)),
                      hint: sideLabel(edit.target),
                      icon: edit.target === 'WORKTREE' ? 'edit' : 'git-commit',
                      onSelect: () => open(edit),
                    })),
                  ]);
              },
              [openFileEntry(repoId, file.path)],
              { scope },
            )
          }
          badge={(file) => (
            <span className={styles.touchCount}>
              {entries(file).length} edit{entries(file).length === 1 ? '' : 's'}
            </span>
          )}
        />
      ) : result.error ? (
        <ErrorLine error={result.error} />
      ) : (
        <LoadingLine text="Collecting changes…" />
      )}
    </Section>
  );
}
