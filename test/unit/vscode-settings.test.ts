import { beforeEach, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { VscodePlatform } from '../../src/extension/vscodePlatform';
import type { Settings } from '../../src/shared/models';

const { values, ofWorkspace, listeners } = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  /** Those of the values that the workspace's own settings give. */
  ofWorkspace: new Set<string>(),
  listeners: new Set<(event: { affectsConfiguration: (name: string) => boolean }) => void>(),
}));

// The little of VS Code's settings that the extension reads.
vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: (section: string) => ({
      get: (key: string, fallback: unknown) => values.get(`${section}.${key}`) ?? fallback,
      inspect: (key: string) => {
        const name = `${section}.${key}`;
        return { [ofWorkspace.has(name) ? 'workspaceValue' : 'globalValue']: values.get(name) };
      },
    }),
    onDidChangeConfiguration: (
      listener: (event: { affectsConfiguration: (name: string) => boolean }) => void,
    ) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  },
}));

const platform = new VscodePlatform({
  asAbsolutePath: (path: string) => path,
} as unknown as vscode.ExtensionContext);

/** Changes a setting as VS Code does: it says of each name asked for whether it is affected. */
function change(name: string, value: unknown): void {
  values.set(name, value);
  const affectsConfiguration = (asked: string) => name === asked || name.startsWith(`${asked}.`);
  for (const listener of listeners) listener({ affectsConfiguration });
}

beforeEach(() => {
  values.clear();
  ofWorkspace.clear();
});

it('previews follow VS Code’s own setting for whitespace in its diff editor', () => {
  expect(platform.getSettings().ignoreTrimWhitespace).toBe(true);
  const told: Settings[] = [];
  const watching = platform.onDidChangeSettings((settings) => told.push(settings));
  change('diffEditor.ignoreTrimWhitespace', false);
  expect(told.map((settings) => settings.ignoreTrimWhitespace)).toEqual([false]);

  // Lanefold's own are told as before, and what is not read is not.
  change('lanefold.popupTint', 20);
  change('diffEditor.wordWrap', 'on');
  expect(told).toHaveLength(2);
  expect(told[1]).toMatchObject({ popupTint: 20, ignoreTrimWhitespace: false });
  watching.dispose();
});

it('says which of the settings in View options the workspace decides', () => {
  values.set('lanefold.graph.density', 'spacious');
  values.set('lanefold.dateFormat', 'absolute');
  ofWorkspace.add('lanefold.dateFormat');
  expect(platform.getSettings()).toMatchObject({
    density: 'spacious',
    dateFormat: 'absolute',
    ofWorkspace: ['dateFormat'],
  });
});
