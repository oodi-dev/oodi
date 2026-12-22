# Persistence and profiles

`persistence.rs` saves the session/window/pane tree, layouts, names, active
indices, and last-known pane cwd to `$XDG_STATE_HOME/oodi/state.json` (falling
back to `$HOME/.local/state/oodi/state.json`). `--profile NAME` uses a separate
`<profile>/state.json` and token file. Running processes and scrollback are not
restored; restored panes spawn fresh shells lazily in their saved cwd. A
per-profile OS file lock prevents two oodi processes from owning the same
profile.

`saved_state.rs` loads tasks, workspaces and epics from `oodi.db` beside
`state.json`. It reads any JSON files awaiting import together, before
pruning epic sessions or old chats or saving changes. A missing file is a
new store. One without its records or `next_id` is damaged,
so both are required fields. One that exists but doesn't load is never
overwritten:

- In team mode the server doesn't start (exit status 2) and names the file.
- A personal server renames an unparsable file to `<name>.damaged-<Unix time>`
  and starts without it. An unreadable file stays in place and blocks
  automation and saving all three stores until restart (`StoreFile::Blocked`).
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

`persistence::write_private` saves the JSON stores and other owner-only files:
it syncs a temporary file, renames it, then syncs the directory on Unix.

Who makes a change decides what happens when it can't be saved:

- A user's (WebSocket, REST, MCP, CLI, an agent's report) goes through
  `try_update`, `try_update_all`, or `try_transact`. It's saved before it's
  broadcast; if that fails, memory is as before and the caller gets an error.
- The server's own (the runner, setup, a closed window) goes through `update`,
  `update_all`, or `transact`. It can't always be undone, so it stays in
  memory. `saved_state::spawn` retries failed saves every 5 s.
- A user's action with effects that can't be undone (a merge, a cleanup,
  deleting an epic) first calls `SessionManager::check_saving`, which writes
  every store and refuses the action if that fails. Its outcome is then saved
  like the server's own changes.
- Cross-store changes stage the records under their locks and commit once.
  Dropping an unfinished `Staged` restores memory. If a retained change
  fails, `Database::keep` remembers the pair and any epic changes so even
  a single-store write before retry saves the whole transition.
- Opening a window or starting an agent for a user takes `Unsaved::Undo`, which
  refuses if it can't be recorded. The runner and startup take `Unsaved::Keep`.

Without a state directory (neither `HOME` nor `XDG_STATE_HOME`), users' changes
are refused too (`turn_off_saving`).

`Saver` holds a handle to the shared connection, whether it lacks changes, and the last
`Failure`. A refused change counts as a failure too, so the retry finds out
when saving works again. Shutdown saves what's pending. An upgrade is refused
if that fails, as the new server only knows what was saved. Health's Saving
row shows the last error with its time, and warns below 1 GiB free on the
state directory's disk. Like Health's other server rows, every team member
sees it. Tests block saves with `BEGIN IMMEDIATE` on another connection.

## Shutdown

`save_on_shutdown` sets `SessionManager::shutting_down`, flushes pending
records and copies the session tree under one write lock. Workspace setup
takes that same lock to open its window and record activation. Git runs
outside the lock. A worker returning from checkout after the snapshot leaves
the saved setup for startup to resume. Upgrade keeps its own handoff path
and never sets this flag.

An active workspace can still be waiting for its first agent. After preparing
any planner prompt, the worker checks shutdown and records the launch under
one manager write lock. If shutdown won, startup launches the agent in the
restored shell. Late launch errors leave the saved record alone.

The command in a workspace shell still needs to fetch its instructions
from the server. During shutdown the listener can stop before this request.
Keep `Pane::workspace_launch` in memory until the terminal or chat helper
fetches them. At the final snapshot, clear the launch record for an
unclaimed command only in the same owner's active workspace shell, still
in the worktree without another chat. Startup can then retry it. Once the
helper fetches the instructions, never replay the prompt on restart. This
tracks delivery to the helper, which can still fail to start the agent.

The task runner holds the write lock from splitting a pane through marking
the step launched. It also checks shutdown before submitting a follow-up and again
when recording it. Unlaunched steps stay pending for the next runner.

