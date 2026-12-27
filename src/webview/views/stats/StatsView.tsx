import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { authorNames } from '../../../shared/models';
import {
  personKey,
  shortCount,
  spanInWords,
  statsConfig,
  type ActivityBucket,
  type AuthorProfile,
  type LanguageStats,
  type LineCounting,
  type LineCoverage,
  type StatsConfig,
  type StatsProgress,
  type StatsQuery,
  type StatsResult,
} from '../../../shared/stats';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { LoadingState } from '../../components/LoadingState';
import type { SegmentOption } from '../../components/Segmented';
import { absoluteTime, relativeLong } from '../../graph/format';
import { useHost } from '../../hostContext';
import { useQuery, useRepoVersion } from '../../state/queries';
import { useApp } from '../../state/store';
import type { TabModel } from '../../state/tabs';
import { useAnimationLevel } from '../../state/theme';
import { searchTerm, searchPeriod } from '../../../shared/historyFilter';
import { useElementWidth } from '../log/LogView';
import { ActionButton, ErrorLine, LoadingLine } from '../log/parts';
import { ViewOptions, AuthorChoice, Choice, IntervalChoice, RangeChoice, rangeLabel } from './StatsControls';
import { ActivityChart, LanguageBar, PunchCard } from './StatsCharts';
import { ContributorList, HotspotList } from './StatsLists';
import {
  dateRange,
  localDate,
  dateText,
  hoursText,
  openLogSearch,
  percent,
  periodText,
  plural,
  STATS_ICON,
  WEEKDAYS,
} from './statsTab';
import styles from './StatsView.module.css';

const SCOPES: readonly SegmentOption<StatsConfig['scope']>[] = [
  { value: 'head', label: 'Current branch', title: 'The commits HEAD leads back to (git log HEAD)' },
  {
    value: 'all',
    label: 'All branches',
    title: 'Every branch, remote branch and tag (git log --branches --remotes --tags HEAD)',
  },
];

/** Rows listed at first, and how many more "Show more" adds. */
const FIRST_ROWS = 5;
const MORE_CONTRIBUTORS = 25;

/** Refreshes while lines are counted come at most this often (ms). */
const REFRESH_EVERY = 1000;
/** Line counts from this size on are shortened in the summary ("12.3M"): a tile is narrow. */
const TILE_SHORT_FROM = 10_000_000;

/** Views narrower than these drop to fewer columns. */
const WIDE = 1180;
const MEDIUM = 760;

function Section({
  title,
  note,
  actions,
  className,
  children,
}: {
  title: string;
  note?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={[styles.section, className ?? ''].join(' ')} aria-label={title}>
      <header className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>{title}</h3>
        {note ? <span className={styles.sectionNote}>{note}</span> : null}
        <span className={styles.flex} />
        {actions}
      </header>
      {children}
    </section>
  );
}

function Tile({
  label,
  value,
  detail,
  title,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  title?: string;
}) {
  return (
    <div className={styles.tile} title={title}>
      <dt className={styles.tileLabel}>{label}</dt>
      <dd className={styles.tileValue}>{value}</dd>
      {detail ? <dd className={styles.tileDetail}>{detail}</dd> : null}
    </div>
  );
}

/**
 * A history without commits. On an unborn branch the other branches may have some: then they
 * are offered.
 */
function NoCommits({
  repoId,
  branch,
  onAllBranches,
}: {
  repoId: string;
  branch?: string;
  onAllBranches: () => void;
}) {
  const host = useHost();
  const refs = useQuery(branch !== undefined ? repoId : undefined, (signal) =>
    host.rpc.call('repo.refs', { repoId }, { signal }),
  );
  return (
    <EmptyState
      icon={STATS_ICON}
      title="No commits yet"
      description={
        branch
          ? `Statistics appear after the first commit on ${branch}.`
          : 'Statistics appear after the first commit.'
      }
      actions={
        refs.data && refs.data.refs.length > 0 ? (
          <ActionButton icon="source-control" label="All branches" onClick={onAllBranches} />
        ) : undefined
      }
    />
  );
}

