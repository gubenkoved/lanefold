import type { SheetState } from '../../state/operationSheet';
import type { StagingChange, PlanNotice } from '../../../shared/operations';
import { ReviewNotice } from '../../components/ReviewNotice';
import { useOperations } from '../../state/operations';
import { CleanList } from './CleanList';
import { ReviewPaths } from './ReviewDetails';
import { inlinePath } from '../../components/PathText';
import { Checkbox } from './fields/controls';
import styles from './OperationSheet.module.css';
import preview from './PlanPreview.module.css';

const stagingLabels = { added: 'Newly staged', updated: 'Updated', unstaged: 'No longer staged' };

function StagingNotice({ changes }: { changes: readonly StagingChange[] }) {
  return (
    <ReviewNotice level="warning" alert headline="Staging changed. Nothing was committed.">
      <div className={styles.staging}>
        {changes.map(({ kind, path }, i) => (
          <div key={i}>
            <span>{stagingLabels[kind]}</span>
            <bdi>{inlinePath(path)}</bdi>
          </div>
        ))}
      </div>
    </ReviewNotice>
  );
}

export function ReviewChanges({ sheet }: { sheet: SheetState }) {
  const { plan } = sheet;
  return (
    <>
      {sheet.stagingChanges ? (
        <>
          <StagingNotice key={plan?.id} changes={sheet.stagingChanges} />
          {!plan?.blocked ? (
            <Checkbox
              label="I reviewed the updated staged changes"
              checked={!!sheet.stagingAccepted}
              wayOn
              onChange={(accepted) =>
                useOperations.setState({ sheet: { ...sheet, stagingAccepted: accepted } })
              }
            />
          ) : null}
        </>
      ) : null}
      {sheet.destinationsChanged ? (
        <ReviewNotice level="warning" alert headline="Push stopped.">
          The destination changed or couldn’t be verified. Nothing was sent.
        </ReviewNotice>
      ) : null}
    </>
  );
}

export function ReviewFiles({ sheet, blocked }: { sheet: SheetState; blocked: boolean }) {
  const { plan } = sheet;
  if (plan?.resetFiles?.length)
    return (
      <section className={preview.section}>
        <h3 className={preview.sectionTitle}>Files to replace ({plan.resetFiles.length})</h3>
        <ReviewPaths paths={plan.resetFiles} />
      </section>
    );
  // People need the list before deciding whether to delete local work.
  return plan?.clean && (!blocked || sheet.operation.kind === 'removeWorktree') ? (
    <>
      <CleanList key={plan.id} preview={plan.clean} />
      {sheet.cleanChanged ? (
        <Checkbox
          disabled={sheet.busy}
          label="I reviewed the updated list and want to delete these files."
          checked={!!sheet.cleanAccepted}
          wayOn
          onChange={(cleanAccepted) => useOperations.setState({ sheet: { ...sheet, cleanAccepted } })}
        />
      ) : null}
    </>
  ) : null;
}

export function CleanChanges({ additions, notices }: { additions: number; notices: readonly PlanNotice[] }) {
  return (
    <ReviewNotice level="warning" alert headline="Nothing was deleted.">
      <div>
        {additions === 1
          ? 'One item was added after review.'
          : additions
            ? `${additions.toLocaleString()} items were added after review.`
            : 'Review the updated list.'}
        {notices.map((notice, index) => (
          <div key={index}>{inlinePath(notice.text)}</div>
        ))}
      </div>
    </ReviewNotice>
  );
}
