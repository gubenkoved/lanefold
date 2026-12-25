# Contributing to Lanefold

How to build, run and test Lanefold, and how it is put together. Bugs and ideas are welcome as
[issues](https://github.com/gubenkoved/lanefold/issues).

## Building

Requirements: Node.js 22 or later and git 2.30 or later.

```bash
npm install
npm run build        # the extension (esbuild) and the webview (Vite)
npm run check        # lint, format and types, side by side
npm test             # unit tests and tests against real git repositories
```

`npm run check` keeps what it found in `out/cache`, so a second run looks only at what changed.

Press <kbd>F5</kbd> in VS Code ("Run Lanefold") to start an Extension Development Host. After
`npm run demo-repo -- out/demo`, "Run Lanefold (demo repository)" opens a sample repository with
branches, merges, tags and a remote.

## Browser harness

The webview also runs in a browser, connected to the real backend over a WebSocket:

```bash
npm run demo-repo -- out/demo
npm run build:webview
npm run harness -- --repo out/demo/aurora
# open http://127.0.0.1:5177/?theme=light-modern
```

Repeat `--repo` (or `&repo=` in the URL) to open several repositories at once. The themes
(`dark-modern`, `light-modern`, `dark-hc`, `light-hc`, `dark-2026`, `light-plus`,
`solarized-light`) are snapshots of the variables VS Code gives webviews, captured by the
integration tests with `LANEFOLD_CAPTURE_THEMES=dev/harness/themes`.

## Tests

| Command                | What it covers                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `npm run test:changed` | The unit and git tests that import a file with uncommitted changes                            |
| `npm run test:unit`    | Parsers, RPC, graph layout, planners and view logic                                           |
| `npm run test:git`     | Core services against throwaway repositories built from fixtures                              |
| `npm run test:e2e`     | Playwright against the harness, including an accessibility audit of every view in four themes |
| `npm run test:perf`    | Performance budgets: a long history, very many refs, huge commits and working trees           |
| `npm run test:vscode`  | The extension in a real VS Code (on Linux, run it with `xvfb-run -a`)                         |

`npm run test:changed` is for the time between commits: it goes by imports, so a test that reads a
file some other way is not picked. Run all the tests (`npm test`) before committing.

`npm run menus` prints how many actions each submenu holds in every state of a repository that
changes its menu. A unit test fails when one can hold fewer than three: list those in the menu
itself, where they cost a row instead of a step.

`npm run package` builds the VSIX into `vsix/`, and `npm run logo` renders the PNG sizes of the
logo from `media/logo/lanefold.svg` and the editor tab's icons (a dark and a light one) from the
panel glyph, `media/lanefold.svg`.

The README and the feature guide link their images to a
[secret gist](https://gist.github.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861)
(`git clone https://gist.github.com/66fff765499dc9a41fddfc132bbf5861.git`). The screenshots are in
`media/` too; the animations, a few MB each, are in the gist only. GitHub and the Marketplace cache
an image by its address: push a changed image under a new name and update the link, and leave the
old file in the gist while a published README still links to it. The animations are recorded at
twice the scale, about 920 by 600 points, to stay sharp and readable in the Marketplace's narrow
column.

## Architecture

```
src/shared     environment-independent code: protocol, models, RPC, graph topology and layout
src/core       Node only: git runner, repository model, operations and their journal, backend
src/extension  VS Code integration: activation, webview hosts, watchers, blame
src/webview    React app: graph, tabs and views, review sheet, history editor
dev/harness    browser harness server and VS Code theme snapshots
dev/perf       synthetic repositories for the performance budgets
```

ESLint enforces the module boundaries: `src/shared` imports neither Node nor VS Code, and the
webview reaches the extension only through the typed RPC.
