# Lanefold features

Everything Lanefold does, by area, followed by its keyboard shortcuts and settings. The
[README](../README.md) gives the short tour.

## History

- A commit graph that streams history from git and stays responsive with millions of commits.
  Its author, date and hash columns can be switched off and moved: right-click or drag a column
  heading. More columns are off until you switch them on:
  - the committer, where that is not the author, and the commit date, beside the author's or
    instead of it;
  - the signature: an icon on each signed commit says whether it is good, by a key that is not
    trusted here, bad, or cannot be checked;
  - how many files each commit changed, and its lines added and removed, each over a thin bar: the
    more lines, the longer, so that a large commit stands out.

  Signatures and counts are read only while their column shows, and only for the commits in view.

- Drag the edge between headings to resize a column. The commit message takes the room the other
  columns leave. Double-click the edge to fit the text in view. Press **Escape** to cancel a drag.
  Right-click a heading and choose **Reset widths** to keep your choice and order of columns.
- **Author** and **Committer** show a shorter name where the full name would be cut, then just the
  avatar. You can also choose **Avatar only** on the heading. Rest the pointer on an avatar to read
  the full name and email address. Widen a date to see the time, or the hash to see more of it.
- A narrow graph makes room for messages by leaving out optional columns and shortening names and
  dates before it leaves out the hash. Your widths return when there is room again.
  View options and the headings' menu say **No room** beside a column that is on but left out.

- Rest the pointer on a commit's message, or on the graph beside it, to see its message, author, date,
  size and branches beside the pointer. The empty part of a row and the other columns stay quiet.
- **Description after the subject**, in View options and in the menu of the Commit message heading,
  shows how a commit's description starts in the room a short subject leaves.
- **View options** stay open while you tick, to set up several things at once. **Columns**,
  **Details pane** and **Look** open beside the menu. Look has the row height, the dates and the
  shape of the lanes, and keeps them in your VS Code settings. A value that the workspace sets is
  marked and cannot be changed there. **All settings…** opens the rest.
- Views as tabs: all branches, the current branch, local branches or the branches you choose;
  file, folder and line history; comparisons between two refs (their difference, or commit by
  commit as a rewrite); stashes, the reflog of HEAD or of any branch, and statistics.
- The tabs stay in one row. The tab in front has a close button after its name, and so has a tab
  you point at; middle click, <kbd>Delete</kbd> and the tab's menu close it too. Where room is
  short, the tabs move closer together, then their icons go; then a number says how many are out of
  sight, and lists all open tabs. The mouse wheel scrolls the row, and **New view** stays beside it.
- A file's history follows the file across renames: it goes on under the names the file had
  before, in one connected graph, and its label says how many there were. Follow renames in View
  options keeps a tab to the one name. Opened from a commit, it has that commit, selected: it is the
  history of the current branch, or of a branch that has the commit. <kbd>Enter</kbd> or a
  double-click opens what a commit changed in the file, folder or lines alone; **Open all changes** in
  its menu opens the whole commit.
- Details for one commit, two commits or a selection, with changed files that open in VS Code's
  diff editor; a file's menu opens it as it is now, in the working tree, too. For one commit,
  select the branch and tag count to see where it appears, or **Details** for the committer,
  parents and tag notes. A message wrapped by hand reads as whole paragraphs where its lines do
  not fit, while lists, quotes, code and trailers keep their lines. A long message folds where it
  would push the files out of view; **Show N more lines** unfolds it, and every long message after
  it, until **Show less**. A commit that changed thousands of files lists them at once, and shows
  how many lines changed as soon as git has counted them. Choosing another commit stops the count.
- The arrow before a changed file opens a short preview under it, for one commit, several commits, a
  comparison, a stash and an entry of the reflog alike: its first six changed lines, from as many
  places as they reach, with a line between places. The last row counts the changed lines that are not shown and opens the whole diff.
  A file that was added, deleted or renamed, is binary or too large, or changed only its mode says so
  in words. Changes of whitespace at the start or end of lines are left out when VS Code's diff editor
  leaves them out (`diffEditor.ignoreTrimWhitespace`).
- The details sit beside the graph, and below it once the view is narrow. To keep them on one side,
  right-click the details button, or open **Details pane** in View options, and choose **Beside the
  graph** or **Below the graph**. The choice holds for every view with details, wherever there is
  room for it.
