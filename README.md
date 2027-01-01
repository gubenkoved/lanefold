# Lanefold

A Git client for VS Code built around the commit graph. Lanefold shows the git commands of every
operation before it runs, can undo every change it makes, and lets you edit history by dragging
commits.

[Install Lanefold from the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=EugeneGubenkov.lanefold-git)

![Lanefold in VS Code: the commit graph beside the branches pane, and a hunk of the uncommitted changes ready to stage](https://gist.githubusercontent.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861/raw/hero-2.1.3.png)

## Edit history by hand

Reorder, squash, fix up, reword, drop and split commits in an interactive rebase editor, with the
mouse or the keyboard. Every arrangement is tried first: the editor says whether it applies cleanly
or where it would conflict, before anything runs.

![Five commits tidied into three: a "wip" commit fixed up with F, a typo fix dropped onto the commit it fixes, a better message, then Apply](https://gist.githubusercontent.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861/raw/history-editor-2.1.3.gif)

## Review first, undo after

Before an operation runs, its review shows the git commands with every flag explained, the refs
that move, the commits left behind and the conflicts to expect. Afterwards, Undo puts everything
back, rebases and hard resets included, and uncommitted work is saved first.

![A hard reset reviewed (what it leaves behind and discards, and the command), run, then undone: the commits and the uncommitted changes come back](https://gist.githubusercontent.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861/raw/review-undo-2.1.3.gif)

## Drag and drop

Drop a branch onto another to merge or rebase it, commits onto HEAD to cherry-pick them, and staged
changes onto an earlier commit to amend it.

![Staged changes dropped onto an earlier commit amend it, after a review; then a branch dropped onto main merges it](https://gist.githubusercontent.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861/raw/drag-drop-2.1.3.gif)

## Everything else

- **History**: a graph that stays fast with millions of commits; file and line history, following
  renames; search by author, path, message, date or the text a commit added or removed; blame with
  an age heat bar; statistics.
- **Changes**: stage and discard hunks or single lines; commit, amend and sign off; stashes; clean
  the working tree, with Undo.
- **Branches and remotes**: a branches pane with folders and favorites, to act on one branch,
  several or a whole folder; a Branches view that finds one among thousands by name, age, author or
  merged state; choose which branches a remote's fetches bring; fetch, pull and push with results in
  plain words, force pushes always with `--force-with-lease`; unpushed tags; cleanup after merged
  pull requests.
- **Rewrites**: rebase from any commit (`--onto`) with a suggested start, keep merges
  (`--rebase-merges`), run the tests after each commit (`--exec`), and compare a branch with what it
  was before (`git range-diff`).
- **Recovery and tools**: the reflog in plain words, lost commits found again, visual bisect,
  worktrees, submodules, patches, and a Git Console that runs any git command with Undo.
- **Code hosts**: commits, branches and files open on GitHub, GitLab, Bitbucket, Azure DevOps,
  Gitea and Forgejo, and the selected lines get permalinks.

Lanefold follows your VS Code theme, high contrast included, and works entirely from the keyboard.
The [feature guide](docs/features.md) covers it all, with the keyboard shortcuts and settings.

## Getting started

Lanefold needs VS Code 1.100 or later and git 2.30 or later. Conflict prediction needs git 2.40 or
later.

Open it with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd> (<kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd>
on macOS) or run **Lanefold: Open** from the Command Palette, where every command is under
**Lanefold:**. It lives in the bottom panel; **Lanefold: Open in Editor Tab** gives it a full-size
tab. Its settings are under **Lanefold** in the Settings editor.

## Contributing

Building, testing and how Lanefold is put together: [CONTRIBUTING.md](CONTRIBUTING.md). Bugs and
ideas are welcome as [issues](https://github.com/gubenkoved/lanefold/issues).

## License

[MIT](LICENSE)
