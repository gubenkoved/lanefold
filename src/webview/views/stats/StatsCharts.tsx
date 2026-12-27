import { memo, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  shortCount,
  type ActivityBucket,
  type ActivityMeasure,
  type ActivityScale,
  type ActivitySeries,
  type LanguageStats,
} from '../../../shared/stats';
import { openMenu, pointOf } from '../../components/Menu';
import { activityAxis } from './activityAxis';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { useElementWidth } from '../log/LogView';
import { axisText, byteSize, percent, periodText, plural, UNIT_NAMES, WEEKDAYS } from './statsTab';
import styles from './StatsCharts.module.css';

const DEFAULT_HEIGHT = 184;
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 400;

function barLabel({ buckets, linesFrom, unit }: ActivitySeries, index: number) {
  const bucket = buckets[index]!;
  const parts = [plural(bucket.commits, 'commit')];
  if (bucket.merges) parts.push(plural(bucket.merges, 'merge') + ' excluded from lines');
  if ((bucket.commits > bucket.merges && !bucket.counted) || (linesFrom !== undefined && index < linesFrom))
    parts.push('lines not counted');
  else if (bucket.commits > 0)
    parts.push(`${plural(bucket.added, 'line')} added, ${bucket.removed.toLocaleString()} removed`);
  if (bucket.counted && bucket.counted < bucket.commits - bucket.merges)
    parts.push(
      'lines counted for ' +
        bucket.counted +
        ' of ' +
        plural(bucket.commits - bucket.merges, 'non-merge commit'),
    );
  return `${periodText(unit, bucket.start)}: ${parts.join(', ')}`;
}

/** Keep hundreds of daily bars and their formatted labels out of the hover readout's renders. */
const ActivityBars = memo(function ActivityBars({
  activity,
  lines,
  axis,
  onOpen,
  setHovered,
  setFocused,
}: {
  activity: ActivitySeries;
  lines: boolean;
  axis: ReturnType<typeof activityAxis>;
  onOpen?: (bucket: ActivityBucket, linesOnly?: boolean) => void;
  setHovered: (index: number | undefined) => void;
  setFocused: (index: number | undefined) => void;
}) {
  const { buckets, unit, linesFrom } = activity;
  const count = buckets.length;
  const [cursor, setCursor] = useState(count - 1);
  const current = Math.min(cursor, count - 1);
  const slots = useRef<(HTMLButtonElement | null)[]>([]);
  const counted = (index: number) =>
    (linesFrom === undefined || index >= linesFrom) &&
    (buckets[index]!.counted > 0 || buckets[index]!.commits === buckets[index]!.merges);
  const { baseline } = axis;
  const share = (value: number) => (value > 0 ? `max(1px, ${axis.share(value) * 100}%)` : '0');
  const labels = useMemo(() => activity.buckets.map((_, i) => barLabel(activity, i)), [activity]);
  const move = (to: number) => {
    const next = Math.min(count - 1, Math.max(0, to));
    setCursor(next);
    slots.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(index + 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(index - 1);
    else if (event.key === 'PageDown') move(index + 10);
    else if (event.key === 'PageUp') move(index - 10);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(count - 1);
    else return;
    event.preventDefault();
  };

  return (
    <div
      className={styles.bars}
      role="group"
      aria-label={
        lines ? `Lines added and removed per ${UNIT_NAMES[unit]}` : `Commits per ${UNIT_NAMES[unit]}`
      }
    >
      {buckets.map((bucket, index) => (
        <button
          key={bucket.start}
          ref={(element) => {
            slots.current[index] = element;
          }}
          type="button"
          className={styles.slot}
          data-uncounted={(lines && !counted(index)) || undefined}
          tabIndex={index === current ? 0 : -1}
          aria-label={labels[index]}
          title={labels[index]}
          onContextMenu={(event) => {
            event.preventDefault();
            if (!onOpen || !bucket.commits) return;
            openMenu(pointOf(event), [
              {
                id: 'period',
                label: 'Show ' + plural(bucket.commits, 'commit'),
                onSelect: () => onOpen(bucket),
              },
              {
                id: 'lines',
                label: 'Show commits contributing to lines',
                disabled: !bucket.counted,
                onSelect: () => onOpen(bucket, true),
              },
            ]);
          }}
          aria-disabled={!onOpen || bucket.commits === 0 || undefined}
          style={{ '--i': Math.min(index, 60) } as CSSProperties}
          onPointerMove={() => setHovered(index)}
          onPointerLeave={() => setHovered(undefined)}
          onFocus={() => {
            setHovered(undefined);
            setCursor(index);
            setFocused(index);
          }}
          onBlur={() => setFocused(undefined)}
          onClick={() => {
            if (bucket.commits > 0) onOpen?.(bucket);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.shiftKey && bucket.counted) {
              event.preventDefault();
              onOpen?.(bucket, true);
            } else onKeyDown(event, index);
          }}
        >
          {lines ? (
            counted(index) ? (
              <>
                <span
                  className={styles.added}
                  style={{ bottom: `${(1 - baseline) * 100}%`, height: share(bucket.added) }}
                />
                <span
                  className={styles.removed}
                  style={{ top: `${baseline * 100}%`, height: share(bucket.removed) }}
                />
              </>
            ) : null
          ) : (
            <span className={styles.bar} style={{ height: share(bucket.commits) }} />
          )}
        </button>
      ))}
    </div>
  );
});

