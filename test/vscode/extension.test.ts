import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { Repository } from '../../src/core/repo/repository';
import type { LanefoldExtensionApi } from '../../src/extension/extension';
import { VscodePlatform } from '../../src/extension/vscodePlatform';
import type { Settings } from '../../src/shared/models';

async function waitFor<T>(
  probe: () => T | undefined | false | Promise<T | undefined | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Gives a Lanefold command until `done`: Lanefold drops an operation asked for while the one
 * before is still finishing (on a slow machine, a moment after git has done its part).
 */
async function runUntil(command: string, done: () => boolean): Promise<void> {
  await waitFor(async () => {
    if (done()) return true;
    await vscode.commands.executeCommand(command);
    return waitFor(done, 2_000).catch(() => false);
  });
}

/**
 * git in `repo`. Its reads take no lock: `git status` holds index.lock while it looks, and one
 * that a test repeats as it waits can stop Lanefold's own git half way (a stash pop that leaves
 * a file out, for good).
 */
const gitIn =
  (repo: string) =>
  (...args: string[]): string =>
    execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });

async function api(): Promise<LanefoldExtensionApi> {
  const extension = vscode.extensions.getExtension<LanefoldExtensionApi>('EugeneGubenkov.lanefold-git');
  assert.ok(extension, 'extension is installed');
  const exports = extension.isActive ? extension.exports : await extension.activate();
  await exports.ready;
  return exports;
}

