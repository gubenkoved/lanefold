import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import {
  ACTIVITY_UNITS,
  DURATION_UNITS,
  type ActivityInterval,
  type ActivitySeries,
  type ActivityUnit,
  STATS_RANGES,
  isOneOf,
  isStatsRange,
  isAuthorName,
  personKey,
  type DurationUnit,
  type StatsPreset,
  type StatsRange,
  type StatsConfig,
  type StatsResult,
} from '../../../shared/stats';
import { Icon } from '../../components/Icon';
import { openMenu, type MenuEntry } from '../../components/Menu';
import { openPicker } from '../../components/Picker';
import type { SegmentOption } from '../../components/Segmented';
import { ActionButton } from '../log/parts';
import { axisText, plural } from './statsTab';
import styles from './StatsView.module.css';

function Dropdown({
  label,
  value,
  icon,
  title,
  onClick,
  picker = false,
}: {
  label: string;
  value: string;
  icon?: string;
  title?: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  picker?: boolean;
}) {
  return (
    <button
      type="button"
      className={styles.dropdown}
      aria-haspopup={picker ? 'dialog' : 'menu'}
      aria-label={label + ': ' + value}
      title={title ?? label + ': ' + value}
      onClick={onClick}
    >
      {icon && <Icon name={icon} />}
      <span className={styles.choice}>{value}</span>
      <Icon name="chevron-down" />
    </button>
  );
}

export function ViewOptions({
  config,
  change,
  limit,
}: {
  config: StatsConfig;
  change: (patch: Partial<StatsConfig>) => void;
  limit?: number;
}) {
  const basis = config.basis === 'authored' ? 'Author date' : 'Commit date';
  return (
    <Dropdown
      label="View options"
      value={basis}
      icon="settings"
      title={basis + '. ' + (config.scale === 'log' ? 'Logarithmic' : 'Linear') + ' scale. View options'}
      onClick={(e) =>
        openMenu(e.currentTarget, [
          { kind: 'header', label: 'Group activity by' },
          {
            id: 'authored',
            label: 'Author date',
            checked: config.basis === 'authored',
            hint: 'When the work was authored',
            onSelect: () => change({ basis: 'authored' }),
          },
          {
            id: 'committed',
            label: 'Commit date',
            checked: config.basis === 'committed',
            hint: 'When this version of each commit was created. Contributors still refer to authors.',
            onSelect: () => change({ basis: 'committed' }),
          },
          { kind: 'separator' },
          { kind: 'header', label: 'Activity scale' },
          {
            id: 'linear',
            label: 'Linear',
            checked: config.scale === 'linear',
            onSelect: () => change({ scale: 'linear' }),
          },
          {
            id: 'log',
            label: 'Logarithmic',
            checked: config.scale === 'log',
            hint: 'Show small counts alongside large spikes',
            onSelect: () => change({ scale: 'log' }),
          },
          { kind: 'separator' },
          { kind: 'header', label: 'Count changed lines' },
          {
            id: 'latest',
            label: limit ? 'Latest ' + plural(limit, 'commit') : 'Latest commits',
            checked: config.lines === 'latest',
            onSelect: () => change({ lines: 'latest' }),
          },
          {
            id: 'all',
            label: 'All commits',
            checked: config.lines === 'all',
            hint: 'Long histories take a while. Merge diffs are excluded.',
            onSelect: () => change({ lines: 'all' }),
          },
        ])
      }
    />
  );
}

export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  icon,
}: {
  label: string;
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  icon?: string;
}) {
  const selected = options.find((o) => o.value === value)!;
  return (
    <Dropdown
      label={label}
      value={selected.label}
      icon={icon}
      title={selected.title}
      onClick={(e) =>
        openMenu(
          e.currentTarget,
          options.map((o) => ({
            id: o.value,
            label: o.label,
            hint: o.title,
            checked: value === o.value,
            onSelect: () => onChange(o.value),
          })),
        )
      }
    />
  );
}

const INTERVAL_LABELS: Record<ActivityUnit, string> = {
  day: 'Daily',
  week: 'Weekly',
  month: 'Monthly',
  quarter: 'Quarterly',
  year: 'Yearly',
};

/** Show the effective interval even when the chart picks it automatically. */
export function IntervalChoice({
  activity,
  interval,
  onChange,
}: {
  activity: ActivitySeries;
  interval: ActivityInterval;
  onChange: (value: ActivityInterval) => void;
}) {
  const { unit, finest } = activity;
  const label = INTERVAL_LABELS[unit];
  const title =
    interval === 'auto'
      ? 'Automatic interval: ' + label
      : interval === unit
        ? 'Activity interval: ' + label
        : INTERVAL_LABELS[interval] + ' is unavailable for this range. Showing ' + label + ' instead.';
  return (
    <Dropdown
      label="Activity interval"
      value={label}
      title={title}
      onClick={(event) =>
        openMenu(event.currentTarget, [
          {
            id: 'auto',
            label: 'Auto',
            checked: interval === 'auto',
            hint: 'Choose an interval based on the time range',
            onSelect: () => onChange('auto'),
          },
          ...ACTIVITY_UNITS.map((value, index) => ({
            id: value,
            label: INTERVAL_LABELS[value],
            checked: interval === value,
            disabled: index < ACTIVITY_UNITS.indexOf(finest),
            reason: 'Choose a shorter time range to use this interval.',
            onSelect: () => onChange(value),
          })),
        ])
      }
    />
  );
}

