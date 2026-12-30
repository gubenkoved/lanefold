# Changelog

## 2.3.4

- Updated the libraries behind the graph and the tools used to build and test Lanefold.

## 2.3.3

- **Changed** and **All files**, above a commit's files, are now tabs like the ones at the
  top of the panel. The filled toggle stood out too much. The number of changed files and
  lines moved to the right, next to **Open all**.

## 2.3.2

- Commands such as **File History** now wait up to 30 seconds for the Lanefold panel to
  open. If the panel takes longer, Lanefold tells you to try again instead of silently
  dropping the command.

## 2.3.1

- Log search suggestions use the full width of the search box. Author names and email
  addresses stay on one line when they fit. In narrow panels, the email moves below the name.

## 2.3.0

- Combine log searches with uppercase `AND`, `OR`, `NOT` and parentheses. Double
  quotes keep operator words literal. Search help and query colors recognize the groups.
- Group Statistics by author date or commit date in **View options**. Selecting a period
  opens its commits using the same dates, contributors and calendar. Open the history
  behind a line count, hotspot or branch comparison to inspect the changes.
- Search by author date, commit date, committer, exact contributor, branch or merge status.
  Combine filters in the search box. The operator list offers suggestions and a date picker.
  Control when it appears under **View options**.
- Log search grows with longer queries. Choose **Highlight** or **Filter** in one menu.
  **Search options** includes regular expressions, operator help and query colors.
  By default, only field names and operators are highlighted. Hover over **Error** or
  focus it with the keyboard to read the explanation.

## 2.2.2

- In **Statistics**, search by name or email and select multiple contributors to combine
  their activity. Shared days and files count once. **Show commits** and chart selections
  keep the contributor filter.
- The **Activity** legend stays aligned as you move between dates and counts.
- Line-count notices span the dashboard on smaller screens and sit inside the margins
  on extra-wide screens. On narrow panels, the action moves below the message.

## 2.2.1

- The extension icon now shows the three folded lanes without the two commit dots,
  matching the design already used at small sizes.

## 2.2.0

- **Statistics** brings commits, active days, files and changed lines together in one summary.
  The dashboard and its filters stay centered on wide screens.
- Choose a branch scope, a contributor and a time range. Try **Last 2 years**, set a rolling
  duration or pick start and end dates. **Show commits** opens the matching history.
- **Activity** uses a logarithmic scale by default so busy days don't hide quieter ones.
  Switch to **Linear** for proportional heights. **Auto** groups two years by week, or you can
  choose your own interval from daily to yearly. Select a bar to see that period's commits.
- Drag the bottom of the chart to change its height. It keeps that height when you switch
  between commits and lines. Page through **Hotspots** to see more files or folders.
- Empty views and panes show loading progress in the center. When Statistics refreshes,
  the previous results stay visible and progress moves to the toolbar.

## 2.1.3

- In the history editor, drag a column heading to move it or its edge to resize it. Double-click
  the edge to fit the text. **Author** offers the same **Avatar only**, **Compact names** and
  **Standard width** choices as the commit graph and Branches. The editor remembers its own layout.
- The width stays readable over the guide while you drag. In **Changes**, the commit title
  stays level below the tabs when the file actions wrap onto a second line.
- Drag the divider between **Before** and **After** when comparing a rewrite. In **Statistics**,
  give contributor names and paths more room by dragging the divider beside the bars.
  Double-click either divider to reset it.

## 2.1.2

- In the Branches view, a narrow **Author** heading now shows the same person icon as the commit
  graph. The sort direction stays visible beside it.
- Right-click **Author** in either view to choose **Avatar only**, **Compact names** or
  **Standard width**. **Reset widths** keeps your choice and order of columns. Each view remembers
  its own layout.
- Widen a column in the Branches view to see more of a name, date or commit hash, or exact file
  and line counts. Both views use the same date format, which you can change in **View options**.

## 2.1.1

- Drag the edge of a column heading in the commit graph to resize it. Double-click to fit the
  visible rows, or use **Shift+Left** and **Shift+Right** on a heading. The message takes the
  remaining space. Your widths return when you widen the graph again.
- **Author** and **Committer** shorten names as space runs out, down to just the avatar. Hover
  for the full name and email address. Right-click a heading to choose **Avatar only** or reset
  widths without changing the order of your columns.
- Widen a date to see the time, a commit hash to see more digits, or the file and line counts
  to see exact numbers.
- **Stage all** and **Stash** stay in reach at the narrowest panel width. Actions also fit in
  deep file and branch trees, the Console, the history editor and the list of conflicts.

## 2.1.0

Conflicts, shown anew: one button for each file, and nothing pushes the history down.

- When git stops on conflicts, the files are listed in the side panel, where you already stage and
  commit. They come into view by themselves. The banner above the history is a single line: what is
  going on, and how many files are left. From another commit or tab, **Show conflicts** leads back.
- Each file has one button, **Resolve**, in place of up to five. Its menu opens VS Code's merge editor
  or the file, takes the whole file of one side, or marks it resolved. It says what is left out when
  you take one side: all that the other side changed in the file, not only the lines in conflict.
- A file with no conflicts left no longer looks like a problem. It only waits to be marked as
  resolved, and when that is so for all of them, one button does it: **Mark all resolved**.
- **Resolve all** replaces "Take one side for all".
- A merge has one button to conclude it, below the files and its message, instead of **Continue** in
  the banner and **Conclude merge** beside the message. The message you wrote is kept while you look
  at other commits, and is used from the banner too.
- A right click on a file has the same choices, with its changes, its history and its path.
- Fixed: when every file kept what your branch had, the uncommitted changes went out of the history,
  though the merge was still to be concluded. They stay now, and say how many files are resolved.
- Fixed: in a very low panel the top of the selected row could be cut off.

## 2.0.1

- Fixed: the close button of a tab covered the end of its name, and nearly all of a short one such
  as "All". While all tabs fit, each has room for the button beside its name, and the tab in front
  always shows it. In a narrow panel the tabs move closer together, and the button comes in the gap
  after the name.
- Fixed: **Discard**, in the question before you leave an edited history, was hard to read in some
  dark themes.
- Fixed: in a wide panel, files with conflicts stood in columns too narrow for them, which put their
  buttons on a second line. Files now stand side by side only where each fits on one line, and the
  buttons are next to the names.
- Fixed: text and icons that were hard to read, found by going through the whole interface in all
  of VS Code's built-in themes: labels on selected commits in the history editor, hints in empty
  fields, grey text on a row you point at, status letters, line numbers, authors' initials, small
  icons in light themes, and the chosen file under **Compare saved files** in High Contrast Light.
  Where a color of your theme is too weak for the place it is used in, Lanefold makes it stronger,
  only as much as it takes.
- Changed: commits that a search does not match are grey instead of faded, so that you can still
  read them. A dialog no longer fades while it prepares, nor do statistics while others load.

## 2.0.0

The whole interface, gone through screen by screen: fewer things to look at, and more that you can
do where you are.

**Good to know if you come from 1.7**

- A double-click or Enter on a stash, a reflog entry or a lost commit opens its changes. A
  double-click on a stash used to apply it: that is now on its button and in its menu.
- A commit's menu is shorter. Bisect, reset, history from there, parent and child are under
  **More**.
- The buttons for the hunks and files of your uncommitted changes are on the heading of each list,
  no longer in a header above them.
- Some words and icons changed so that each action has one name everywhere: "Switch to it" is now
  **Check out**, "Open changes" on a commit is **Open all changes**, and "Several branches…" is
  **Choose branches…**. Revert has an icon of its own, and the curved arrow only throws away
  uncommitted changes.

### Branches, pulling and pushing

