# Persistence and profiles

`persistence.rs` saves the session/window/pane tree, layouts, names, active
indices, and last-known pane cwd to `$XDG_STATE_HOME/oodi/state.json` (falling
back to `$HOME/.local/state/oodi/state.json`). `--profile NAME` uses a separate
`<profile>/state.json` and token file. Running processes and scrollback are not
restored; restored panes spawn fresh shells lazily in their saved cwd. A
per-profile OS file lock prevents two oodi processes from owning the same
profile.

`saved_state.rs` loads `tasks.json`, `workspaces.json`, and `epics.json`
beside `state.json`. All three are read before anything is repaired
(`reattach`, `drop_orphans`), pruned (epic sessions, old chats), or saved. A
missing file is a new store. One without its records or `next_id` is damaged,
so both are required fields. One that exists but doesn't load is never
overwritten:

- In team mode the server doesn't start (exit status 2) and names the file.
- A personal server renames an unparsable file to `<name>.damaged-<Unix time>`
  and starts without it. A file it can't read stays in place and its store
  doesn't save in that run (`StoreFile::Blocked`). Tasks and workspaces name
  each other by number, so if either can't be read, neither saves.
- While a damaged copy is there, now or at later starts, the store is
  incomplete (`Stored::complete`): nothing is pruned or deleted for lack of
  its records. Check `incomplete` on `Tasks`, `Workspaces`, or `Epics` before
  treating an unknown record as gone, and use `Tasks::keeps_chat` before
  deleting a chat. The runner holds tasks whose workspace didn't load, and
  actions that could touch its panes or worktree are refused
  (`Tasks::check_workspace`). A planner's workspace whose epic didn't load can't
  be cleaned up. Epics can't be closed or deleted while tasks or
  workspaces are incomplete.
- New records are numbered past the copy's `next_id` and records, read token by
  token as the file may be cut off (`Numbers`). If `next_id` can't be read,
  numbering goes on from the Unix time the file was set aside.
- Tabs show a banner (`ClientConfig::state_errors`) for that run. Health's
  Saved tasks row also lists copies from earlier starts until they're deleted.

`persistence::write_private` saves these stores and other owner-only files:
it syncs a temporary file, renames it, then syncs the directory on Unix.

Who makes a change decides what happens when it can't be saved:

- A user's (WebSocket, REST, MCP, CLI, an agent's report) goes through
  `try_update`, `try_update_all`, or `try_transact`. It's saved before it's
  broadcast; if that fails, memory is as before and the caller gets an error.
- The server's own (the runner, setup, a closed window) goes through `update`,
  `update_all`, or `transact`. It can't always be undone, so it stays in
  memory. `saved_state::spawn` retries every 5 s.
- A user's action with effects that can't be undone (a merge, a cleanup,
  deleting an epic) first calls `SessionManager::check_saving`, which writes
  every store and refuses the action if that fails. Its outcome is then saved
  like the server's own changes.
- A user's change to two stores (a promotion, a release, a planner) stages both
  (`stage`, `Staged`) under their locks, saves both, then publishes. A failed
  second save undoes the first, also on disk. The order is chosen so that a
  crash in between is harmless: workspaces before tasks, as `Tasks::restore`
  settles the owner, and epics before workspaces, as a saved workspace in setup
  would start a planner.
- Opening a window or starting an agent for a user takes `Unsaved::Undo`, which
  refuses if it can't be recorded. The runner and startup take `Unsaved::Keep`.

Without a state directory (neither `HOME` nor `XDG_STATE_HOME`), users' changes
are refused too (`turn_off_saving`).

`Saver` holds each store's file, whether it lacks changes, and the last
`Failure`. A refused change counts as a failure too, so the retry finds out
when saving works again. Shutdown saves what's pending. An upgrade is refused
if that fails, as the new server only knows what was saved. Health's Saving
row shows the last error with its time, and warns below 1 GiB free on the
state directory's disk. Like Health's other server rows, every team member
sees it. Tests make a save fail with a directory named `<file>.tmp`, which
also stops root.

`oodi upgrade` (`handoff.rs`) keeps them instead: it asks the profile's server
(`POST /api/server/upgrade`) to re-exec into the CLI's binary in the same
process, after running that binary's hidden `handoff-version` with the
server's arguments, which the exec passes on. It refuses
while the built-in Neovim has unsaved changes or tasks, workspaces, or epics
can't be saved, or if `handoff-version` can't load the saved tasks, workspaces, or epics (`saved_state::check`, which changes
nothing; exit status 4). The server holds the state
lock, quits Neovim (`:qall`) and stops VS Code, stops every PTY reader (unread
output stays in the kernel), and writes session snapshots, replay
journals, title/cwd, program-set colors, kitty keyboard flags, OSC 133 prompt state, agent telemetry, the native editor's unsaved buffers, any partly read escape sequence, and
accepted input not yet written to the PTY (the writer stops too)
to an unlinked file. PTY masters, the listener, the profile lock, and that
file survive `execve`; shells stay its children. The new process takes them
over through `OODI_HANDOFF` before anything spawns; browsers reconnect and
replay. Tabs get a toast when an upgrade starts or is refused; after
reconnecting, the frontend toasts a changed server version. If the exec fails,
the readers and writers restart, tabs get an error toast, and `oodi upgrade`
reports the error (`upgrade_error` in `/api/info`). If a pane's reader or
writer doesn't stop within 2 s, the upgrade fails before the exec; one that
stops later restarts without its state. `handoff-version` prints
the handoff version and the oodi version.
It exits with status 3 whenever the server keeps running unchanged, and checks
the pid to tell an exec from a service manager's restart. Bump
`handoff::VERSION` whenever the handoff file changes; `just protocol` then
records its shape in `src/handoff.schema`, and the tests reject a changed shape
without a bump. The Home Manager module upgrades this way when only the package
changed, and doesn't restart on status 3. The desktop picker's **Upgrade** does the same for
a desktop server kept running, when the app is newer; `upgrade_status.rs`
(release comparison, upgrade progress from `/api/info`) is shared with the
launcher, as `discovery.rs` is.

`discovery.rs` is shared with the Tauri launcher. After binding, standalone
servers (not bundled desktop servers) publish an owner-only `state.server`
record beside their state file, containing the loopback endpoint and
credential; normal shutdown removes it. The desktop
startup picker probes these records through the authenticated API and installs
an HTTP-only cookie before connecting. Reused servers remain independently
owned; only a bundled private server is stopped when the desktop app exits.
With "Keep it running after oodi quits", the launcher starts the bundled server
detached (own session, no parent watch, null stdio) so it registers and
outlives the app; the picker stops desktop-profile servers through
`POST /api/server/shutdown`. Connected pages return to the picker through
`switch_server` (the palette's "desktop: switch server") and open another
window on it through `new_window` ("desktop: new window", ⌘N on macOS);
the launcher keeps each window's listed servers and watchdog by label, and
capabilities match every window (`*`). Pages report their shown color mode
(`set_color_scheme`); a picker opened from a window, or returned to, uses that
window's scheme (`?scheme=`), else follows the system's.
Remote servers (`desktop/src-tauri/src/remote.rs`) are saved by origin and
token in an owner-only file and checked through `/api/info`, whose `Set-Cookie`
names the auth cookie to install. Connecting adds a runtime capability that
gives the remote origin the commands `capabilities/notifications.json` gives
loopback pages.

Only one running server may own a persistence profile (held OS file lock).