A broadcast after the snapshot can report an exit. `forget_closed` then
leaves the saved window and shell IDs intact so **Open** reuses the restored
pane. Closing a window before the snapshot still clears those IDs.

The debounced saver takes the session file's writer lock before copying
the tree and passes it to the blocking job through rename. It stops taking
snapshots once shutdown has its copy. Shutdown releases the manager lock
before waiting for any earlier write and publishing the final tree.

## SQLite

`database.rs` opens one owner-only `oodi.db` per profile. Keep the state
directory on a local disk. WAL requires shared memory. Connections use
`synchronous=FULL` and `foreign_keys=ON`. On macOS, `fullfsync=ON` and
`checkpoint_fullfsync=ON` request a drive cache flush for commits and
checkpoints. Opening waits up to five seconds for a lock, including when
switching to WAL. Normal saves fail immediately on contention so the
manager can release its lock.

Startup holds the profile lock and can recover a hot rollback journal.
Both personal and team servers refuse a newer schema, a failed `quick_check`,
or unreadable rows. Use a newer oodi for a newer schema. Repair or restore
a damaged database. Keep its WAL with it.

The first start builds a private sibling in WAL mode. It imports
`epics.json`, `tasks.json` and `workspaces.json` together. After checkpoint
and close, oodi publishes the file by rename and syncs the directory on
Unix. Schema 1 already has epics. Its migration imports the task and
workspace pair in the same transaction as the version change. Startup
appends `.imported` to the old filenames after success. The version decides
which files to read even if a rename was interrupted or a table is empty.
Damaged copies still protect against pruning and number reuse.

Schema 2 adds `tasks`, `task_steps`, `workspaces`, two counters and the
runner's `stopped_at`. Steps use the task ID and zero-based position as
their key and cascade on task deletion. Deferred composite foreign keys
enforce reciprocal ownership. Epic links reference the epic row. When
legacy damage left a missing target, the JSON keeps its number and the
foreign key is null. Released workspaces, logged epics and canceled
dependencies can outlive their targets and stay in JSON. Saves compare
against the last commit and write only changed rows. Usage still batches
until the runner tick or another task save. Import, flush and retry run on blocking
threads. Synchronous saves under locks use `block_in_place` on the server.

Schema 3 adds the team settings, members, sign-in methods, sessions,
personal tokens and invites (`database/members.rs`). The member handle is
the primary key. A retired handle has a null ID and record. Methods belong
to one member, with a unique issuer and subject for provider accounts.
The photo version belongs to the member. Images stay in `state.avatars`
and the signing key stays in `state.session-key`.

Restore writes compact legacy member JSON and checks the 16 MiB import
limit before swapping profiles. New default fields can grow an older file.

Personal startup leaves an unimported `state.users` alone. A damaged or
unreadable member file cannot block terminals, automation or other saves.
The first team start imports the owner-only file, assigns missing handles
and compares decoded rows with the source in one transaction. This runs
with any schema migration or on its own if a personal start already created
the tables. The single `team` row marks the import complete even when no
members remain. Team startup refuses an invalid file.
After commit and publication it deletes the file and syncs the directory
on Unix. A SHA-256 digest in the team row identifies the verified file
until cleanup finishes, so startup can finish an interrupted deletion.
Upgrade checks the next start's team config without writing it or fetching
colors, then checks any pending import or cleanup without deleting the file. Under the
profile lock, startup deletes abandoned `oodi.db.new-*` files and sidecars
left by interrupted imports, migration copies or upgrade checks. It also
removes the legacy writer’s unfinished credential file, `state.users.tmp`.

For removal and live team backup, lock the manager, members, tasks, epics,
workspaces, then the database. Member-only saves leave pending task, epic
and workspace changes queued. A failed retry cannot block a revocation.
Removing a member commits the ownership transfer in the same transaction.

If the initial task, workspace or epic import fails, team mode refuses startup. A personal server
keeps the loaded records in memory with saving blocked and reports the
reason in the banner and Health. It leaves the JSON in place and tries
again on restart. `Loaded::restore` blocks automation until that restart.
Unlike a restore pause, this hold can't be resumed. A blocked store marks
changes it keeps as pending, so `save_pending` reports them at shutdown
and prevents an upgrade from losing them even if preflight now succeeds.

