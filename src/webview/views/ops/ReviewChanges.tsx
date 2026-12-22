import type { SheetState } from '../../state/operationSheet';
import type { StagingChange, PlanNotice } from '../../../shared/operations';
import { ReviewNotice } from './ReviewNotice';
import { useOperations } from '../../state/operations';
import { CleanList } from './CleanList';
import { inlinePath } from '../../components/PathText';
import { Checkbox } from './fields/controls';
import styles from './OperationSheet.module.css';

const stagingLabels = { added: 'Newly staged', updated: 'Updated', unstaged: 'No longer staged' };

function StagingNotice({ changes }: { changes: readonly StagingChange[] }) {
  return (
    <ReviewNotice level="warning" variant="panel" alert>
      <div className={styles.staging}>
        <strong>Staging changed. Nothing was committed.</strong>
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
              onChange={(accepted) =>
                useOperations.setState({ sheet: { ...sheet, stagingAccepted: accepted } })
              }
            />
          ) : null}
        </>
      ) : null}
      {sheet.destinationsChanged ? (
        <ReviewNotice level="warning" variant="panel" alert>
          Push stopped. The destination changed or couldn’t be verified. Nothing was sent.
        </ReviewNotice>
      ) : null}
    </>
  );
}

export function ReviewFiles({ sheet, blocked }: { sheet: SheetState; blocked: boolean }) {
  const { plan } = sheet;
  // People need the list before deciding whether to delete local work.
  return plan?.clean && (!blocked || sheet.operation.kind === 'removeWorktree') ? (
    <>
      <CleanList key={plan.id} preview={plan.clean} />
      {sheet.cleanChanged ? (
        <Checkbox
          disabled={sheet.busy}
          label="I reviewed the updated list and want to delete these files."
          checked={!!sheet.cleanAccepted}
          onChange={(cleanAccepted) => useOperations.setState({ sheet: { ...sheet, cleanAccepted } })}
        />
      ) : null}
    </>
  ) : null;
}

export function CleanChanges({ additions, notices }: { additions: number; notices: readonly PlanNotice[] }) {
  return (
    <ReviewNotice level="warning" variant="panel" alert>
      <div>
        <strong>
          Nothing was deleted.{' '}
          {additions === 1
            ? 'One item was added after review.'
            : additions
              ? `${additions.toLocaleString()} items were added after review.`
              : 'Review the updated list.'}
        </strong>
        {notices.map((notice, index) => (
          <div key={index}>{inlinePath(notice.text)}</div>
        ))}
      </div>
    </ReviewNotice>
  );
}
