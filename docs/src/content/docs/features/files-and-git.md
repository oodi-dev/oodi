---
title: "Files and Git"
sidebar:
  order: 1
---

Browse files or manage Git from the active pane's directory. The desktop
footer shows a few keys for the current selection. Press `?` or click
**all keys** to see the full list above the footer. Unavailable actions
are dimmed. Use Page Up and Page Down to scroll the list. Press `?`
again to hide it. In a filter, search or rename field, `?` types a
question mark.

On tablets, tap **Filter** to narrow the list. In Files, **Search**
finds names or contents below the current directory. Tap a file to preview
it and use the actions at the bottom. Tap **More** for additional actions,
including **Copy path** and **Insert path**. Tap the three dots beside a
folder to act on it without opening it.

<oodi-demo name="files" label="Demo: the file browser's filter, file search, and content search, then Git mode"></oodi-demo>

## File browser

`<prefix> + f` opens the file browser with a preview of the selected entry.

![The file browser with a rendered Markdown preview](../../../assets/screenshots/file-browser-dark.png)
![The file browser with a rendered Markdown preview](../../../assets/screenshots/file-browser-light.png)

| Key                         | Action                                                 |
| --------------------------- | ------------------------------------------------------ |
| `j` / `k`, arrows           | Move                                                   |
| `g` / `G`                   | First / last entry                                     |
| `l`, Right                  | Enter a directory                                      |
| `h`, Left, Backspace        | Parent directory                                       |
| `~`                         | Home                                                   |
| `Enter`                     | Open a file in the [editor](editors.md), or `cd` the pane to a directory |
| `Ctrl+Enter`                | Type the path into the pane                            |
| `/`                         | Filter this directory by name                          |
| `f` / `s`                   | Search file names / file contents below this directory |
| `.` / `i`                   | Show dotfiles / gitignored files                       |
| `Space`                     | Select several entries                                 |
| `y` / `x` / `p`             | Copy / cut / paste                                     |
| `a`                         | New file or folder (end the name with `/` for a folder) |
| `r`                         | Rename                                                 |
| `d` / `D`                   | Move to trash / delete permanently (asks first)        |
| `Ctrl+D` / `Ctrl+U`         | Scroll the preview                                     |
| `m`, `w`                    | Preview fills the dialog, wrap lines                   |
| `q`, `Esc`                  | Close                                                  |

In Files, `+` marks staged changes, `~` marks changes since staging and
`?` marks an untracked file. A file can show both `+` and `~`. Folder
markers summarize the changes inside that folder.