export function AuthorChoice({
  authors,
  data,
  onChange,
  description,
}: {
  authors: readonly string[];
  data?: StatsResult;
  onChange: (authors: readonly string[]) => void;
  description?: string;
}) {
  const multiple = authors.length > 1;
  return (
    <Dropdown
      label="Contributor"
      icon={multiple ? 'organization' : 'person'}
      picker
      value={multiple ? plural(authors.length, 'contributor') : (authors[0] ?? 'All contributors')}
      title={multiple ? authors.join('\n') : description}
      onClick={(event) => {
        // Keep checked people first and removable even after changing branch or date range.
        const choices = new Map<string, { author: string; emails: readonly string[] }>();
        for (const author of authors) choices.set(personKey(author), { author, emails: [] });
        for (const item of data?.contributors.authors ?? []) {
          if (isAuthorName(item.author)) choices.set(personKey(item.author), item);
        }
        openPicker(event.currentTarget, {
          title: 'Contributors',
          placeholder: 'Find by name or email',
          multi: 'live',
          selected: authors.map((name) => choices.get(personKey(name))!.author),
          items: [
            { label: 'All contributors', value: '', icon: 'organization', none: true },
            ...Array.from(choices.values(), ({ author, emails }) => ({
              label: author,
              value: author,
              icon: 'person',
              description: emails,
              title: [author, ...emails].join('\n'),
            })),
          ],
          onPick: onChange,
        });
      }}
    />
  );
}

const PRESETS: Record<StatsPreset, string> = {
  all: 'All time',
  '30d': 'Last 30 days',
  '3m': 'Last 3 months',
  '12m': 'Last 12 months',
  '2y': 'Last 2 years',
};
export function rangeLabel(range: StatsRange) {
  if (typeof range === 'string') return PRESETS[range];
  if (range.kind === 'last') return 'Last ' + plural(range.count, range.unit.slice(0, -1));
  const start = axisText('day', range.start, range.start.slice(0, 4) !== range.end.slice(0, 4));
  const end = axisText('day', range.end, true);
  return range.start === range.end ? end : start + ' – ' + end;
}

type Editor = 'last' | 'dates';
export function RangeChoice({
  value,
  onChange,
  data,
}: {
  value: StatsRange;
  onChange: (range: StatsRange) => void;
  data?: StatsResult;
}) {
  const [edit, setEdit] = useState<Editor>();
  const entries: MenuEntry[] = STATS_RANGES.map((id) => ({
    id,
    label: PRESETS[id],
    checked: value === id,
    onSelect: () => onChange(id),
  }));
  entries.push(
    { kind: 'separator' },
    {
      id: 'last',
      label: 'Custom duration…',
      checked: typeof value === 'object' && value.kind === 'last',
      onSelect: () => setEdit('last'),
    },
    {
      id: 'dates',
      label: 'Choose dates…',
      checked: typeof value === 'object' && value.kind === 'dates',
      onSelect: () => setEdit('dates'),
    },
  );
  return (
    <>
      <Dropdown
        icon="calendar"
        label="Time range"
        value={rangeLabel(value)}
        onClick={(e) => openMenu(e.currentTarget, entries)}
      />
      {edit && (
        <RangeDialog
          mode={edit}
          value={value}
          data={data}
          close={() => setEdit(undefined)}
          apply={onChange}
        />
      )}
    </>
  );
}

function RangeDialog({
  mode,
  value,
  data,
  close,
  apply,
}: {
  mode: Editor;
  value: StatsRange;
  data?: StatsResult;
  close: () => void;
  apply: (range: StatsRange) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const duration = typeof value === 'object' && value.kind === 'last' ? value : undefined;
  const dates = typeof value === 'object' && value.kind === 'dates' ? value : undefined;
  const [count, setCount] = useState(String(duration?.count ?? 6));
  const [unit, setUnit] = useState<DurationUnit>(duration?.unit ?? 'months');
  const [start, setStart] = useState(dates?.start ?? data?.activity.start ?? '');
  const [end, setEnd] = useState(dates?.end ?? data?.activity.end ?? '');
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const submit = () => {
    const next = mode === 'last' ? { kind: mode, count: Number(count), unit } : { kind: mode, start, end };
    if (!isStatsRange(next)) {
      setError(
        mode === 'last'
          ? 'Enter a whole number from 1 to 999.'
          : start && end && start > end
            ? 'Start must be on or before the end date.'
            : 'Enter two valid dates.',
      );
      return;
    }
    apply(next);
    close();
  };
  const title = mode === 'last' ? 'Rolling range' : 'Date range';
  return (
    <dialog
      ref={dialog}
      className={styles.rangeDialog}
      aria-label={title}
      onCancel={close}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          submit();
        }
      }}
    >
      <h3 className={styles.sectionTitle}>{title}</h3>
      <div className={styles.fields} onChange={() => setError('')}>
        {mode === 'last' ? (
          <>
            <label>
              Last
              <input
                type="number"
                min={1}
                max={999}
                value={count}
                onChange={(e) => setCount(e.target.value)}
              />
            </label>
            <label>
              Unit
              <select
                value={unit}
                onChange={(e) => {
                  if (isOneOf(DURATION_UNITS, e.target.value)) setUnit(e.target.value);
                }}
              >
                {DURATION_UNITS.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              From
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label>
              Through
              <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <span>{mode === 'last' ? 'Through today' : 'Both dates included'}</span>
        <ActionButton label="Cancel" onClick={close} />
        <ActionButton label="Apply" primary onClick={submit} />
      </footer>
    </dialog>
  );
}