/** "42 commits (35%) · Feb 2 – Jun 10, 2024 · most active on Tuesdays, usually 10:00–12:00". */
function profileLine(profile: AuthorProfile): string {
  const parts = [
    `${plural(profile.commits, 'commit')} (${percent(profile.share)})`,
    dateRange(profile.first, profile.last),
  ];
  // A habit needs a few commits to show.
  if (profile.commits >= 3) {
    const habits = [
      profile.weekday !== undefined ? `most active on ${WEEKDAYS[profile.weekday]}s` : '',
      profile.hours ? `usually ${hoursText(profile.hours)}` : '',
    ].filter(Boolean);
    if (habits.length > 0) parts.push(habits.join(', '));
  }
  return parts.join(' · ');
}

function Summary({ result, compact }: { result: StatsResult; compact: boolean }) {
  const { summary, activity, lines, author } = result;
  const unavailable = lines.counted === 0 && lines.total > 0;
  const partial = lines.counted < lines.total;
  const spanDays = (Date.parse(activity.end) - Date.parse(activity.start)) / 86_400_000 + 1;
  const net = summary.added - summary.removed;
  const short = Math.max(summary.added, summary.removed) >= (compact ? 10000 : TILE_SHORT_FROM);
  const format = (n: number) => (short ? shortCount(n, 0) : n.toLocaleString());
  const netText = (net >= 0 ? '+' : '−') + format(Math.abs(net));
  const days = dateRange(
    localDate(activity.start).getTime() / 1000,
    localDate(activity.end).getTime() / 1000,
  );
  const span =
    summary.first !== undefined && summary.last !== undefined
      ? `${spanInWords(summary.first, summary.last)}\nFirst commit: ${absoluteTime(summary.first)}\nLast commit: ${absoluteTime(summary.last)}`
      : undefined;
  const coverage = partial
    ? `Counted ${lines.counted.toLocaleString()} of ${plural(lines.total, 'commit')}`
    : plural(lines.counted, 'commit');
  const merges = plural(summary.merges, 'merge');
  const share =
    summary.share !== undefined
      ? percent(summary.share) + ' of commits'
      : plural(summary.contributors, 'contributor');
  return (
    <dl className={styles.tiles}>
      <Tile
        label="Commits"
        value={summary.commits.toLocaleString()}
        detail={share}
        title={[merges, author ? profileLine(author) : undefined].filter(Boolean).join('\n')}
      />
      <Tile
        label="Active days"
        value={
          <>
            {summary.activeDays.toLocaleString()} <small>of {spanDays.toLocaleString()}</small>
          </>
        }
        detail={days}
        title={span}
      />
      <Tile
        label="Files changed"
        value={unavailable ? '—' : summary.files.toLocaleString()}
        detail={
          summary.medianLines !== undefined
            ? 'Median edit ' + plural(summary.medianLines, 'line')
            : lines.pending
              ? 'Counting lines…'
              : 'No line counts'
        }
        title={coverage}
      />
      <Tile
        label="Lines changed"
        value={
          unavailable ? (
            '—'
          ) : (
            <>
              <span className={styles.plus}>+{format(summary.added)}</span>{' '}
              <span className={styles.minus}>−{format(summary.removed)}</span>
            </>
          )
        }
        detail={
          unavailable ? (lines.pending ? 'Counting lines…' : 'Not counted') : 'Net ' + netText + ' lines'
        }
        title={
          unavailable
            ? coverage
            : `${summary.added.toLocaleString()} added, ${summary.removed.toLocaleString()} removed. ${coverage}. Net ${net.toLocaleString()} lines`
        }
      />
    </dl>
  );
}

/** Progress in the view or its toolbar while the history is read or lines are counted. */
function progressText(
  progress: StatsProgress | undefined,
  loading: boolean,
  counting: boolean,
): string | undefined {
  if (progress?.phase === 'commits' && loading)
    return `Reading the history… ${plural(progress.done, 'commit')}`;
  if (loading) return 'Reading the history…';
  if (
    counting &&
    progress?.phase === 'lines' &&
    progress.total !== undefined &&
    progress.done < progress.total
  )
    return `Counting changed lines… ${progress.done.toLocaleString()} of ${plural(progress.total, 'commit')}`;
  if (counting) return 'Counting changed lines…';
  return undefined;
}