- Switch branches from the top bar: click the branch for a list to search, with those you used
  lately first.
- When uncommitted changes are in the way of a checkout or a new branch, choose to take them along
  or to leave them on the branch. Lanefold offers them again when you come back.
- When a push meets commits your branch lacks, the review names them and offers to replace them or
  to pull first.
- See what a fetch or a pull brought: **Show** in its message, "Show the 5 commits fetched last" in
  Fetch's menu, or `fetched:last` in the search.
- The branches pane lists the branch you are on first, then the main branch. A folder with a single
  branch is one row, such as `docs/onboarding`. The folders of a remote start folded, and what you
  open stays open.
- The pane finds a branch by any words of its name: `rack view` finds `feature/rack-view`. When
  nothing fits and some branches are not fetched, **Look in Branches** goes on there. The pane also
  opens in narrower views, down to about 670 px.
- Lists of branches and tags stay quick with thousands of them.

### Conflicts and reviews

- **Keep** or **Use** settles a conflicted file with one click. Its row stays and says whose version
  it has, and **Reopen** brings the conflict back. **Take one side for all** does the rest, and asks
  before it replaces what you edited. A stash applied with conflicts has the list too.
- The merge editor Lanefold opens has VS Code's **Complete Merge** button.
- Marking a file as resolved asks first while it still has conflict markers.
- Every review says beside its buttons whether Undo takes the operation back, or what stays. Red is
  kept for what Undo cannot take back, such as deleting a branch on the remote.
- Merging lists its ways, each with what it does to your branches: a merge commit, a fast-forward or
  a squash. The one git would take is chosen in advance, and a way that is not possible says why.
  Pull, Stash, Clean, Apply patch and the options of a merge or rebase show their choices the same
  way.

### The graph and its menus

- A commit's menu starts with the branches and tags on it, each with its own menu. Where one branch
  stands there, checking out, merging and rebasing take the branch. A click on `+1` opens the menu
  of the name behind it.
- The name of the branch you are on is easy to read on every lane color. The first row says
  "Uncommitted changes" before it counts them.
- The buttons of a search show only while you search. Color in the toolbar means that something is
  set out of the ordinary, no longer that a pane is open.
- **View options** stays open while you tick, and has the row height, the dates and the shape of the
  lanes. It says **No room** beside a column that is on but does not fit.
- Tabs stand closer together, and those that do not fit are counted and listed.
- In every menu, Right opens what is folded, Left or Escape goes back one level, Space ticks, and
  the first letters of an entry go to it.

### Changes and history

- Open a changed file with the arrow before it, or the right arrow key, to read its first changed
  lines in place: in a commit, several commits, Compare, a stash, the reflog and lost commits.
- What acts on a list of changes is on its heading, with a menu for all of its files, so a low panel
  shows more of them. **Stash** is beside **Commit & Push**.
- A commit message you are writing is kept for each repository until you commit it, also when the
  window reloads.
- The history editor shows what each commit changed: its files follow the selection, and `O` opens
  them all.
- **Compare with before** tells a commit that was folded into another one from one that was dropped,
  and names the commit that has its changes now.
- Stashes, the reflog and lost commits look and work alike.
- In a file's history, Enter and a double-click open that file's change instead of the whole commit.

### Fixed

- Clearing a search filter, or switching to Highlight, lost the commit you had chosen.
- `lanefold.dateFormat` had no effect on the graph.
- In a slow repository the branches pane was empty for a moment after a change, and back at its top.
- Unticking **Amend** left the last commit's message in the box, ready for a new commit.
- Staging or unstaging a file from the keyboard lost your place.
- A commit message wrapped by hand broke twice in narrow commit details.
- "Show in the graph" said that a commit was not in the view when it had just been made.
- After you settled the conflict of a commit being folded in, the notice said that it undoes the
  commit below it.
- In the Branches view, the authors to filter by were missing when the list was opened early.
- The place among a search's matches, such as "2 of 5", was lost when a fetch or a commit came in.
- Choosing which branches to fetch with the arrow keys got stuck at "Only these".
- Headings in capitals wrote branch names in capitals too. They are now as you wrote them.
- Undo in the history editor had the icon of Discard.
- Buttons and headings were cut off in narrow views: Autosquash, Start over, "Vs. origin/main".
- The setting for Gravatar pictures never did anything, and is gone.

## 1.7.6

- A commit that changed thousands of files lists them almost at once, ready to open, and a spinner
  shows while git counts their lines. So do stashes, selected commits and Compare.
- The branches pane no longer has a scroll bar all the time. A thin one shows while you scroll or
  point at the pane's right edge, where you can drag it, and branch names have the room the old bar
  took. Worktrees and submodules under the branches work the same way.
- Fixed: git kept working on commits, searches and comparisons you had already left, which slowed
  down what you opened next. It now stops when you move on.
- Fixed: a remote's menu in the branches pane, opened while the repository was still loading, said it
  was "no longer a remote", and the Tags menu said there was no remote to fetch from.

## 1.7.5

- A search shows what it matched. The words are marked in the subject, author, hash, branch or tag,
  and in the commit's details and pop-up. What a row does not show is quoted after the subject, with
  an icon for where it is from: the description, a file, a changed line or the author's email. A
  long description opens at the first match.
- Every other search and filter marks its matches the same way: the branches pane, the Branches
  view, the lists to pick from, the files of a commit and the console. A name too long for its place
  is cut around the match.
- The branches pane is easier to read. Headings and folders show how many branches they hold in the
  same way, on a light pill after the name, and the commit details, Compare, the history editor, the
  Console and the top bar use that pill too. Headings have icons, and a remote's name is no longer in
  capitals.
- A heading of the branches pane stays at the top while its branches scroll.
- Fixed: a view could stay on "No repository" until it was reloaded, when a repository opened while
  the view was loading. While Lanefold is still looking for repositories, the view says so, and no
  longer offers to initialize one.

## 1.7.4

- Select several branches that are not fetched in the Branches view, and fetch them in one go:
  once, or from now on. Click with Ctrl or Shift, press Ctrl+A, or use **Select all** on their
  line. What was fetched stays selected, ready to show, compare or delete, and a branch that
  the remote no longer has does not stop the others. A selection holds branches that are here
  or branches that are not fetched, never both.
- When you choose branches to fetch from now on, the form says which are new and how many come
  with the fetch. If you chose all the branches that start alike, it offers one pattern for
  them, such as `alice/*`.
- The number of branches found includes those that are not fetched.
- While a menu is open, what it acts on stays clear and the rest is dimmed: the commit, branch,
  file or stash you right-clicked, everything selected with it, a name in the graph, a heading
  or a tab. Until now only a button that opened a menu did.

## 1.7.3

- A commit's pop-up stays out of the way: it opens only when the pointer rests on the commit's
  message or on the graph, no longer on the empty part of a row or on the other columns. It
  opens beside the pointer, at its height.
- When you point at a message, the line that shows how long it stays fills up smoothly instead
  of jumping.

## 1.7.2

- Messages show how long they stay: a line along the bottom edge runs out with the time. While
  you point at a message, the line fills up again and waits, and the message then stays at least
  five more seconds.

## 1.7.1

- Move and resize the columns of the Branches view: drag a heading, or the edge between two
  headings. A double-click on the edge fits the column to its text, and the latest commit
  takes the room that is left. The headings' menu can do it too, and **Reset columns** brings
  the usual layout back.
- The Branches view has more columns. The commit's hash is on, where there is room for it.
  Switch on the others in **View options**: where a branch is on a remote with what is left to
  push and pull, and how many files and lines it changes. Files and lines are counted only
  while their column shows.
