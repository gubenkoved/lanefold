import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { ThemeSnapshot } from '../../src/shared/protocol';

const snapshot = (name: string) =>
  JSON.parse(readFileSync(`dev/harness/themes/${name}.json`, 'utf8')) as ThemeSnapshot;

/** Switches the page's theme as VS Code does: the variables on <html>, the class and kind on <body>. */
export async function setTheme(page: Page, name: string): Promise<void> {
  await page.evaluate(({ variables, bodyClass, themeKind }) => {
    // The test project has no DOM types: what is used of them, typed as far as needed.
    const { document } = globalThis as unknown as {
      document: {
        documentElement: {
          style: ArrayLike<string> & {
            setProperty(name: string, value: string): void;
            removeProperty(name: string): void;
          };
        };
        body: { className: string; dataset: Record<string, string> };
      };
    };
    const { style } = document.documentElement;
    for (const name of Array.from(style))
      if (name.startsWith('--vscode-') && !(name in variables)) style.removeProperty(name);
    for (const [name, value] of Object.entries(variables)) style.setProperty(name, value);
    document.body.className = bodyClass;
    document.body.dataset.vscodeThemeKind = themeKind;
  }, snapshot(name));
}
