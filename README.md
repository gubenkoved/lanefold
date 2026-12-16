# Lanefold

Lanefold is a Git client for VS Code built around the commit graph. You browse history, run
operations, edit commits and review changes from the graph. Before an operation runs, Lanefold
shows the git commands it will use, and every change it makes to the repository can be undone.

![Lanefold in VS Code: the commit graph with the branches pane, and uncommitted changes staged hunk by hunk](https://gist.githubusercontent.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861/raw/screenshot.png)

## Features

### History

- A commit graph that streams history from git and stays responsive with millions of commits.
  Its author, date and hash columns can be switched off and moved: right-click or drag a column
  heading. Two more columns are off until you switch them on: the files each commit added, changed
  and removed, and its lines added and removed. git is asked for them only while they show, and
  only for the commits in view. In a narrow panel the graph makes room for the messages: its lanes
  close up, the counts and the hash go first, then the author shows as an avatar and the date in
  short.
- Views as tabs: all branches, the current branch, local branches or the branches you choose;
  file, folder and line history; comparisons between two refs (their difference, or commit by
  commit as a rewrite); stashes, the reflog of HEAD or of any branch, and statistics.
- A file's history follows the file across renames: it goes on under the names the file had
  before, in one connected graph, and its label says how many there were. Follow renames in View
  options keeps a tab to the one name.
- Details for one commit, two commits or a selection, with changed files that open in VS Code's
  diff editor; a file's menu opens it as it is now, in the working tree, too. A commit's details
  list the branches and tags that contain it. A long message folds where it would push the files
  out of view; **Show N more lines** unfolds it, and every long message after it, until **Show
  less**.
- Select two or more commits and choose **Selected changes** or **Compare**. Under **Selected
  changes**, **Combined** shows the net change along a first-parent chain, including the oldest
  commit. **Individual edits** groups each commit’s changes by file, even when they cancel out.
  **Compare** shows the difference between two snapshots, directly or since their common ancestor.
- A commit's details switch between the files it changed and all its files: a folder tree as of
  that commit, read one folder at a time, with a box that finds files by name anywhere in it. Any
  file opens as it was then or as it is now, and can be compared with the working tree or restored.
- A tag says what it is: resting on its pill in the graph, or on its row in the branches pane,
  shows who tagged, when, and the message. A commit's details tell the same of the tags at it; a
  lightweight tag says that it is one.
- A branch's pill says how the branch stands: resting on it shows the upstream it tracks and the
  commits to push or pull, or that it is local only or its upstream is gone; a remote branch's
  names the local branches that track it. The cards in the graph stay while the pointer is on
  them, to be read or have their text selected, and one shows at a time.
- A signed commit's details say what its signature is worth: whose it is, that its key is not
  trusted here, has expired or was revoked, that it is bad, or why it cannot be checked. git
  checks it (GnuPG or SSH) for the selected commit only; a signed tag is checked the same way.
- Search by text, author (`@name`), hash (`#1a2b3c`), path (`file:`), message (`message:`) and
  date (`after:`, `before:`), and for the commits that added or removed a text (`changed:`). A
  switch in the search box reads the search as regular expressions. Matches are highlighted, or
  the graph is filtered down to them.
- Blame annotations with an age heat bar (their width and how they name authors and dates are
  settings), and history for a file or a range of lines.
- The history of every open repository in one graph.

### Operations

- Checkout, branches, tags, reset, revert, cherry-pick, merge and rebase, from menus or by
  dragging commits, branches and tags in the graph.
- A review before each operation: the git commands with an explanation of every flag, the refs
  that move, commits that would be left behind, and conflicts predicted with `git merge-tree`
  without touching the working tree.
- Undo and Redo for every operation that changes the repository, rebases included. Uncommitted
  work that an operation could lose is saved first and restored exactly.
- Uncommitted changes that are in the way of a checkout, revert or cherry-pick can be carried
  over.
- A merge, cherry-pick or revert can stop before committing, which leaves the result staged to
  look over or adjust. A merge then waits to be concluded or aborted, from the banner or the
  commit box; a cherry-pick or revert leaves the changes of all its commits staged with nothing in
  progress, and Undo takes them out again.
- The rarer choices of a merge sit under More options: stopping before the commit, and whose
  lines to keep where both sides changed the same ones, named by their branches. Histories with
  no commit in common are merged when told to (`--allow-unrelated-histories`): the review offers
  that only when it is what stops the merge.
- An action chosen from a menu with <kbd>Shift</kbd> held is reviewed first, even when it would
  run at once: that is where the options of a cherry-pick or revert of one commit are.
- Conflicts name both sides by branch, open in VS Code's merge editor, and are continued, skipped
  or aborted from a banner.

### History editing

- An interactive rebase editor in the graph: reorder, squash, fix up, reword, drop, stop to edit
  and split commits, with the keyboard or by drag and drop. A new message is written beside the
  result in a box that grows with it; drag the divider to give the result more or less room.
- A dry run of each arrangement that predicts conflicts and empty commits before anything runs.
- Rebase onto another branch in the same editor: the commits that branch lacks are listed to
  drop, squash or reorder before they are replayed. Those it already has as other commits start
  out dropped, which helps after an upstream was rewritten.
- A rebase can start after any commit, not only where the branch and its target part
  (`git rebase --onto`): the review lists the commits and names the branches the branch was built
  on, and the editor leaves older commits out or brings them back. This is how a branch stacked
  on another one is moved without replaying the commits that are not its own.
- Where to start is suggested from what git knows: a branch the branch was built on whose changes
  the target already has (a squash merge, say), the fork point of a target that was rewritten,
  or where another branch was before it was rewritten. When that is certain the rebase starts
  there, says why, and is always reviewed first; one click replays every commit instead.
- Merge commits do not stop a rebase. As git does, it replays the commits they brought in one
  after another, in a straight line, and the review says so before anything runs. A branch that
  merged its target is rebased onto it the same way. A plain rebase can keep the merge commits
  instead (`--rebase-merges`), and move other branches that point at its commits along with
  them (`--update-refs`); both start out as git is set to.
- A rebase can run a command after each commit (`git rebase --exec`), such as the tests: it
  stops where the command fails, and the banner runs it again once the commit is fixed (what was
  changed goes into that commit), or goes on without it there. With a command, a branch that
  already has its target is not moved: the command runs on its commits as they are.
- The rarer choices of a rebase sit under More options: whose lines to keep where both sides
  changed the same ones, named by their branches rather than as "ours" and "theirs"; how the
  commits are dated; and a sign-off on each of them.
- A rebase starts from the last one: the options chosen then are set again, and the review says
  which and forgets them when asked. The target can be changed in the review, where the
  branches something speaks for come first: the one rebased onto last time, the branch's
  upstream, the base VS Code or the GitHub CLI recorded for it, the branch it was created from,
  the main branch. Earlier commands are offered when one is typed, never run unasked.
- Amend any recent commit with the staged changes by dragging them onto it.
- Compare a branch with what it was before a rebase, a history edit, an amend or a force push,
  commit by commit (`git range-diff`): which commits are unchanged, which changed, which only got
  another message, which were dropped or added. A changed commit lists the files whose changes
  differ, and a file opens as the old commit's change to it against the new one's. Only each
  side's own commits are compared: after a rebase onto a newer target, the target's commits are
  not listed as added. It opens from Compare with before in the operation's toast, from a reflog
  entry, from a branch that is ahead of and behind its upstream, and from As a rewrite in any
  Compare tab.
- Split a commit by committing its changes in parts.

### Changes and commits

- Stage and unstage files, hunks or single lines in the details pane. A file's menu has what the
  buttons on its row do.
- Commit, amend and sign off from the commit form; drafts are kept per repository. More options
  skip the hooks, name another author, credit co-authors, allow an empty commit, or make an
  amended commit yours. When a hook refuses a commit, what it printed stays in view.
- Discard files, hunks or lines, with Undo.
- Ignore an untracked file, its folder or every file with its extension from the file's menu: for
  everyone (`.gitignore`) or only in this clone (`.git/info/exclude`).
- Stop tracking a file or folder that should not be in the repository (`git rm --cached`): it
  stays on disk, is added to `.gitignore` unless you say otherwise, and Undo tracks it again.
- Clean the working tree after a review that lists what goes: untracked files, ignored ones too,
  or only those. Undo brings untracked files back; ignored ones are gone for good, and the review
  says so first.
- Save, apply, pop and drop stashes, or start a branch from one (`git stash branch`): it begins at
  the commit the stash was made on, with its changes back there. Undo puts a stash back where it
  was on the list.

### Branches and remotes

- A branches pane with folders, remotes, tags, stashes, favorites and ahead/behind counts. Its
  checkboxes choose what the view shows: branches left out, or added to the current branch or to
  the ones chosen.
- Stashes show where they were made: the branches pane lists them with message, branch and age,
  and the commit a stash was made on carries a stash pill in the graph. Both have the stash's menu.
- Fetch, pull and push, with results in plain words. Force pushes, and deleting or renaming
  branches on a remote, always use `--force-with-lease`.
- A pull does what git is set to do: fast-forward only (`pull.ff=only`), or a rebase or a merge
  (`branch.<name>.rebase`, then `pull.rebase`). Its review names the setting and lets you choose
  otherwise. With none set, it moves a branch with no commits of its own forward, and reviews a
  rebase first for one that has some.
- Pull another remote branch into the current one from that branch's menu: fetched first, then
  merged or rebased, after a review that predicts the conflicts.
- Push a branch to another branch of a remote: one the push creates, or one that is there, which
  the review tells apart. The branch keeps its upstream unless you ask otherwise. Push only the
  commits up to one of them from that commit's menu; the newer ones stay local.
- Fetch in the background: once a repository's last fetch is `lanefold.fetch.interval` minutes
  old, its remotes are fetched again, without prompts, without a word, and never in the way of an
  operation in progress or under review. Remote branches only: tags come with a fetch you ask for.
- Delete branches locally, from their remote, or both at once; rename a branch here and on its
  remote; set, change or stop the upstream a branch tracks; fast-forward a branch without checking
  it out; push a branch to any remote; fetch and prune the remote branches deleted on the remote.
- Move a tag to another commit, by dragging it there or from its menu, after a review: an
  annotated tag is made again with its message, and Undo puts the old tag back. Fetch every tag
  of a remote (`git fetch --tags`) from the remote's menu or the Tags section's.
- See which tags you have not pushed. Lanefold checks remote tags after it fetches, pulls or
  pushes. It also checks all remotes when another tool updates `FETCH_HEAD`, including VS Code
  autofetch, even with `lanefold.fetch.interval` set to `0`. There is no separate tag timer.
  After a push in a terminal, use **Refresh** to check immediately. The check runs
  `git ls-remote --tags` without prompting or downloading tags.
- A tag gets ↑ on its pill and row only when every remote reports it missing. The Tags section
  counts these tags. A warning means a remote has a different tag of the same name. The tag card
  shows when it was checked and keeps the last result if a check fails. The menu offers Push
  or Delete according to the result, and Replace (a reviewed `--force-with-lease`) for a
  different tag.
- Clean up after merged pull requests: the branches whose upstream is gone are deleted all at
  once, after a review that lists each, and Undo brings them back.
- Add, edit and remove remotes. Credential prompts appear as VS Code input boxes.
- A status bar item with the checked-out branch and its commits to push and to pull. Click it to
  switch branches: recently used ones come first, each with its last commit and how far ahead or
  behind it is. While a merge, rebase, cherry-pick, revert, patch or bisect is stopped, it says
  so, with the number of conflicts.
- Switch Branch, Create Branch, Delete Branch, Delete Branches Whose Upstream Is Gone, Fetch,
  Pull, Push, Rebase, Rebase Interactively, Stash Changes, Stop Tracking, Clean Working Tree and
  Compare Branches from the Command Palette, reviewed and undoable like Lanefold's own buttons. Rebase opens the review, where the
  rebase is set up; Rebase Interactively opens the history editor. Their picker lists the
  suggested targets first, then recently used branches.
- Merge Branch, Cherry-Pick, Create Tag, Check Out, Commit, Stage All Changes, Unstage All
  Changes, Discard All Changes, Apply Stash, Pop Stash, Show Stashes and Show Reflog are commands
  too, for the Command Palette or for keys of your own (none has a default keybinding). Merge
  Branch picks a branch or a tag; Cherry-Pick picks a branch, then the commits the current branch
  lacks; Check Out takes a tag or a commit, and branches stay with Switch Branch. They are listed
  while a repository is open.

![The Switch Branch picker over the Lanefold graph, with recent branches first, and the branch in the status bar](https://gist.githubusercontent.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861/raw/switch-branch.png)

### Code hosts

- Lanefold reads which code host each remote is on: GitHub, GitLab, Bitbucket, Azure DevOps,
  Gitea and Forgejo, and self-hosted servers named after them. Remote URLs are read as git uses
  them, with `insteadOf` rewrites and SSH host aliases; other servers can be named in a setting.
- Pointing at a commit's hash in its details offers the commit there: open it, or copy its link.
  Menus open commits, comparisons, branches, tags and changed files.
- A link goes to a remote that has the commit; for a commit not pushed yet, Lanefold says so
  instead.
- Issue references (`#12`, GitLab's `!12`) and web addresses in commit messages are links, and
  so are references set up like GitHub's autolinks (`PROJ-12`).
- In the editor, Copy Permalink and Open on Remote link the selected lines as of the newest
  commit a remote has.

### More

- Statistics for a branch or the whole repository: activity over time, a weekday by hour punch
  card, contributors, the most changed files and folders, languages and line counts (for the
  latest 20,000 commits, or for every commit).
- Worktrees, submodules, visual bisect, patches, clone and init.
- A bisect can be decided by a command (`git bisect run`), typed when it starts or from its
  banner: it is run on each commit git checks out, and how it exits marks the commit good (0),
  skipped (125) or bad. The banner says how far it is and stops it, and what the command printed
  is in the Git Console.
- Clone Repository asks what to bring along: the submodules too, only the latest commit (the
  history can be fetched later), or only one branch, picked from the branches the remote has.
- Recovery: the reflog of HEAD or of any local or remote branch, in plain words, with the commits
  no branch holds any more marked as lost. Find lost commits… looks for what no reflog remembers
  either (dropped stashes, branches deleted long ago): a branch keeps a commit, and a dropped
  stash goes back on the stash list.
- The Git Console lists every git command Lanefold runs, with its output and timing, and runs the
  ones you type: the way to what Lanefold has no button for. A typed command gets a button's
  safety net: a snapshot first, then Undo and Redo for the branches, tags and files it changed (a
  command that only reads, such as `status` or `log`, just runs). There is no shell and no
  terminal behind it: pipes, redirection and file name patterns are refused with the reason, and
  where git would open an editor it stops and says what to do instead. **Lanefold: Run Git
  Command…** puts the cursor there.

Lanefold follows the VS Code theme, including high contrast, and works entirely from the
keyboard.

## Getting started

Lanefold needs VS Code 1.100 or later and git 2.30 or later. Conflict prediction needs git 2.40
or later.

Open it with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd> (<kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd>
on macOS) or run **Lanefold: Open** from the Command Palette. Every command is under
**Lanefold:** there.

Lanefold lives in the bottom panel, and **Lanefold: Open in Editor Tab** gives it a full-size tab.
Commands go to the view in use: one that is on screen (the one used last, when both are), else
the one used last, brought forward. The panel opens only when there is neither.

### Keyboard

| Where          | Keys                                                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Graph          | <kbd>↑</kbd> <kbd>↓</kbd> select, <kbd>←</kbd> <kbd>→</kbd> go to a child or the parent, <kbd>Enter</kbd> open the changes, <kbd>Shift</kbd>+<kbd>F10</kbd> menu, <kbd>F2</kbd> reword                                           |
| Graph          | <kbd>Ctrl</kbd>+<kbd>F</kbd> or <kbd>/</kbd> search, <kbd>F3</kbd> next match, <kbd>Ctrl</kbd>+<kbd>C</kbd> copy hashes, <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> redo                   |
| History editor | <kbd>P</kbd> pick, <kbd>R</kbd> reword, <kbd>E</kbd> edit, <kbd>I</kbd> split, <kbd>S</kbd> squash, <kbd>F</kbd> fixup, <kbd>D</kbd> drop, <kbd>Alt</kbd>+<kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>Ctrl</kbd>+<kbd>Enter</kbd> apply |
| Branches       | <kbd>Space</kbd> show or hide in the view, <kbd>Enter</kbd> go to the commit (a stash: the one it was made on), <kbd>F2</kbd> rename, <kbd>Delete</kbd> delete (a stash: drop)                                                   |
| Column heading | <kbd>←</kbd> <kbd>→</kbd> the next heading, <kbd>Alt</kbd>+<kbd>←</kbd> <kbd>→</kbd> move the column, <kbd>Shift</kbd>+<kbd>F10</kbd> menu, <kbd>↓</kbd> back to the commits                                                     |
| Changed files  | <kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>→</kbd> <kbd>←</kbd> show or hide a file's changes, <kbd>Shift</kbd>+<kbd>F10</kbd> menu                                                                                                    |
| Tabs           | <kbd>Alt</kbd>+<kbd>←</kbd> <kbd>→</kbd> move, <kbd>F2</kbd> rename, <kbd>Delete</kbd> close                                                                                                                                     |
| Git Console    | <kbd>Enter</kbd> run the typed command, <kbd>↑</kbd> <kbd>↓</kbd> the commands typed before                                                                                                                                      |
| Blame          | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>[</kbd> annotate the previous revision, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>,</kbd> back, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>.</kbd> forward                                                |

<kbd>Shift</kbd>+click selects a range of commits and <kbd>Ctrl</kbd>+click adds one. In the history
editor, dropping a commit onto another squashes it (<kbd>Alt</kbd> for fixup). In a menu,
<kbd>Shift</kbd>+click or <kbd>Shift</kbd>+<kbd>Enter</kbd> opens the review of the operation first.

### Settings

| Setting                           | Default       | What it does                                                                                |
| --------------------------------- | ------------- | ------------------------------------------------------------------------------------------- |
| `lanefold.confirm`                | `destructive` | When to review an operation first: `always`, `destructive` or `never`.                      |
| `lanefold.fetch.interval`         | `0`           | Minutes after which a repository's remotes are fetched again in the background; `0`: never. |
| `lanefold.graph.style`            | `curved`      | Curved or angular lanes.                                                                    |
| `lanefold.graph.density`          | `comfortable` | Row height: `compact`, `comfortable` or `spacious`.                                         |
| `lanefold.graph.colors`           | none          | Your own lane colors (CSS colors) instead of the theme's palette.                           |
| `lanefold.log.order`              | `topo`        | Commit order of new views: `topo` keeps each branch together, `date` sorts by date.         |
| `lanefold.dateFormat`             | `relative`    | Relative or absolute dates in the graph.                                                    |
| `lanefold.views.defaultTabs`      | All, HEAD     | The tabs a repository opens with the first time (HEAD shows the current branch).            |
| `lanefold.animations`             | `full`        | `full`, `reduced` or `off`. The system's reduced motion setting always applies.             |
| `lanefold.avatars.gravatar`       | off           | Load author avatars from Gravatar instead of showing initials.                              |
| `lanefold.editorContextMenu`      | `inline`      | Lanefold's items in the editor's right-click menu: `inline`, in a `submenu`, or `off`.      |
| `lanefold.blame.ignoreWhitespace` | off           | Blame with `-w`: whitespace-only changes do not count.                                      |
| `lanefold.blame.detectMoves`      | off           | Blame with `-M`: lines moved within a file keep their original author.                      |
| `lanefold.blame.width`            | 28            | Width of the blame annotations, in characters.                                              |
| `lanefold.blame.author`           | `full`        | How annotations name authors: `full`, `first`, `firstInitial`, `initials`, `email`…         |
| `lanefold.blame.date`             | `auto`        | How annotations date changes: `auto`, `relative`, `date`, `iso` or `none`.                  |
| `lanefold.blame.heat`             | on            | Tint annotations by the age of the change.                                                  |
| `lanefold.links.hosts`            | none          | Self-hosted code hosts, by host name: `{ "git.example.com": "gitlab" }`.                    |
| `lanefold.links.autolinks`        | none          | More issue references to link: `[{ "prefix": "PROJ-", "url": "https://…/<num>" }]`.         |
| `lanefold.git.path`               | none          | The git executable. By default, the one VS Code's Git extension uses, then `PATH`.          |

## Development

Requirements: Node.js 22 or later and git 2.30 or later.

```bash
npm install
npm run build        # the extension (esbuild) and the webview (Vite)
npm run typecheck
npm run lint
npm test             # unit tests and tests against real git repositories
```

Press <kbd>F5</kbd> in VS Code ("Run Lanefold") to start an Extension Development Host. After
`npm run demo-repo -- out/demo`, "Run Lanefold (demo repository)" opens a sample repository with
branches, merges, tags and a remote.

### Browser harness

The webview also runs in a browser, connected to the real backend over a WebSocket:

```bash
npm run demo-repo -- out/demo
npm run build:webview
npm run harness -- --repo out/demo/aurora
# open http://127.0.0.1:5177/?theme=light-modern
```

Repeat `--repo` (or `&repo=` in the URL) to open several repositories at once. The themes
(`dark-modern`, `light-modern`, `dark-hc`, `light-hc`) are snapshots of the variables VS Code
gives webviews, captured by the integration tests with `LANEFOLD_CAPTURE_THEMES=dev/harness/themes`.

### Tests

| Command               | What it covers                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `npm run test:unit`   | Parsers, RPC, graph layout, planners and view logic                                           |
| `npm run test:git`    | Core services against throwaway repositories built from fixtures                              |
| `npm run test:e2e`    | Playwright against the harness, including an accessibility audit of every view in four themes |
| `npm run test:perf`   | Performance budgets: a long history, very many refs, huge commits and working trees           |
| `npm run test:vscode` | The extension in a real VS Code (on Linux, run it with `xvfb-run -a`)                         |

`npm run package` builds the VSIX into `vsix/`, and `npm run logo` renders the PNG sizes of the
logo from `media/logo/lanefold.svg` and the editor tab's icons (a dark and a light one) from the
panel glyph, `media/lanefold.svg`.

The README's screenshots are in `media/`, and copies are in a
[secret gist](https://gist.github.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861) that the
README links to. After changing a screenshot, push it to the gist too
(`git clone https://gist.github.com/66fff765499dc9a41fddfc132bbf5861.git`).

### Architecture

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

## License

[MIT](LICENSE)