- The buttons at the two ends of the toolbar show and hide the branches and the details, and the
  filled side of their icon says that the pane is open. A button in color means that something is set
  out of the ordinary: on **View options** another order, or merge commits hidden.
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
- The first row says that there are uncommitted changes, however narrow the graph, and then counts
  them: staged, modified and untracked where there is room, else staged and not staged.
- The pill of the branch checked out is filled with the color of its lane, deep enough for its name
  and counts to be read, also where you chose the lane colors yourself.
- A signed commit's details say what its signature is worth: whose it is, that its key is not
  trusted here, has expired or was revoked, that it is bad, or why it cannot be checked. git
  checks it (GnuPG or SSH) for the selected commit only, unless the graph's signature column shows;
  a signed tag is checked the same way.
- Search by text, author (`@name`), hash (`#1a2b3c`), path (`file:`), message (`message:`) and date
  (`after:`, `before:`), for the commits that added or removed a text (`changed:`), and for those
  that the last fetch brought (`fetched:last`). Use **Search options** to read the search as
  regular expressions. **Highlight** makes the commits found stand out, and **Filter** leaves only
  them. That choice and the buttons to step through the matches show while you search, and the
  choice holds across ordinary views. Tabs opened from Statistics or branch counts start in
  **Filter** and keep their own choice. Clearing the search keeps the selected commit in place.
- Combine searches with uppercase `AND`, `OR` and `NOT`. For example,
  `(message:retry OR message:timeout) AND NOT is:merge` finds either term outside
  merges. `NOT` applies first, then `AND`, then `OR`. Use parentheses to change
  that order. A group next to another filter implies `AND`.
- Use double quotes to search for the words themselves, as in `"OR"` or
  `message:"rock AND roll"`. Lowercase words remain ordinary text. Adjacent words
  still form a phrase. To match both words anywhere, write `retry AND budget`.
  Grouped searches support up to 64 clauses and 32 levels of nesting.
- Choose **Search help** in **Search options** or press <kbd>Ctrl</kbd>+<kbd>Space</kbd> in the box to insert a filter.
  Arrow keys move through suggestions, Enter accepts one and Escape dismisses them. Under
  **View options**, choose **Search help** to show suggestions automatically, on demand, or
  turn them off and keep just the reference. **More filters** includes the older Git date
  operators and the filters used for hotspot histories.
- The search box grows as the query gets longer. **Fields only** is the
  default. In **Search options**, choose **Query colors** to color values too, distinguish
  value types, or use plain text. An unfinished quoted value stays neutral, and the
  preceding filters stay in effect while you finish it.
- If the query fails, hover over **Error** or press <kbd>Tab</kbd> to focus it and
  read the explanation. Move away, resume typing or press <kbd>Esc</kbd> to dismiss
  it and keep your query.
- Use `authored:2026-09-21..2026-09-27` for the whole week in your time zone, or
  `committed:2026-10-03` for a commit date. Combine both to find work committed later.
  Leading zeros are optional for months and days. A year, month, day, minute or second
  includes the whole unit. Ranges include both ends.
  For example, `authored:">=2026-09-01 09:00" authored:<2026-10` stops before October.
  The original `after:` and `before:` still accept Git dates such as `after:"two weeks ago"`.
- Search for the person who recorded a commit with `committer:`. Use `contributor:"Jane Doe"`
  for the exact Statistics author, with mailmap aliases, spacing and case handled the same way.
  Repeated contributors or branches include any of the names. Different filters work together.
  Use `is:merge` or `is:nonmerge` to narrow by commit type.
- Within the displayed history, `branch:feature/login exclude:main` finds commits reachable
  from feature/login that main lacks. Click an ahead or behind count in **Branches** to
  open the corresponding history. For a tag or other revision base the tab uses the compared
  commit IDs.
- A search shows what it matched: the words are marked in the subject, author, hash, branch or tag.
  What a row does not show is quoted after the subject, with an icon for where it is from: the
  description, a file, a changed line or the author's email. The commit's details and pop-up mark
  the same words, and a long description opens at the first of them.
- Every other search and filter marks its matches the same way: the branches pane, the Branches view,
  the lists to pick from, the files of a commit and the console. A name too long for its place is cut
  around the match.
