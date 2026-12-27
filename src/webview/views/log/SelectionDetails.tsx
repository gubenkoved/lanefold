import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChangedFile, CommitMeta, CompareSummary } from '../../../shared/models';
import { Icon } from '../../components/Icon';
import { LoadingState } from '../../components/LoadingState';
import { NAMES } from '../../components/names';
import { openPicker } from '../../components/Picker';
import { Segmented, segmentedClass } from '../../components/Segmented';
import { initials, isWorkingTreeSha, relativeTime, shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { filesFirst } from '../../state/filesFirst';
import { useQuery, useRepoVersion } from '../../state/queries';
import type { DetailsPaneProps } from './DetailsPane';
import { diffTitle, openAllDiffs, openFileDiff, sideLabel } from './diffActions';
import { FileList, totals, TreeToggle } from './FileList';
import { fileMenu, openFileEntry } from './fileMenus';
import { ActionButton, CommitChip, ErrorLine, LoadingLine, Section } from './parts';
import {
  defaultView,
  historyRange,
  selectionLabel,
  selectionRange,
  type SelectionView,
  type SelectionRange,
} from './selectionRange';
import { TouchedFiles } from './TouchedFiles';
import { usePreviews } from './usePreviews';
import styles from './DetailsPane.module.css';

type Difference = CompareSummary['mode'];
type Presentation = 'combined' | 'individual';
const CHIP_LIMIT = 200;

export function SelectionDetails(props: DetailsPaneProps) {
  const { model, repoId, selection } = props;
  const { rpc } = useHost();
  const simplified = !!(model.view.paths?.length || model.view.lines);
  const rows = (model.source ?? model).topology.rowCount;
  const range = useMemo(
    (): SelectionRange | undefined => {
      if (simplified) return undefined;
      return rows ? selectionRange(model, selection) : { kind: 'unavailable' };
    },
    // A refresh may still be streaming the rows of the selection.
    [model, selection, simplified, rows],
  );
  const checked = useQuery(simplified ? repoId : undefined, async (signal) => {
    const metas: CommitMeta[] = [];
    for (let i = 0; i < selection.length; i += 500) {
      metas.push(...(await rpc.call('log.meta', { repoId, shas: selection.slice(i, i + 500) }, { signal })));
    }
    return historyRange(selection, metas);
  });
  if (checked.loading) return <LoadingState text="Checking commit parents…" />;
  if (checked.error) return <ErrorLine error={checked.error} />;
  return <Selection {...props} range={range ?? checked.data!} />;
}

const VIEWS = [
  ['changes', 'layers', 'Selected changes', 'Review the changes made by the selection'],
  ['compare', 'git-compare', 'Compare', 'Compare the contents of two snapshots'],
] as const;

function Selection({ range, ...props }: DetailsPaneProps & { range: SelectionRange }) {
  const { repoId, model, selection, graphRef, onReveal, onOpenCompare, onHighlight, scope } = props;
  const { rpc } = useHost();
  const newest = selection[0]!;
  const oldest = selection.at(-1)!;
  const worktree = isWorkingTreeSha(newest);
  const count = selection.length - Number(worktree);
  const [choice, setChoice] = useState<{ view: SelectionView; selection: readonly string[] }>();
  const changesButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (props.reviewSelection) changesButton.current?.focus();
  }, [props.reviewSelection, selection]);
  // Keep each view's settings when switching back and forth within this selection.
  const [presentation, setPresentation] = useState<Presentation>('combined');
  const [difference, setDifference] = useState<Difference>('two-dot');
  const [[from, to], setPair] = useState([oldest, newest] as const);
  const chain = range.kind === 'chain';
  // Each menu request brings a fresh ordered selection, even for the same pair.
  // An explicit switch to Compare afterwards still wins.
  const view =
    props.reviewSelection && choice?.selection !== selection
      ? 'changes'
      : (choice?.view ?? defaultView(range, selection));
  const comparing = view === 'compare';
  const changes = chain ? presentation : 'individual';
  const individual = !comparing && changes === 'individual';
  const comparingCommits = comparing && !worktree;
  const start = comparing ? from : chain ? range.base : undefined;
  const target = worktree ? 'WORKTREE' : comparing ? to : newest;
  const version = useRepoVersion(rpc, repoId, ['worktree', 'index', 'head']);
  const revision = worktree ? `${version}:${model.id}:${JSON.stringify(model.workingTree)}` : '';
  const key = `${repoId}:${start}:${target}:${comparingCommits ? difference : 'net'}:${revision}`;
  const result = useQuery<CompareSummary | { files: readonly ChangedFile[] }>(
    individual ? undefined : key,
    (signal, show) =>
      filesFirst<CompareSummary | { files: readonly ChangedFile[] }>(
        async (lines) =>
          comparingCommits
            ? rpc.call('compare.summary', { repoId, a: from, b: to, mode: difference, lines }, { signal })
            : { files: await rpc.call('diff.files', { repoId, base: start, target, lines }, { signal }) },
        show,
      ),
  );
  const data = result.loading ? undefined : result.data;
  const summary = data && 'mode' in data ? data : undefined;
  const base = comparingCommits && difference === 'three-dot' ? summary?.mergeBase : start;
  const files = data?.files ?? [];
  const expansion = usePreviews(repoId, base, target, worktree ? revision : undefined);
  const open = (file: ChangedFile) => openFileDiff(rpc, repoId, file, base, target);

  useLayoutEffect(() => {
    const graph = graphRef.current;
    if (!graph || individual) return;
    const labels = new Map<string, string>();
    if (comparing) {
      if (range.kind === 'gap' && range.missing <= 200 && from === oldest && to === newest) {
        const picked = new Set(selection);
        for (const sha of range.span()) if (!picked.has(sha)) labels.set(sha, 'Gap');
      }
      if (base && base !== from) labels.set(base, 'Base');
      labels.set(from, 'From');
      labels.set(to, 'To');
    } else {
      if (base) labels.set(base, 'Base');
      labels.set(newest, 'Tip');
    }
    graph.setDiffLabels(labels);
    return () => graph.setDiffLabels(undefined);
  }, [graphRef, individual, comparing, range, selection, oldest, newest, from, to, base]);

  const choose = (next: SelectionView) => {
    onHighlight(undefined);
    setChoice({ view: next, selection });
  };
  const pair = (a: string, b: string) => {
    onHighlight(undefined);
    setPair([a, b]);
  };
  const side = (sha: string | undefined, first: boolean) => {
    if (!sha) return <span className={styles.worktreeChip}>Empty tree</span>;
    if (isWorkingTreeSha(sha))
      return (
        <span className={styles.worktreeChip}>
          <Icon name="edit" /> Working tree
        </span>
      );
    const label = first ? 'From' : 'To';
    return (
      <div className={styles.endpoint}>
        <CommitChip model={model} sha={sha} onClick={() => onReveal(sha)} />
        {comparing && selection.length > 2 ? (
          <button
            type="button"
            className={styles.pickSide}
            aria-label={`Choose “${label}” commit`}
            title={`Choose “${label}” commit`}
            onClick={(event) =>
              openPicker(event.currentTarget, {
                title: `Choose “${label}” commit`,
                items: selection
                  .filter((v) => !isWorkingTreeSha(v) && v !== (first ? to : from))
                  .map((value) => ({
                    value,
                    label: model.metaOf(value)?.subject ?? value,
                    description: shortSha(value),
                    icon: 'git-commit',
                  })),
                onPick: ([value]) => {
                  if (value) pair(first ? value : from, first ? to : value);
                },
              })
            }
          >
            <Icon name="chevron-down" />
          </button>
        ) : null}
      </div>
    );
  };

  const highlight = async (include: string, exclude: string) => {
    const shas = await rpc.call('compare.commits', { repoId, include, exclude, limit: 5000 });
    onHighlight(shas);
  };
  const n = selection.length;
  const description = describeSelection();
  function describeSelection(): string {
    if (!comparing && !individual && chain) {
      if (!range.base) return 'Includes the initial commit, starting with an empty tree.';
      if (worktree)
        return `Includes ${count} commit${count === 1 ? '' : 's'} and tracked working tree changes.`;
      if (range.merge) return 'Includes merge changes relative to the first parent.';
      return `Includes ${n === 2 ? 'both' : 'all ' + n} commits, starting before ${shortSha(oldest)}.`;
    }
    if (range.kind === 'gap') {
      const skips = `The selection skips ${range.missing} commit${range.missing === 1 ? '' : 's'}.`;
      if (comparing && from === oldest && to === newest)
        return (
          skips + (range.missing === 1 ? ' This comparison includes it.' : ' This comparison includes them.')
        );
      return individual ? skips + ' Only selected edits are shown.' : skips;
    }
    if (!comparing && range.kind === 'hidden')
      return 'Combined requires consecutive commits. This view skips part of the history.';
    if (range.kind === 'unavailable') return 'The full selection is unavailable in this view.';
    if (!comparing && range.kind === 'separate')
      return 'These commits are on different lines of history. Expand a file to see each edit.';
    if (individual) return 'Expand a file to see each selected change, including edits that cancel out.';
    if (worktree) return 'Compares the selected commit with tracked files on disk.';
    if (!chain || difference !== 'two-dot' || from !== oldest || to !== newest) return '';
    return `Starts after ${shortSha(from)}. ${n === 2 ? 'Only the newer commit contributes.' : 'The oldest commit’s changes are excluded.'}`;
  }

  return (
    <div className={styles.scroll}>
      <header className={styles.header}>
        <div className={styles.eyebrow}>
          <Icon name="layers" />
          {selectionLabel(selection)} selected
          {!worktree ? <SelectionMeta {...props} /> : null}
        </div>
        <div className={segmentedClass('medium', styles.modes)} role="group" aria-label="View changes">
          {VIEWS.map(([value, icon, label, title]) => (
            <button
              key={value}
              type="button"
              title={title}
              ref={value === 'changes' ? changesButton : undefined}
              aria-pressed={view === value}
              onClick={() => choose(value)}
            >
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </div>
        {!comparing ? (
          <Segmented<Presentation>
            label="Selected changes"
            value={changes}
            onChange={setPresentation}
            size="small"
            className={styles.modes}
            options={[
              {
                value: 'combined',
                label: 'Combined',
                disabled: !chain,
                title: chain
                  ? 'Show the net change, including the oldest selected commit'
                  : 'Select consecutive commits along the first-parent chain',
              },
              {
                value: 'individual',
                label: 'Individual edits',
                title: 'Group edits by file and show what each selected commit changed, even if later undone',
              },
            ]}
          />
        ) : comparingCommits ? (
          <Segmented<Difference>
            label="Comparison"
            size="small"
            value={difference}
            className={styles.modes}
            onChange={(value) => {
              onHighlight(undefined);
              setDifference(value);
            }}
            options={[
              {
                value: 'two-dot',
                label: 'Direct difference',
                title: `git diff ${shortSha(from)} ${shortSha(to)}`,
              },
              {
                value: 'three-dot',
                label: 'Since common ancestor',
                title: `git diff ${shortSha(from)}...${shortSha(to)}`,
              },
            ]}
          />
        ) : null}
        {!individual ? (
          <div className={styles.compareGrid}>
            <span className={styles.compareLabel}>{comparing ? 'From' : 'Before'}</span>
            {side(start, true)}
            {comparingCommits ? (
              <button
                type="button"
                className={styles.swap}
                title="Swap sides"
                aria-label="Swap sides"
                onClick={() => pair(to, from)}
              >
                <Icon name="arrow-swap" />
              </button>
            ) : null}
            <span className={styles.compareLabel}>{comparing ? 'To' : 'After'}</span>
            {side(comparing ? to : newest, false)}
          </div>
        ) : null}
        {summary ? (
          <div className={styles.divergence}>
            <button
              type="button"
              className={styles.countLink}
              disabled={!summary.onlyInB}
              title="Highlight these commits in the graph"
              onClick={() => void highlight(to, from)}
            >
              <strong>{summary.onlyInB}</strong> commit{summary.onlyInB === 1 ? '' : 's'} only in “to”
            </button>
            <button
              type="button"
              className={styles.countLink}
              disabled={!summary.onlyInA}
              title="Highlight these commits in the graph"
              onClick={() => void highlight(from, to)}
            >
              <strong>{summary.onlyInA}</strong> only in “from”
            </button>
            <span className={styles.mergeBase}>
              {summary.mergeBase ? (
                <>
                  {difference === 'three-dot' ? 'Starting at' : 'Common ancestor'}{' '}
                  <button type="button" className={styles.link} onClick={() => onReveal(summary.mergeBase!)}>
                    {shortSha(summary.mergeBase)}
                  </button>
                </>
              ) : difference === 'three-dot' ? (
                'No common ancestor · starting at the empty tree'
              ) : (
                'No common ancestor'
              )}
            </span>
          </div>
        ) : null}
        {description || (comparing && n > 2) ? (
          <div className={styles.when}>
            {comparing && n > 2 ? `Comparing two of ${n} selected. ` : ''}
            {description}{' '}
            {range.kind === 'gap' ? (
              <button
                type="button"
                className={styles.countLink}
                onClick={() => graphRef.current?.selectCommits(range.span())}
              >
                {worktree ? 'Include missing commits' : `Select all ${n + range.missing}`} and combine
              </button>
            ) : null}
          </div>
        ) : null}
      </header>
      {individual ? (
        <TouchedFiles {...props} revision={revision} />
      ) : (
        <Section
          title="Files changed"
          count={data ? files.length : undefined}
          stats={data ? totals(files) : undefined}
          actions={
            <>
              <TreeToggle />
              <ActionButton
                {...NAMES.openAll}
                collapsible="narrow"
                disabled={!files.length}
                onClick={() =>
                  openAllDiffs(
                    rpc,
                    repoId,
                    diffTitle(sideLabel(base), sideLabel(target)),
                    files,
                    base,
                    target,
                  )
                }
              />
            </>
          }
        >
          {data ? (
            !files.length && !comparing ? (
              <div className={styles.empty}>
                No net changes.{' '}
                <button
                  type="button"
                  className={styles.countLink}
                  onClick={() => setPresentation('individual')}
                >
                  See individual edits
                </button>
              </div>
            ) : (
              <FileList
                files={files}
                emptyText="No differences."
                onOpen={open}
                expansion={expansion}
                onContextMenu={(file, event) =>
                  fileMenu(file, event, () => open(file), [openFileEntry(repoId, file.path)], { scope })
                }
              />
            )
          ) : result.error ? (
            <ErrorLine error={result.error} />
          ) : (
            <LoadingLine text="Comparing…" />
          )}
        </Section>
      )}
      {comparingCommits ? (
        <div className={styles.footer}>
          <ActionButton
            icon="split-horizontal"
            label="Open in a Compare tab"
            onClick={() => onOpenCompare(from, to, difference)}
          />
        </div>
      ) : null}
      {n > 2 ? (
        <Section title="Selection" count={n}>
          <div className={styles.commitList}>
            {selection.slice(0, CHIP_LIMIT).map((sha) =>
              isWorkingTreeSha(sha) ? (
                <span key={sha} className={styles.worktreeChip}>
                  Working tree
                </span>
              ) : (
                <CommitChip key={sha} model={model} sha={sha} onClick={() => onReveal(sha)} />
              ),
            )}
            {n > CHIP_LIMIT ? <span className={styles.more}>and {n - CHIP_LIMIT} more</span> : null}
          </div>
        </Section>
      ) : null}
    </div>
  );
}

function SelectionMeta({ model, selection }: DetailsPaneProps) {
  const metas = selection.map((sha) => model.metaOf(sha)).filter((v): v is CommitMeta => !!v);
  if (metas.length !== selection.length) return null;
  const emails = new Set(metas.map((m) => m.authorEmail.toLowerCase()));
  const authors = emails.size === 1 ? metas[0]!.author : `${emails.size} authors`;
  const first = relativeTime(metas.reduce((t, m) => Math.min(t, m.authorTime), Infinity));
  const last = relativeTime(metas.reduce((t, m) => Math.max(t, m.authorTime), -Infinity));
  const text = `${authors} · ${first}${first === last ? '' : ' – ' + last}`;
  return (
    <span className={styles.selectionMeta} title={text}>
      {emails.size === 1 ? initials(authors) : authors} · {first === last ? first : first + ' – ' + last}
    </span>
  );
}