/**
 * Commits (or lines added and removed) per period, as bars. Each bar is a button: hovering or
 * focusing it shows its numbers, and it opens the period's commits in a log. One tab stop; the
 * arrow keys move between periods.
 */
export function ActivityChart({
  activity,
  measure,
  scale,
  animate,
  onOpen,
}: {
  activity: ActivitySeries;
  measure: ActivityMeasure;
  scale: ActivityScale;
  animate: boolean;
  /** Shows a period's commits (undefined: bars do nothing). */
  onOpen?: (bucket: ActivityBucket, linesOnly?: boolean) => void;
}) {
  const { buckets, unit, linesFrom } = activity;
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const [hovered, setHovered] = useState<number>();
  const [focused, setFocused] = useState<number>();
  const count = buckets.length;
  const lines = measure === 'lines';
  const counted = (index: number) =>
    (linesFrom === undefined || index >= linesFrom) &&
    (buckets[index]!.counted > 0 || buckets[index]!.commits === buckets[index]!.merges);

  const [stored, setHeight] = usePersistentSize('stats.activity', DEFAULT_HEIGHT);
  const height = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, stored));
  const axis = useMemo(() => {
    let above = lines ? 0 : 1;
    let below = 0;
    for (let i = lines ? (linesFrom ?? 0) : 0; i < buckets.length; i++) {
      const bucket = buckets[i]!;
      above = Math.max(above, lines ? bucket.added : bucket.commits);
      if (lines) below = Math.max(below, bucket.removed);
    }
    return activityAxis(above, below, scale, height);
  }, [buckets, linesFrom, lines, scale, height]);
  const peakValue = (b: ActivityBucket, i: number) =>
    lines ? (counted(i) ? b.added + b.removed : -1) : b.commits;
  const peak = buckets.reduce(
    (best, b, i) => (peakValue(b, i) > peakValue(buckets[best]!, best) ? i : best),
    0,
  );

  // Fit the whole range down to one pixel per period. When scrolling is necessary anyway,
  // give each period a wider target and keep the labels aligned with the scrollable plot.
  const available = (width || 600) - 48;
  const scroll = available < count;
  const plotWidth = scroll ? count * 3 : available;
  const fit = Math.max(1, Math.floor(plotWidth / 86));
  const step = Math.max(1, Math.ceil(count / fit));
  const ticks: { index: number; text: string }[] = [];
  let lastYear = '';
  for (let index = 0; index < count; index += step) {
    const year = buckets[index]!.start.slice(0, 4);
    ticks.push({ index, text: axisText(unit, buckets[index]!.start, year !== lastYear) });
    lastYear = year;
  }

  const target = hovered ?? focused ?? peak;
  const tip = target < count ? target : peak;
  const selected = buckets[tip];
  const before = buckets.filter((b) => b.end < activity.historyStart).length;
  const visibleBefore = available - ((count - before) / count) * plotWidth;
  const missing = lines ? Math.max(0, (linesFrom ?? 0) - before) : 0;
  const prefix = tip === peak && selected && peakValue(selected, peak) > 0 ? 'Peak · ' : '';
  const period = selected
    ? width <= 550
      ? axisText(unit, selected.start, activity.start.slice(0, 4) !== activity.end.slice(0, 4))
      : periodText(unit, selected.start)
    : '';
  const countText = (n: number) => (width <= 550 ? shortCount(n) : n.toLocaleString());

  return (
    <div
      ref={rootRef}
      className={styles.activity}
      data-animate={animate || undefined}
      style={{ '--plot-height': height + 'px' } as CSSProperties}
    >
      {selected && (
        <div className={styles.readout} title={barLabel(activity, tip)} aria-hidden="true">
          <strong>
            {prefix}
            {period}
          </strong>
          <span>
            <i />
            {countText(selected.commits)} {selected.commits === 1 ? 'commit' : 'commits'}
          </span>
          {counted(tip) ? (
            <>
              <span>
                <i className={styles.positive} />
                {countText(selected.added)} added
              </span>
              <span>
                <i className={styles.negative} />
                {countText(selected.removed)} removed
              </span>
            </>
          ) : (
            <span>Lines not counted</span>
          )}
        </div>
      )}
      <div className={styles.plotRow}>
        <div className={styles.yAxis} aria-hidden="true">
          {axis.ticks.map(({ value, at }) => (
            <span key={value} style={{ top: at * 100 + '%' }}>
              {value < 0 ? '−' : lines && value > 0 ? '+' : ''}
              {shortCount(Math.abs(value), 1000)}
            </span>
          ))}
        </div>
        <div className={styles.timeline}>
          <div
            className={styles.plot}
            style={{ minWidth: scroll ? plotWidth : count }}
            data-dense={plotWidth < count * 3 || undefined}
          >
            {axis.ticks.map(({ value, at }) => (
              <span
                key={value}
                className={value === 0 ? styles.baseline : styles.grid}
                style={{ top: at * 100 + '%' }}
              />
            ))}
            {before > 0 && (
              <span
                className={styles.earlier}
                style={{ width: (before / count) * 100 + '%' }}
                aria-hidden="true"
              >
                {visibleBefore > 190 && (
                  <span>History starts {axisText('day', activity.historyStart, true)}</span>
                )}
              </span>
            )}
            {missing > 0 && (
              <span
                className={styles.uncounted}
                style={{ left: (before / count) * 100 + '%', width: (missing / count) * 100 + '%' }}
                aria-hidden="true"
              >
                {(missing / count) * plotWidth > 120 && <span>Lines not counted</span>}
              </span>
            )}
            <ActivityBars
              activity={activity}
              lines={lines}
              axis={axis}
              onOpen={onOpen}
              setHovered={setHovered}
              setFocused={setFocused}
            />
            <div className={styles.xAxis} aria-hidden="true">
              {ticks.map(({ index, text }) => {
                const at = ((index + 0.5) / count) * 100;
                return (
                  <span
                    key={index}
                    style={{ left: `${at}%`, transform: `translateX(-${Math.min(100, Math.max(0, at))}%)` }}
                  >
                    {text}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <div className={styles.resize} title="Drag to resize Activity. Double-click to reset.">
        <Splitter
          orientation="horizontal"
          before
          size={height}
          min={MIN_HEIGHT}
          max={MAX_HEIGHT}
          defaultSize={DEFAULT_HEIGHT}
          onResize={setHeight}
          label="Activity height"
        />
        <svg
          width="38"
          height="10"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <path d="M2 3.5h34 M2 6.5h34" />
        </svg>
      </div>
    </div>
  );
}

/**
 * Commits by weekday and hour, in each commit's own time zone: a grid of cells shaded by count,
 * with a table of the same for screen readers.
 */
export function PunchCard({ counts }: { counts: readonly number[] }) {
  const max = Math.max(1, ...counts);
  const busiest = counts.indexOf(max);
  const level = (value: number) => Math.ceil(Math.sqrt(value / max) * 4);
  const hour = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
  const totals = WEEKDAYS.map((_, day) => counts.slice(day * 24, day * 24 + 24));
  return (
    <figure className={styles.punch}>
      <div className={styles.punchGrid} aria-hidden="true">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className={styles.hourLabel}>
            {h % 6 === 0 ? h : ''}
          </span>
        ))}
        {WEEKDAYS.map((day, d) => [
          <span key={day} className={styles.dayLabel}>
            {day.slice(0, 3)}
          </span>,
          ...totals[d]!.map((value, h) => (
            <span
              key={`${day}${h}`}
              className={styles.cell}
              data-level={level(value)}
              title={`${day}s ${hour(h)}–${hour(h + 1)}: ${plural(value, 'commit')}`}
            />
          )),
        ])}
      </div>
      <figcaption className={styles.punchLegend} aria-hidden="true">
        {busiest >= 0 && (
          <span className={styles.busiest}>
            Busiest on {WEEKDAYS[Math.floor(busiest / 24)]!.slice(0, 3)} at {hour(busiest % 24)}
          </span>
        )}
        <span>Fewer</span>
        {[0, 1, 2, 3, 4].map((value) => (
          <span key={value} className={styles.cell} data-level={value} />
        ))}
        <span>More</span>
      </figcaption>
      <table className="visually-hidden">
        <caption>Commits by weekday, in each commit’s own time zone</caption>
        <thead>
          <tr>
            <th scope="col">Weekday</th>
            <th scope="col">Commits</th>
            <th scope="col">Busiest hour</th>
          </tr>
        </thead>
        <tbody>
          {WEEKDAYS.map((day, d) => {
            const values = totals[d]!;
            const total = values.reduce((sum, value) => sum + value, 0);
            const busiest = values.indexOf(Math.max(...values));
            return (
              <tr key={day}>
                <th scope="row">{day}</th>
                <td>{total.toLocaleString()}</td>
                <td>{total > 0 ? `${hour(busiest)}–${hour(busiest + 1)}` : 'none'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </figure>
  );
}

/** HEAD's files by language: one bar in parts (by size), and a legend that says the numbers. */
export function LanguageBar({ stats }: { stats: LanguageStats }) {
  const bySize = stats.bytes > 0;
  const total = bySize ? stats.bytes : stats.files;
  const color = (language: string, index: number) =>
    language === 'Other' ? 'var(--stats-other)' : `var(--stats-c${index + 1})`;
  return (
    <div className={styles.languages}>
      <div className={styles.languageBar} aria-hidden="true">
        {stats.languages.map((language, index) => (
          <span
            key={language.language}
            style={{
              flexGrow: bySize ? language.bytes : language.files,
              background: color(language.language, index),
            }}
            title={`${language.language}: ${percent((bySize ? language.bytes : language.files) / total)}`}
          />
        ))}
      </div>
      <ul className={styles.legend} aria-label="Languages">
        {stats.languages.map((language, index) => (
          <li key={language.language}>
            <span className={styles.swatch} style={{ background: color(language.language, index) }} />
            <span className={styles.languageName}>{language.language}</span>
            <span className={styles.languageShare}>
              {percent((bySize ? language.bytes : language.files) / total)}
            </span>
            <span className={styles.languageMeta}>
              {plural(language.files, 'file')} · {byteSize(language.bytes)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