/**
 * What the line counts cover, when they are not of every commit shown: still being counted, or
 * of the newest commits only. It offers to count every commit of the scope, and while that runs,
 * to go back to the newest ones.
 */
function LinesNotice({ lines, onCount }: { lines: LineCoverage; onCount: (lines: LineCounting) => void }) {
  const latest = lines.limit.toLocaleString();
  const countAll =
    !lines.all && lines.scopeTotal > lines.limit ? (
      <ActionButton
        icon="history"
        label={`Count all ${lines.scopeTotal.toLocaleString()}`}
        title={`Count the changed lines of all ${plural(lines.scopeTotal, 'commit')} (merges aside), not only the latest ${latest}. A long history takes a while.`}
        onClick={() => onCount('all')}
      />
    ) : null;
  let text: string;
  let action = countAll;
  if (lines.pending && lines.all) {
    text = 'Counting the lines of every commit, the newest first: the numbers fill in as they come.';
    action = (
      <ActionButton
        icon="debug-stop"
        label={`Latest ${latest} only`}
        title={`Stop counting: lines of the latest ${latest} commits only`}
        onClick={() => onCount('latest')}
      />
    );
  } else if (lines.pending)
    text = 'Counting the lines each commit changed, the newest first: the numbers fill in as they come.';
  else if (lines.counted === 0)
    text = `Lines are counted for the latest ${plural(lines.limit, 'commit')} (merges aside): these are older.`;
  else
    text = `Lines counted for the latest ${lines.counted.toLocaleString()} of ${plural(lines.total, 'commit')} (merges aside).`;
  return (
    <p className={styles.notice}>
      <Icon name="info" />
      <span className={styles.noticeText}>{text}</span>
      {action}
    </p>
  );
}

export interface StatsViewProps {
  readonly tab: TabModel;
  readonly repoId: string;
  readonly active: boolean;
}

/**
 * Statistics of the repository's history: overall or for selected contributors, for the current branch or
 * every branch, all time or recent months. The host reads the commits (once, then only the new
 * ones) and counts lines for the newest commits in the background; this view shows aggregates.
 */