- Filter branches by any age: pick one, or type your own, such as `45 days`, `over 2y`, `2024`,
  `Mar 2025` or `3 to 6 months`. Each choice says how many branches it finds.
- Filter branches by several authors at once, or list the branches of everyone but them.
- The filter for merged branches now reads "Any status", "Merged" and "Not merged", and says
  which branch the others are compared with.

## 1.7.0

- A new **Branches** view, from the **+** button or **Show Branches** in the Command
  Palette, finds one branch among thousands. Search by name, with the best match first,
  and narrow the list by age, author, and merged or not. For each branch it shows the
  latest commit and how far it is ahead of and behind the main branch, or any other
  branch you choose to compare with.
- Check off where to list branches from: your local ones and each remote. **Only** at the
  end of a row leaves out the rest. You can also list just the branches that are on no
  remote, or those with no local branch.
- Select one branch, several or everything found to show them in the graph, compare them,
  delete them or stop fetching them.
- **View options** in the Branches view chooses the columns and where the details go. A
  button hides the details.
- **Choose what to fetch** from a remote: all its branches, only some, or all but some, by
  name or by a pattern such as `release/*`. The copies you leave out are removed from your
  repository, and nothing changes on the remote. **Stop fetching** in the menu of a remote
  branch, several of them or a folder leaves out just those.
- The Branches view can also look among the branches that are not fetched, and fetch one of
  them once, from now on, or to switch to it.
- Stopping a bisect command on Windows now also ends the programs it started when the
  computer is busy. If one may still be running, Lanefold says so.

## 1.6.0

- Select several branches in the branches pane, with Ctrl or Shift and a click or with Shift
  and the arrow keys, and right-click to act on all of them: hide or show them, open a view
  of only these, compare two, add them to favorites, copy their names, or delete them.
- Folders of branches have a menu too. It does the same for every branch in the folder, and
  starts a new branch there with the start of the name filled in.
- An eye beside each branch and folder shows or hides it in the view. It replaces the
  checkboxes: a highlighted row is now one you selected. **Space** still shows or hides.
- The toolbar says how many branches a view hides, such as "All branches, 4 hidden", and its
  menu brings them all back at once.
- Several branches of a remote, or several tags, can be deleted in one go, always after a
  review. A branch that someone pushed to since your last fetch stays, and Lanefold says so.
- A view can leave out any number of branches. Hundreds of them used to make a git command
  longer than Windows allows.

## 1.5.2

- A fetch now says how far it is. The Fetch button and the remote's section show which
  remote is being fetched. For a remote fetched for the first time, its section also shows
  what git is doing, the percentage, the size downloaded and the time taken, instead of
  going on offering **Fetch**.
- Adding a remote closes the dialog as soon as the remote is there. Its branches are
  fetched while you go on looking around.
- Filtering branches and tags lists the best match first: the branch called just that,
  then names that start with it. In a remote with hundreds of matches, `master` could be
  missing from the list.
- The Reset dialog explains every mode at once, so you can compare them before choosing. It
  says how far the branch moves and shows the Git commands right away, where a smaller
  dialog had hidden them behind a link. Its buttons still stay in place as you change the
  mode.
- Pointing at a link with an icon underlines its words, not the icon.

## 1.5.1

- The commit count moved into the search box, which now reads "Search 248 commits". It
  no longer stands between the toolbar's buttons, where it also kept an empty gap, and
  narrow views show it too. While you search, hover the number of matches to see the
  total.

## 1.5.0

- **Edit history** now reaches past merges. The commits a merge brought in follow one
  another in a straight line, and the editor says before you apply whether every file
  stays the same as now.
- If a merge changed files itself, beyond joining its two sides, an edit or a rebase
  used to lose that change. It is now kept as a commit of its own, which you can
  reword, fold into the commit below or drop. In a quick rebase it is a checkbox.
- When a commit you squash or fix up undoes all of the one below it, git stops. The
  history editor now shows this before you apply, and the notice says what
  **Continue** and **Skip** do.
- New columns for the graph, off until you switch them on: **Committer**, **Commit
  date** and **Signature**. Right-click a column heading to choose.
- The graph can show the start of a commit's description after its subject. Switch it
  on in **View options**.
- The **Files** and **Lines** columns take less room. Files is one number, and the lines
  added and removed each have a thin bar that grows with the change.
- Clicking a branch while the history is still loading selects it as soon as its commit
  arrives, instead of saying that it is not in this view.
- Clicking the button of an open menu closes the menu, instead of opening it again.

## 1.4.4

- Commit details can now sit below the graph at any width, with the branches still
  beside it. Right-click the details button, or open **View options**, and choose
  **Automatic**, **Beside the graph** or **Below the graph**. The choice is
  remembered and also applies to Stashes, Reflog and Compare.
- When you make the panel smaller, the details no longer push the graph or the list
  out of view. They return to the size you set once there is room again.
- Stashes and Compare keep both the list and the files visible in short panels.

## 1.4.3

- Clicking **Undo** right after an operation no longer misses. Its notice first showed
  above the closing review, then dropped into place, often just as you clicked. It now
  shows in its place at once, and never moves while the pointer is on it.

## 1.4.2

- Menus list deleting a branch or tag, exporting a patch and going to a parent or
  child directly, without a submenu. A tag keeps its **Delete tag** submenu when
  you have two or more remotes.
- Branch menus have two groups: **Edit branch** for what changes the branch, and
  **View** for its reflog, upstream and display. You can now add a branch to
  favorites or hide it from its label in the graph too.
- Moving the pointer diagonally into a submenu no longer leaves a row it crossed
  highlighted. A submenu you close with the Left key stays closed.
- When you discard changes in the history editor, the warning icon stays beside the
  question, and narrow panels show its whole text.

## 1.4.1

- **Smart checkout** lets you compare untracked files with the versions on the
  destination branch. Keep either copy, combine text manually, or review later.
  Your originals stay in the stash. If nothing else changed, one **Undo**
  restores your previous branch and files together.
- Checkout lists ignored files that Git would overwrite. When another worktree
  has the branch checked out, Lanefold shows its folder and how to proceed.
- Review dialogs use full-width warnings and keep recovery instructions separate.
  If Git predicts several conflicts, expand the summary to see every file.

## 1.4.0

- **Reset** shows the current branch and destination together. The four modes
  share one row, and the action buttons stay in place as you switch modes.
- **Hard reset** names the untracked and ignored files Git would replace.
  For longer lists, open **Git commands** to see every path. If the set changes
  before you run the reset, Lanefold asks you to review it again.
- **Worktree removal** separates folder deletion from the risks to local edits,
  ignored files, submodules and detached commits. Narrow dialogs keep the title,
  risk and actions visible while you scroll.
- Review dialogs distinguish warnings from recovery guidance. Blocked Git
  commands remain readable and easy to copy. Destructive reviews with no input
  field start on **Cancel**.

## 1.3.2

- **Clean** checks folder contents again before deleting files. If new files appeared
  after your review, Lanefold shows what changed and asks you to confirm again.
- You can amend earlier commits on Git 2.30 and 2.31. The full history editor still
  requires Git 2.32 or newer.
- **Show in graph** from blame opens the commit in **All** if your current filter
  hides it. Use **Back** to return to the filtered history.
- Short panels keep history, staging controls and conflict actions within reach.
  Reset and the history editor keep their controls visible, and pickers and hover
  cards stay on screen as you resize the panel.
- Commit search controls stay in place as results change. File actions stay put
  while branches load, and file expanders are easier to click near a divider.
- Menus put common actions first and group destructive commands at the end.
  Lost commits have all five recovery actions directly available.
- Adjust the background behind menus, pickers and dialogs with `lanefold.popupTint`.
  The default is 50%. Set it to 0 to turn it off. Hover cards stay untinted.
