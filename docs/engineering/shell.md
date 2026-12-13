# Shell integrations

## Widgets from the shell

`widget.rs` implements `oodi pick` (stdin's lines become a menu; the choice goes to
stdout, with flags named after fzf's), `confirm`, and `input`, whose text goes to
stdout. `matches_query`, for `--select-1` and `--exit-0`, mirrors `filterPick`.
`fzf.rs` implements `oodi fzf`, also run when linked as `fzf`: arguments it knows map
to the same menu or are dropped; any other runs the real fzf, the first on `PATH`
that isn't this binary, as does a failed menu, which passes on the stdin it read, and
a query with `--select-1` or `--exit-0`, which only fzf's matching can decide.
Marked items print in the order marked, as in fzf; `oodi pick` prints input order.
Only add to its lists what doesn't change the result a caller gets. `POST
/api/panes/{id}/widget` stays open until the user answers; dropping it (the CLI
died) closes the widget. `ServerMessage::Widgets` lists open widgets by id and kind
on every change and on connect, and tabs showing the pane fetch the request (`GET
/api/widgets/{id}`), so long lists aren't broadcast. A tab reports `widget_shown`;
with no report in 3 s the request fails with 409, which the CLI turns into exit
status 2 for callers to fall back on. After that it waits through reloads and window
switches, with no timeout. The first `widget_answer` of the right kind wins.
`usePaneWidget` anchors the card at `PaneTerminal.cursorRect()` and keeps its first
size, so filtering never moves the input. While it is open,
`PaneTerminal.setFocusTarget` sends the pane's focus and keys to the widget, so the
focus rules in `TerminalPane` still apply. Shells have no UI protocol like Neovim's
`ext_popupmenu`, so menus replace the shell's own: when `oodi_pick_menus` is 1,
`extras/fish/oodi.fish` binds Tab and Ctrl-R and wraps `cdh`, each falling back to
fish's own when the pick fails. Tab also leaves fish to complete when its menu is
open or with at most one candidate, and redo keeps Ctrl-R in vi and hybrid normal
mode, also named `default`, found from fish's preset. It checks at the first prompt,
as conf.d runs before config.fish, so it changes nothing when off.

## Popups

`popup.rs` implements `oodi popup` (alias `display-popup`): a program in a PTY
outside the layout tree, owned by the pane it opened over (`Popups` in
`SessionManager`), shown by tabs showing that pane's window in `PopupDialog`
(the file browser's size class, XL in `lib/dialogSize.ts`), which attaches through
`/ws/pane/{popup id}` like a pane (`find_pty`), so spawning is lazy and replay,
size ownership, and query interception are a pane's. Several arguments exec;
one is a shell command line (`PopupCommand`). The CLI sends its cwd and whole
environment, which replaces the server's (`Spawn::env`); `[[popup]]` key
bindings (`popup-<index>` binds, `open_popup`) have none and run the shell
interactively for the `PATH` panes get. `OODI_PANE_ID` in a popup names its
pane and `OODI_POPUP_ID` the popup, where widgets its programs open show
(`/api/panes/{popup id}/widget`); widgets of panes under a shown popup aren't
reported shown, so callers fall back. Pane search, scrolling, and clipboard and
image pastes go to a shown popup. `POST /api/panes/{id}/popup` replies once a tab spawned it, 409 after 3 s
otherwise, and the CLI then runs the program in place, as it does outside oodi.
The CLI picks the popup's id and retries the request across an upgrade, which
finds the popup rather than opening another; one that never ran (`NotShown`)
opens again. A tab with another modal surface open shows a popup once it
closes. `GET .../popup/{popup id}` waits for the exit status (`PtyHandle::exit_status`,
from the waiter; a reader's EOF while the child runs is ignored) and the CLI
retries it across `oodi upgrade`, which hands popups off with the panes (with
their command and environment until started), and ended statuses, which are kept 5 minutes (`PopupsHandoff`). Closing a pane closes its popups; `close_popup`
hangs one up and drops it after 3 s. A guest pane's popup runs in the guest
(`guest-shell --run`/`-- argv`, without the caller's environment), in the
directory asked for even outside the mounts, and both routes are guest routes. While a popup is shown it owns the keyboard except the
prefix; `<prefix> <prefix>` writes to it (`write_pane_input` takes popup ids),
and touch screens get a `MobileKeyBar` inside it, since the dialog is modal.
`usePaneTerminal` is the emulator and socket lifecycle `TerminalPane` and
`PopupDialog` share.
