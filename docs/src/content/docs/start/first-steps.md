---
title: "First steps"
sidebar:
  order: 2
---

oodi opens with one session, one window, and one pane running your shell.

<oodi-demo name="panes" label="Demo: splitting panes, resizing, zooming, layouts, Recent windows, and switching sessions with Go to"></oodi-demo>

## Split your first pane

1. Press `Ctrl+A`, release, then press `%`. A new shell opens to the right.
2. Type `echo hello` and press Enter. The output appears in the right pane.
3. Press `Ctrl+A`, release, then press the Left arrow. You can type in the
   original shell again while the output stays visible on the right.

`Ctrl+A` is the default **prefix**. In the shortcuts below, `<prefix> + %`
means the sequence you used in step 1.

![An oodi window split into three panes, with the sidebar on the left and the location bar on top](../../../assets/screenshots/panes-dark.png)
![An oodi window split into three panes, with the sidebar on the left and the location bar on top](../../../assets/screenshots/panes-light.png)

The [side nav](../agents/index.md#side-nav-and-pages) starts with **Go
to** and **Commands**. The first seven page links are **Needs you**, **Epics**,
**Tasks**, **Workspaces**, **Live agents**, **Usage**, and
[**Resources**](../features/resources.md). **Sessions** returns to your last
session's active window in this tab. Below it, **Recent windows** shows live
thumbnails across sessions. **Recent** lists your latest epics,
tasks, workspaces, and windows. A window shows its session first, as in
`oodi:main`.

While the server is short of memory, the Resources icon shows a triangle for
warning or an octagon for critical. The page has the server's CPU, memory,
disk, and network use. **Usage** has your agents'
[plan limits](../agents/usage.md#plan-limits).

The nav also shows a reconnecting spinner and the
[tailnet](../features/remote-access.mdx) button when they apply, and buttons
for appearance, settings, key bindings, the [key overlay](../features/key-overlay.md), and About. Its arrow button collapses
it to icons. The [location bar](../agents/index.md#location-bar) above the
panes shows the session and its numbered windows, with the current one in the
middle. Workspace windows also have links to their epic, task and workspace.
On narrow screens the status bar below the panes holds the tabs and tools.

- `<prefix> + ?` lists every key binding.
- `<prefix> + :` or `Cmd+Shift+P` (`Ctrl+Shift+P` on Windows and Linux)
  opens the command palette. Type to filter, Enter to run.

![The command palette listing layout commands](../../../assets/screenshots/command-palette-dark.png)
![The command palette listing layout commands](../../../assets/screenshots/command-palette-light.png)

## Panes

| Key                 | Action                                      |
| ------------------- | ------------------------------------------- |
| `<prefix> + %`      | Split left and right                        |
| `<prefix> + "`      | Split top and bottom                        |
| `<prefix> + Arrow`  | Move to the pane in that direction          |
| `<prefix> + z`      | Zoom the pane to fill the window, and back  |
| `<prefix> + Space`  | Cycle through layouts                       |
| `<prefix> + x`      | Close the pane (asks first)                 |

Click a pane to focus it. Drag a divider to resize, or use
`<prefix> + Ctrl+Arrow` for one cell and `<prefix> + Alt+Arrow` for five.

Press the [prefix](../configuration/keybindings.md) twice to send it to the shell.

## Windows

Switch windows in the location bar or with these keys.

| Key                    | Action                               |
| ---------------------- | ------------------------------------ |
| `<prefix> + c`         | New window                           |
| `<prefix> + n` / `p`   | Next / previous window               |
| `<prefix> + 0`-`9`     | Go to a window by number             |
| `<prefix> + ,`         | Rename the window                    |
| `<prefix> + &`         | Close the window (asks first)        |
| `<prefix> + w`         | Recent windows: live thumbnails of the windows you used last, from every session |

On a computer or tablet, open **Recent windows** from the sidebar or press
`<prefix> + w` in a window. The page at `/recent-windows` selects your last
window in blue. Click a card to open it, or select one with the arrow keys,
`h`, `j`, `k`, `l`, or `1`–`9` and press Enter. Esc returns to your last window.
Set **Recent windows shown** in Settings to change how many appear.
On pages, `<prefix> + w` opens Workspaces.

![Recent windows showing four windows as live thumbnails](../../../assets/screenshots/recent-windows-dark.png)
![Recent windows showing four windows as live thumbnails](../../../assets/screenshots/recent-windows-light.png)

## Sessions

Group a project's windows in one session. Shells stay running when you close
a browser tab. To keep shells running after the desktop app quits, choose
[**Keep it running after oodi quits**](desktop.md#keeping-shells-running)
when starting its server.

| Key                  | Action                                         |
| -------------------- | ---------------------------------------------- |
| `<prefix> + C`       | New session                                    |
| `<prefix> + s`       | Go to                                          |
| `<prefix> + (` / `)` | Previous / next session                        |
| `<prefix> + L`       | Back to the last session                       |
| `<prefix> + $`       | Rename the session                             |

In any desktop window, click the session name or press `<prefix> + >`.
Type to filter the list of sessions. You can also create a session or
rename or kill the current one from this menu.

**Go to** finds any place by name: epics, tasks, workspaces, sessions,
windows, and panes running an agent. Type a few letters of a name, branch, or
repository; each result shows where it sits, such as the task above a
workspace, and its state. With nothing typed, it shows the full **Recent** list
with your current place selected.

- Start with `e`, `t`, `w`, `s`, or `p` and a space for only epics, tasks,
  workspaces, sessions and their windows, or panes (all of them). For
  example, `t nav` finds tasks matching “nav”. Press Ctrl+/ or click
  **Filter by type** to see the letters.
- Tab lists what's in the selected result: an epic's tasks, a session's
  windows, a window's panes. Shift+Tab goes up a level, and Backspace in the
  empty field back to everything.
- Enter opens it.

Sessions oodi creates, such as [an epic's](../agents/epics.md#the-epics-session),
are **system** sessions. **Go to** lists them after yours, and
`<prefix> + (` / `)` skip them. Use them like any session, but they can't be
renamed.

![Go to: a search for api listing sessions, windows, and agent panes, each with its path and state](../../../assets/screenshots/go-to-dark.png)
![Go to: a search for api listing sessions, windows, and agent panes, each with its path and state](../../../assets/screenshots/go-to-light.png)

## Scrolling, searching, copying

- Scroll with the wheel or trackpad, or `<prefix> + PageUp` / `PageDown`.
  While scrolled up, the pane shows how many lines you are above the bottom and
  how many there are, such as `1,240 / 18,000`. Click it to go back down.
- `<prefix> + /` searches the scrollback. Enter jumps to the next older match,
  Shift+Enter to a newer one, and Esc closes it. The search ignores case
  unless the query has an uppercase letter.
- Select text with the mouse and copy as in any app. `<prefix> + ]` pastes the
  clipboard.
- Cmd-click a URL (Ctrl-click outside macOS) to open it.
- `<prefix> + [` opens the pane's scrollback in the
  [configured editor](../features/editors.md#capturing-a-pane).

## Beyond the terminal

Press Esc to close a dialog. To hide the editor or browser, press its key
again or press Esc twice quickly.

| Key              | Opens                                                    |
| ---------------- | -------------------------------------------------------- |
| `<prefix> + f`   | [File browser](../features/files-and-git.md)             |
| `<prefix> + g`   | [Git mode](../features/files-and-git.md#git-mode)        |
| `<prefix> + e`   | [Editor](../features/editors.md)                         |
| `<prefix> + b`   | [Browser](../features/browser.md)                        |
| `<prefix> + t`   | [Tasks](../agents/tasks.md) for coding agents            |
| `<prefix> + r`   | [Resources](../features/resources.md): what each session uses |
| `<prefix> + a`   | The [page](../agents/index.md#side-nav-and-pages) you showed last, such as Tasks, and back |
| `<prefix> + A`   | [New chat](../agents/chat.md) in a pane beside this one  |

## Make it yours

Open Settings from the command palette (`config: open settings`) to change
colors, fonts, key bindings, and wallpapers with live previews. Everything is
also in a [config file](../configuration/index.md).

## Where next

- [What survives a restart](how-it-works.md#what-survives)
- [Connect from another device](../features/remote-access.mdx)
- [Track coding agents](../agents/index.md)
- [Hand a change to agents](../agents/tasks.md)
- [Compare oodi and tmux](tmux.md)