- Comparison tabs and submodule menus identify both revisions. Statistics keeps the
  commit range visible, and operation results leave room for Compare and Undo.
  Long URLs wrap in narrow reviews.
- Inline diffs mark changed whitespace and show executable permission changes.
  Keyboard hints make graph navigation clearer.
- Empty views appear at full contrast immediately. Reduced and Off skip the graph
  loading shimmer and the flash when a history edit cannot be applied.

## 1.3.1

- Switching branches, Undo and Redo stop before overwriting ignored files and show the
  conflicting path.
- Before removing a worktree, review untracked files and any detached commits that no
  branch or tag keeps. You can save those commits on a branch first. Forgetting a missing
  worktree now affects only the one you selected.
- If the staging area changes after you review a commit or amend, Lanefold shows the
  affected files and asks again. Squash merges no longer automatically commit changes
  you already staged. You can keep editing your next draft while a commit runs.
- **Commit & Push** and follow-up actions stay tied to the original repository. Push and
  pull follow Git’s branch mappings. Push shows all destinations and requires review for
  multiple destinations or a separate push URL, even with confirmations turned off.
- Undo and Redo for a mixed reset preserve later unstaged edits. Undo also restores
  deletions after a hard reset or stash and checks for changed symlink targets and
  executable permissions before restoring discarded files.
- Amending an older commit leaves existing fixup and squash commits alone. Merge reviews
  respect Git’s fast-forward settings. Merge and rebase distinguish branches from tags
  with the same name.
- Cherry-pick and revert handle filenames containing line breaks. File lists and reviews
  label hidden characters with `LF`, `CR`, `CRLF` and `TAB` and show how often they repeat.
- The repository picker follows workspace folders and repositories opened or closed by
  VS Code’s Git extension.
- Commit text stays sharp after scrolling. Checkboxes follow the editor theme, and
  notifications pause while hovered or focused and leave at least five seconds afterward.

## 1.3.0

- Right-click **Fetch**, **Pull** or **Push** to choose a shortcut, then review the options
  and Git command before running it. Shift+click opens the review directly.
- Fetch from one remote or all of them, and combine pruning with fetching all tags.
- Pull from another branch without changing the upstream, or choose fast-forward only,
  rebase or merge for a single pull.
- Push to another branch, include annotated tags or skip the local pre-push hook once.
  Server checks still apply. When the branches have diverged, the menu also offers
  **Force push with lease**.

## 1.2.1

- In the history editor, a branch or tag pill beside a long commit subject is no longer cut off
  mid-word: the subject shortens first, and a pill takes up to half the row before its name ends
  in "…".
- The Marketplace page is now a short tour, with animations of the history editor, review and
  undo, and drag and drop. The full feature list, keyboard shortcuts and settings are in
  [docs/features.md](docs/features.md).

## 1.2.0

- A long commit message now folds just above the changed files instead of pushing them out of
  view; **Show N more lines** unfolds it. A message that fits with the files shows whole. Once
  you unfold one, long messages show in full until **Show less**. This works the same in commit
  details, Reflog, Lost commits, Compare and the selected card in the history editor, which used
  to show the message in a small scrolling box.
- In the history editor, the box for a new message grows with the message as you type, wrapped
  lines included, instead of scrolling while there is room. The result pane is wider by default,
  and you can drag the divider beside it to resize it (double-click to reset).
- The `lanefold.editorContextMenu` setting chooses where Lanefold's items appear in the editor's
  right-click menu: `inline` as before, in a `submenu`, or `off`.
- **File History** and the other commands that open the Lanefold panel now do what they were
  asked when the panel was not open yet, instead of only opening it.
- Blame annotations no longer show on the changed side of a diff, where they sat out of line
  with the code beside the removed lines.

## 1.1.1

- **Refresh** now checks remote tag status without fetching tags. A fetch by another tool,
  including VS Code autofetch, updates the badges too. Lanefold uses the existing fetch
  schedule and keeps the last result on the tag card if a check fails.
- A tag only gets ↑ once every remote reports it missing. An older response can no longer
  bring the arrow back after you push the tag.

## 1.1.0

- Selecting two consecutive commits now shows their combined changes, including the first
  commit's edits. This works for any unbroken first-parent chain. If the selection skips
  commits, you can fill the gap and combine the whole range in one click.
- Under **Selected changes**, choose **Individual edits** to see what each selected commit
  changed in a file, even when a later commit undid the edit. This also works across branches.
- **Compare** shows the difference between two snapshots, directly or since their common
  ancestor. With more than two commits selected, you can pick either endpoint from the selection.

## 1.0.8

- In the graph, ref pills are no longer cut short when the row has room for them: they may take
  the room a short commit subject leaves (rather than at most 62% of the message column), they
  are fitted afresh when the panel gets wider or narrower, and a pill with room for its whole
  name shows all of it.

## 1.0.7

- Removing a worktree that has uncommitted changes or untracked files no longer ends in git's
  refusal. Its review says what git would keep the worktree for before anything runs, and a
  checkbox deletes them with the folder (`git worktree remove --force`), listing each file that
  goes; Undo cannot bring them back. A worktree with a submodule checked out, which git refuses
  too, is handled the same way, and the review says the submodule's repository goes with it.
- A review that cannot run shows its button greyed out, also when what it would do is risky,
  instead of in red.

## 1.0.6

- In the graph, a branch's pill is no longer cut off at the edge of a narrow row, taking the
  badge that says it is in sync, ahead or behind with it. Each pill shows whole, or with its name
  shortened in the middle (`alice/AOS-6…-flap-timeout`) and its badge kept, and those with no room
  left go into "+N". The current branch's pill gives way last.
- A narrow graph keeps room for the commit messages. The lanes take the width the commits on
  screen need, not that of the widest stretch of history nearby, and close up in a narrow panel.
  The columns give way in steps to the room left beside the lanes: the counts and the hash first,
  then the author shows as an avatar and the date in short (`3h`, `Mar 4`), and only then does the
  author go. With a single remote, the pills of its branches leave off its name: the cloud on them
  says it.

## 1.0.5

- In the graph, a branch's pill shows a card with how the branch stands with its upstream, in
  place of a tooltip that covered the commit's card. Remote-tracking branches, a detached HEAD,
  "+N" and stashes have cards too. The pointer can move onto any card in the graph, which stays
  put to be read or have its text selected, instead of turning into the card of the commit under
  it.

## 1.0.4

- The ahead and behind counts on branches, the mark on tags not pushed yet, and the arrows of a
  renamed file or a moved submodule are drawn as icons instead of text arrows, in the branches
  pane, the graph, the status bar and the branch picker.

## 1.0.3

- In the history editor, a commit's card in the result resizes at once when its message grows or
  shrinks (a new line, Done), instead of being drawn stretched or squashed on the way; the cards
  above it no longer slide when the message box closes.

## 1.0.2

- On Windows, Stop in a bisect's banner ends the programs its command started (a build, a test
  run), as it does elsewhere. They kept running, and the banner said the command was running
  until they were done.
- A bisect command stopped from its banner ends within a few seconds even if a program it started
  is out of reach (one in a session of its own, say): the banner no longer waits for it.

## 1.0.1

- On Windows, a file as staged (or as of HEAD or a branch), open in an editor or a diff, updates
  when the repository changes: staging it from a terminal, say. It kept what it first showed.
- On Windows, the folder of a worktree shows as Windows writes it (`C:\work\app-fix`), in messages
  and review sheets. It showed with forward slashes.
- A submodule whose URL is a folder on this machine is no longer said to fetch from another URL
  than `.gitmodules` gives when the two only spell that folder differently (a drive letter's
  case, the slashes).

