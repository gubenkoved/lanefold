/**
 * What the View options of every graph have in common: the columns, where the details go and the
 * look, each folded into a menu of its own so that the whole fits a short panel. Ticks leave the
 * menu open, to set several things at once.
 */

import { LOOK_VALUES, type LookSetting, type Settings } from '../../shared/models';
import { errorText } from '../bridge/errorText';
import { refreshMenu, type MenuEntry } from '../components/Menu';
import { toast } from '../components/Toast';
import {
  graphWidthEntries,
  columnToggleEntries,
  descriptionEntry,
  useGraphColumns,
} from '../graph/columnMenus';
import type { ColumnFit } from '../graph/columns';
import { detailsPlacement, PLACEMENT_NAMES, placementEntries } from '../state/detailsPlacement';
import { useHelpMode, setHelpMode } from './log/searchMode';
import { hostRpc, useApp } from '../state/store';

/** What the look's settings and their values are called here. */
const LOOK_NAMES: {
  readonly [Setting in LookSetting]: {
    readonly label: string;
    readonly values: Readonly<Record<Settings[Setting], string>>;
  };
} = {
  density: {
    label: 'Row height',
    values: { compact: 'Compact', comfortable: 'Comfortable', spacious: 'Spacious' },
  },
  dateFormat: { label: 'Dates', values: { relative: 'How long ago', absolute: 'Day and time' } },
  graphStyle: { label: 'Lanes', values: { curved: 'Curved', angular: 'Angular' } },
};

/** Changes a setting here at once, and in VS Code's settings for every other window. */
function setLook(setting: LookSetting, value: string): void {
  const before = useApp.getState().settings[setting];
  if (value === before) return;
  const show = (now: string) =>
    useApp.setState(({ settings }) => ({ settings: { ...settings, [setting]: now } }));
  show(value);
  hostRpc()
    .call('settings.set', { setting, value })
    .catch((error: unknown) => {
      show(before);
      refreshMenu();
      toast('Could not write VS Code’s settings', { kind: 'error', detail: errorText(error) });
    });
}

/** The values of one setting; none to choose from while the workspace decides it. */
export function lookEntries(setting: LookSetting): MenuEntry[] {
  const { settings } = useApp.getState();
  const ofWorkspace = settings.ofWorkspace.includes(setting);
  const { label, values } = LOOK_NAMES[setting];
  return [
    { kind: 'header', label: ofWorkspace ? `${label}, set by this workspace` : label },
    ...LOOK_VALUES[setting].map((value): MenuEntry => ({
      id: `${setting}-${value}`,
      label: (values as Readonly<Record<string, string>>)[value]!,
      checked: settings[setting] === value,
      stays: true,
      disabled: ofWorkspace,
      reason: 'The settings of this workspace decide it, whatever your own say',
      onSelect: () => setLook(setting, value),
    })),
  ];
}

/** A menu's entry that opens where the details pane goes: beside or below a graph, or a list. */
export function placementMenu(of: 'graph' | 'list' = 'graph'): MenuEntry {
  return {
    kind: 'submenu',
    id: 'details',
    label: 'Details pane',
    value: PLACEMENT_NAMES[detailsPlacement()],
    hint: 'The same in every view',
    entries: placementEntries(undefined, of),
  };
}

/** Lanefold's page of VS Code's settings, for all that no menu offers. */
export function allSettingsEntry(): MenuEntry {
  return {
    id: 'settings',
    label: 'All settings…',
    hint: 'Lanefold in VS Code’s settings',
    onSelect: () =>
      void hostRpc()
        .call('host.command', { command: 'openSettings' })
        .catch(() => undefined),
  };
}

/**
 * What a graph's View options end with, after what holds for its own view alone. `fit`: how the
 * graph on screen has the columns that are on.
 */
export function everyViewEntries(fit: ColumnFit | undefined): MenuEntry[] {
  const { columns } = useGraphColumns.getState();
  // (The commit message always shows: it is not one to count.)
  const on = columns.order.filter((id) => id !== 'message' && !columns.hidden.includes(id)).length;
  return [
    { kind: 'separator' },
    {
      kind: 'submenu',
      id: 'columns',
      label: 'Columns',
      value: `${on} on`,
      hint: 'The same in every graph',
      entries: [
        ...columnToggleEntries(columns, { ...fit, hint: 'Drag a column heading to move it' }),
        { kind: 'separator' },
        descriptionEntry(columns),
        ...graphWidthEntries(columns),
      ],
    },
    placementMenu(),
    {
      kind: 'submenu',
      id: 'search-help',
      label: 'Search help',
      entries: (
        [
          ['automatic', 'Automatic', 'Show filters on focus and suggestions while typing'],
          ['manual', 'On demand', 'Show suggestions from Search options or with Ctrl+Space'],
          ['off', 'Off', 'Only show the operator reference when requested'],
        ] as const
      ).map(([id, label, hint]) => ({
        id,
        label,
        hint,
        checked: useHelpMode.getState().mode === id,
        onSelect: () => setHelpMode(id),
      })),
    },
    {
      kind: 'submenu',
      id: 'look',
      label: 'Look',
      hint: 'Kept in VS Code’s settings',
      entries: [
        ...lookEntries('density'),
        { kind: 'separator' },
        ...lookEntries('dateFormat'),
        { kind: 'separator' },
        ...lookEntries('graphStyle'),
      ],
    },
    { kind: 'separator' },
    allSettingsEntry(),
  ];
}
