# Architecture

## Server-authoritative state

All session structure lives on the backend in `SessionManager`, held as
`Arc<RwLock<SessionManager>>` (aliased `AppState` in `main.rs`). The frontend
holds **no canonical session state** — it renders whatever the server pushes;
its Zustand store also contains local UI state, terminal instances, URL helpers,
and notifications. A fresh profile starts with one default session ("0"); a
saved profile restores its session/window/pane tree and pane working directories.
Window and pane selection is shared server state. The session currently shown is
derived from each browser tab's URL, so session navigation is per-tab.

## WebSocket channels

1. **`/ws/control`** (`src/ws/control.rs`) — JSON command channel for structural changes (pane split/kill/navigate/zoom, pane selection/cycling/swapping, layout changes, window create/switch/rename/close, session create/rename/kill, pane capture/input, and config overrides). Each command mutates `SessionManager` and the server **broadcasts** the result. The client does not own canonical layout; divider dragging (`useDividerDrag`) uses an ephemeral local ratio until the committed `resize_split` push arrives (or the request fails), and terminals keep their grids during the drag (`dividerDragging`), fitting once after the release commits, so the shell redraws its prompt once. A drag whose window or split stops being shown is canceled. Auto-reconnects every 2s (`useControlSocket.ts`).

   **Broadcast fan-out:** `SessionManager` owns a `tokio::sync::broadcast::Sender<String>` (`events()`) carrying pre-serialized `ServerMessage` JSON. Every control socket subscribes to that stream, so a mutation in one browser tab, a REST/MCP call, a config reload, or an agent notification reaches _all_ tabs. On connect a socket is also sent its current `Config` + `State` directly so it doesn't wait for the next event. `ServerMessage` includes `State { sessions, all_sessions }` (`Vec<SessionSummary>` for the StatusBar/picker + `Vec<SessionSnapshot>` with full window/layout data), `Config`, `Toast`, pane notification/clear messages, and per-request `CommandResult` replies. `request_id` command results go only to the originating socket. `Tasks`, `Workspaces`, and `Epics` hold `sending` from taking their snapshot until it is sent, or an older one could arrive last and stay in tabs.

2. **`/ws/pane/{pane_id}?cols=&rows=`** (`src/ws/pane_io.rs`) — one socket **per visible pane**, carrying raw terminal bytes. Binary frames = PTY I/O; a JSON text frame `{type:"resize",cols,rows}` reports the viewer's size, `{type:"viewer",mode}` updates the initial `viewer` query parameter (`desktop` by default, `parked`, `phone`, or `idle`, see [size ownership](terminal.md#size-ownership)), `{type:"claim"}` makes it the size owner, and `{type:"watch_input",on}` asks for `input_mode` reports (see [Key overlay](configuration.md)); other text frames are ignored. The server sends `{type:"owner",owner,phone}` (whether this viewer owns the size and whether the owner is a phone) before the replay and whenever ownership changes. On connect, a checkpoint and journal are replayed, followed by `ready`. The browser accepts input only after this initial replay completes. Runs of output go out merged, up to 1 MiB per frame (`coalesce`).

   `?mirror=1` creates a read-only attachment for Recent windows and Live agents thumbnails. Mirrors receive output and ordered size frames but never resize or write to the PTY. A `{type:"current_size",cols,rows}` frame precedes the replay, whose `size` frames walk the pane's resize history; Live agents lays out tiles from that frame and `size` frames after `ready`.