## 1.0.0

Lanefold is no longer a preview.

- Tags show whether the remotes have them, as branches show what is not pushed. Git keeps no copy
  of a remote's tags, so Lanefold reads them (`git ls-remote --tags`) when it talks to the remote
  anyway: after a fetch, a pull or a push, background fetches included. It never asks for a
  password for it, and keeps what it read.
  - A tag no remote has shows ↑ on its row and its pill, and the Tags heading counts them. A tag a
    remote has another of (moved here or there) shows a warning.
  - A tag's card says what each remote has of it, as of when its tags were read.
  - Its menu offers Push to a remote that lacks it, Delete from one that has it, and Replace on…
    one that has another: a reviewed push with `--force-with-lease`. Push to and Delete from were
    offered for every remote, whatever it had.
  - Pushing every tag names those it sends and those git will not replace. Deleting or moving a
    tag here names the remotes that keep theirs. A push with nothing to send, or a delete with
    nothing to delete, says so.
- Open file, in the menu of a file in a commit's details, a range or a selection of commits, a
  comparison, a stash, the reflog and a rewrite comparison, opens the file as it is now. A file
  that is not there any more (renamed or deleted since, or on another branch only) says so.
- A commit selected while the graph changes its history (a reload, the search filter going on or
  off) stays selected. The selection made before could take its place a frame later, while the
  details showed the new one.
- A change to git's settings (a branch's upstream, say) that came while the log was reloading
  shows at once. It showed after the next change.
- Bisect by a command reads what git 2.55 and later print: a command that cannot be run says so
  with these too.

## 0.6.0

- Ignore from the menu of an untracked file: the file, its folder or every file with its
  extension, for everyone (`.gitignore`) or only in this clone (`.git/info/exclude`). The rule is
  anchored and escaped as gitignore needs, and never written twice.
- Stop tracking a file or folder (`git rm --cached`), from the menu of a tracked file, the
  Explorer, or Stop Tracking… in the Command Palette. It stays on disk and is staged as deleted.
  - It is added to `.gitignore` too, unless that is unticked or a rule covers it already.
  - Undo puts the index back and takes the line out again.
- Clean the working tree (`git clean`), from the header of the untracked files or Clean Working
  Tree… in the Command Palette. The review lists what would be deleted and chooses untracked
  files, ignored ones too, or only ignored ones.
  - Undo brings untracked files back. Ignored files are not saved first, and the review says so
    before anything runs.
- More options in the commit form, folded until opened and back to none after each commit: skip
  the hooks (`--no-verify`), another author (`--author`), co-authors, an empty commit
  (`--allow-empty`) and, when amending, Make me the author (`--reset-author`).
  - The authors of recent commits are offered for the author and the co-authors.
  - Co-authors are written as `Co-authored-by` lines at the end of the message, nobody twice.
- When a hook refuses a commit, Lanefold says which hook, shows all it printed in the commit form,
  and names Skip hooks. It showed the first line the hook printed, and nothing that told a hook
  had refused.
- The menu of an uncommitted file has what the buttons on its row do: Open file, Stage or Unstage,
  Discard changes…, and Mark resolved for a conflict. The menu key and Shift+F10 open a file's
  menu from the keyboard.
- A pull follows how git is set to pull: fast-forward only where `pull.ff` is `only`; else a
  rebase or a merge, as the branch's own `branch.<name>.rebase` says, then `pull.rebase`. It was a
  rebase for a branch with commits of its own and a fast-forward otherwise, whatever git was set
  to.
  - The review names the setting that decided (“As git is set to: pull.rebase”), and another way
    can be chosen there.
  - With none of them set, a pull does as before: forward only, or a rebase that is reviewed first
    when the branch has commits of its own.
  - The Pull button, Pull in a branch's menu and Lanefold: Pull ask for the same pull.
- Pull into main… in a remote branch's menu (it names the current branch) pulls that branch into
  it (`git pull <remote> <branch>`): fetched first, then merged or rebased as the review has it,
  with conflicts predicted. With nothing set in git, it is a merge, which rewrites nothing; a
  rebase that would move commits the branch's upstream already has says that publishing them needs
  a force push.
- Push to another branch… in a branch's menu pushes it under another name on a remote.
  - The review has the remote (where there are several) and the name, offers the remote's branches
    as the name is typed, and says whether the push creates the branch or moves one that is there.
  - A branch to create is only ever created: if someone pushed one of that name since the last
    fetch, git refuses. One with commits the branch lacks is replaced only by a force push, with
    its lease.
  - The branch keeps its upstream unless the review is told to change it.
- Push main up to here… in a commit's menu (it names the branch) pushes the branch's commits up to
  that one and keeps the newer ones local. The review and the confirmation count both.
- `lanefold.fetch.interval` fetches in the background: once a repository's last fetch (by Lanefold
  or anything else) is that many minutes old, its remotes are fetched again. Off by default.
  - It never asks for a password or a passphrase: where it would have to, it fails quietly and
    tries again an interval later.
  - It waits while an operation is in progress or being reviewed, and an operation that starts
    stops it.
  - It brings remote branches, not tags, so it cannot make an Undo refuse; tags come with a fetch
    you ask for.
  - It shows in the Git Console as a background command, and says nothing else.
- A file's history follows the file across renames. It stopped at the commit that gave the file
  its name: everything the file was before was missing.
  - The history goes on under the names the file had before, in one connected graph. Its label
    says “and 2 earlier names”, with the names in its tooltip.
  - It opens as fast as before. git looks for the earlier names meanwhile, and the history grows
    when it finds some; they are remembered until the repository changes.
  - Follow renames in View options switches it off for a tab, which remembers that.
  - A commit's changed files mark the file under the name it had there, and a search of the
    history covers the earlier names.
  - A rename that a merge commit made itself is followed too. A file that started as a copy of
    another is not followed into that one's history.
  - The history of a file whose name reads as a pattern (`[id].tsx`) is that file's alone. It took
    in the files the pattern matches.
- Stashes are in sight where the work is. The branches pane has a Stashes section, folded until
  opened and gone when there are none: each row shows the stash's message, the branch it was made
  on and its age, Enter goes to the commit it was made on, and the pane's filter finds stashes
  too.
  - In the graph, the commit a stash was made on carries a stash pill, with a count when several
    were made there. Its tooltip names them, and a click opens the Stashes tab on the newest.
  - The rows and the pill have the stash's menu: Apply, Pop, Drop…, Branch from this stash… and
    Show in Stashes.
- Branch from this stash… (`git stash branch`) creates a branch at the commit the stash was made
  on, checks it out, brings the stash's changes back there and takes it off the list. Uncommitted
  changes in its way block it, with the files named. Undo deletes the branch, goes back and puts
  the stash back.
- Search finds commits by what they changed: `changed:retry` lists the commits that added or
  removed the text (`git log -S`). It takes quotes (`changed:"foo bar"`) and combines with the
  other operators (`changed:retry file:src/ @alice`).
  - git reads every commit's changes for it. On a large repository that takes a while: the search
    box says that it is still searching, and the search stops when the query changes or the tab
    closes.
- A switch in the search box reads the search as regular expressions: the text, `message:` and
  `author:` are patterns, and `changed:` matches the lines commits added or removed
  (`git log -G`). The tab remembers it.
  - An expression git cannot read is told under the search box, with git's reason.
