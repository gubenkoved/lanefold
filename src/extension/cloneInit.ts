import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { validateRefName } from '../core/git/args';
import { GitError } from '../core/git/errors';
import type { GitRunner } from '../core/git/runner';
import {
  CLONE_CHOICES,
  cloneArgs,
  cloneFolderName,
  cloneOptions,
  failureReason,
  parseRemoteBranches,
  remoteBranchesArgs,
  type CloneOptions,
} from '../core/repo/clone';
import { redactCredentials } from '../shared/shell';

function describe(error: unknown): string {
  if (error instanceof GitError) {
    const line = error.stderr
      .split('\n')
      .map((text) => text.replace(/^(fatal|error): /, '').trim())
      .filter(Boolean)
      .at(-1);
    return line ?? error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Why git could not do it, in a few words, for a message that goes on to say what happens next. */
function reason(error: unknown): string {
  const fatal = error instanceof GitError ? failureReason(error.stderr) : undefined;
  return fatal ?? redactCredentials(describe(error));
}

/**
 * Asks which branch of the repository at `url` to clone: one of those it has, as git lists them
 * (cancellable; credentials are asked for as the clone asks for them), or, when they cannot be
 * listed, one typed by name. Undefined if dismissed or cancelled.
 */
async function pickRemoteBranch(runner: GitRunner, url: string): Promise<string | undefined> {
  const listed = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Reading the branches of ${redactCredentials(url)}…`,
      cancellable: true,
    },
    async (_progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      try {
        // From a folder that is no repository: only the URL says where to look.
        const { stdout } = await runner.run({
          cwd: tmpdir(),
          args: remoteBranchesArgs(url),
          signal: controller.signal,
          readOnly: true,
          label: 'List remote branches',
        });
        return { branches: parseRemoteBranches(stdout) };
      } catch (error) {
        return controller.signal.aborted ? undefined : { branches: [], problem: reason(error) };
      }
    },
  );
  if (!listed) return undefined;
  const title = 'Clone only one branch';
  if (listed.branches.length > 0) {
    const picked = await vscode.window.showQuickPick(
      listed.branches.map((branch) => ({ label: `$(git-branch) ${branch}`, branch })),
      { title, placeHolder: 'The branch to clone', ignoreFocusOut: true },
    );
    return picked?.branch;
  }
  const name = await vscode.window.showInputBox({
    title,
    prompt: listed.problem
      ? `Its branches could not be listed (${listed.problem}). Type the name of the branch to clone.`
      : 'No branch was found there. Type the name of the branch to clone.',
    placeHolder: 'main',
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? validateRefName(value.trim()) : 'Enter the branch to clone'),
  });
  return name?.trim() || undefined;
}

/**
 * The Options step of a clone: what to bring along or leave out, none of it chosen to begin with
 * (Enter then clones as git does by default), then the branch for “Only one branch…”. Undefined
 * if dismissed.
 */
async function pickCloneOptions(runner: GitRunner, url: string): Promise<CloneOptions | undefined> {
  const ticked = await vscode.window.showQuickPick(
    CLONE_CHOICES.map((choice) => ({
      id: choice.id,
      label: choice.label,
      description: choice.flags,
      detail: choice.detail,
    })),
    {
      title: 'Clone a repository: options',
      placeHolder: 'Tick any that apply and press Enter (none is needed)',
      canPickMany: true,
      ignoreFocusOut: true,
    },
  );
  if (!ticked) return undefined;
  const ids = ticked.map((item) => item.id);
  if (!ids.includes('branch')) return cloneOptions(ids);
  const branch = await pickRemoteBranch(runner, url);
  return branch === undefined ? undefined : cloneOptions(ids, branch);
}

/**
 * Asks for a URL, the clone's options and a parent folder, clones (cancellable), then offers to
 * open the result.
 */
export async function cloneRepository(runner: GitRunner | undefined): Promise<void> {
  if (!runner) {
    void vscode.window.showErrorMessage(
      'Lanefold could not find git: install it or set "lanefold.git.path".',
    );
    return;
  }
  const url = (
    await vscode.window.showInputBox({
      title: 'Clone a repository',
      prompt: 'The URL (or path) of the repository to clone',
      placeHolder: 'https://github.com/owner/repository.git',
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : 'Enter the repository to clone'),
    })
  )?.trim();
  if (!url) return;
  const options = await pickCloneOptions(runner, url);
  if (!options) return;
  const [parent] =
    (await vscode.window.showOpenDialog({
      title: 'Clone into which folder?',
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Clone here',
    })) ?? [];
  if (!parent) return;
  const name = cloneFolderName(url);
  let target = path.join(parent.fsPath, name);
  for (let n = 2; existsSync(target); n++) target = path.join(parent.fsPath, `${name}-${n}`);

  const outcome = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Cloning ${redactCredentials(url)}…`,
      cancellable: true,
    },
    async (_progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      try {
        await runner.run({
          cwd: parent.fsPath,
          args: cloneArgs(url, target, options),
          signal: controller.signal,
          label: 'Clone',
        });
        return { cloned: true };
      } catch (error) {
        if (controller.signal.aborted) return undefined;
        // A submodule that cannot be cloned fails the command, but the repository itself is there.
        if (options.submodules && existsSync(path.join(target, '.git')))
          return { cloned: true, withoutSubmodules: reason(error) };
        // Otherwise git removes the folder it created when a clone fails.
        void vscode.window.showErrorMessage(`Clone failed: ${describe(error)}`);
        return undefined;
      }
    },
  );
  if (!outcome) return;
  const actions = ['Open', 'Open in New Window', 'Add to Workspace'] as const;
  const choice = outcome.withoutSubmodules
    ? await vscode.window.showWarningMessage(
        `Cloned into ${target}, but not all of its submodules: ${outcome.withoutSubmodules}`,
        ...actions,
      )
    : await vscode.window.showInformationMessage(`Cloned into ${target}.`, ...actions);
  const uri = vscode.Uri.file(target);
  if (choice === 'Open') await vscode.commands.executeCommand('vscode.openFolder', uri);
  else if (choice === 'Open in New Window')
    await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
  else if (choice === 'Add to Workspace')
    vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri });
}

/** Creates a repository in a workspace folder (or one the person picks), then opens it. */
export async function initRepository(
  runner: GitRunner | undefined,
  open: (folder: string) => Promise<unknown>,
): Promise<void> {
  if (!runner) {
    void vscode.window.showErrorMessage(
      'Lanefold could not find git: install it or set "lanefold.git.path".',
    );
    return;
  }
  const folders = vscode.workspace.workspaceFolders ?? [];
  const OTHER = 'Choose another folder…';
  let target: string | undefined;
  if (folders.length > 0) {
    const items: vscode.QuickPickItem[] = [
      ...folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath })),
      { label: OTHER },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Initialize a repository in…' });
    if (!pick) return;
    target = pick.label === OTHER ? undefined : pick.description;
  }
  if (!target) {
    const [chosen] =
      (await vscode.window.showOpenDialog({
        title: 'Initialize a repository in which folder?',
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Initialize',
      })) ?? [];
    if (!chosen) return;
    target = chosen.fsPath;
  }
  if (existsSync(path.join(target, '.git'))) {
    void vscode.window.showInformationMessage(`${target} is already a git repository.`);
    await open(target);
    return;
  }
  try {
    await runner.run({ cwd: target, args: ['init'], label: 'Initialize repository' });
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not initialize a repository: ${describe(error)}`);
    return;
  }
  await open(target);
  void vscode.window.showInformationMessage(`Initialized a git repository in ${target}.`);
}