Previews cover code with syntax highlighting, Markdown, JSON, CSV, images (`v` shows an SVG's source),
PDF, video, audio, and HTML (rendered without scripts; `v` shows the source).
A directory previews as a tree.

The editor can’t show binary files. For those, `Enter` or the touch action
reads **Open on server** and starts the default app on the machine running
oodi, which may not be the device you are using. Files stays open and reports
whether the server accepted the request. It can’t tell whether a window
appeared. A server without a desktop, or without an app for the file, usually
reports an error. The same label appears in Git, filters and search.

If a folder won’t open, Files tells you which directory is still on screen.
Check the path and permissions, then choose **Retry** or open another folder.

Name search uses `fd` and content search uses `rg` when they are installed,
falling back to `find` and `grep`. Both show at most 100 results. Searches
and filters here, as elsewhere in oodi, ignore case unless the query has an
uppercase letter.

**Partial results** means content search couldn’t read everything. You can
open the matches it found. If there are no matches, the message applies
only to files that oodi could read. Check permissions before ruling out
a match in the other files.

If the connection drops, Files runs your current search again when it
reconnects. If a search tool is missing, install it on the oodi server.

## Git mode

`<prefix> + g` opens the pane's Git status and shows the selected file's diff.

![Git mode: staged, unstaged, and untracked files beside a diff](../../../assets/screenshots/git-mode-dark.png)
![Git mode: staged, unstaged, and untracked files beside a diff](../../../assets/screenshots/git-mode-light.png)

| Key                 | Action                                              |
| ------------------- | --------------------------------------------------- |
| `s` / `u`           | Stage / unstage the file. On a header, `s` stages the section. |
| `S` / `U`           | Stage tracked changes / unstage everything                          |
| `d` / `D`           | Discard the file's changes / all unstaged changes (asks first) |
| `c`                 | Commit: subject and body, `Ctrl+Enter` to confirm   |
| `Enter`             | Open the file in the editor, at the first change    |
| `B`                 | Branch changes from status or the log               |
| `o`                 | Log: the latest 200 commits with their diffs; `s` returns |
| `w`                 | Ignore whitespace in diffs                          |
| `+` / `-` / `0`     | More / fewer / default context lines                |
| `/`                 | Filter files, or commits in the log                 |
| `Tab`, `h` / `l`    | Fold and unfold sections                            |
| `q`, `Esc`          | Close                                               |

Before the first commit, oodi can't unstage one file. **Unstage all**
clears the entire staging area and keeps the files on disk. If you edited
a file after staging it, the staged version may differ from the one on disk.

### Branch changes

Press `B` or choose **Branch changes** (**Branch** on narrow screens) to
review the whole branch. Select a file to jump to its patch. **Uncommitted**
marks files with staged, unstaged or untracked changes. The view refreshes as
you work. If a refresh fails, the last diff stays visible with a warning while
oodi retries. Press `s` for status or `o` for the log.

The comparison starts at the last common commit of HEAD and the base.
When you merge the base into your branch, changes you pulled in from the
base drop out of the diff.
Tasks and workspaces use their recorded base, including a tag or commit
chosen with `--ref`. Elsewhere, oodi uses the default branch recorded by
the remote, such as `origin/HEAD`. With multiple remotes, oodi uses `origin`.
It prefers the remote-tracking branch (such as `origin/main`) over a local
copy and never fetches to open the view.
Without a remote or recorded base, choose **Status** to review local changes.
If you have a remote but its default is unknown, run `git remote set-head origin --auto` after
fetching, replacing `origin` with your remote's name if needed.
Unrelated histories have no common commit to compare from.

### Branches, remotes, stashes

As in Magit, one key opens a popup and a second runs an action. In the fetch,
pull, push, and stash popups, `-` followed by a letter toggles a flag first.
In [team mode](../configuration/access.md#homes), `git` runs in the home of
the member who asked, with their credentials and Git config.

| Key | Popup    | Actions                                                                 | Flags |
| --- | -------- | ----------------------------------------------------------------------- | ----- |
| `b` | Branch   | `Enter` check out, `c` create and check out, `n` create, `m` rename, `d` delete, `D` force delete | |
| `f` | Fetch    | `u` upstream, `e` another remote, `a` all remotes                        | `-p` prune, `-t` tags |
| `F` | Pull     | `u` upstream, `e` another branch                                         | `-r` rebase, `-f` fast-forward only |
| `P` | Push     | `u` upstream, `e` elsewhere, `t` tags                                    | `-f` force with lease, `-h` skip hooks, `-n` dry run |
| `z` | Stash    | `z` stash, `i` index only, `a` apply, `p` pop, `d` drop                  | `-u` untracked, `-a` all |
| `%` | Worktree | `Enter` visit, `c` create and visit, `n` create, `d` delete, `D` force delete, `l` lock, `p` prune | |

These run the `git` command, so your credentials, hooks, and config apply.

## Worktrees

A worktree gives a branch its own directory, which suits running one agent per
branch.

- `<prefix> + W` asks for a branch and opens a window in a new worktree for
  it. An existing local or remote branch is checked out; otherwise the branch
  starts at the pane's HEAD.
- `<prefix> + X` removes the pane's worktree and closes its panes. The branch
  is kept. It refuses the main worktree, uncommitted changes, a locked
  worktree, and panes still running a program. The worktree popup's `D` forces
  it.

Worktrees are created beside the repository as `<repo>-<branch>`. Change that
with `worktree-path`:

```toml
worktree-path = "~/worktrees/{repo}/{branch}"
```

[Go to](../start/first-steps.md#sessions) shows each window's branch and
finds windows by branch or repository.

## Pull request status

A pane on a branch pushed to GitHub, GitLab, or Gitea shows a badge with the
forge's logo, its pull request (a merge request on GitLab, as `!12`), review
status, and check counts (pipeline jobs on GitLab). Click it to open the pull
request or, if there's none, the branch.

oodi asks each forge through its CLI, so it never reads a credential. Install
the one you need and log in:

| Forge  | CLI                                         | Log in            |
| ------ | ------------------------------------------- | ----------------- |
| GitHub | [`gh`](https://cli.github.com)              | `gh auth login`   |
| GitLab | [`glab`](https://gitlab.com/gitlab-org/cli) | `glab auth login` |
| Gitea  | [`gt`](https://gitea.com/gitea/cli)         | `gt auth login`   |

In [team mode](../configuration/access.md#homes), status is polled with the
server's own login, not a member's: log the CLI in for the server's account,
as a service account.

Only github.com, gitlab.com, gitea.com, and the hosts you list are asked, so a
remote can't send a CLI's credentials elsewhere. List self-hosted instances,
or turn a forge off:

```toml
[github]
enabled = true
hosts = ["github.example.com"]   # GitHub Enterprise hosts to ask too

[gitlab]
hosts = ["gitlab.example.com"]

[gitea]
hosts = ["gitea.example.com"]
```

If your Gitea instance uses a custom port or serves from a subpath, list its
full base URL, such as `https://gitea.example.com:8443/git`, and use a web
remote on that URL.

Gitea can't look pull requests up by branch, so badges search the 50 most
recently updated ones.