- A merge, cherry-pick or revert can stop before committing: the result is left staged, to look
  over or adjust.
  - A merge stays in progress (`--no-commit`, with `--no-ff`: a fast-forward would leave nothing
    to stop before), and the banner or the commit box concludes or aborts it. A squash leaves its
    changes staged instead of committing them.
  - A cherry-pick or revert (`-n`) leaves the changes of all its commits staged with nothing in
    progress, and Undo takes them out again. After a conflict it says which commits were not
    applied.
  - It is in the review of each: under More options for a merge, as Stop before committing for a
    cherry-pick or revert. What needs a commit is off there, with the reason: the “(cherry picked
    from commit …)” note, and carrying uncommitted changes over.
- An action chosen from a menu with Shift held (a click, or Shift+Enter) is reviewed first, even
  when it would run at once. That is where the options of a cherry-pick or revert of one commit
  are.
- More options in the review of a merge: whose lines to keep where both sides changed the same
  ones (`-X ours`, `-X theirs`), named by their branches. Conflicts are predicted with the choice
  (git 2.44), and a warning says that the other side's lines are dropped unseen.
- Histories with no commit in common can be merged (`--allow-unrelated-histories`). The review
  says that this is what stops the merge and offers Merge anyway, only then.
- A branch can be compared with what it was before it was rewritten. After a rebase, a history
  edit, an amend or a force push, the Compare tab lists the commits before and after in pairs
  (`git range-diff`) and says what became of each: unchanged, changed, message only, author only,
  added or dropped.
  - Selecting a pair shows what differs: the message, line by line, and the files whose changes
    differ. A file opens as the old commit's change to it against the new commit's, side by side.
    A commit only one side has shows its own changes.
  - Only each side's own commits are compared, so the commits of a newer target are not listed as
    added. They are told by what the operation replayed the branch onto, else by the branch's
    upstream or the main branch, else by where the two part, and the view says which.
  - It opens from Compare with before in the toast of a rebase, history edit, amend, Amend into or
    pull that rebased; from Compare main with what it was here on a reflog entry (it names the
    branch); from Compare with origin/main as a rewrite on a branch that is ahead of and behind
    its upstream; and from As a rewrite in any Compare tab.
  - Sides of more than 200 commits are compared by their newest 200, and merge commits are left
    out: the view says so.
- A tag says what it is. Resting on its pill in the graph, or on its row in the branches pane
  (with the pointer or the arrow keys), shows who tagged, when, and its message. A commit's
  details tell the same of each tag at the commit.
  - A lightweight tag says that it is one.
  - git is asked a tag at a time, when the tag is looked at.
- A tag can be moved to another commit: drag its pill there, or choose Move to… in its menu. The
  move is always reviewed first.
  - An annotated tag is made again at the new commit with its message, and with you as the tagger:
    the review says so, and that a signature does not come along.
  - The review warns of commits only the tag held, and that a remote and other people's clones
    keep the old tag.
  - Undo puts back the tag that was there, not a new one like it.
- Fetch tags (`git fetch --tags`) is in each remote's menu and in the new menu of the Tags
  section, next to Push all tags. A tag that differs here from the remote's is kept and named; the
  rest is fetched.
- A signed commit's details check its signature and say the outcome where the “signed” badge was:
  signed by whom; with a key that is not trusted here; with a signature or a key that has expired,
  or a key that was revoked; a bad signature, shown as a problem; or why it cannot be checked.
  - No allowed signers file for SSH signatures, a key that is not in the key ring and a missing
    gpg read as “cannot be checked”, with the reason, never as an error.
  - Only the selected commit is checked, never the rows of the graph. The check stops when the
    selection moves on, and gives up after ten seconds.
  - A signed tag is checked the same way, where its details show.
- A commit's details list all its files, not only those it changed: the file section has a Changed
  / All files switch.
  - All files is the folder tree as of the commit, read a folder at a time as folders are opened.
  - A file opens as it was in the commit. Its menu compares it with the working tree, shows its
    history, restores it and copies its path.
  - Files the commit changed carry their status, and the folders that hold them a dot. A submodule
    shows as the commit it records.
  - A box finds files by name anywhere in the tree (by path once a “/” is typed), up to 500 of
    them.
- The reflog view shows the reflog of any local or remote branch that has one, not only HEAD's. A
  button names whose reflog it is and opens the list of them; a branch's menu has Reflog of this
  branch.
  - A branch's entries read in plain words, as HEAD's do: created from, reset, rebased onto,
    fetched (fast-forward, or rewritten on the remote), pushed. Lost commits are marked and
    recovered the same way.
  - The tab remembers the branch it shows.
- Find lost commits… in the reflog view finds what no reflog remembers: dropped stashes and the
  commits of branches deleted long ago. It runs when asked to, says first that git reads the whole
  object store for it (`git fsck`), and can be cancelled.
  - What it finds is listed newest first, dropped stashes told apart from other commits, each with
    its changes.
  - New branch here… keeps a commit. Put back on the stash list (`git stash store`) restores a
    dropped stash, and Undo takes it off again.
- Everyday operations are commands in the Command Palette, to run from there or to bind to keys:
  Merge Branch…, Cherry-Pick…, Create Tag…, Check Out…, Commit…, Stage All Changes, Unstage All
  Changes, Discard All Changes…, Apply Stash…, Pop Stash…, Show Stashes and Show Reflog. They go
  to the Lanefold view in use, open the review the menus open, and are undone the same way.
  - Merge Branch… picks a branch or a tag, recently used branches first. Cherry-Pick… picks a
    branch, then its commits that the current branch lacks, with boxes to tick; a hash can be
    typed instead. Check Out… lists tags and recent commits and takes any revision; branches stay
    with Switch Branch….
  - Apply Stash… and Pop Stash… list the stashes with their message, branch and age. With one
    stash there is no picker.
  - Commit… selects the uncommitted changes and puts the cursor in the message box. Stage All
    Changes and Unstage All Changes say how many files they took, and leave focus where it is
    while Lanefold is on screen.
  - These commands are listed only while a repository is open, and have no default keybindings.
- Clone Repository… has options, after the URL: include submodules (`--recurse-submodules`), only
  the latest commit (`--depth 1`; the history can be fetched later), and only one branch
  (`--branch`, `--single-branch`), picked from the branches the remote has, or typed when they
  cannot be listed. With none chosen it clones as before.
  - When a submodule cannot be cloned, Lanefold says the repository was cloned without all of its
    submodules, and why, and offers to open it. It said the clone failed.
- A bisect can be decided by a command (`git bisect run`): it exits with 0 for a good commit, 125
  for one it cannot test, anything else up to 127 for a bad one.
  - It is typed when the bisect starts, or from Run a command to decide… in its banner. A command
    line works as typed, quotes and pipes included; earlier commands are offered, never run
    unasked.
  - The banner says that it is running and how far the bisect is, and stops it: the bisect stays
    in progress where it was. The command's output is in the Git Console.
  - A command that cannot be run says so, and leaves the bisect in progress.