export function StatsView({ tab, repoId, active }: StatsViewProps) {
  const host = useHost();
  const config = statsConfig(tab.stats);
  const update = (patch: Partial<StatsConfig>) =>
    useApp.getState().updateTab(tab.id, { stats: { ...tab.stats, ...patch } });
  const version = useRepoVersion(host.rpc, repoId, ['refs', 'head', 'history', 'config', 'mailmap']);
  const animate = useAnimationLevel() === 'full';
  const timeZone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  }, []);
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const layout = width === 0 || width >= WIDE ? 'wide' : width >= MEDIUM ? 'medium' : 'narrow';

  const [contributors, setContributors] = useState(FIRST_ROWS);
  const [page, setPage] = useState(0);
  const [linesVersion, setLinesVersion] = useState(0);
  const [progress, setProgress] = useState<StatsProgress>();

  const query: StatsQuery = {
    repoId,
    scope: config.scope,
    range: config.range,
    interval: config.interval,
    basis: config.basis,
    author: config.author,
    sort: config.sort,
    hotspots: config.hotspots,
    lines: config.lines,
    contributors,
    files: FIRST_ROWS,
    fileOffset: page * FIRST_ROWS,
    timeZone,
  };
  // What the numbers are of: while another selection loads, the last one's numbers are grey.
  const selection = JSON.stringify([
    config.scope,
    config.range,
    config.author,
    config.hotspots,
    config.interval,
    config.lines,
    config.basis,
    version,
  ]);
  // Lines are counted while the tab is in front; leaving it (or another scope) stops that.
  const counting = useQuery(
    active ? JSON.stringify([repoId, config.scope, config.lines, version]) : undefined,
    (signal) =>
      host.rpc.call(
        'stats.countLines',
        { repoId, scope: config.scope, lines: config.lines, refresh: true },
        { signal },
      ),
  );
  // The refs are read again when the repository changed since the last request, only then.
  const askedAt = useRef<number | undefined>(undefined);
  // The numbers come again as lines are counted (now and then), and once they all are.
  const counted = counting.loading ? 'counting' : counting.data ? 'counted' : 'idle';
  const stats = useQuery(
    active ? JSON.stringify([query, version, linesVersion, counted]) : undefined,
    async (signal) => {
      const refresh = askedAt.current !== version;
      askedAt.current = version;
      return { selection, result: await host.rpc.call('stats.get', { ...query, refresh }, { signal }) };
    },
  );
  const languages = useQuery<LanguageStats>(
    active ? JSON.stringify([repoId, version]) : undefined,
    (signal) => host.rpc.call('stats.languages', { repoId }, { signal }),
  );

  // Progress of this scope's reads.
  const refresh = useRef<{ timer?: ReturnType<typeof setTimeout>; last: number }>({ last: 0 });
  useEffect(() => {
    const state = refresh.current;
    const off = host.rpc.on('stats.progress', (next) => {
      if (next.repoId !== repoId || next.scope !== config.scope) return;
      setProgress(next);
      if (next.phase !== 'lines' || state.timer) return;
      state.timer = setTimeout(
        () => {
          state.timer = undefined;
          state.last = Date.now();
          setLinesVersion((value) => value + 1);
        },
        Math.max(0, REFRESH_EVERY - (Date.now() - state.last)),
      );
    });
    return () => {
      off();
      clearTimeout(state.timer);
      state.timer = undefined;
    };
  }, [host, repoId, config.scope]);
  const data = stats.data?.result;
  const stale = !!stats.data && stats.data.selection !== selection;
  const loading = !data || (stale && stats.loading);
  const showsProgress = active && (stats.loading || counting.loading) && (!!data || !stats.error);
  const status = showsProgress
    ? progressText(
        progress?.scope === config.scope ? progress : undefined,
        !data || stale,
        counting.loading && !!data?.lines.pending,
      )
    : undefined;

  const toolbarStatus = data ? status : undefined;

  const authors = authorNames(config.author);
  const selected = new Map(authors.map((name) => [personKey(name), name]));
  const authorLabel = authors.length > 1 ? plural(authors.length, 'contributor') : authors[0];
  const showSelection = (
    title: string,
    names: readonly string[] = authors,
    bucket?: ActivityBucket,
    extra = '',
  ) => {
    if (!data || stale) return;
    const period = bucket ?? (config.range === 'all' ? undefined : data.activity);
    const search = [
      ...names.map((name) => searchTerm('contributor', name)),
      period ? searchPeriod(config.basis, period.start, period.end) : '',
      extra,
    ]
      .filter(Boolean)
      .join(' ');
    openLogSearch(config.scope, title, search);
  };
  const showCommits = () => showSelection(data?.author?.name ?? authorLabel ?? rangeLabel(config.range));
  const openPeriod = (bucket: ActivityBucket, linesOnly = false) => {
    if (!data || stale) return;
    showSelection(
      periodText(data.activity.unit, bucket.start),
      authors,
      bucket,
      linesOnly ? 'is:nonmerge counted:' + data.countedWindow : '',
    );
  };

  const filter = (patch: Partial<StatsConfig>) => {
    setPage(0);
    setContributors(FIRST_ROWS);
    update(patch);
  };
  const selectAuthors = (names: readonly string[]) => {
    setPage(0);
    update({ author: names.length > 1 ? names : names[0] });
  };
  const branch = data?.head.branch;
  const options = (
    <ViewOptions
      config={config}
      limit={data?.lines.limit}
      change={(patch) => (patch.scale ? update(patch) : filter(patch))}
    />
  );
  const toolbar = (
    <div className={styles.toolbar}>
      <span className={styles.title}>
        <Icon name={STATS_ICON} className={styles.titleIcon} />
        Statistics
      </span>
      <Choice
        label="History"
        icon="git-branch"
        value={config.scope}
        options={SCOPES.map((o) =>
          o.value === 'head' && branch ? { ...o, label: branch, title: branch + ' (current branch)' } : o,
        )}
        onChange={(scope) => filter({ scope })}
      />
      <RangeChoice value={config.range} data={data} onChange={(range) => filter({ range })} />
      <AuthorChoice
        authors={authors}
        data={data}
        description={
          data?.author
            ? [data.author.name, ...data.author.emails, profileLine(data.author)].join('\n')
            : undefined
        }
        onChange={selectAuthors}
      />
      {/*
       * Always in place, the size of its spinner: progress coming and going never moves the view
       * (a narrow toolbar would wrap). Its words show where the toolbar has room to spare.
       */}
      <span className={styles.progress} aria-live="polite" title={toolbarStatus}>
        {toolbarStatus ? <Icon name="loading" spin /> : null}
        <span className={layout === 'wide' ? undefined : 'visually-hidden'}>{toolbarStatus}</span>
      </span>
      {!data?.summary.commits && options}
      <ActionButton
        icon="git-commit"
        label="Show commits"
        quiet
        onClick={showCommits}
        disabled={!data?.summary.commits || stale}
      />
    </div>
  );

  let body: ReactNode;
  if (stats.error && !data) body = <ErrorLine error={stats.error} />;
  else if (!data) body = <LoadingState text={status ?? 'Reading the history…'} />;
  else if (data.scopeCommits === 0) {
    body = (
      <NoCommits
        repoId={repoId}
        branch={config.scope === 'head' && data.head.unborn ? data.head.branch : undefined}
        onAllBranches={() => update({ scope: 'all' })}
      />
    );
  } else if (data.summary.commits === 0) {
    const when =
      config.range === 'all'
        ? ''
        : typeof config.range === 'object' && config.range.kind === 'dates'
          ? 'from ' + rangeLabel(config.range)
          : 'in the ' + rangeLabel(config.range).toLowerCase();
    const where = config.scope === 'head' ? 'on this branch' : 'on any branch';
    body = (
      <EmptyState
        icon={STATS_ICON}
        title={
          authors.length > 1
            ? `No commits by the selected contributors ${when || where}.`
            : authorLabel
              ? when
                ? `No commits by ${authorLabel} ${when}.`
                : `${authorLabel} has no commits ${where}.`
              : `No commits ${when || where}.`
        }
        description={config.range !== 'all' ? 'Choose “All time” to see the full history.' : undefined}
        actions={
          <>
            {config.range !== 'all' ? (
              <ActionButton icon="history" label="All time" onClick={() => filter({ range: 'all' })} />
            ) : null}
            {config.author ? (
              <ActionButton icon="close" label="Every author" onClick={() => filter({ author: undefined })} />
            ) : null}
          </>
        }
      />
    );
  } else {
    const { activity, lines } = data;
    const currentPage = data.hotspots.offset / FIRST_ROWS;
    body = (
      <div className={styles.content} data-stale={stale || undefined} aria-busy={loading || undefined}>
        {stats.error ? <ErrorLine error={stats.error} /> : null}
        {config.scope === 'head' && data.head.detached && data.head.sha ? (
          <p className={styles.notice}>
            <Icon name="info" />
            <span className={styles.noticeText}>
              HEAD is detached at <code>{data.head.sha.slice(0, 8)}</code>. Statistics include commits
              reachable from here.
            </span>
          </p>
        ) : null}
        <Summary result={data} compact={layout === 'narrow'} />
        {lines.pending && counting.error ? (
          <ErrorLine error={`Changed lines could not be counted: ${counting.error}`} />
        ) : lines.counted < lines.total ? (
          <LinesNotice lines={lines} onCount={(next) => update({ lines: next })} />
        ) : null}
        <Section
          title="Activity"
          className={styles.activity}
          note={
            <IntervalChoice
              activity={activity}
              interval={config.interval}
              onChange={(interval) => update({ interval })}
            />
          }
          actions={
            <div className={styles.activityActions}>
              <Choice
                label="Activity shows"
                value={config.activity}
                options={[
                  { value: 'commits', label: 'Commits' },
                  { value: 'lines', label: 'Lines' },
                ]}
                onChange={(activity) => update({ activity })}
              />
              {options}
            </div>
          }
        >
          <ActivityChart
            key={JSON.stringify([config.scope, config.range, config.author, config.basis, activity.unit])}
            activity={activity}
            measure={config.activity}
            scale={config.scale}
            animate={animate}
            onOpen={stale ? undefined : openPeriod}
          />
        </Section>
        <div className={styles.sections} data-layout={layout}>
          <Section
            title="Hotspots"
            note={
              lines.counted < lines.total ? `in the latest ${plural(lines.counted, 'commit')}` : undefined
            }

            actions={
              <Choice
                label="Hotspots by"
                value={config.hotspots}
                options={[
                  { value: 'files', label: 'Files' },
                  { value: 'folders', label: 'Folders', title: 'Changes grouped by top-level folder' },
                ]}
                onChange={(hotspots) => {
                  setPage(0);
                  update({ hotspots });
                }}
              />
            }
          >
            {data.hotspots.rows.length > 0 ? (
              <HotspotList
                rows={data.hotspots.rows}
                total={data.hotspots.total}
                group={config.hotspots}
                onOpen={({ path }) =>
                  showSelection(
                    path || 'Top-level files',
                    authors,
                    undefined,
                    searchTerm(config.hotspots === 'files' ? 'hotspot' : 'folder', path) +
                      ' counted:' +
                      data.countedWindow,
                  )
                }
                page={currentPage}
                pageSize={FIRST_ROWS}
                onPage={setPage}
              />
            ) : (
              <p className={styles.quiet}>
                {lines.pending ? 'Counting the changed files…' : 'No files changed in the commits counted.'}
              </p>
            )}
          </Section>
          <Section
            className={styles.punchCard}
            title="Punch card"
            note={config.basis === 'authored' ? 'Author local time' : 'Committer local time'}
          >
            <PunchCard counts={data.punchCard} />
          </Section>
          <Section
            title="Contributors"
            note={plural(data.contributors.total, 'author')}

            actions={
              data.contributors.total > 1 && (
                <Choice
                  label="Order contributors by"
                  value={config.sort}
                  options={[
                    { value: 'commits', label: 'By commits' },
                    { value: 'lines', label: 'By lines' },
                    { value: 'recent', label: 'Most recent', title: 'Most recent commit first' },
                  ]}
                  onChange={(sort) => update({ sort })}
                />
              )
            }
          >
            <ContributorList
              rows={data.contributors.rows}
              total={data.contributors.total}
              selected={selected}
              lines={lines}
              onOpen={({ author, name }) => showSelection(name, [author])}
              onPick={({ author }) => {
                const key = personKey(author);
                const next = new Map(selected);
                if (!next.delete(key)) next.set(key, author);
                selectAuthors([...next.values()]);
              }}
              onMore={() => setContributors((n) => n + MORE_CONTRIBUTORS)}
            />
          </Section>
          <Section
            title="Languages"
            className={styles.languages}
            note={
              languages.data
                ? `${plural(languages.data.files, 'file')} in ${data.head.branch ?? 'HEAD'}`
                : undefined
            }
          >
            {languages.data && languages.data.files > 0 ? (
              <LanguageBar stats={languages.data} />
            ) : languages.error ? (
              <ErrorLine error={languages.error} />
            ) : languages.data ? (
              <p className={styles.quiet}>HEAD has no files.</p>
            ) : (
              <LoadingLine text="Reading HEAD’s files…" />
            )}
          </Section>
        </div>
        {data.summary.last !== undefined ? (
          <p className={styles.footnote}>
            Newest commit {relativeLong(data.summary.last)}, {dateText(data.summary.last)}. Days are your
            calendar’s; the punch card uses each commit’s own clock.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={rootRef} className={styles.root} data-layout={layout} data-animate={animate || undefined}>
      {toolbar}
      <div className={styles.scroll}>{body}</div>
    </div>
  );
}
