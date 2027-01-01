# Terminal

## PTY lifecycle (`src/pty/mod.rs`)

- A `PtyHandle` is created when a pane is created but the shell is **lazily spawned** on first `/ws/pane` connection (`ensure_spawned`), using the cols/rows from the query string.
- Output fans out via a `tokio::sync::broadcast` channel, so multiple browser tabs can attach to the same pane. Replay uses `pty/replay.rs`: a bounded chunk journal (8 MiB per pane, 128 MiB
  shared history budget) plus a VT100 screen checkpoint at its head. Eviction
  advances the checkpoint. Resize events are journaled and broadcast in the same
  stream; resizing never clears history. [Size ownership](#size-ownership) decides which viewer can
  resize the PTY. Followers and mirrors apply the sizes in stream order. A
  local resize would reflow and clear the prompt without a shell redraw.
  [Remote output compression](architecture.md#remote-socket-compression)
  applies to replay and live data after coalescing. Short redraws of at
  least 128 bytes can compress, while typing echo usually skips the encoder.
  No write waits for more output. The browser applies `size`, `ready` and input mode changes in
  order with the bytes around them, including on mirror sockets.
  `portable-pty` only opens the PTY and spawns the shell: oodi keeps its own
  close-on-exec master fd, sizes it with `TIOCSWINSZ`, and reaps the shell with
  `waitpid`. Readers poll the master and a per-pane stop pipe.
  PTY writes use a dedicated blocking thread and a bounded queue. Pane disposal
  signals the foreground group and kills the shell; a waiter reaps the child.
- **DA1/DA2 query interception** (`VtQueryInterceptor` in `pty/vt_query.rs`): the reader thread intercepts `ESC[c` / `ESC[>c`, injects canned responses back into the PTY input, **and strips the query bytes from the output stream**. The emulator _also_ answers DA (and DSR), but oodi is one PTY fanned out to many emulators — letting the emulator answer would hang detached panes (no emulator attached), duplicate the reply once per attached tab (the extra leaks to the shell and gets echoed, e.g. `^[[?62;22c`), and re-answer stale queries on scrollback replay. Stripping makes the backend the single responder, so its canned replies are what programs see, whatever the emulator would answer. Don't remove this without a replacement.
  Emulators answer cursor position queries (DSR 6 and DECXCPR). The writer
  drops a cursor reply without a pending query, or when the foreground group
  changed or is in line mode (a shell that ran a typed-ahead command); backend
  replies, written at once, check only the group, as a querier may leave line
  mode just after asking. Fish can stop reading replies in raw mode before
  running a typed-ahead command. macOS echoes those queued replies once line
  mode returns, so `agent-host` and `task run-agent` discard input queued
  before they start.
  Sequences over 1 MiB (`MAX_SEQUENCE_BYTES`, as in tmux) are dropped rather than
  streamed, in every parser state, since `vte`'s OSC buffer in the replay
  checkpoint is unbounded. A handoff carries a full buffer that refeeds into the
  same parser state and resumes dropping. A sequence aborted by ESC is forwarded
  closed with ST, as its replacement may be stripped, and bytes inside a bare ESC
  don't leave it, as in `vte`: either could leave the checkpoint in an OSC.
  Reads filtered to nothing add no journal event, and events hold no spare
  capacity (`exact_bytes`): the journal budget counts lengths, not allocations.
  The kitty keyboard query (`CSI ? u`) is answered the same way, from flag
  stacks the interceptor keeps per screen as libghostty does
  (`pty/kitty_keyboard.rs`); programs detect the protocol by its reply
  arriving before the DA1 reply. Flag changes still pass through to the
  emulators, which encode keys with them; replays end with the current
  stack (`Replay::viewer_snapshot`), since eviction can drop the pushes.
  Shells get `TERM=xterm-256color` and `TERM_PROGRAM=oodi`, without the
  server's own terminal or multiplexer variables (`OUTER_TERMINAL_ENV`).
  Color queries (OSC 4/10/11/12, `CSI ? 996 n`) are answered the same way from the
  shared `pty/colors.rs` palette, overlaid with colors the program set in that
  pane (OSC 104/110–112 and RIS reset them; mixed set/query OSCs are split);
  `SessionManager::sync_palette` sends `CSI ? 997 ; Ps n` to panes that set
  mode 2031 when the theme changes. Replies are queued once per read and dropped
  if the input queue is full.
  OSC 7501 program status (`pty/program_status.rs`): the support query is
  answered the same way; reports pass through and become per-pane records,
  stamped with the foreground group, which the agent tick drops when the
  group exits, as OSC 133 `A` does, and RIS clears. With the shell in the
  foreground, only done and error reports are kept, since nothing would end
  the others. Changed records reach the pane's `AgentLifecycle` as
  `Authority::Program`, above hooks and screens and below explicit
  `agent-status`; a pane without an agent gets one. Only changes are synced,
  so the prompt reaper (`end_agents_at_prompt`) leaves a non-idle program
  agent to its records' lifetimes; every report counts as one, taking over
  again from hooks. A program in the background is suspended
  (`observe_background`) and gets the records' summary back in the
  foreground. Acknowledging a result drops done and error records, as does
  the sync for panes without an active agent, so later reports and upgrades
  don't bring them back. Names from records follow them; process and hook
  names outrank them. They are in the handoff file.
- **Agent scan** (`session/agent_scan.rs`): `spawn_agent_reaper` scans
  processes each second, with or without a viewer. sysinfo on macOS copies
  every process's arguments and environment (`KERN_PROCARGS2`) even without
  `with_cmd`, about 95% of a scan. So there `process::list` reads PIDs, parents
  and start times, and sysinfo only the panes' shells and descendants. Start
  times cover every process, since hooks can report one outside the pane.
  Each scan uses a new `System`: `OnlyIfNotSet` on a kept one misses the new
  command after an exec, and `Always` still copies everything.
- **Termios** is set manually on the PTY master (`configure_termios`: `IUTF8`, `ECHOK`, `IMAXBEL`) because `portable-pty` opens the PTY with NULL termios; without `IUTF8`, fish misbehaves.
- **Working directory**: shells report it with OSC 7. On Unix, until one does,
  the reader takes it from the OS (`/proc/<pid>/cwd`, `proc_pidinfo`) after each
  output chunk while the foreground group's leader is a shell (the pane's or a
  nested one, by name), so `make -C` doesn't move it. An OSC 7 naming
  another host marks the cwd remote (`local_cwd()` is then `None`).
- **Git identity** (`pane_git.rs`): `PaneSnapshot.git` gives each pane's repo
  (keyed by the common git dir, so worktrees of one repo match), worktree root,
  and branch. `GitTracker` resolves local cwds from the filesystem on a worker
  thread (symlinks resolved on Unix, as git does), caches them (stale entries
  are served while revalidated after 10 s, for `git init` or a removed `.git`),
  and watches each worktree's git dir (and, for linked worktrees, `worktrees/`
  and the common dir, since removal isn't reported otherwise); changes signal
  `meta_tx`. Not persisted. Windows and sessions
  have no identity of their own: `lib/gitIdentity.ts` derives it from their
  panes, for the branches Go to shows in a window's path and searches.
  `worktree.rs` creates a worktree (`worktree-path`, default
  `../<repo>-<branch>`) with a window and removes one, closing its panes, for
  the control socket (`prefix + W`/`X`), REST, MCP, and `oodi
  new-worktree`/`remove-worktree`; it runs the `git` CLI off the lock.
- **Forge status** (`forge/`): the pull request and CI checks of each pane
  branch on GitHub, GitLab, or Gitea (`Forge`), from the forge's CLI (`gh api
  graphql`, `glab api graphql`, `gt api`; `[github]`, `[gitlab]`, `[gitea]`
  `enabled`, default on), so oodi never reads a credential; CLIs are found as
  plan limits find agent CLIs (`forge::cli`), but polling starts the shell for
  its `PATH` only once. Only github.com, gitlab.com, gitea.com, and each
  table's `hosts` are asked (`forge::Hosts`), always naming the host
  (`--hostname`, `--host`, a URL), with the CLIs' host and repo variables
  removed (gh sends `GH_ENTERPRISE_TOKEN` to any host, and follows `GH_HOST`).
  `forge/status.rs` is the shared poller. The repo's git config on disk gives
  the forge repo: the CLI's default (`gh-resolved`, `glab-resolved`: `base`
  or `owner/repo`), else `upstream`, else the push remote (`origin` when it is
  a bare URL, as `gh pr checkout` leaves a fork's branch); a PR's head owner
  must match the push remote's `pushurl`, else its `url`. GitLab owners may be
  nested groups. The branch's name
  there is its upstream's only with `push.default = upstream`, as in `git
  push`, or when tracking a bare URL. Git config and
  `packed-refs` are reparsed only when their size or mtime changes. GitHub
  check counts come from the rollup's `*CountsByState`, grouped as `gh pr
  checks` does, names from its first 100 contexts; GitLab's are the head
  pipeline's jobs (ignoring retried and allowed-to-fail ones), 3 branches per
  query for its complexity limit; Gitea's are the head commit's combined
  status, and its pull requests the 50 most recently updated, as it can't
  filter by branch. One query per repo covers its branches, all repos
  at once, polled every 60 s while a control socket is connected, every 15 s for
  30 minutes while checks are pending or for 2 minutes after the remote-tracking
  ref moves (a push or fetch), which also refreshes at once. Errors back off 5
  minutes; a second in a row, or the CLI going missing, drops the status. `ServerMessage::Forge` carries
  every status on change and on connect; `ForgeBadge` shows it, with the
  forge's logo, in
  `PaneCorner` (and the title bar) for every branch on a forge, with or
  without a PR or checks, opening the PR or branch on click. The
  browser tests' fake `gh`, `glab`, and `gt` (`frontend/test-bin`) answer from
  the stack's `gh`, `glab`, and `gt` directories.
- **Windows shells** (`shell.rs`): `shell` is a command line (`wsl.exe -d Ubuntu`)
  whose program picks a `Dialect` (PowerShell, cmd, POSIX for Git Bash, WSL) for
  typed commands (`cd`, `open-editor`, capture-pane) and paths. `pty/windows.rs`
  adds prompt hooks that report the cwd with OSC 7: PowerShell's `-Command`,
  cmd's `PROMPT`, bash's `PROMPT_COMMAND`/`PS0` (passed into WSL by `WSLENV`).
  Git Bash and WSL programs aren't the shell's Windows children, so their
  foreground check uses the bash hook's OSC 133 marks instead of the process tree.

## Size ownership

`PtyHandle` keeps interactive viewers in claim order. The owner drives the
PTY. Followers also report their available size, ready for a handoff.

- Desktop and tablet viewers claim on keydown, paste and pointerdown.
  In a split layout a clipped follower offers **Fit to this screen**, as
  does a task terminal whenever it follows. In one-pane mode a non-phone
  claims once after its first replay, on show and when attended again
  (`autoClaim` in `usePaneTerminal`). A reconnect or rebuild repeats that
  claim only for an owner. Popups claim on input.
- On `PHONE_QUERY`, panes and popups follow a shown desktop or tablet.
  Neither input nor a focus change sends a claim.
  **Fit to phone** claims without changing focus. A phone page over a terminal
  parks it, though it stays mounted and connected. `TerminalViewport` measures the
  space including the offer so removing it doesn't cause a second resize.
- A phone can size a pane alone. A desktop joining or showing its parked
  terminal again takes precedence over a phone. A desktop can also take
  the size back by typing or clicking. A desktop that loses focus still
  counts while it shows the pane. Switching windows or sessions, opening a
  page, or covering the terminal with chat, an editor or a browser parks
  the desktop viewer. Recent windows keeps the desktop or tablet grid
  for the preview. With only desktops, parking preserves claim order.
- A phone parks on leaving the terminal, blur, page hide or lock. It stays
  connected and receives output but can't own the size. With no eligible
  viewer the PTY keeps its grid. A timer gap while visible also releases a
  fit. A late timer or network notification after unlock leaves a new fit
  alone. Showing the phone again and reconnecting both join behind
  existing viewers. A change of orientation preserves a fit even if the
  viewport briefly matches a tablet. Dead sockets expire through the usual
  keepalive.

For a phone follower, `PaneTerminal.followOnPhone` gives the native outer
scroller the whole grid width at the configured cell size. The grid itself
moves, so wterm's row bounds still give the right mouse and touch coordinates.
Vertical history stays on wterm. Without history wterm resets its own scroll
position, so the outer scroller also holds any extra rows. Horizontal swipes
stay native even in mouse mode. Vertical swipes still go to the program on
the live screen. On a stacked task page, an unfocused terminal passes vertical
wheel events to the details and allows vertical scroll chaining. Typing follows
the cursor through redraws until a gesture. When the keyboard shrinks a focused
view, keep a visible cursor or the live prompt in view before the first key.
A reader higher in history keeps their place.

`phone-terminal-browser-test.ts` exercises two viewers with a real PTY,
including alternate-screen redraws on SIGWINCH. It uses Chromium's touch
input for momentum. Playwright WebKit has no swipe input, so also check
momentum, the keyboard and lock on a phone.

## Terminal emulator

`lib/paneTerminal.ts` (`PaneTerminal`) is the only module that touches wterm.
`TerminalPane`, `MirrorPane`, search, LaTeX scanning, capture-pane, and the
browser tests use its API. `open()` is async (core load and `init()`), so mount effects check for disposal
after each await. After the core load it waits for a task of its own: WebKit can
settle a WebAssembly promise in the microtasks between two `ResizeObserver`
callbacks. A terminal mounted there delays that paint, and its first
observations wait for the next frame, which WebKit reports as "ResizeObserver
loop completed with undelivered notifications". It also undoes `init()`'s side effects: the focus it takes
(panes focus themselves once their replay is shown) and the element height it
locks. Its input stays `visibility: visible`, so a pane can take focus while
its replay is hidden; tests find it by wterm's default label, "Terminal". The
host sets wterm's row height (`--term-row-height`, 17px by default): `open()`
sets it from the font's ascent and descent before `init()` measures it.
wterm's `onData` stays non-null (null makes wterm echo input locally);
`disable-stdin` drops input in `PaneTerminal`. `paste()` dispatches a
paste event so wterm's paste path (bracketed paste, ESC stripping) applies.
A paste with an image and no text (which wterm ignores) is uploaded to
`POST /api/panes/{id}/paste-image` (`paste_image.rs`), saved in a private
temp dir removed on shutdown, and its path pasted instead; Claude Code and
Codex attach a pasted image path as an image. wterm leaves Ctrl+V to the
browser as paste; on macOS, which doesn't paste with it, `PaneTerminal`
marks it delivered so wterm encodes it as a key (Claude Code's image paste).
wterm keeps cell measurement private, so `measureCell()` reads its CSS cell
dimensions; the decoration overlay uses the same geometry. `open()` waits for
fonts before measuring, including for mirrors. Recheck measurement when bumping
`@wterm/*`.
Scrollback scrolls natively (`scrollTop` on the element), without a scroll bar.
While it is scrolled up, `ScrollPosition` shows `PaneTerminal.scrollPosition()`:
lines above the bottom / lines of scrollback. Clicking it goes to the bottom and
leaves the focus alone. It updates on scrolls, after renders and as its height
changes by writing its own text, so React renders only when it appears or goes.
Keep it that way: scrolls and renders run every frame. A follower shorter than
the grid also counts the live rows it has to scroll through. A shrinking element
(a split, a smaller window) hides its last rows, so `keepBottom` scrolls back to
the bottom before wterm resizes, unless the user had scrolled up. It is in the pane's corner strip or title bar and a popup's
header, where it covers no output and can't resize the grid. Only a task's
terminal, which has neither, shows it over the end of the first row. It is
absent on the alternate screen, on phones, which have few buttons and where
typing already goes to the cursor, and in mirrors, which always show the bottom
and take no input (`scroll-position-browser-test.ts`).
`PaneTerminal` throttles
application wheel input, delegates mouse encoding to wterm, and emits arrow keys
for alternate-screen programs without mouse tracking. Text and raw mouse input
share a byte callback. wterm links only OSC 8 hyperlinks; `PaneTerminal` finds
plain-text URLs (`lib/urlDetect.ts`, across soft wraps) under the pointer, which
Cmd-click (Ctrl elsewhere) opens without reaching the application. The desktop
app opens `window.open` URLs in the default browser. Theme, font, and
transparency are CSS variables and classes on the element.
