import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/models';
import type { MenuEntry } from '../../src/webview/components/Menu';

/** What the webview asked its host for, and how the host answers. */
const calls: { method: string; params: unknown }[] = [];
let answer: () => Promise<void> = () => Promise.resolve();
const app = { settings: DEFAULT_SETTINGS };
const toasts: string[] = [];

vi.mock('../../src/webview/state/store', () => ({
  hostRpc: () => ({
    call: (method: string, params: unknown) => {
      calls.push({ method, params });
      return answer();
    },
  }),
  useApp: {
    getState: () => app,
    setState: (change: (state: typeof app) => Partial<typeof app>) => Object.assign(app, change(app)),
  },
}));
vi.mock('../../src/webview/components/Toast', () => ({ toast: (title: string) => toasts.push(title) }));

const { everyViewEntries } = await import('../../src/webview/views/viewOptions');

const folded = (id: string) => {
  const found = everyViewEntries(undefined).find((entry) => entry.kind === 'submenu' && entry.id === id);
  if (found?.kind !== 'submenu') throw new Error(`No ${id}`);
  return found;
};
type Item = Extract<MenuEntry, { onSelect: () => void }>;
const items = (id: string) => folded(id).entries.filter((entry): entry is Item => 'onSelect' in entry);
const checked = () => items('look').flatMap((entry) => (entry.checked ? [entry.label] : []));
const set = (settings: Partial<Settings>) => (app.settings = { ...DEFAULT_SETTINGS, ...settings });

beforeEach(() => {
  calls.length = toasts.length = 0;
  answer = () => Promise.resolve();
  set({});
});

describe('the look in View options', () => {
  it('shows the settings, and changes one here and in VS Code', () => {
    expect(checked()).toEqual(['Comfortable', 'How long ago', 'Curved']);
    items('look')
      .find((entry) => entry.label === 'Compact')!
      .onSelect();
    expect(checked()).toEqual(['Compact', 'How long ago', 'Curved']);
    expect(calls).toEqual([{ method: 'settings.set', params: { setting: 'density', value: 'compact' } }]);
    // What it is already is not written again.
    items('look')
      .find((entry) => entry.label === 'Compact')!
      .onSelect();
    expect(calls).toHaveLength(1);
  });

  it('goes back and says so when the setting could not be written', async () => {
    answer = () => Promise.reject(new Error('settings.json has errors'));
    items('look')
      .find((entry) => entry.label === 'Day and time')!
      .onSelect();
    await vi.waitFor(() => expect(toasts).toEqual(['Could not write VS Code’s settings']));
    expect(checked()).toEqual(['Comfortable', 'How long ago', 'Curved']);
  });

  it('leaves alone what the workspace decides', () => {
    set({ graphStyle: 'angular', ofWorkspace: ['graphStyle'] });
    const { entries } = folded('look');
    expect(entries.flatMap((entry) => (entry.kind === 'header' ? [entry.label] : []))).toEqual([
      'Row height',
      'Dates',
      'Lanes, set by this workspace',
    ]);
    expect(items('look').flatMap((entry) => (entry.disabled ? [entry.label] : []))).toEqual([
      'Curved',
      'Angular',
    ]);
  });
});

describe('what the folded menus say while closed', () => {
  it('counts the columns and names the place of the details', () => {
    expect([folded('columns').value, folded('details').value]).toEqual(['3 on', 'Automatic']);
  });

  it('stays open for every choice in them', () => {
    for (const id of ['columns', 'details', 'look'])
      expect(items(id).filter((entry) => !entry.stays)).toEqual([]);
  });
});