suite('Lanefold', () => {
  test('activates in a trusted git workspace and discovers the repository', async () => {
    const { testing } = await api();
    assert.ok(testing, 'test hooks are exported in test mode');
    const repos = await waitFor(() =>
      testing.repositories().length > 0 ? testing.repositories() : undefined,
    );
    assert.ok(
      repos.some((root) => root.endsWith('aurora')),
      `found ${repos.join(', ')}`,
    );
  });

  // Before any test opens the panel: the command opens it, and must not be lost while it loads.
  test("a file's history asked for before the panel opened shows in the panel it opens", async () => {
    const { testing } = await api();
    const repo = await waitFor(() => testing!.repositories().find((root) => root.endsWith('aurora')));
    assert.equal(testing!.readyWebviews(), 0, 'no Lanefold view has opened yet');
    const document = await vscode.workspace.openTextDocument(join(repo, 'src', 'forecast.ts'));
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('lanefold.fileHistory');
    // The webview loads the view: git log of the file.
    await waitFor(() =>
      testing!.consoleHistory().some((entry) => {
        const paths = entry.args.indexOf('--');
        return entry.args.includes('log') && paths >= 0 && entry.args.includes('src/forecast.ts', paths);
      }),
    );
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  test('opens the panel and the webview connects over RPC', async () => {
    const { testing } = await api();
    await vscode.commands.executeCommand('lanefold.open');
    await waitFor(() => testing!.readyWebviews() > 0);
    const theme = await testing!.captureTheme();
    assert.ok(Object.keys(theme.variables).length > 100, 'VS Code injected its theme variables');
    assert.match(theme.bodyClass, /vscode-(dark|light|high-contrast)/);
    // The webview loaded the repository state through the backend.
    await waitFor(() => testing!.consoleHistory().some((entry) => entry.args.includes('symbolic-ref')));
  });

  test('registers every command it contributes', async () => {
    await api();
    const extension = vscode.extensions.getExtension('EugeneGubenkov.lanefold-git')!;
    const declared = (extension.packageJSON as { contributes: { commands: { command: string }[] } })
      .contributes.commands;
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = declared.map((entry) => entry.command).filter((command) => !registered.has(command));
    assert.deepEqual(missing, []);
  });

  test('stages, unstages and pops a stash from the Command Palette, in the view in use', async () => {
    const { testing } = await api();
    const repo = await waitFor(() => testing!.repositories().find((root) => root.endsWith('aurora')));
    const git = gitIn(repo);
    // Whether a stash is left. Not `git stash list`: it checks that refs/stash exists, then reads
    // it in a second git process, and fails (“bad revision 'refs/stash'”) when the pop drops the
    // last stash in between, which slow process starts (Windows) make likely.
    const stashed = () => git('for-each-ref', 'refs/stash') !== '';
    // As the demo repository starts: NOTES.md staged (a new file), src/dashboard.css modified.
    const before = git('status', '--porcelain');
    assert.equal(before, 'A  NOTES.md\n M src/dashboard.css\n');
    await vscode.commands.executeCommand('lanefold.open');
    await waitFor(() => testing!.readyWebviews() > 0);
    try {
      await runUntil(
        'lanefold.stageAll',
        () => git('status', '--porcelain') === 'A  NOTES.md\nM  src/dashboard.css\n',
      );
      await runUntil(
        'lanefold.unstageAll',
        () => git('status', '--porcelain') === ' M src/dashboard.css\n?? NOTES.md\n',
      );
      git('add', 'NOTES.md');

      // With one stash there is no picker: it comes back, staged as it was, and leaves the list.
      // (A stash is a commit: it needs an identity, which the machine may not have.)
      const me = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
      git(...me, 'stash', 'push', '-q', '-m', 'From the test');
      assert.equal(git('status', '--porcelain'), '');
      await runUntil('lanefold.stashPop', () => git('status', '--porcelain') === before);
      await waitFor(() => !stashed());
    } finally {
      if (stashed()) git('stash', 'pop', '-q', '--index');
      git('restore', '--staged', 'src/dashboard.css');
      git('add', 'NOTES.md');
    }
    assert.equal(git('status', '--porcelain'), before);
  });

  test('line history opens a view of the commits that changed the selected lines', async () => {
    const { testing } = await api();
    const repo = await waitFor(() => testing!.repositories().find((root) => root.endsWith('aurora')));
    const document = await vscode.workspace.openTextDocument(join(repo, 'src', 'forecast.ts'));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 4, 0);
    await vscode.commands.executeCommand('lanefold.lineHistory');
    // The webview loads the view: git log -L over the selected lines (1–4).
    await waitFor(() =>
      testing!.consoleHistory().some((entry) => entry.args.some((arg) => arg === '-L1,4:src/forecast.ts')),
    );
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  test('copies a permalink to the selected lines, as of the newest commit a remote has', async () => {
    const { testing } = await api();
    const repo = await waitFor(() => testing!.repositories().find((root) => root.endsWith('aurora')));
    const git = (...args: string[]) => gitIn(repo)(...args).trim();
    const url = git('remote', 'get-url', 'origin');
    git('remote', 'set-url', 'origin', 'git@github.com:acme/aurora.git');
    try {
      // main has a commit origin has not: the link is at origin/main, where the lines are the same.
      const pushed = git('rev-parse', 'origin/main');
      const document = await vscode.workspace.openTextDocument(join(repo, 'src', 'forecast.ts'));
      const editor = await vscode.window.showTextDocument(document);
      editor.selection = new vscode.Selection(1, 0, 3, 0);
      await vscode.env.clipboard.writeText('');
      await vscode.commands.executeCommand('lanefold.links.copy');
      assert.equal(
        await waitFor(async () => (await vscode.env.clipboard.readText()) || undefined),
        `https://github.com/acme/aurora/blob/${pushed}/src/forecast.ts#L2-L3`,
      );
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    } finally {
      git('remote', 'set-url', 'origin', url);
    }
  });

  test('pops a view out into an editor tab, titled after the view it shows', async () => {
    const { testing } = await api();
    const before = testing!.readyWebviews();
    await vscode.commands.executeCommand('lanefold.openInEditor');
    await waitFor(() => testing!.readyWebviews() > before);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(tab?.input instanceof vscode.TabInputWebview);
    assert.ok((tab.input as vscode.TabInputWebview).viewType.endsWith('lanefold.editor'));
    // "Lanefold" until the webview names the view it shows.
    const title = await waitFor(() => {
      const label = vscode.window.tabGroups.activeTabGroup.activeTab?.label;
      return label !== 'Lanefold' && label;
    });
    assert.ok(title.length > 0);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  test('commands go to the Lanefold view in use: an editor tab rather than the panel', async () => {
    const { testing } = await api();
    const lanefoldTab = () => {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return input instanceof vscode.TabInputWebview && input.viewType.endsWith('lanefold.editor');
    };
    // Only the editor tab is on screen.
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await vscode.commands.executeCommand('lanefold.openInEditor');
    await waitFor(() => testing!.viewInUse() === 'editor');
    // Open, and a command that shows something, stay in it: the panel does not come up.
    await vscode.commands.executeCommand('lanefold.open');
    await vscode.commands.executeCommand('lanefold.showStatistics');
    await vscode.commands.executeCommand('lanefold.showStashes');
    await vscode.commands.executeCommand('lanefold.showReflog');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(testing!.viewInUse(), 'editor');
    assert.ok(lanefoldTab(), 'the Lanefold tab is still in front');

    // Behind another editor, it is the view used last (or none, if it never had focus here).
    const repo = testing!.repositories().find((root) => root.endsWith('aurora'))!;
    await vscode.window.showTextDocument(vscode.Uri.file(join(repo, 'README.md')), { preview: false });
    await waitFor(() => !lanefoldTab());
    if (testing!.viewInUse() === 'editor') {
      await vscode.commands.executeCommand('lanefold.open');
      await waitFor(lanefoldTab);
    }

    // Closed, the panel is where commands go again.
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('lanefold.open');
    await waitFor(() => testing!.viewInUse() === 'panel');
  });

  /**
   * With LANEFOLD_SCREENSHOTS=<dir>, saves what the (virtual) screen shows, `settleMs` after what
   * just changed (annotations, an editor) for it to render. Without it, does nothing.
   */
  async function screenshot(name: string, settleMs = 0): Promise<void> {
    const target = process.env.LANEFOLD_SCREENSHOTS;
    if (!target) return;
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    mkdirSync(target, { recursive: true });
    // Test-run noise (running as root, extensions disabled) and the chat sidebar stay out.
    await vscode.commands.executeCommand('notifications.clearAll');
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    await new Promise((resolve) => setTimeout(resolve, 400));
    try {
      execFileSync('import', ['-window', 'root', join(target, `${name}.png`)]);
    } catch {
      // No X screenshot tool here; the assertions are what matter.
    }
  }

  test('annotates a file with blame and steps back through a line’s history', async () => {
    const { testing } = await api();
    await waitFor(() => testing!.repositories().length > 0);
    const folder = vscode.workspace.workspaceFolders![0]!.uri;
    const file = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder, 'src', 'forecast.ts'));
    await vscode.window.showTextDocument(file, { preview: false });
    await vscode.commands.executeCommand('lanefold.blame.show');
    const blame = await waitFor(() => testing!.blame(file.uri.toString()));
    // VS Code counts the empty line after a final newline; git does not.
    assert.ok(blame.lines === file.lineCount || blame.lines === file.lineCount - 1);
    const line = blame.summaries.indexOf('Polish dashboard layout');
    assert.ok(line >= 0, `a line from "Polish dashboard layout": ${blame.summaries.join(' | ')}`);
    await screenshot('blame-file', 1000);
    if (process.env.LANEFOLD_SCREENSHOTS) {
      // The hover over the annotation (it sits before the first character of the line).
      const editor = vscode.window.activeTextEditor!;
      editor.selection = new vscode.Selection(line, 0, line, 0);
      editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenter);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await vscode.commands.executeCommand('editor.action.showHover');
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await screenshot('blame-hover');
      await vscode.commands.executeCommand('editor.action.hideHover');
    }

    // The file as it was before that commit, at the same line, annotated too: there the line
    // still comes from the commit that wrote the function.
    await vscode.commands.executeCommand('lanefold.blame.annotatePrevious', {
      uri: file.uri.toString(),
      line,
    });
    const previous = await waitFor(() => {
      const editor = vscode.window.activeTextEditor;
      return editor?.document.uri.scheme === 'lanefold' ? editor : undefined;
    });
    assert.match(previous.document.uri.query, /"rev":"[0-9a-f]{40}"/);
    const before = await waitFor(() => testing!.blame(previous.document.uri.toString()));
    assert.equal(before.summaries[previous.selection.active.line], 'Add forecast API client');
    await screenshot('blame-previous', 1000);

    await vscode.commands.executeCommand('lanefold.blame.back');
    await waitFor(() => vscode.window.activeTextEditor?.document.uri.toString() === file.uri.toString());
    assert.equal(vscode.window.activeTextEditor!.selection.active.line, line);
    await vscode.commands.executeCommand('lanefold.blame.hide');
    await waitFor(() => !testing!.blame(file.uri.toString()));
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('blame annotations stay out of a diff’s changed side, where removed lines would sit beside them', async () => {
    const { testing } = await api();
    const root = await waitFor(() => testing!.repositories().find((repo) => repo.endsWith('aurora')));
    const git = gitIn(root);
    const relative = 'src/forecast.ts';
    const file = await vscode.workspace.openTextDocument(vscode.Uri.file(join(root, relative)));
    await vscode.window.showTextDocument(file, { preview: false });
    await vscode.commands.executeCommand('lanefold.blame.show');
    const annotated = (editors: number) => () => testing!.blame(file.uri.toString())?.editors === editors;
    await waitFor(annotated(1));
    // The file since the commit before its last change: the working tree file is the changed side.
    const before = git('log', '-2', '--format=%H', '--', relative).trim().split('\n')[1]!;
    const left = vscode.Uri.file(join(root, relative)).with({
      scheme: 'lanefold',
      query: JSON.stringify({ repo: root, rev: before, path: relative, ref: before.slice(0, 8) }),
    });
    try {
      await vscode.commands.executeCommand('vscode.diff', left, file.uri, 'forecast.ts (changes)');
      // Still annotated (for the status bar and Annotate Previous Revision), with no column on show.
      await waitFor(annotated(0));
      assert.ok(testing!.blame(file.uri.toString())!.lines > 0);
      await screenshot('blame-diff', 1000);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await waitFor(annotated(1));

      // A multi-file diff keeps it out too.
      await vscode.commands.executeCommand('vscode.changes', 'Changes', [[file.uri, left, file.uri]]);
      await waitFor(annotated(0));
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      // Back in the file's own editor, the column is back.
      await waitFor(annotated(1));
    } finally {
      await vscode.commands.executeCommand('lanefold.blame.hide');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  test('a diff against the index follows the index: staging updates the open document', async () => {
    const { testing } = await api();
    const root = await waitFor(() => testing!.repositories().find((repo) => repo.endsWith('aurora')));
    const git = gitIn(root);
    const relative = 'README.md';
    const original = git('show', `:${relative}`);
    const uri = vscode.Uri.file(join(root, relative)).with({
      scheme: 'lanefold',
      query: JSON.stringify({ repo: root, rev: 'INDEX', path: relative, ref: 'Index' }),
    });
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: false });
    assert.equal(document.getText(), original);
    try {
      writeFileSync(join(root, relative), `${original}Staged from the test.\n`);
      git('add', relative);
      await waitFor(() => document.getText().includes('Staged from the test.'));
    } finally {
      writeFileSync(join(root, relative), original);
      git('add', relative);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  test('stop tracking a file from the Explorer opens its review: nothing runs before it', async () => {
    const { testing } = await api();
    const repo = await waitFor(() => testing!.repositories().find((root) => root.endsWith('aurora')));
    const git = (...args: string[]) => gitIn(repo)(...args).trim();
    await vscode.commands.executeCommand(
      'lanefold.stopTracking',
      vscode.Uri.file(join(repo, 'src', 'forecast.ts')),
    );
    // The review plans it: git is asked what is tracked there.
    await waitFor(() =>
      testing!
        .consoleHistory()
        .some((entry) => entry.args.includes('ls-files') && entry.args.includes('src/forecast.ts')),
    );
    assert.equal(git('ls-files', '--', 'src/forecast.ts'), 'src/forecast.ts');
    assert.ok(!testing!.consoleHistory().some((entry) => entry.args[0] === 'rm'));
  });

  test('Complete Merge in the merge editor Lanefold opens saves the file and stages it', async () => {
    const { testing } = await api();
    const root = await waitFor(() => testing!.repositories().find((repo) => repo.endsWith('aurora')));
    const git = gitIn(root);
    const relative = 'README.md';
    const before = git('show', `:${relative}`);
    const blob = (text: string) =>
      execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], {
        encoding: 'utf8',
        input: text,
      }).trim();
    const [same, theirs] = [blob(before), blob(`${before}From the other side.\n`)];
    const unmerged = () => git('ls-files', '--unmerged', '--', relative).trim();
    try {
      // A conflict without a merge: the other side alone changed the file, so nothing is left to choose.
      execFileSync('git', ['-C', root, 'update-index', '--index-info'], {
        input: [
          `0 ${'0'.repeat(40)}\t${relative}`,
          ...[same, same, theirs].map((oid, at) => `100644 ${oid} ${at + 1}\t${relative}`),
          '',
        ].join('\n'),
      });
      // As git leaves the file: with its markers, the merge editor merges what it can.
      writeFileSync(
        join(root, relative),
        `${before}<<<<<<< HEAD\n=======\nFrom the other side.\n>>>>>>> other\n`,
      );
      // The tests before had the file open. Opened with that copy, the merge editor would take the
      // markers that arrive afterwards for its result, and save them (seen on macOS).
      const result = await vscode.workspace.openTextDocument(join(root, relative));
      await waitFor(() => result.getText().includes('<<<<<<<'));
      await vscode.commands.executeCommand('git.refresh');
      const label = (title: string) => ({ title, detail: undefined });
      const platform = new VscodePlatform({
        asAbsolutePath: (path: string) => path,
      } as unknown as vscode.ExtensionContext);
      const opened = await platform.openMergeEditor({
        repo: { root } as Repository,
        path: relative,
        current: label('main'),
        incoming: label('other'),
        hasBase: true,
      });
      assert.ok(opened, 'this VS Code has a merge editor');
      // (A text merge, which the types do not have.)
      const base = await waitFor(
        () =>
          (vscode.window.tabGroups.activeTabGroup.activeTab?.input as { base?: vscode.Uri } | undefined)
            ?.base,
      );
      // What the Git extension asks of the merge editors it shows its button in.
      assert.equal(base.scheme, 'git');
      assert.equal((await vscode.workspace.openTextDocument(base)).getText(), before);
      // The editor merges what it can once it has loaded.
      await waitFor(() => !result.getText().includes('<<<<<<<'));
      await waitFor(async () => {
        await vscode.commands.executeCommand('git.acceptMerge');
        return unmerged() === '';
      });
      assert.equal(git('show', `:${relative}`), `${before}From the other side.\n`);
    } finally {
      git('checkout', 'HEAD', '--', relative);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  test('a commit’s change to a file opens as a patch, made to compare with another commit’s', async () => {
    const { testing } = await api();
    const root = await waitFor(() => testing!.repositories().find((repo) => repo.endsWith('aurora')));
    const git = gitIn(root);
    const relative = 'README.md';
    const sha = git('log', '-1', '--format=%H', '--', relative).trim();
    // As a comparison of a rewrite opens it: named after the file, as a diff.
    const uri = vscode.Uri.file(join(root, `${relative}.diff`)).with({
      scheme: 'lanefold',
      query: JSON.stringify({ repo: root, rev: sha, path: relative, ref: sha.slice(0, 8), patch: true }),
    });
    const document = await vscode.workspace.openTextDocument(uri);
    try {
      assert.equal(document.languageId, 'diff');
      const text = document.getText();
      assert.ok(text.startsWith(`diff --git a/${relative} b/${relative}\n`), text);
      // Without what a rebase changes: the contents' hashes, and where in the file the hunks are.
      assert.doesNotMatch(text, /^index /m);
      assert.match(text, /^@@(?: |$)/m);
      assert.doesNotMatch(text, /^@@ -\d/m);
      assert.match(text, /^[+-]/m);
      // Another file of the repository: the commit does not change it.
      const other = vscode.Uri.file(join(root, 'no-such-file.diff')).with({
        scheme: 'lanefold',
        query: JSON.stringify({ repo: root, rev: sha, path: 'no-such-file', patch: true }),
      });
      assert.equal((await vscode.workspace.openTextDocument(other)).getText(), '');
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  test('View options write to the user settings, and see what the workspace decides', async () => {
    const { testing } = await api();
    const root = await waitFor(() => testing!.repositories().find((repo) => repo.endsWith('aurora')));
    const platform = new VscodePlatform({
      asAbsolutePath: (path: string) => path,
    } as unknown as vscode.ExtensionContext);
    const config = () => vscode.workspace.getConfiguration('lanefold');
    let told: Settings | undefined;
    const listening = platform.onDidChangeSettings((settings) => (told = settings));
    try {
      await platform.writeSetting('density', 'compact');
      assert.equal(config().inspect('graph.density')?.globalValue, 'compact');
      await waitFor(() => told?.density === 'compact');
      // What is as it comes takes no line in the settings.
      await platform.writeSetting('density', 'comfortable');
      assert.equal(config().inspect('graph.density')?.globalValue, undefined);
      await waitFor(() => told?.density === 'comfortable');
      assert.deepEqual(platform.getSettings().ofWorkspace, []);

      await config().update('dateFormat', 'absolute', vscode.ConfigurationTarget.Workspace);
      await waitFor(() => told?.ofWorkspace.join() === 'dateFormat');
      assert.equal(told?.dateFormat, 'absolute');
    } finally {
      listening.dispose();
      await config().update('dateFormat', undefined, vscode.ConfigurationTarget.Workspace);
      rmSync(join(root, '.vscode'), { recursive: true, force: true });
    }
  });

  // Writes the exact theme variables VS Code injects into webviews, so the browser harness
  // (Playwright e2e, screenshots) renders with real themes. Run with LANEFOLD_CAPTURE_THEMES=<dir>.
  test('captures harness theme snapshots', async function () {
    const target = process.env.LANEFOLD_CAPTURE_THEMES;
    if (!target) this.skip();
    this.timeout(120_000);
    const { testing } = await api();
    await vscode.commands.executeCommand('lanefold.open');
    await waitFor(() => testing!.readyWebviews() > 0);
    const themes: Record<string, string> = {
      'dark-modern': 'Default Dark Modern',
      'light-modern': 'Default Light Modern',
      'dark-hc': 'Default High Contrast',
      'light-hc': 'Default High Contrast Light',
      'dark-2026': 'Dark 2026',
      'light-plus': 'Light+',
      'solarized-light': 'Solarized Light',
    };
    const config = vscode.workspace.getConfiguration('workbench');
    mkdirSync(target!, { recursive: true });
    for (const [file, themeName] of Object.entries(themes)) {
      await config.update('colorTheme', themeName, vscode.ConfigurationTarget.Global);
      const snapshot = await waitFor(async () => {
        const captured = await testing!.captureTheme();
        const background = captured.variables['--vscode-editor-background'];
        // Wait until the webview reflects the new theme.
        return captured.themeKind && background ? captured : undefined;
      });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const settled = await testing!.captureTheme();
      writeFileSync(join(target!, `${file}.json`), JSON.stringify({ ...settled, themeName }, null, 2) + '\n');
      assert.ok(Object.keys(snapshot.variables).length > 100);
    }
    await config.update('colorTheme', undefined, vscode.ConfigurationTarget.Global);
  });
});