- Blame annotations with an age heat bar (their width and how they name authors and dates are
  settings), and history for a file or a range of lines.
- The history of every open repository in one graph.

## Operations

- Checkout, branches, tags, reset, revert, cherry-pick, merge and rebase, from menus or by
  dragging commits, branches and tags in the graph.
- A commit's menu starts with the branches and tags on it, each with the menu its own pill has.
  Where one branch stands on the commit, checking it out, merging and rebasing take the branch, so
  you do not end up on no branch; **Check out this commit (detached)** is there too. The `+1` beside
  a commit opens the menu of the name behind it, or a list where there are several.
- The common actions on a commit fit a panel 360 px high. **Copy** has the hash (<kbd>Ctrl</kbd>+<kbd>C</kbd>
  copies it too), the message and the patch. What cannot be done with the commit is left out.
  **More** has the rest: the history from there, its parent and child, bisect, reset and, where the
  commit cannot be edited, the reason.
- **New branch from here…** in the menu of a branch, a remote branch or a tag starts one there.
- A review before each operation: the git commands with an explanation of every flag, the refs
  that move, commits that would be left behind, and conflicts predicted with `git merge-tree`
  without touching the working tree. Beside the buttons it says whether Undo takes the operation
  back, or what stays. The button is red only for what Undo cannot take back, such as deleting a
  branch on the remote.
- Undo and Redo for every operation that changes the repository, rebases included. Uncommitted
  work that an operation could lose is saved first and restored exactly.
- The message after an operation shows how long it stays, with its Undo: a line along its bottom
  edge runs out with the time. While you point at the message, the line fills up again and waits.
  With reduced motion there is no line. A message makes way for a review that opens. If it offers
  something, it is back when the review closes.
- Checkout stops if switching would overwrite ignored files. When creating a branch,
  uncheck **Switch to the new branch** to stay on the current branch and keep your local files.
  The review names the branch, tag or commit it starts from, and says how many changed files come
  along.
- When uncommitted changes are in the way of a checkout, or of a new branch that starts elsewhere,
  the review asks what to do with them: take them along, or leave them on the branch, in a stash.
  It says beforehand which files will conflict (with Git 2.40 or newer). When they all fit, taking
  them along is chosen for you. Undo goes back to the branch and to the changes as they were.
  When you check out a branch that you left changes on, the message offers to bring them back.
- Uncommitted changes that are in the way of a revert or cherry-pick can be carried over.
- A merge, cherry-pick or revert can stop before committing, which leaves the result staged to
  look over or adjust. A merge then waits to be concluded or aborted, from the banner or the
  commit box; a cherry-pick or revert leaves the changes of all its commits staged with nothing in
  progress, and Undo takes them out again.