Append migrations to `MIGRATIONS`. The count applied is `PRAGMA user_version`.
Before migrating an existing database, oodi uses SQLite's backup API to
write a private sibling. Only the synced copy gets the name
`oodi.db.before-v<target>-<uuid>`. All pending migrations, row validation and
the version change share a transaction. Keep transactions synchronous and
inside the store locks.

Schema 5 adds `imports`, the SHA-256 of each JSON file imported, written in
the import's transaction and deleted once the file has its `.imported` name.
If oodi is stopped between the two, the next start renames the files
without reporting them as unread. Any other file by such a name is one the
database doesn't have, for example from running 0.0.252 again.

`tests/upgrade.rs` starts on the state a 0.0.252 server saved
(`tests/fixtures/state-0.0.252`).

## Backup

`src/backup/` is `oodi backup`: one tar.gz of a profile's state.
`cli.rs` asks the pane's server, or the one holding the profile's lock, through
`POST /api/server/backup`; if it can take the lock itself, it reads the files.
The client always writes the archive: to a `.partial` file that's synced and renamed, or
to stdout. Naming it never replaces a file (`publish`). The server never takes
a path.

- `capture.rs` copies the state to `state.backup-<uuid>` (0700) beside
  `state.json`, so a slow client holds no lock. It first takes `Epics::git`,
  which it keeps until the epics' folders are copied. Then, under the manager's
  write lock, `Tasks::backup` takes a SQLite backup including WAL commits.
  Pending changes in all three stores and the stop time go into that copy.
  The server reads key files and hard-links chats and photos (users store
  locked, and the caller's role checked again). Their sizes are taken too, as
  saves append to the same files. Where there are no links, and for damaged
  copies, it holds files open and copies them later. `open` never waits and
  takes only regular files. Chats may lack their last 2 s, as the saver
  hasn't run. Compression, copying Git folders and running Git happen outside
  the manager lock. A stopped backup uses the same SQLite API or keeps the
  legacy JSON when the profile has yet to import it.
- While an epic is being deleted (`Epics::deleting`), it lets go and retries
  for 10 s, then fails, as the folder goes before the record. An epic without
  its folder fails any backup.
- Ctrl-C and SIGTERM stop the command at the next file or write (`CANCELED`),
  so it removes what it made.
- A copy a crash left is removed after a day (`remove_abandoned`), told from a
  profile of such a name by its marker file.
- Agents run their own Git in epics' folders, so `.git` is copied refs first,
  loose objects next, and packs last, again if a file vanished. oodi's Git runs
  `gc` in the foreground (`folder::command`), so under `Epics::git`.
- A store that's `StoreFile::Blocked`, or damaged while no server runs, refuses
  the backup. `.damaged-` copies go along.
- `archive.rs` writes `state/…`, then `manifest.json`: format, version, time,
  profile, state directory, and each file's size and SHA-256. Raise `FORMAT`
  when an older oodi couldn't restore the archive.
- A body cut short can end cleanly (a pane token's does when its pane closes),
  so the client also decompresses what it writes, which tells.
- Only once the file has its name does the client post to
  `/api/server/backup/{id}/saved`, which records the time in
  `state.last-backup` for Health (`health::backup_check`), under its own file
  lock, as a stopped backup no longer holds the profile's.
- A link in an epic's folder that leaves the state directory (`capture::leaves`,
  by its text alone) fails the backup, as a restore would refuse it.

A new file beside `state.json` that a restored server needs goes into
`capture::KEYS`. Left out: the lock, `state.server`, `state.tailscale` (this
machine's route), `state.last-backup` and its lock, logs, `browser/`, `vscode/`, the Home
Manager module's `service-*` files, and other profiles' directories.

## Restore

`restore.rs` is `oodi restore`. It holds the profile's lock throughout, and never
asks a server.

- `unpack` writes the archive to `state.restore-<uuid>` beside `state.json`.
  `place` takes only the names a backup has (`capture::holds`, `held_in`),
  directories are only ones made there, files are only new ones, and links that
  leave are refused, so nothing is written through a link. Only a directory's name
  may end in a slash. The manifest must match what was found. A `format` or version
  that's later than this oodi's, or malformed, is refused.
- `settle` changes the copy: `saved_state::check` must load it, member sessions,
  personal tokens, and invites go (`database::end_access` or the legacy
  `Store::end_access`), `state.session-key` is
  new, and `state.paused` is written. Fields that hold a path in the old state directory are
  rewritten (`move_panes`, `move_epics`), never other text. oodi runs Git in a
  compaction's `worktree`, so that must be the one its epic and number make, and is
  derived from the new directory.
- Format 4 uses the `team` row to decide where members live. Until import,
  live and stopped backups verify and include `state.users`, even alongside
  a schema 3 database. Restore clears access in the authoritative store.
  Format 3 includes tasks
  and workspaces in SQLite after migration. Format 2 can hold a schema 1
  database alongside JSON. Restore rewrites epic paths
  without changing the schema. Format 1 restores JSON for import at startup.
  Close the staged database after rewriting paths. Move
  the old WAL, shared memory and rollback journal aside with the old state.
  Check that another profile occupies none of those paths or `oodi.db`
  before swapping, even for a JSON archive.
- `swap` moves the old state to `state.before-restore-<time>` and the new one in,
  entry by entry, as profiles named `chats` or `epics` share those directories
  (`SHARED`), which mustn't be links. A directory where a state file goes is
  another profile's and refuses the restore, before any move. The copy is flushed
  before the swap, and both sides of the moves before the journal goes. If a move or
  flush fails, it's undone. `state.restoring`, the journal, is there
  meanwhile: while it is, the server doesn't start and a backup is refused
  (`cut_short`), and the next `oodi restore` undoes the swap first. Where things
  are says how far it got. Ctrl-C has no effect during the swap.

A new kind of file in a backup needs a place in `capture::holds`. One that only
holds for the old state, as `state.last-backup` does, goes into
`restore::replaced`.

### Paused automation

`pause.rs`: `state.paused` beside `state.json` pauses automation. Only a restore
writes it, and it's read once at startup, so a restart or upgrade stays paused
and a running server never becomes so. If it can't be read, automation is paused.
`SessionManager::automation` is how everything asks:

- What works by itself awaits `Automation::resumed` before its first pass: the
  task runner, compactions, and interrupted workspace setups. `Chats::review`
  holds back chats the user didn't resume.
- What starts work when asked calls `Automation::check`, whose error is the
  reason. Task actions that do are in `TaskAction::runs`.

Anything new that pushes, merges, or prompts an agent without the user needs one
of them. Resume (`POST /api/server/automation/resume`, `oodi automation resume`,
the banner) is for admins in team mode, checked again under the manager lock. It
removes the file first and stays paused if that fails. Tabs learn of it through `ClientConfig::automation_pause`.

### Audit and restore

Schema 4 adds the team audit log and a one-row `automation_pause` table.
Restore sets the guard and appends the restore while ending member access
in the staged database. With an imported team, an older restore's `state.paused`
imports both in one transaction using the restore time from the file when
available. Either guard pauses the server. Resume
removes the file before committing the deletion of the database guard and
the audit entry. A failed commit or crash leaves the database guard in
place. Only after commit does the server wake automation. Check and clear
the guard even if this start uses personal mode.

A failed audit write never discards a captured backup. Live and stopped
captures warn and queue the entry in the private `state.audit-backups`
file when possible. A live server also keeps the entry in memory. Startup,
the next store commit and subsequent captures retry it. The backup UUID
prevents duplicates after an interrupted cleanup. Restore moves the old
queue aside with the profile.

## Upgrade

`oodi upgrade` (`handoff.rs`) keeps panes and their programs running: it asks the profile's server
(`POST /api/server/upgrade`) to re-exec into the CLI's binary in the same
process, after running that binary's hidden `handoff-version` with the
server's arguments, which the exec passes on. It refuses while the built-in
Neovim has unsaved changes, while tasks, workspaces, or epics can't be saved,
or if `handoff-version` can't load the saved ones (`saved_state::check_upgrade`,
exit status 4). The server holds the state
lock, quits Neovim (`:qall`) and stops VS Code, stops every PTY reader (unread
output stays in the kernel), and writes session snapshots, replay
journals, title/cwd, program-set colors, kitty keyboard flags, OSC 133 prompt state, agent telemetry, the native editor's unsaved buffers, any partly read escape sequence, and
accepted input not yet written to the PTY (the writer stops too)
to an unlinked file. PTY masters, the listener, the profile lock, and that
file survive `execve`; shells stay its children. The new binary validates the
existing database read-only, rehearsing any migration in memory. For a
first import it builds and discards a private sibling on the profile's
disk to test space, permissions and WAL support.
`Database::handoff` closes the connection before exec. Startup reopens it on
success, and the original server reopens it on failure. The new process takes them
over through `OODI_HANDOFF` before anything spawns; browsers reconnect and
replay. Tabs get a toast when an upgrade starts or is refused; after
reconnecting, the frontend toasts a changed server version. If the exec fails,
the readers and writers restart, tabs get an error toast, and `oodi upgrade`
reports the error (`upgrade_error` in `/api/info`). If a pane's reader or
writer doesn't stop within 2 s, the upgrade fails before the exec; one that
stops later restarts without its state. `handoff-version` prints
the handoff version, the oodi version, and the database schema. The server
refuses a binary whose schema is older than its own once there is an `oodi.db`
(0.0.252 and earlier print none), as that would start without its records. It
checks that before the handoff version, whose refusal suggests a restart.
Servers up to 0.0.252 don't know exit status 4, and answer it with "restart it
instead", so the reason starts with `saved_state::UNLOADED`, by which
`oodi upgrade` tells it and exits with 3. They pass on only the first line of
stderr, so `handoff-version` runs before logging starts. The SQL under "Going
back" in the installation docs is tested by `tests/upgrade.rs`.
It exits with status 3 whenever the server keeps running unchanged, and checks
the pid to tell an exec from a service manager's restart. Bump
`handoff::VERSION` whenever the handoff file changes; `just protocol` then
records its shape in `src/handoff.schema`, and the tests reject a changed shape
without a bump. The Home Manager module upgrades this way when only the package
changed, and doesn't restart on status 3. The desktop picker's **Upgrade** does the same for
a desktop server kept running, when the app is newer; `upgrade_status.rs`
(release comparison, upgrade progress from `/api/info`) is shared with the
launcher, as `discovery.rs` is.

On macOS, `nix/home-manager.nix` sources `nix/launchd.sh` before
`setupLaunchAgents`. Home Manager skips a loaded GUI agent with a matching
plist and no changed restart triggers. Stage its new plist atomically and
pin the store paths in `launchctl print` first. The installed file may be
several generations ahead of the loaded certificate wrapper. A kickstart
still needs that wrapper. A reload releases the roots, and the next switch
prunes stale roots after login. Home Manager handles initial bootstrap and
removal. When the service or program is disabled, `cleanupOodi` releases
the roots and activation records after the agent is unloaded. The default
coreutils bin directory uses a stable home symlink.

`$XDG_STATE_HOME/home-manager/oodi/applied` records the definition hash and
package together after bootstrap or a successful upgrade. Its sibling
`installed` fingerprints the staged plist and legacy markers. If a rollback
or another installer changes them, discard the applied record. Login can
load a staged plist after an interruption. Before staging a new definition,
clear the applied record so a retry or rollback reloads the right agent.
For a package change, keep the definition hash so either switch can
upgrade in place. Import legacy markers only when the previous generation
matches the installed plist, reconstructing its hash with the installed
coreutils and shell paths.

On Darwin the definition ignores the store hash of `service.shell` and
`home.sessionVariables.SHELL`. GC roots keep the loaded shell available for
new panes until reload or login. Explicit `service.environment` overrides
remain significant. A different definition or failed upgrade (except status 3)
submits `src/reload-launchd.sh` to launchd. Under nix-darwin, walk the parent
processes to find the outer activation shell. The job uses `ps` to wait
for that root-owned PID before bootout, so later steps can finish. Only
successful bootstrap commits the new record. A later switch supersedes a
waiting job via `pending`.
`oodi install` from a pane submits the same script without Home Manager state.

On a Mac with `nixpkgs` and `home-manager` on `NIX_PATH`, run
`bash nix/test-launchd.sh [path-to-oodi]` (default `target/debug/oodi`).
It runs the generated launchd activation steps with a throwaway label,
home, profile and ports. The fixture needs Home Manager's certificate wrapper.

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
