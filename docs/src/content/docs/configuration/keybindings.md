---
title: "Key bindings"
sidebar:
  order: 2
---

Press and release the prefix, then press the bound key. Use
`<prefix> + ?` to see your current bindings: key help opens on the keys
where you are, a window's or a page's, with the others in the next tab. The
command palette and the [key overlay](../features/key-overlay.md) also name
the keys where you are.

In key hints, `^` means Ctrl. For example, `^d` means `Ctrl+D`.
After you press the prefix, the bar shows it in the accent color. The
expanded sidebar shows the keys you can press next in place of counts.
The counts return when you press a key or cancel with Esc.

Keys differ between windows and [pages](../agents/index.md#side-nav-and-pages)
(Tasks, Epics, and the rest). Each has its own table, and some actions
are shared: they mean the same in both.

| Table            | Holds                                                  |
| ---------------- | ------------------------------------------------------ |
| `[keys]`         | Windows' actions, and the shared actions               |
| `[page-keys]`    | Pages' actions: `new-task`, `new-epic`, `new-workspace`, `new-chat`, `recent-windows` |

```toml
prefix = "C-a"   # the default: Ctrl+A

[keys]
split-vertical = "|"
split-horizontal = "-"
resize-pane-left = "M-ArrowLeft"
page-epics = "F2"   # shared: opens Epics from anywhere

[page-keys]
new-task = "n"
recent-windows = "F3"
```

A key is one character or a name such as `Space`, `Enter`, `Tab`, `Escape`,
`ArrowLeft`, or `F1`-`F12`, with optional `C-` (Ctrl) and `M-` (Alt)
modifiers. Setting a key replaces the action's default binding.

On a page, a key set in `[page-keys]` comes first, then a shared
action's key set in `[keys]`, then the defaults. A key bound to nothing there
shows a short hint and does nothing; it never leaves the page, not even for
a VS Code key pressed after the prefix. A window's action picked from the
command palette shows the last window first, then runs.

A key you set takes the key from any default bound to it. If two actions you
set share a key, `[page-keys]` wins on pages, and otherwise the
action first in alphabetical order.

Settings' **Key binds** section edits both tables. It lists keys in three
groups: Windows and Shared edit `[keys]`, Pages edits `[page-keys]`. The
page actions are under Shared, showing their key on pages until you set
one. Click a key, then press the new one, with Ctrl or Alt if you like;
Esc cancels. When a key you set takes another action's key, that action
stays listed and says which action now runs on its key. A key that is the
prefix itself can't follow the prefix, and its row says so.

## Windows

| Key                     | Action                                 |
| ----------------------- | -------------------------------------- |
| `%` `"`                 | `split-vertical`, `split-horizontal`   |
| Arrows                  | `navigate-left`, `-right`, `-up`, `-down` |
| `o` `;`                 | `next-pane`, `last-pane`               |
| `x` `z` `q`             | `kill-pane`, `zoom-pane`, `display-panes` |
| `{` `}`                 | `swap-pane-back`, `swap-pane-forward`  |
| `Space`                 | `next-layout`                          |
| `C-Arrow`               | `resize-pane-<direction>`, by 1 cell   |
| `M-Arrow`               | `resize-pane-<direction>-5`, by 5 cells |
| `PageUp` `PageDown`     | `scroll-page-up`, `scroll-page-down`   |
| `/` `[` `]`             | `search-pane`, `capture-pane`, `paste-clipboard` |
| `c` `n` `p`             | `new-window`, `next-window`, `prev-window` |
| `0`-`9`                 | Select a window (not rebindable)       |
| `,` `&`                 | `rename-window`, `kill-window`         |
| `w`                     | `recent-windows`                       |
| `$`                     | `rename-session`                       |
| `W` `X`                 | `new-worktree`, `remove-worktree`      |
| `f` `g`                 | `file-browser`, `git-view`             |
| `e` `b`                 | `editor`, `browser`                    |
| `T`                     | `new-task`                             |
| `A`                     | `new-chat`                             |
| `m`                     | `toggle-latex`                         |

`new-workspace`, `new-epic`, `kill-session`, `last-window`, `editor-native`,
`editor-neovim`, `editor-vscode`, `toggle-chat`, and the
[native editor](../features/native-editor.md#actions)'s `editor-*` actions
are unbound.

`kill-pane`, `kill-window`, `kill-session`, `remove-worktree`, and
`shut-down-vscode` (while VS Code runs) ask first.

## Pages

Lowercase keys go to a page, uppercase ones create something. The pages are
shared actions: most have these keys only on pages, and setting one
in `[keys]` moves it in windows too. `t` for Tasks and `r` for Resources
work in both. Recent windows has its own binding in each table. It defaults
to `w` in windows and has no default on pages.

| Key                     | Action                                 |
| ----------------------- | -------------------------------------- |
| `n`                     | `page-needs-you`                       |
| `e` `E`                 | `page-epics`, `new-epic`               |
| `T`                     | `new-task`                             |
| `w` `W`                 | `page-workspaces`, `new-workspace`     |
| `l`                     | `page-live`                            |
| `u`                     | `page-usage`                           |
| `A`                     | `new-chat`                             |

A page's key on that page goes back to its list. While the epic page's
editor has focus, keys `[keys]` gives `editor-*` actions work there too.

The pages also take keys without the prefix, such as `n` for a new item or
`d` to delete one. They aren't configurable, and each page documents its
own: see [Keys](../agents/index.md#keys).

## Shared

These are set in `[keys]` and work in windows and on pages.

| Key                     | Action                                 |
| ----------------------- | -------------------------------------- |
| `a`                     | `toggle-page` (the last page, and back) |
| `t`                     | `page-tasks` (the [Tasks page](../agents/tasks.md)) |
| `r`                     | `page-resources` (the [Resources page](../features/resources.md)) |
| `C` `s`                 | `new-session`, `go-to`                 |
| `Backspace` `>`         | `parent` (up a level), `session-menu` (open the [session menu](../agents/index.md#sessions) in a desktop window) |
| `(` `)` `L`             | `prev-session`, `next-session`, `last-session` |
| `?` `:`                 | `list-keys`, `command-palette`         |

The other pages (`page-needs-you`, `page-epics`, `page-workspaces`,
`page-live`, `page-usage`) are unbound in windows.
`page-sessions` and `return-to-window` both return from a page to the last
session's active window. Both are unbound by default, as are
`choose-tree`, `choose-colors`, `choose-appearance`,
`choose-font`, `choose-font-weight`, `dismiss-notifications`,
`toggle-key-overlay` (the [key overlay](../features/key-overlay.md)),
`sandbox` (the [sandbox](../features/sandbox.md)'s state and controls),
`shut-down-neovim`, `shut-down-vscode`, and `sign-out` (team mode).

Every action is also in the command palette. An action oodi doesn't know in
`[keys]` or `[root-keys]`, or one `[page-keys]` doesn't take, is a config
error.

## Keys without the prefix

`[root-keys]` binds keys that run an action on their own, like tmux's
`bind -n`. Use it for keys you press often, such as moving between panes with
`Ctrl+H`/`J`/`K`/`L`. It takes action names and keys as `[keys]` does.

```toml
[root-keys]
navigate-left = "C-h"
navigate-down = "C-j"
navigate-up = "C-k"
navigate-right = "C-l"
```

A key bound here never reaches the program in the pane. To shells,
`Ctrl+H`, `J`, `K`, and `L` are Backspace, newline, kill-line, and
clear-screen, so nothing is bound by default. Vim in a pane loses them too.

They work only while a terminal or popup has focus. The native editor,
Neovim, VS Code, and the browser shown over a pane keep them while they have
focus, as do menus, text fields, dialogs, and a task's terminal on the Tasks
page. After the prefix, the next key
is always the prefix's, as in tmux. Shift counts: `C-g` and `C-G` are
different keys. Key help (`<prefix> + ?`) lists them under **No prefix**.

## Branch changes

| Where | Key | Action |
| --- | --- | --- |
| [Git status or log](../features/files-and-git.md#branch-changes) | `B` | Review the whole branch |
| Step changes | `B` | Switch to Branch changes |
| Branch changes | `s` / `o` | Return to status or open the log |
| [Pull request task details](../agents/tasks.md#review-branch-changes) | `B` | Open Branch changes in the task's window |
| [Pull request task details](../agents/tasks.md#review-branch-changes) | `S` | Show changes for the focused step button or the latest step with changes |

## VS Code keys

These work without the prefix, as in VS Code, in the pane or popup that has
focus. While VS Code has focus, they go to VS Code. The prefix comes first: a
`prefix = "C-,"` or `"C-g"` keeps its key, and a key bound after the prefix
runs its binding. They aren't rebindable; `vscode-keys = false` turns them
off, also in Settings.

```toml
vscode-keys = false
```

| macOS             | Windows and Linux | Action                                         |
| ----------------- | ----------------- | ---------------------------------------------- |
| `Cmd+Shift+P`     | `Ctrl+Shift+P`    | `command-palette`                              |
| `Cmd+P`           |                   | `editor-quick-open` (with `editor = "native"`) |
| `Cmd+Shift+E`     | `Ctrl+Shift+E`    | `file-browser`                                 |
| `Ctrl+Shift+G`    | `Ctrl+Shift+G`    | `git-view`                                     |
| ``Ctrl+Shift+` `` | ``Ctrl+Shift+` `` | `new-window`                                   |
| `Cmd+,`           | `Ctrl+,`          | Settings                                       |
| `Cmd+F`           |                   | `search-pane`, in a terminal                   |
| `Cmd+\`           | `Ctrl+Shift+5`    | `split-vertical`, in a terminal                |

Off macOS, VS Code's plain `Ctrl` keys are left to the shell: `Ctrl+P` and
`Ctrl+F` are readline keys. On a layout without Latin letters, letter keys
count by their position.

## Popup keys

Use one [`[[popup]]` table](../automation/popups.md#on-a-key) per command.
Each key follows the prefix and replaces any existing binding.

## Prefix twice

`<prefix> <prefix>` sends the prefix key itself to the pane, so `C-a C-a`
reaches a nested tmux or readline's beginning-of-line. On a page, it
goes to the task terminal, chat, or epic editor that has focus, else nowhere.

## Resizing

`resize-pane-<direction>` moves the pane's edge in that direction by one cell.
Any `resize-pane-<direction>-<cells>` name works as an action. macOS reserves
Ctrl+Arrow for Spaces, so rebind the one-cell keys there.

## Repeating keys

`repeat-time` sets how many milliseconds you can repeat a navigation, resize,
or page-scroll key without the prefix. Other keys end the repeat and go to
the terminal. The default is `0` (off).

```toml
repeat-time = 500
```

## Vi-style navigation

`h` `j` `k` `l` move between panes like the arrow keys, unless you bind those
keys to something else.

## macOS editing keys

On macOS, panes translate Cmd editing chords as Ghostty does:

| Keys                     | Sends                                      |
| ------------------------ | ------------------------------------------ |
| Cmd+Left, Cmd+Right      | `C-a`, `C-e` (line start, line end)        |
| Cmd+Backspace            | `C-u` (delete to line start)               |
| Cmd+Delete               | `C-k` (delete to line end)                 |
| Shift+Cmd+Left/Right     | The arrow with shift and super, for programs that select to the line edge |
| Option+Left/Right, Option+Backspace | Move and delete by word         |

Set `[terminal] macos-edit-keys = false` to leave Cmd chords to the browser.

## Key repeat on macOS

Holding a letter key on macOS opens the accent menu instead of repeating the
key, so holding `l` in Vim or `less` stops after one step. A web page can't
turn this off. The desktop app turns it off for itself; in a browser, turn it
off for that browser and restart it:

```sh
defaults write com.google.Chrome ApplePressAndHoldEnabled -bool false
```

Use `com.apple.Safari` for Safari. If that has no effect, turn it off for
every app with `defaults write -g ApplePressAndHoldEnabled -bool false`.
