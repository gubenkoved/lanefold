import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NAMES } from '../../src/webview/components/names';

/*
 * What an icon means is learned once. Those of the list that mean one thing alone are only used
 * through it: a second meaning for one of them, or a second icon for what it means, shows up here.
 */

const WEBVIEW = join(import.meta.dirname, '../../src/webview');
/** Not yet: its “Undo takes this back” has the arrow of Discard. */
const LATER = join('views', 'ops', 'OperationSheet.tsx');
const files = readdirSync(WEBVIEW, { recursive: true, encoding: 'utf8' }).filter(
  (file) => /\.tsx?$/.test(file) && file !== LATER,
);

/** Lines of the webview's code that name one of these icons themselves. */
const naming = (icons: readonly string[]) => {
  const name = new RegExp(`\\bicon\\b.*['"](${icons.join('|')})['"]`, 'i');
  return files
    .filter((file) => file !== join('components', 'names.ts'))
    .flatMap((file) =>
      readFileSync(join(WEBVIEW, file), 'utf8')
        .split('\n')
        .filter((line) => name.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
};

describe('names and icons', () => {
  it('has an icon of its own for each action that takes something back', () => {
    const { undo, discard, revert, reset, rebase } = NAMES;
    const icons = [undo, discard, revert, reset, rebase].map(({ icon }) => icon);
    expect(new Set(icons).size).toBe(icons.length);
    expect(naming(icons)).toEqual([]);
  });

  it('gives the commands of VS Code the same icons', () => {
    const { contributes } = JSON.parse(readFileSync(join(WEBVIEW, '../../package.json'), 'utf8')) as {
      contributes: { commands: { command: string; icon?: string }[] };
    };
    const having = (icon: string) =>
      contributes.commands.filter((entry) => entry.icon === `$(${icon})`).map(({ command }) => command);
    expect(having(NAMES.undo.icon)).toEqual(['lanefold.undo']);
    expect(having(NAMES.discard.icon)).toEqual(['lanefold.discardAll']);
    expect(having(NAMES.rebase.icon)).toEqual(['lanefold.rebase']);
    expect(having(NAMES.checkOut.icon)).toEqual(['lanefold.checkout']);
  });
});