3. **`/ws/files`** (`src/ws/files.rs`) — correlated JSON request/response messages for the file browser. It supports directory/file metadata, tree and content search, rich previews, Git status/diff/stage/unstage/discard, rename, copy, move, trash, and delete. Commit and file diffs (`git_commit_diff`, `git_diff`) cap the lines and bytes they send, commit diffs also the files, with exact totals; `DiffRows` draws row chunks as they near the viewport. `search_files` (`file_search.rs`) fuzzy-matches paths with nucleo over a `FileIndex`: `fd` (else `find`) lists for up to 4 roots, least recently searched dropped first, and roots not searched for 10 minutes. A search of a list older than 5 s, or four times as long as listing it took, serves it while the root is listed again in the background and says so (`refreshing`); clients repeat it with `fresh` (`searchFiles` in `file-messages.ts`), which waits for that listing. An empty query only starts a first listing. Replies name the root searched with symlinks resolved, which result paths start with; results carry nucleo's score plus any `boost` the request gives their path, and matched code point indices (nucleo's own haystack counts graphemes, or bytes). Opening a binary file (NUL or invalid UTF-8 in its first 8 KiB) runs `open`/`xdg-open` on the server host (`open_if_binary`) instead of the editor. Its `launch` is `accepted` if the opener exited successfully, `running` if it hasn't failed within 2 s, and null for a file left to the editor; neither proves a window appeared. `opens_on_server` runs the same check without opening, so the browser can label Open first. `prefix + f` opens file mode; `prefix + g` opens Git mode. Git mode's magit-style popups (`b` branch, `f` fetch, `F` pull, `P` push, `z` stash, `%` worktree) send `git_refs`/`git_run`; `file_git_ops.rs` maps a structured op to `git` CLI arguments (so credentials and hooks apply) and rejects option-like values. The worktree popup lists `git_refs`' worktrees and sends `git_worktree` (`worktree::Op`: add, open, remove, lock, unlock, prune), which reaches the `SessionManager` through `FilesState` to open windows and close panes as `prefix + W`/`X` do; visiting a worktree with panes navigates to one instead. Keep filesystem access behind the authenticated route and preserve path validation in `fs_ops.rs`. HTML previews load in an iframe from `/api/preview/<path>`, a path URL so relative assets resolve; `v` shows the source instead. They keep the app's origin so assets get the auth cookie, which is safe only because the iframe's `sandbox` and the route's CSP allow no scripts, forms, `<a ping>`, or requests to other origins. Preview keys are replayed to the file browser, as in `VscodeSurface`, from when the frame takes focus, not just once it loads; older WebKit versions run no listeners on a sandboxed document, so there the frame gives up focus instead, as it does everywhere when a nested frame takes it or a link is followed (the new page would take keys until it loads). Focus returns in a timer, because WebKit keeps sending keys to the frame if it's moved during `blur`, even though `document.activeElement` changes. When the sandbox blocks listeners, browser tests wait for focus to leave the frame before typing so WebKit receives the keys. The UTF-8 charset header is decided from the file's first 1 MiB.

   Both search modes reject an unresolved path. For `search_content`, exit 1
   is a normal miss. Exit 2 with matches or a ripgrep JSON summary returns
   `partial: true`, even for an empty result set. With neither, ripgrep
   failed. For grep's exit 2 without matches, run the same pattern against
   empty input. Exit 1 confirms a valid pattern and a partial miss. Only
   send fixed error messages, including installation guidance for missing
   tools. Keep stderr, system diagnostics and resolved paths private.

   A listing or tree preview fails if the folder cannot be read or all
   remaining entries deny metadata access. Ignore entries that disappeared
   during the read. Keep inaccessible descendants as truncated nodes
   alongside readable siblings. Hidden entries also count as omitted in
   the preview, so an empty tree with `truncated` can still have files.

   `git_compare` takes `cwd`, `from`, `to`, and `context_lines`. Use full commit
   IDs, or `branch_base` for the start and `worktree` for the end. The start
   resolves to the merge base of HEAD and the worktree's recorded workspace
   base (otherwise the remote's symbolic HEAD), preferring the remote-tracking
   ref without fetching. Use the sole remote or `origin` when there are several.
   Match worktrees by real path in the blocking worker. Without a recorded
   base or symbolic default, return `missing_default: true` and the selected
   remote name, or null if that remote isn't configured. Keep other failures
   on the error path. Clear the comparison fingerprint on a missing default
   so recovery redraws even an identical diff.
   A recorded base can also be a tag, commit or remote ref. The result names
   the base and resolved start and includes a fingerprint of the full result.
   Send it back as `fingerprint` to receive only `{ "unchanged": true }` when
   it matches. The server still computes the diff on every request. Worktree
   diffs include untracked content and mark dirty paths on either side of a
   rename. When an untracked file replaces a deleted base file, restore its
   base entry in memory for the comparison so the deletion doesn't hide the
   replacement. Skip edits that cancel out once the patch resolves both
   blob IDs. Both comparisons share `commit_diff_from`'s limits and totals.

4. **`/ws/sysstat`** (`src/ws/sysstat.rs`) — emits one JSON frame per second with per-core CPU, memory, the home volume's space (from one shared blocking sampler, `statvfs`/`GetDiskFreeSpaceExW` on the home path, every 5 s; `null` when unknown or over 15 s old), and aggregate network rates, for the strip on the [Resources page](frontend.md#resources) and the sign of memory pressure in the side nav. The frontend reconnects this auxiliary socket independently.

   Memory includes `swap_used` in bytes and, when known, `pressure` (normal,
   warning or critical). macOS reports 1, 2 or 4 respectively through
   `kern.memorystatus_vm_pressure_level`. Linux uses the percentage of time
   at least one task stalled on memory (`some avg10` in `/proc/pressure/memory`),
   with warning at 5% and critical at 20%. Windows uses `GetPerformanceInfo`
   to warn at 85% of the current commit limit and report critical at 95%.
   Windows can raise that limit by growing system-managed paging files.
   Committed pages need not be resident, so a warning can appear even
   with free RAM.

   Each socket shows the highest level observed in the past five seconds.
   Rises appear immediately. An unknown reading clears the history and
   omits the pressure level from the frame.

5. **`/ws/nvim`** (`src/ws/nvim.rs`) — a byte proxy between the browser and a new connection to the shared built-in Neovim's RPC socket. The browser speaks msgpack-RPC itself; see [Built-in Neovim](neovim.md).

6. **`/ws/editor`** (`src/ws/editor.rs`) — the native editor's buffers (open, collab pushes and updates, save, revert) and its language servers' JSON-RPC. See [Native editor](editor.md).

7. **`/ws/browser`** (`src/browser.rs`) — the shared server-side Chromium: JPEG frames as binary messages and page state as JSON, with input and navigation coming back as JSON. See [Browser surface](browser.md).

8. **`/ws/panes/{pane_id}/agent-host`** and **`/ws/chat/{pane_id}`** (`src/chat/sockets.rs`) — a chat's host and the browsers following it. See [Chat](chat.md).

9. **`/ws/processes`** (`src/ws/processes.rs`) — each shown
   [Resources page](frontend.md#resources) has its own sampler. It sends only
   processes in panes and their listening ports, with one total (`outside`)
   for everything else, whose names and command lines never leave the server.
   Every connection starts with a full `snapshot` at sequence 1. Each second a
   `delta` carries the next sequence, server time, totals, removed
   PIDs, new rows and changed fields keyed by PID. A different start time
   for the same PID always sends a full replacement row. A signal request
   reads all processes again. It needs the PID's start time to match and the
   process to be in a pane. A parent that started after its child is no
   parent (`process_parents`), as Windows keeps the PID of one that exited,
   which another process can get.
   Ports are sampled on the first tick and every third tick thereafter
   because Linux walks every process's open file descriptors. Remove
   indices from the previous sorted sample in descending order, then
   insert new sockets at their final indices in ascending order. This
   keeps them in order without sending the whole list. A port stays until
   the next port sample unless its owner's start time changes, even if its PID
   disappears for a tick and returns. A socket whose owner started after the
   processes were read waits for the next port sample.
   Leaving the page ends the stream and discards its baseline.

REST handlers and MCP tools share the same `SessionManager`; structural mutations must call `broadcast_state` so browser tabs stay synchronized. REST lives under `/api` and includes session/window/pane/layout operations, pane input/output, notifications, and raw local-file serving. Automation routes carry a test-only `utoipa::path` attribute giving their statuses and response bodies, collected in `api/openapi.rs`, which also lists the routes left out (`UNDOCUMENTED`); its tests check the document against the router, the sources, and real replies. `GET /api/openapi.json` serves it, and the docs render it as the API reference and list its operations in the REST API page (`docs/src/remark-api-endpoints.mjs`). `GET /api/system` (`system_info.rs`) reports the server host fastfetch-style (`sysinfo`, plus `ioreg` for the Mac model name and the shell's `--version`) for the About dialog's System tab and the `system_info` MCP tool, which adds what the browser reports about its own machine (`lib/clientInfo.ts`). `GET /api/health` (`health.rs`) finds the optional programs oodi uses and runs each one's version command in its own process group (a job on Windows), killed whole on timeout or cancellation since wrappers wait on children. The About dialog's Health tab reads `GET /api/health/stream` instead: newline-delimited JSON naming every check first (`HealthEvent::Plan`), then each result as it finishes, so rows fill in; it adds what the browser supports. MCP is mounted at `/mcp`, with rmcp's own Host check off in favor of `auth.rs`; tools cover session/window/pane lifecycle, `send_keys` (text plus tmux-style key names), `read_pane_output` (the rendered screen or scrollback), `run_command`, `system_info`, and agents (`list_agents`, [`agent_limits`](agents.md#plan-limits), `wait_for_agent`, `send_prompt`). `automation.rs` implements the pane and agent operations that REST, MCP, and the `oodi agents`/`wait` commands share; waits recheck agent status on each state broadcast. `run_command` appends Enter, captures ANSI-stripped output until 400 ms of quiet by default, and has a 15 s default timeout; quiet output does not prove process exit.

## Remote socket compression

For control, chat and pane sockets (including mirrors), `lib/socketOutput.ts`
sets `deflate=remote` for non-loopback hosts. This includes Tailscale Serve
even when the proxy connects from loopback. For localhost, its subdomains,
127/8 and ::1 it sets `deflate=relay`, which only enables compression over
oodi connect (`Tunneled`). Missing or unknown hints keep the plain protocol,
including for clients without `DecompressionStream`. The hint chooses only
the encoding. Both formats work on any route.

`ws/compression.rs` encodes each server message independently with level 1
zlib-wrapped deflate. Control and chat use binary for compressed UTF-8 JSON
and text otherwise. A pane first announces
`{"type":"compression","format":"deflate"}` before tagging each binary
message with one byte (0 raw, 1 deflate). Without the announcement binary
messages are raw terminal bytes. Pane text and all client frames stay unchanged.

Pane output below 128 bytes and JSON below 1 KiB skip compression.
Larger messages go to blocking workers
(up to four encodes at once) and stay plain if compression would expand them.
A FIFO shares in-flight and finished results for identical input bytes and
frame type, after per-client config changes. It retains up to 32 entries and
16 MiB of input, plus the smaller compressed results. Larger inputs bypass it.
Each socket awaits its writes in order. The browser handles plain output
synchronously unless an earlier message is inflating. Liveness watches the
original events immediately. Decode failures close the socket, and reconnects
discard pending work and start with a new queue. Application handler errors
are reported to the browser and subsequent messages still run.

## Command results and connection recovery

Control commands may carry `request_id`; each gets a `command_result` with the
same id and an optional error, sent only to its originating socket. State remains
server-authoritative and shared, including active window/pane selection; session
navigation in the URL is per browser. Lagging control sockets resnapshot config,
state and the full [task and workspace lists](tasks.md). On connect and
after lag, `initial_messages` gets both lists and one event receiver from
`Tasks::subscribe`. It locks task `sending` and publishes pending task
changes, then `Workspaces::subscribe` locks workspace `sending` and publishes
pending workspace changes. Subscribe under both locks so existing tabs get
those changes and the new receiver starts just after both snapshots.
Serialize the full lists after releasing the locks.
Lagging PTY sockets disconnect and reconnect to a fresh replay.
Sockets can die without closing (a laptop that slept, a VPN route change):
the server pings control, chat, pane, and editor sockets (`ws/keepalive.rs`) and
drops peers silent for 45 s; tabs (`lib/liveness.ts`) give up on connects not
open in 8 s and, on wake (`online`, shown, or a timer firing late) or after
10 s without a frame, send `{"type":"ping"}`, dropping sockets that get no
frame within 3 s (longer while their send buffer drains) and retrying at
once. A reader held up by its own work (a full PTY input queue, a slow
control command or editor save) counts its peer alive and answers each second
(`Keepalive::busy`), so neither side takes a stall for a dead socket.

## Layout tree — the shared contract

`Layout` (`src/session/layout.rs`) is a recursive binary tree:
`Leaf` / `VSplit` / `HSplit`. It is serialized with serde `tag = "type"`,
`rename_all = "snake_case"`, and the frontend's `LayoutNode`
(`frontend/src/state/types.ts`) plus `computeRectsAndDividers` in
`frontend/src/state/layout.ts` decode it into percentage-based rects.
When the shown window's layout changes, `useLayoutMotion` gives each rect the
one it moves `from` (new panes grow from the outer edge of their split, closed
ones leave a box shrinking to it, dropped when their window isn't shown), and
`lib/paneMotion.ts` animates boxes with the Web Animations API: a pane's
terminal, chat, or editor is held at its final size and Neovim, VS Code, and
the browser are revealed by a clip, so contents resize once. Zoom animates
too (see the frontend guide). A change mid-motion starts from where the box
shows; dividers take no input until boxes settle. **After changing Rust wire types, run `just protocol`.** Test-only `ts-rs`
derives generate `frontend/src/generated/protocol.ts`; frontend aliases preserve
existing import names. The generated layout is a discriminated union.

## Protocol magic numbers and session routing

`switch_window` uses sentinel indices: `-1` = next, `-2` = prev, `>=0` = absolute.
Resolved by the shared `resolve_index` helper in `manager.rs`; the senders live
in `useKeybindings.ts` and the REST window API. There is no server-side
`switch_session` command: session changes are URL navigation, and `last-session`
uses tab-local `sessionStorage`. Sessions in the nav returns to this tab's
last session at its shared active window. The location bar targets rename
and kill operations by session ID. Keep the URL/session-name routing and shared
window/pane selection behavior in sync.
