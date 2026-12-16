import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * What package.json says of Lanefold's items in the editor's right-click menu. The setting
 * lanefold.editorContextMenu shows them inline (as before), in a Lanefold submenu, or not at all.
 * VS Code has no menu API, so the items are listed twice: once in the menu, once in the submenu,
 * each copy shown only for its setting. These tests keep the two copies alike.
 */

interface Entry {
  readonly command?: string;
  readonly submenu?: string;
  readonly when?: string;
  readonly group?: string;
}

interface Manifest {
  readonly contributes: {
    readonly commands: readonly { command: string }[];
    readonly submenus: readonly { id: string; label: string }[];
    readonly menus: Readonly<Record<string, readonly Entry[]>>;
    readonly configuration: {
      readonly properties: Readonly<Record<string, { enum?: string[]; default?: unknown }>>;
    };
  };
}

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as Manifest;
const { commands, submenus, menus, configuration } = manifest.contributes;

const SETTING = 'config.lanefold.editorContextMenu';
const INLINE = ` && ${SETTING} != submenu && ${SETTING} != off`;
const SUBMENU_ID = 'lanefold.editorContext';

const inline = menus['editor/context'].filter((entry) => entry.command?.startsWith('lanefold.'));
const submenu = menus[SUBMENU_ID];

/** A condition in parentheses, unless one pair already holds all of it. */
function parenthesized(when: string): string {
  let depth = 0;
  for (const [index, char] of [...when].entries()) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (depth === 0) return index === when.length - 1 && when.startsWith('(') ? when : `(${when})`;
  }
  return `(${when})`;
}

/** The commands the menu shows for a value of the setting, as far as the setting decides. */
function shown(value: string): string[] {
  const allows = (when = '') =>
    [...when.matchAll(/config\.lanefold\.editorContextMenu (==|!=) (\w+)/g)].every(([, op, operand]) =>
      op === '==' ? value === operand : value !== operand,
    );
  return menus['editor/context']
    .filter((entry) => allows(entry.when))
    .flatMap((entry) =>
      entry.submenu === SUBMENU_ID
        ? submenu.map((item) => `${SUBMENU_ID} > ${item.command}`)
        : [entry.command],
    )
    .filter((id): id is string => !!id && id.includes('lanefold'));
}

describe("the editor's right-click menu", () => {
  it('is set by lanefold.editorContextMenu: inline (the default), submenu or off', () => {
    expect(configuration.properties['lanefold.editorContextMenu']).toMatchObject({
      enum: ['inline', 'submenu', 'off'],
      default: 'inline',
    });
  });

  it('inline: the six items as one section, in their own order, as before', () => {
    expect(inline.map((entry) => [entry.command, entry.group])).toEqual([
      ['lanefold.blame.toggle', 'lanefold@1'],
      ['lanefold.blame.annotatePrevious', 'lanefold@2'],
      ['lanefold.fileHistory', 'lanefold@3'],
      ['lanefold.lineHistory', 'lanefold@4'],
      ['lanefold.links.copy', 'lanefold@5'],
      ['lanefold.links.open', 'lanefold@6'],
    ]);
    for (const entry of inline) expect(entry.when, entry.command).toMatch(/^\(.+\) && /);
    for (const entry of inline) expect(entry.when?.endsWith(INLINE), entry.command).toBe(true);
  });

  it('submenu: one Lanefold entry in the same place, holding the same items in three groups', () => {
    expect(submenus).toContainEqual({ id: SUBMENU_ID, label: 'Lanefold' });
    expect(menus['editor/context'].filter((entry) => entry.submenu)).toEqual([
      { submenu: SUBMENU_ID, when: `${SETTING} == submenu`, group: 'lanefold@1' },
    ]);
    expect(submenu.map((entry) => [entry.command, entry.group])).toEqual([
      ['lanefold.blame.toggle', '1_blame@1'],
      ['lanefold.blame.annotatePrevious', '1_blame@2'],
      ['lanefold.fileHistory', '2_history@1'],
      ['lanefold.lineHistory', '2_history@2'],
      ['lanefold.links.copy', '3_links@1'],
      ['lanefold.links.open', '3_links@2'],
    ]);
  });

  it('shows each item in the submenu under the same conditions as inline', () => {
    for (const [index, entry] of submenu.entries()) {
      const twin = inline[index];
      expect(entry.command).toBe(twin.command);
      expect(`${parenthesized(entry.when ?? '')}${INLINE}`, entry.command).toBe(twin.when);
    }
  });

  it('shows the items once for each value, none when off, and inline for an unknown value', () => {
    const ids = inline.map((entry) => entry.command);
    expect(shown('inline')).toEqual(ids);
    expect(shown('submenu')).toEqual(ids.map((id) => `${SUBMENU_ID} > ${id}`));
    expect(shown('off')).toEqual([]);
    expect(shown('Inline')).toEqual(ids);
  });

  it('names only contributed commands', () => {
    const all = new Set(commands.map((entry) => entry.command));
    for (const entry of [...inline, ...submenu])
      expect(all.has(entry.command ?? ''), entry.command).toBe(true);
  });
});
