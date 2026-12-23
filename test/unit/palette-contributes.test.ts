import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * What package.json says of the commands that run Lanefold's everyday operations from the Command
 * Palette. (That VS Code registers every contributed command is checked in test/vscode.)
 */

interface Manifest {
  readonly contributes: {
    readonly commands: readonly { command: string; title: string; category?: string; icon?: string }[];
    readonly menus: { readonly commandPalette: readonly { command: string; when: string }[] };
    readonly keybindings: readonly { command: string }[];
  };
}

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as Manifest;
const { commands, menus, keybindings } = manifest.contributes;

/** The commands and what the palette calls them (after “Lanefold: ”). */
const TITLES: Readonly<Record<string, string>> = {
  'lanefold.merge': 'Merge Branch…',
  'lanefold.cherryPick': 'Cherry-Pick…',
  'lanefold.createTag': 'Create Tag…',
  'lanefold.checkout': 'Check Out…',
  'lanefold.commit': 'Commit…',
  'lanefold.stageAll': 'Stage All Changes',
  'lanefold.unstageAll': 'Unstage All Changes',
  'lanefold.stashApply': 'Apply Stash…',
  'lanefold.stashPop': 'Pop Stash…',
  'lanefold.discardAll': 'Discard All Changes…',
  'lanefold.showBranches': 'Show Branches',
  'lanefold.showStashes': 'Show Stashes',
  'lanefold.showReflog': 'Show Reflog',
};

describe('the operations in the Command Palette', () => {
  const ids = Object.keys(TITLES);

  it('are contributed under Lanefold, each with its title and an icon', () => {
    for (const id of ids) {
      const entry = commands.find((candidate) => candidate.command === id);
      expect(entry, id).toMatchObject({ title: TITLES[id], category: 'Lanefold' });
      expect(entry?.icon, id).toMatch(/^\$\([a-z-]+\)$/);
    }
  });

  it('are listed only while a repository is open', () => {
    for (const id of ids) {
      const entries = menus.commandPalette.filter((candidate) => candidate.command === id);
      expect(entries, id).toEqual([{ command: id, when: 'lanefold.hasRepository' }]);
    }
  });

  it('have no keys of their own: they are there to be bound', () => {
    expect(keybindings.filter((binding) => ids.includes(binding.command))).toEqual([]);
  });

  it('are registered by the extension, which sets the context the palette asks for', () => {
    const app = readFileSync('src/extension/app.ts', 'utf8');
    for (const id of ids) expect(app, id).toContain(`command('${id}',`);
    expect(app).toContain("'setContext', HAS_REPOSITORY_CONTEXT");
    expect(app).toContain("HAS_REPOSITORY_CONTEXT = 'lanefold.hasRepository'");
  });

  it('every command is contributed once, and every palette entry names a contributed command', () => {
    const all = commands.map((entry) => entry.command);
    expect(all.filter((id, index) => all.indexOf(id) !== index)).toEqual([]);
    expect(menus.commandPalette.filter((entry) => !all.includes(entry.command))).toEqual([]);
  });
});