- Run a git command from the Git Console, for what Lanefold has no button for. The console has an
  input line with `git` in front: Enter runs what is typed, and ↑ and ↓ bring back the commands
  typed in that repository before.
  - It runs as an operation: a snapshot of the uncommitted changes first, then Undo and Redo for
    the branches, tags and files it changed. A command that changed nothing leaves nothing to
    undo; what it changed elsewhere (a remote, git's settings) stays, as after a push.
  - A command that only reads (`status`, `log`, `show`, `diff`, `blame`, `grep` and their like)
    just runs: no snapshot, nothing to undo, and it does not wait for an operation in progress. In
    doubt a command gets the whole safety net, also with `-c`, `--output` or `grep -O`.
  - There is no shell. Quotes and backslashes work as in one; a pipe, redirection, `&&`, a
    variable or an unquoted `*` is refused where it was typed, with the reason.
  - There is no terminal. Where git would open an editor it stops and says to pass `-m` or to use
    Lanefold's own button. The output is the command's console entry, opened, up to 256 KB; a long
    command is cancelled from there.
  - A command that stops on a conflict hands over to the banner, and one typed while git is
    stopped is a step of that operation.
  - Run Git Command… is a new command in the Command Palette.
- Undo puts a dropped or popped stash back where it was on the stash list. It went on top.
- A git command cancelled before it started no longer stays “running” in the Git Console, and a
  cancelled command is over once git exits, even if a program it started is still running.
- In the reflog, a pull that names where it pulls from reads as a pull.
- A click on a box or button of the commit form is no longer lost in a short panel, where the form
  scrolled from under the pointer as it took focus.
- Easier to read: the badge of a destructive review on its tint, and “No results” in the search
  box, whose reds were too faint in Dark Modern and Light Modern.

## 0.5.0

- Merge commits no longer stop a rebase. As git does, it replays the commits they brought in one
  after another, in a straight line.
  - The history editor opens on such a branch, where it refused before: the commits a merge
    brought in are listed where git replays them, tagged "merged in".
  - The review says that the merges are left out, and that what a merge itself changed (a
    conflict resolved there) is not replayed. A conflict that comes back is predicted at its
    commit, for a plain rebase too.
  - A branch that merged its target can be rebased onto it: that is how it becomes linear. Its
    commits before the first merge stay as they are.
  - Editing history in place and Amend into still reach back to the last merge only.
- A rebase can start after a chosen commit, not only where the branch and its target part
  (`git rebase --onto`). That is how a branch built on another one is moved without replaying
  commits that are not its own.
  - The review of a rebase lists its commits under Commits: all of them, those after a branch
    the branch was built on, or those from a commit chosen in the list.
  - The history editor leaves a commit and the older ones out from the commit's menu, and brings
    them back from its bottom row.
  - Commits left out that no other branch holds are counted in a warning.
- Where to start is suggested from what git knows, each with its reason: a branch whose changes
  the target already has (after a squash merge, say) or whose upstream is gone, the fork point
  of a target that was rewritten, and where another branch was before it was rewritten.
  - When that is certain, the rebase starts there and says why: after a branch whose changes are
    in the target, or at the fork point of the branch's own upstream. Such a rebase is always
    reviewed first, and one click replays every commit instead.
- A plain rebase can move other branches that point at its commits along with them
  (`--update-refs`) and keep its merge commits (`--rebase-merges`). Both start out as git is set
  to, and the review names the branches that move or stay behind.
- A rebase can run a command after each commit, such as the tests (`git rebase --exec`), from the
  review or the history editor.
  - It stops where the command fails. The banner runs it again once the commit is fixed, putting
    what was changed into that commit, or goes on without it there.
  - With a command, a branch that already has its target is not moved: the command runs on its
    commits as they are.
- More options in the review of a rebase: whose lines to keep where both sides changed the same
  ones, named by their branches rather than as "ours" and "theirs"; how the commits are dated;
  and a sign-off on each commit.
- A rebase starts from the last one. The options chosen then are set again, and the review says
  which and forgets them when asked. Earlier commands are offered when one is typed, never run
  unasked.
  - The target can be changed in the review. The branches something speaks for come first, there
    and in the commands' picker: the one rebased onto last time, the branch's upstream, the base
    VS Code or the GitHub CLI recorded for it, the branch it was created from, the main branch.
  - Rebase… is a new command in the Command Palette: it picks a target and opens the review.
    Rebase Interactively onto… is now Rebase Interactively….
- The review of an arranged rebase shows the command git needs, `git rebase -i <target>`. It
  showed `--onto` and a commit to start after where neither was needed, and the hint under
  Rebase interactively… named a command that does something else.
- The history editor's dry run sees the first replayed commit come out empty when the target
  already has its changes. It said the commit applied cleanly.

## 0.4.0

- Rebase onto a branch with the commits arranged first. The history editor opens on the commits
  that branch lacks, to drop, squash, reorder or reword before they are replayed
  (`git rebase -i --onto`).
  - It opens from Rebase Interactively onto… in the Command Palette, from Rebase interactively…
    under each Rebase in the graph's menus, and from Arrange commits first… in the review of a
    plain rebase.
  - The command's picker lists recently used branches first, then the other branches by their
    last commit, then the remote branches. A tag or a commit hash can be typed.
  - Commits the target already has as other commits start out dropped, and say so: after an
    upstream was rewritten, they are the ones that are not the branch's own.
  - Conflicts are predicted against the target, step by step, and Undo puts the branch back.
  - A branch that already contains the target edits its commits after it, as before. One with no
    commits of its own is moved forward.
- Commands go to the Lanefold view in use. From the Command Palette, they always opened the
  bottom panel, with Lanefold in front in an editor tab too.
  - A view on screen takes them: the one used last when the panel and an editor tab both show.
  - With none on screen, the view used last is brought forward. The panel opens only when there
    is neither.
  - Lanefold: Open and its shortcut follow the same rule.
- A hunk's bar stays on one line as lines are picked. It wrapped when a button's label grew, and
  moved the lines under the mouse in the middle of a drag. Its range gives way, whole on hover.
- Copy Permalink, Open on Remote and a blamed commit's page work right after a remote is added or
  its URL set. For up to half a minute they said no remote is on a code host.

## 0.3.0

- Two more columns in the commit graph, off until you switch them on (right-click a column
  heading, or the view options): Files, the files each commit added, changed and removed, and
  Lines, its lines added and removed.
  - Large counts are shortened (`1.4K`, `1.5M`) and each keeps a place of its own, so rows line
    up. Pointing at a cell shows the exact counts.
  - A merge is counted against its first parent, as its list of changed files is. A renamed file
    is one file changed.
  - git is asked for them only while they show, for the commits in view, once the graph stops
    scrolling. Lines take git many times longer than files: they are read apart, and only while
    their own column shows.
  - A narrow graph leaves these columns out first, and then reads nothing for them.
- While a commit is split, the banner's Commit part 1… opens the details pane when it is closed.
  The button did nothing then.
  - From a tab without the uncommitted changes (a branch's or a file's history), it goes to a tab
    that has their row.
  - With two log tabs, the cursor goes to the commit box of the tab in front.
  - A search that filters the uncommitted changes out says so, with the way to them.

## 0.2.1

- Clearer in dark and high contrast themes:
  - A toggle's chosen option is lighter than the others in dark themes. It had the page's own
    colour and looked sunk into the control.
  - The editor tab's icon shows. It was black: hard to see on a dark tab, and invisible on a high
    contrast one.
  - The repository picker and the fetch, pull and push buttons have an edge, as the toolbar's
    other controls do. In a high contrast theme they had no outline at all.
  - In high contrast themes, a pressed button (a pane shown, view options changed) looks pressed.
- In the statistics, the accent bar on the row of the author they show runs straight. It bent round
  the row's rounded corners.

## 0.2.0

- Links to the code host: Lanefold reads which host each remote is on (GitHub, GitLab, Bitbucket
  Cloud and Server, Azure DevOps, Gitea and Forgejo), from its URL as git uses it: `insteadOf`
  rewrites apply and SSH host aliases are looked up. A link goes to a remote that has the commit,
  `upstream` first (in a fork, the original repository).
  - Pointing at a commit's hash in its details, or reaching it with <kbd>Tab</kbd>, offers the
    commit there: Open on GitHub, Copy link, Copy hash. For a commit no remote has yet, it says so
    instead.
  - Menus open commits, the comparison of two commits, branches (where their upstream is), tags
    and a commit's changed files on the host, and copy their links. The menu's footer shows the
    address.
  - Issue references in commit messages (`#12`, `GH-12`, `owner/repo#12`, GitLab's `!12`) and web
    addresses are links. They read as the text around them until pointed at.
  - In the editor, Copy Permalink and Open on Remote link the selected lines, or the cursor's, as
    of the newest commit a remote has: edits since then shift them, and lines that changed are
    pointed out. The editor's menu offers them where the file's repository is on a code host.
  - The blame hover opens a line's commit on the host.
  - New settings: `lanefold.links.hosts` names servers Lanefold cannot tell by name (a
    self-hosted GitLab, say), with their web address where it differs, and
    `lanefold.links.autolinks` links more references, as GitHub's autolinks do (`PROJ-12`).
- After a commit much newer than the others, a refresh no longer hides the other branches for a
  moment.

## 0.1.4

- The branches pane has a checkbox for each branch, remote branch and tag: checked, its commits
  are in the view.
  - In a view of all branches or of the local ones, unchecking a branch leaves it out (as hiding
    it did). In a view of the current branch, checking another adds it: the current branch and
    `main` together, say. A view of the local branches takes remote branches and tags the same way,
    and a view of one branch (Show only this branch) takes more branches next to it.
  - <kbd>Space</kbd> checks or unchecks the branch in focus. Choosing a branch the view does not
    show offers to show it there.
- New view → Several branches… opens a view of the branches and tags you check.
- A commit's details list the branches and tags that contain it: the current branch and the
  trunk first, then the other branches and the remote branches, and the tags, the oldest first
  (the first release to have the commit). Choosing one goes to its commit.
- The graph's columns can be switched off and on and moved: right-click a column heading, drag it
  sideways, or View options → Columns. The choice applies to every graph and is kept.
  - Column headings work from the keyboard: <kbd>Tab</kbd> reaches them, <kbd>←</kbd>
    <kbd>→</kbd> go between them, <kbd>Alt</kbd>+<kbd>←</kbd> <kbd>→</kbd> moves a column and
    <kbd>Shift</kbd>+<kbd>F10</kbd> opens their menu.
  - A narrow graph still leaves out the hash, then the author, and finds room for one you keep
    when you switch another off.
- Statistics:
  - Changed lines can be counted for every commit, not only the latest 20,000: Count all, in the
    notice under the summary. The choice is kept with the tab; while it runs, Latest 20,000 only
    goes back.
  - The contributors and hotspots lists keep their columns lined up: every bar starts at the same
    place and compares on one scale, whatever the numbers in its row.
  - Large numbers are shortened where room is tight (295K, 6.23M), with the exact number on hover.
  - A contributor whose lines are not counted shows "—" instead of "+0 −0", and says why: not
    counted yet, older than the commits counted, or only merges. Partly counted ones say how many
    of their commits are counted.
- Blame:
  - Empty lines no longer show a stray line in their annotation (VS Code drew the indentation
    guide there, as if the annotation were not).
  - New settings: the width of the annotations (`lanefold.blame.width`), how they name authors
    (`lanefold.blame.author`: the whole name, the first name, "Maneeshi S.", "M. Sharma",
    initials or the email's name) and date changes (`lanefold.blame.date`: in words, the day, ISO
    dates or none), and whether they are tinted by age (`lanefold.blame.heat`).

## 0.1.3

- Branches can be deleted from their remote: from a remote branch's menu (in the graph or the
  branches pane), with <kbd>Delete</kbd> in the branches pane, or with Delete Branch… in the
  Command Palette.
  - It is always reviewed first: Undo cannot bring a branch back on a remote. The review names
    the commits only that branch has, and warns about the remote's default branch.
  - It uses `--force-with-lease`: commits someone pushed to the branch since your last fetch are
    never deleted unseen.
  - A branch the remote had deleted already (a merged pull request's, say) is forgotten here too.
- A branch and its remote branch can be deleted together: Delete branch and origin/… in the
  branch's menu, or the checkbox in the review of a deletion. Undo brings the branch back.
- A branch with an upstream can be renamed on its remote too: Also rename it on origin, in the
  review of the rename. It is published under the new name, which it tracks from then on, and the
  old name is deleted from the remote, both with `--force-with-lease`. Undo renames it back here
  only.
  - The review refuses a name the remote has already, and a rename that would drop commits only
    the remote branch has (pull them first).
  - If the new name cannot be published, the branch keeps its old name here too. A remote that had
    deleted the old name already is no trouble.
- Undo of a branch deletion brings back the branch's upstream too (git deletes it with the
  branch).
- The upstream of a branch can be set, changed or removed from its menu (Set upstream…, Stop
  tracking …). A branch made without one can then pull and push.
- A branch that is not checked out can be fast-forwarded to its upstream from its menu.
- A branch can be pushed to any remote from its menu, not only to its upstream's.
- Fetch and prune, in a remote's menu: remote branches deleted on the remote go here too.
- The branches whose upstream is gone (deleted on the remote, as a merged pull request's often
  is) can be deleted all at once: Delete branches whose upstream is gone… in the remote's menu,
  in the Branches section's menu, in the menu of such a branch, or in the Command Palette.
  - It is always reviewed first. The review lists each branch, deleted with `-d` when its commits
    are all in the current branch (or its upstream) and with `-D` otherwise, and counts the
    commits that would be left on no branch.
  - The branch checked out, and branches checked out in other worktrees, stay; the review says
    so.
  - Undo brings them all back, with their upstreams.
- The graph, the branches pane and the pull and push buttons notice a branch's upstream changing
  outside Lanefold.

## 0.1.2

- A status bar item shows the checked-out branch and how it stands against its upstream (commits
  to push and to pull, as of the last fetch). Click it to switch branches. While git is stopped
  in a merge, rebase, cherry-pick, revert, patch or bisect, it says so, with the number of
  conflicts, and opens Lanefold.
- New commands in the Command Palette:
  - Switch Branch… lists recently used branches first, then branches by latest commit, then
    remote branches, each with its last commit and how far ahead or behind it is.
  - Create Branch…, Fetch, Pull, Push, Stash Changes… and Compare Branches….
  - They run the way Lanefold's own buttons do: reviewed when needed, with Undo afterwards.
- Lanefold starts after VS Code has finished starting up, so the status bar item is there from
  the start.

## 0.1.1

- Operations no longer get stuck half-done when git cannot replace a file because another
  program has it open (common on Windows):
  - A rebase, cherry-pick or revert step that fails this way shows the reason in the banner and
    offers Retry. Retry, Skip and Abort first clear what the step left behind, saving anything
    else as a stash.
  - Other operations that fail half-way (merge, pull, reset, stash, discard and others) put the
    files git had already changed back as they were, so the operation can simply be run again.
    The error offers Retry, and Undo when something changed.
  - A checkout that could not update a file names it and offers to update it once it is free.
    Undo of that checkout works even while the file is still open.
- Continue, Skip and Abort that fail are reported as errors, with git's reason in plain words.
- Discarding or restoring files no longer reports "Nothing changed".
- Rewording a commit in a short panel brings the message box into view.
- The Lanefold output log no longer reports expected exit codes as errors.

## 0.1.0

The first release.

- A commit graph with views as tabs, search, commit details and VS Code diffs, and one graph for
  several repositories.
- Checkout, branches, tags, reset, revert, cherry-pick, merge and rebase from the graph, each
  reviewed before it runs and undoable afterwards.
- An interactive rebase editor: reorder, squash, fix up, reword, drop, edit and split commits,
  with a dry run that predicts conflicts.
- Staging of files, hunks and lines, commits, amends and stashes.
- A branches pane, remotes, fetch, pull and push, and credential prompts.
- Blame, file history and line history.
- Statistics, worktrees, submodules, the reflog, bisect, patches, clone and init.