- A merge lists its ways, each with what it does to the two branches: a merge commit, a
  fast-forward or a squash. The one git would take by itself is chosen in advance, and a setting
  that decides it is named (`merge.ff`, the branch's `mergeOptions`). A way that is not possible
  says why.
- Where a review offers several ways to do a thing, they stand one under the other, each with
  what it means. While a review has more below, its text fades out at the lower edge.
- The rarer choices of a merge sit under More options: stopping before the commit, and whose
  lines to keep where both sides changed the same ones, named by their branches. Histories with
  no commit in common are merged when told to (`--allow-unrelated-histories`): the review offers
  that only when it is what stops the merge.
- An action chosen from a menu with <kbd>Shift</kbd> held is reviewed first, even when it would
  run at once: that is where the options of a cherry-pick or revert of one commit are.
- While a menu is open, what it acts on stays clear and the rest is tinted: the commit, branch,
  file or stash, every one selected with it, a name in the graph, a heading, a tab or a button.
  After a drop, that is what was dropped and the commit it was dropped on.
- When git stops on conflicts, the files come into view in the side panel, among the uncommitted
  changes. A line above the history says what is going on and how many files are left. From another
  commit or tab, **Show conflicts** leads back to them.
- Each file has one button, **Resolve**, with the ways to settle it: line by line in VS Code's merge
  editor, by hand in the file, or with the whole file of one side, named by its branch. Keep or Use
  leaves out all that the other side changed in the file, and the menu says so. A file with no
  conflicts left is not a warning any more: it only waits to be marked as resolved.
- A resolved file keeps its row until the operation is over. It says whose version the file has, or
  that it was merged by hand, and **Reopen** brings the conflict back as git left it. The focus goes
  on to the next open file, then to the button that concludes the merge.
- **Resolve all** takes one side for the files that are still open, and asks first when it would
  replace something you edited since git stopped. When no file has conflicts left, one button marks
  them all as resolved.
- A file that still has conflicts marked is staged as resolved only after Lanefold has asked, with
  their number.
- The message of a merge is below the files, with the button that concludes it. What you wrote there
  is kept while you look at other commits. A rebase, cherry-pick or revert goes on from the same
  place, and is skipped or aborted from the line above the history. A stash applied with conflicts
  has the list too, though git has nothing to continue then: **Done** closes it.

## History editing

- An interactive rebase editor in the graph: reorder, squash, fix up, reword, drop, stop to edit
  and split commits, with the keyboard or by drag and drop.
- Drag a heading to move a column or drag its edge to resize it. Double-click an edge to fit the
  text. The Author menu offers avatars, compact names or standard width. **Choose columns** also
  lets you hide fields and reset the layout. The editor remembers its own layout. The action,
  commit lane and conflict indicators stay in place, and moving columns leaves the plan untouched.
- Beside the list, Changes shows the files of the selected commit as you walk through the list, or of
  each selected commit. A file opens to a short preview, or in the diff editor. Result shows the
  commits the edit gives, and comes by itself while you write a message, in a box that grows with
  it. The tab you pick is there the next time; drag the divider to give it more or less room.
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
- Merge commits do not stop an edit or a rebase. As git does, it replays the commits they brought in
  one after another, in a straight line, and says so before anything runs. A branch that merged
  its target is rebased onto it the same way.
- What a merge changed itself, beyond joining the two sides, is in no other commit, and git's own
  rebase loses it. Lanefold finds it, names the files, and keeps it as a commit of its own, which
  can be reworded, folded into the commit below it or dropped. Laid out where they are, the commits
  are compared with the files as they are now: **Same files as now** means that nothing gets lost.
- A plain rebase can keep the merge commits instead (`--rebase-merges`), and move other branches that
  point at its commits along with them (`--update-refs`); both start out as git is set to.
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
  another message, which were dropped or added. After an edit made in Lanefold, a commit that was
  folded into another one says so and names the commit it is in now, after a restart too. For a
  rewrite made elsewhere, or an edit that was undone or is no longer remembered, a commit that
  none after is like says only that: it was dropped, or folded into another one. A changed commit
  lists the files whose changes differ, and a file opens as the old commit's change to it against
  the new one's. Only each
  side's own commits are compared: after a rebase onto a newer target, the target's commits are
  not listed as added. It opens from Compare with before in the operation's toast, from a reflog
  entry, from a branch that is ahead of and behind its upstream, and from As a rewrite in any
  Compare tab. Drag the divider between **Before** and **After** to give one side more room.
  Double-click it to restore equal widths. In a short, narrow panel, select a row and choose **View details** or press
  Enter. Step through commits with **Previous commit** and **Next commit**. **Back to commits**
  or Escape returns to the selected row. **Summary** shows the totals, comparison basis and notes.
- Split a commit by committing its changes in parts.

## Changes and commits

- Stage and unstage files, hunks or single lines in the details pane. A file's menu has what the
  buttons on its row do. From the keyboard, staging a file moves on to the next one. In a short
  panel, expanding a file folds the commit form and keeps hunk actions visible as you scroll.
  **Commit message** reopens the draft without clearing selected lines.
- What acts on a whole list of changes is on its heading: **Stage all** or **Unstage all**, **Open
  all**, and **Discard all…** or **Clean…**. A right-click on the heading (or
  <kbd>Shift</kbd>+<kbd>F10</kbd> on one of its buttons) has the same, and stashes only that list.
  The menu of **Uncommitted changes** in the graph opens them all in one diff, and discards or
  cleans as well. The button beside **Commit & Push** stashes everything.
- Commit, amend and sign off from the commit form. The message being written is kept per repository
  until it is committed: it is there again after the window reloads, and the same in the panel and in
  an editor tab. More options skip the hooks, name another author, credit co-authors, allow an empty
  commit, or make an amended commit yours. When a hook refuses a commit, what it printed stays in
  view.
- Discard files, hunks or lines, with Undo.
- Ignore an untracked file, its folder or every file with its extension from the file's menu: for
  everyone (`.gitignore`) or only in this clone (`.git/info/exclude`).
- Stop tracking a file or folder that should not be in the repository (`git rm --cached`): it
  stays on disk, is added to `.gitignore` unless you say otherwise, and Undo tracks it again.
- Clean the working tree after a review that lists what goes: untracked files, ignored ones too,
  or only those. Expand a folder to see its contents. Lanefold checks the list again before
  running Git. If it changed, Clean stops and marks new paths for a fresh review. Undo can
  restore untracked files from the snapshot. It cannot restore ignored files.
- The top bar counts the stashes, beside what there is to pull and push, and opens their list. Save,
  apply, pop and drop stashes, or start a branch from one (`git stash branch`): it begins at
  the commit the stash was made on, with its changes back there. Undo puts a stash back where it
  was on the list. Double-click a stash to look at its changes: only its buttons and its menu change
  your files.

## Branches and remotes

- A branches pane with folders, remotes, tags, stashes, favorites and ahead/behind counts. Headings
  and folders say how many branches they hold, and a heading stays in sight while its branches
  scroll. The scroll bar shows only while you scroll or point at the pane's right edge.
  The branch you are on comes first and the main branch second, before the folders; one that shares a
  folder with others also keeps its row there. A folder that holds one branch is one row with it
  (`docs/onboarding`), and one that holds only a folder is one folder. The folders of a remote start
  folded: what you open stays open, for each repository on its own, and the menus of **Branches** and
  of each remote fold or unfold all.
  In a view narrower than 900 px, open it from the toolbar when you need it; where the details do not
  fit beside it, the two take turns.
- Find a branch by any words of its name, in any order: `rack view` finds `feature/rack-view`, in the
  pane and in the Branches view alike. When the pane finds nothing and some branches are not fetched,
  **Look in Branches** goes on in the Branches view with the same words.
- The top bar names the repository and its branch, and each is a button. The repository opens the menu
  of repositories, with the branch each is on, and of submodules and remotes. The branch opens
  **Switch branch**: the branches used lately, then the other local ones and the remote ones without a
  local branch, each with its age and what it has to push and pull. Type words of a name in any order
  to find one. **New branch** below the list starts one of the name you typed at the current commit.
- Select several branches and act on all of them: hide or show them, open a view of only these,
  compare two, copy their names, or delete them after a review. A folder's menu does the same for
  every branch in it, and starts a new one there.
- The eye beside a branch or folder shows or hides it in the view, or adds it to a view of the
  current branch or of chosen ones. The toolbar says how many are hidden and brings them back.
- A Branches view, from **New view** or **Show Branches**, for finding one branch among thousands:
  - Search by name, best match first. Sort by name, remote, author, date or commits ahead.
  - Narrow the list by the age of the latest commit: pick one, or type your own, such as
    `45 days`, `over 2y`, `2024`, `Mar 2025` or `3 to 6 months`.
  - Check off one author or several, or list the branches of everyone but them. Show only merged
    branches, or only those that are not.
  - Check off what to list branches from: local ones and each remote. **Only** at the end of a row
    leaves out the rest. **Local only** lists branches that are on no remote, and **Remote only**
    those with no local branch.
  - See how far each branch is ahead of and behind the main branch, which is what the remote calls
    its default. Compare with any other branch instead.
  - Its details pane says more of the branch or branches selected. The button at the right hides it.
  - Drag a column heading to move the column, and the edge between two headings to resize it.
    Double-click the edge to fit the text. The latest commit has the room the other columns leave.
  - Right-click **Author** or open **Author width** under **View options** and **Columns** to choose
    **Avatar only**, **Compact names** or **Standard width**. Hover over the avatar for the full name
    and email. **Reset widths** keeps the columns you chose and their order. The Branches view and
    the graph remember their layouts separately.
  - Widen the date, commit hash or counts to see more detail. The date format in **View options**
    applies to the graph and the Branches view.
  - Three columns are off until you switch them on: where a branch is on a remote with what is left to
    push and pull, and the files and the lines it changes since it left the branch compared with. Files
    and lines are read only while their column shows, and only for the branches in view.
  - **View options** says which columns show, what the branches are compared with, and whether
    the details go beside or below the list.
  - Select one branch, several or everything found to show them in the graph, compare them, delete
    them or stop fetching them.
- Choose what to fetch from a remote: all its branches, only these, or all but these, by name or by
  a pattern such as `release/*`. The copies left out are removed here, and nothing changes on the
  remote. The main branch and those your local branches pull from are kept by **Only these**. The
  setting is git's own (`remote.<name>.fetch`), so every tool that fetches follows it.
  - **Stop fetching…** in the menu of a remote branch, several or a folder leaves out just those.
  - The Branches view also looks among the branches that are not fetched, and fetches one once,
    from now on, or to check it out.
  - Select several that are not fetched, or all of them, to fetch them in one go: once, or from now
    on. A selection holds branches that are here or branches that are not, never both. What was
    fetched stays selected, and one that the remote no longer has does not stop the others.
  - The form says how many come with the fetch, and offers a pattern such as `alice/*` when the names
    chosen are all the branches it stands for.
- Stashes show where they were made: the branches pane lists them with message, branch and age,
  and the commit a stash was made on carries a pill with their number in the graph. Both have the
  stash's menu.
- Fetch, pull and push, with results in plain words. Force pushes, and deleting or renaming
  branches on a remote, always use `--force-with-lease`.
- See what came: **Show** in the message after a fetch or a pull, and later on **Show the 5 commits
  fetched last** in Fetch's menu, search the graph of all branches for the commits it brought.
  <kbd>Esc</kbd> ends that and brings back what you had searched for. A fetch in the background
  counts too, one that brings nothing does not, and a reload keeps it.
- See how far a fetch is: the Fetch button and the remote's section show which remote it is, and
  the section of a remote fetched for the first time shows the stage, percentage, size and time.
  Git does not say how far it is when it fetches all remotes at once.
- Right-click Fetch, Pull or Push (or press <kbd>Shift</kbd>+<kbd>F10</kbd> on the button) to
  choose options for one operation. Each shortcut opens a review, even with confirmations off.
  <kbd>Shift</kbd>+click opens the review directly.
  - Fetch from one remote or all of them, prune deleted remote branches and fetch all tags.
  - Pull from another branch or choose fast-forward only, rebase or merge. Without an upstream,
    Pull opens the menu so you can choose a remote branch.
  - Push to another branch, include annotated tags or skip the local pre-push hook for this
    push (`--no-verify`). Server checks still apply. The commit box’s Skip hooks applies to the
    commit alone. When the branches have diverged, the menu also offers a force push with lease.
- When the remote branch has commits that yours lacks, the review of a push names them and offers
  two ways on: replace them (with a lease), or pull first and push then. It chooses Replace when they
  are the ones you amended, rebased or dropped, and Pull first when one of them was never in your
  branch. On `main` and other shared branches, and where Git keeps no record (reflog) of the branch,
  it chooses nothing.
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
- Merge Branch, Cherry-Pick, Create Tag, Check Out, Commit, Stage All Changes, Unstage All Changes,
  Discard All Changes, Apply Stash, Pop Stash, Show Stashes, Show Reflog and Show Branches are
  commands too, for the Command Palette or for keys of your own (none has a default keybinding).
  Merge Branch picks a branch or a tag; Cherry-Pick picks a branch, then the commits the current
  branch lacks; Check Out takes a tag or a commit, and branches stay with Switch Branch. They are
  listed while a repository is open.

![The Switch Branch picker over the Lanefold graph, with recent branches first, and the branch in the status bar](https://gist.githubusercontent.com/gubenkoved/66fff765499dc9a41fddfc132bbf5861/raw/switch-branch.png)

## Code hosts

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

## More

- Statistics for a branch or the whole repository: activity over time, a weekday by hour punch
  card, contributors, the most changed files and folders, languages and line counts (for the
  latest 20,000 commits, or for every commit). Choose a preset, a rolling duration or a start
  and end date. Search contributors by name or email and select several to combine their
  statistics. **Show commits** opens the filtered history. Languages describe the current
  checkout regardless of the history filters.
- Select the interval beside **Activity** to group commits and lines by day, week, month,
  quarter or year. **Auto** chooses an interval for the time range, such as weeks for the last
  two years. On narrow screens, scroll the chart horizontally to see earlier periods. Shorten
  the range if an interval is unavailable.
- In **View options** beside Activity, choose **Author date** (the default) for when work
  was written, or **Commit date** for when the commit was recorded. Both keep the same authors.
  Calendar days use your time zone. The punch card uses the recorded offset for the selected date.
  Choose **Logarithmic** to keep small counts visible alongside spikes or **Linear** to compare
  totals proportionally. The same menu controls how many commits have their lines counted.
- Select a bar to open that period's commits. Merge commits count toward activity but their
  diffs are excluded from line totals. Right-click a bar or press Shift+Enter to see only
  the commits counted for lines. Right-click a contributor or press Shift+Enter to open their
  history. Choosing a hotspot keeps the date range and contributors and follows renames.
  The resulting `hotspot:` or `folder:` query uses `counted:` to identify the window of
  non-merge commits counted so far, newest first. A large window can take time to reopen.
- Drag the bottom edge to adjust the chart height. Drag the edge
  beside **Author**, **File** or **Folder** to share space with the commit bars. Double-click
  a divider to restore its usual size.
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
  stash goes back on the stash list. A double-click opens the changes of an entry, lost or not.
  Stashes, the reflog and lost commits look and work alike. What git noted about an entry of the
  reflog is at its name in the details (`HEAD@{2}`): point at it, or reach it with Tab.
- The Git Console lists every git command Lanefold runs, with its output and timing, and runs the
  ones you type: the way to what Lanefold has no button for. A typed command gets a button's
  safety net: a snapshot first, then Undo and Redo for the branches, tags and files it changed (a
  command that only reads, such as `status` or `log`, just runs). There is no shell and no
  terminal behind it: pipes, redirection and file name patterns are refused with the reason, and
  where git would open an editor it stops and says what to do instead. **Lanefold: Run Git
  Command…** puts the cursor there.

Lanefold follows the VS Code theme, including high contrast, and works entirely from the
keyboard. Where a color of the theme is too weak to read on the row or button it is used on,
Lanefold makes it stronger, only as much as it takes.

## Opening Lanefold

Lanefold needs VS Code 1.100 or later and git 2.30 or later. Conflict prediction needs git 2.40
or later.

Open it with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd> (<kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd>
on macOS) or run **Lanefold: Open** from the Command Palette. Every command is under
**Lanefold:** there.

Lanefold lives in the bottom panel, and **Lanefold: Open in Editor Tab** gives it a full-size tab.
Commands go to the view in use: one that is on screen (the one used last, when both are), else
the one used last, brought forward. The panel opens only when there is neither.

## Keyboard

| Where          | Keys                                                                                                                                                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Graph          | <kbd>↑</kbd> <kbd>↓</kbd> select, <kbd>←</kbd> <kbd>→</kbd> go to a child or the parent, <kbd>Enter</kbd> open the changes, <kbd>Shift</kbd>+<kbd>F10</kbd> menu, <kbd>F2</kbd> reword                                                                          |
| Graph          | <kbd>Ctrl</kbd>+<kbd>F</kbd> or <kbd>/</kbd> search, <kbd>F3</kbd> next match, <kbd>Ctrl</kbd>+<kbd>C</kbd> copy hashes, <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> redo                                                  |
| History editor | <kbd>P</kbd> pick, <kbd>R</kbd> reword, <kbd>E</kbd> edit, <kbd>I</kbd> split, <kbd>S</kbd> squash, <kbd>F</kbd> fixup, <kbd>D</kbd> drop, <kbd>O</kbd> open the changes, <kbd>Alt</kbd>+<kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>Ctrl</kbd>+<kbd>Enter</kbd> apply |
| Branches       | <kbd>Space</kbd> show or hide in the view, <kbd>Enter</kbd> go to the commit (a stash: the one it was made on), <kbd>F2</kbd> rename, <kbd>Delete</kbd> delete (a stash: drop)                                                                                  |
| Branches       | <kbd>Shift</kbd>+<kbd>↑</kbd> <kbd>↓</kbd> select several, <kbd>Ctrl</kbd>+<kbd>A</kbd> select all listed, <kbd>Esc</kbd> select none, <kbd>Shift</kbd>+<kbd>F10</kbd> menu                                                                                     |
| Branches view  | <kbd>Enter</kbd> show in the graph (not fetched: fetch those selected), <kbd>Shift</kbd>+<kbd>↑</kbd> <kbd>↓</kbd> select several, <kbd>Ctrl</kbd>+<kbd>A</kbd> select all of a kind, <kbd>Shift</kbd>+<kbd>F10</kbd> menu                                      |
| Column heading | <kbd>←</kbd> <kbd>→</kbd> the next heading, <kbd>Alt</kbd>+<kbd>←</kbd> <kbd>→</kbd> move the column, <kbd>Shift</kbd>+<kbd>F10</kbd> menu, <kbd>↓</kbd> back to the commits                                                                                    |
| Column heading | <kbd>Shift</kbd>+<kbd>←</kbd> <kbd>→</kbd> resize the column in the graph, Branches or history editor                                                                                                                                                           |
| Stashes        | <kbd>Enter</kbd> open the changes, <kbd>Delete</kbd> drop, <kbd>Shift</kbd>+<kbd>F10</kbd> menu                                                                                                                                                                 |
| Reflog         | <kbd>Enter</kbd> open the changes, <kbd>Shift</kbd>+<kbd>F10</kbd> menu (in Lost commits too)                                                                                                                                                                   |
| Changed files  | <kbd>↑</kbd> <kbd>↓</kbd> move, <kbd>→</kbd> <kbd>←</kbd> show or hide a file's changes, <kbd>Shift</kbd>+<kbd>F10</kbd> menu                                                                                                                                   |
| Tabs           | <kbd>Alt</kbd>+<kbd>←</kbd> <kbd>→</kbd> move, <kbd>F2</kbd> rename, <kbd>Delete</kbd> close                                                                                                                                                                    |
| Git Console    | <kbd>Enter</kbd> run the typed command, <kbd>↑</kbd> <kbd>↓</kbd> the commands typed before                                                                                                                                                                     |
| Blame          | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>[</kbd> annotate the previous revision, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>,</kbd> back, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>.</kbd> forward                                                                               |

<kbd>Shift</kbd>+click selects a range of commits and <kbd>Ctrl</kbd>+click adds one. In the history
editor, dropping a commit onto another squashes it (<kbd>Alt</kbd> for fixup). In a menu, typing goes
to the next entry that starts with the letters typed, <kbd>Space</kbd> ticks, <kbd>→</kbd> opens what
is folded, <kbd>←</kbd> or <kbd>Esc</kbd> goes back, and <kbd>Shift</kbd>+click or
<kbd>Shift</kbd>+<kbd>Enter</kbd> opens the review of the operation first.

A review starts on its text field, or else on the button that runs it, so <kbd>Enter</kbd> goes on.
One that takes something away starts on **Cancel**, and <kbd>Enter</kbd> in its text field only
goes to the button. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> runs a review from anywhere, and <kbd>Esc</kbd>
cancels it.

## Settings

| Setting                           | Default       | What it does                                                                                |
| --------------------------------- | ------------- | ------------------------------------------------------------------------------------------- |
| `lanefold.confirm`                | `destructive` | When to review an operation first: `always`, `destructive` or `never`.                      |
| `lanefold.fetch.interval`         | `0`           | Minutes after which a repository's remotes are fetched again in the background; `0`: never. |
| `lanefold.graph.style`            | `curved`      | Curved or angular lanes.                                                                    |
| `lanefold.graph.density`          | `comfortable` | Row height: `compact`, `comfortable` or `spacious`.                                         |
| `lanefold.graph.colors`           | none          | Your own lane colors (CSS colors) instead of the theme's palette.                           |
| `lanefold.log.order`              | `topo`        | Commit order of new views: `topo` keeps each branch together, `date` sorts by date.         |
| `lanefold.dateFormat`             | `relative`    | Graph and Branches dates use `relative` (“2h ago”) or `absolute` (day and time).            |
| `lanefold.views.defaultTabs`      | All, HEAD     | The tabs a repository opens with the first time (HEAD shows the current branch).            |
| `lanefold.animations`             | `full`        | `full`, `reduced` or `off`. The system's reduced motion setting always applies.             |
| `lanefold.popupTint`              | `50`          | Popup tint (0 to 100 percent). Set `0` to turn it off. Hover cards never add tint.          |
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
