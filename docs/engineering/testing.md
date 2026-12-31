# Testing

## Verifying a change

After `just setup`, use the task's base branch name. For phone navigation
changes targeting `main`, a typical verification includes both browser files.

```sh
just fmt
just verify main
just test-browser-files --jobs 1 phone-frame-browser-test.ts mobile-browser-test.ts
```

Run the affected isolated browser files together on **both** paths. The
harness compiles a debug backend only if it has none to
[reuse](#shared-backend). Run any specialized suites that apply. Batch fixes
before reporting a task step.

Use the current PR target for review or CI fixes, even if only the last
commit touches the UI. For a PR retargeted to `release`, fetch that branch
and use `just verify release`. For conflicts, finish the merge of the
fetched target, then verify the merged branch. The recipe only reads local
Git data. If the target or the freshness of `origin/<branch>` is uncertain,
refresh it with `git fetch origin` or run `just verify` for full checks.
Never substitute the task's own tracking branch or the previous commit.

The recipe prints the selection, its reason and the commands it will run.

| Selection | Checks before browser tests |
| --- | --- |
| Frontend | `just check-frontend lint-frontend check-format-frontend test-frontend build-frontend` |
| Full | `just check-format-backend check lint test test-verification check-format-frontend test-frontend build-frontend` |

Both check TypeScript, lint browser tests and the
[design system's rules](design-system.md#rules), check Prettier formatting, verify
shader metadata, run Bun unit tests and build production assets. Full adds
`cargo fmt --check`, Cargo check, Clippy, Rust tests and verification policy
tests. Keep running `just fmt` before commits. The original full commands
are unconditional.

`scripts/verify.ts` compares the unique merge base with the task head, then
checks staged, unstaged and nonignored untracked files separately. Moves count
as a deletion and an addition. Missing history, unresolved merges, ambiguous
bases, empty changes and unknown paths select full checks. The selector
also requires the repository root and falls back to full checks if the
environment overrides the Git directory, worktree or index.

Only ordinary TypeScript, TSX and CSS under `frontend/src`, frontend unit
tests, browser tests and selected helpers qualify. They may include
`CHANGELOG.md` and ordinary Markdown guides under `docs/engineering` and
`docs/src/content/docs`. Keep tooling, dependencies, build settings, generated
references and contracts on the full path. When adding Rust inputs, update
the selector and its tests. Rust reads the following files directly.

- `src/config.rs` reads `state/startupTheme.ts`, `hooks/useKeybindings.ts`
  and `lib/nativeEditor/registry.ts` under `frontend/src`.
- `src/protocol.rs` checks `frontend/src/generated/protocol.ts`. The API
  and server use `docs/public/openapi.json`.
- `tests/upgrade.rs` reads `docs/src/content/docs/start/installation.mdx`.

`just test-verification` scans Rust source and test files and `build.rs` for
literal paths into `frontend/` and `docs/`. It rejects paths eligible for the
shortcut, even alongside a UI change. Check dynamically constructed paths
manually when changing Rust inputs.

Only PRs targeting the repository's default branch can skip Rust checks
in CI. Other targets always get full checks, even for a UI-only diff.
Changing a PR's base alone does not trigger this workflow. After retargeting,
especially away from the default branch, require a fresh run against the new
base before merging. A push to the PR branch triggers one.

PR CI checks the event's base and head and the proposed merge against
its first parent. A mismatch selects full checks. Selection happens inside
the Rust job so oodi sees all checks from the start. That job always builds
the frontend and lints it. Frontend, Nix and all browser shards
still run. Main pushes and manual runs keep the full platform matrix.

## Test suites

`just test` runs the Rust regression suite. `just protocol` regenerates the frontend
wire types and the REST API's OpenAPI document (`docs/public/openapi.json`).
The tests reject stale generated files.

`just test-browser` runs
`frontend/reliability-test.ts`, which exercises authentication, origin rejection,
reconnect/replay, config updates, correlated command errors, and multiple viewers,
followed by upgrade, UI interaction, theme, Git, and mobile (WebKit) checks
(`just test-nvim-browser` covers the Neovim surface, `just test-fish-browser` the fish integration; `just test-shader-browser`,
run on demand, the shader wallpapers). `frontend/browser-test-stack.ts`
gives each file a fresh stack (a [shared debug backend build](#shared-backend) and Vite on free ports, a random token,
`/bin/sh`, temporary XDG and Git config), so a running `just dev`, user config, and
repo state don't affect it; failures keep the stack logs (CI uploads them).
The harness checks ports on both IPv4 and IPv6 loopback when available.
The backend, Vite, and fake release server each get a distinct port. Vite
and its backend proxy use `127.0.0.1`. Pages use `localhost` so passkeys have
a valid WebAuthn relying party ID. Readiness checks look for Vite on both
hosts before checking the proxied API over IPv4. Timeouts include the last
check results. Early exits report the process, exit code or signal, and
the end of its log. A port collision during startup gets one retry on fresh
ports before any test runs.

On macOS and Linux, start long-running stack commands with `startGroup`
in `frontend/browser-stack-process.ts`. It runs a shell watcher in the
command's own process group. Closing the runner's pipe stops the group,
including when the runner dies from SIGHUP or SIGKILL. The watcher sends
SIGTERM, gives the leader about five seconds and sends SIGKILL to
any remaining group members. Its membership keeps the group ID from
being reused. Never stop a group from a saved PID.

This covers the backend, Vite, the test file, the shared backend build
and release benchmark servers. Successful browser runs remove the whole
temporary directory. Failed or interrupted runs keep logs and any traces
already written, and remove the run's private backend copy. A release
server writes state during shutdown. Its watcher removes the temporary
directory after the server exits and the benchmark releases its log. Run
`cd frontend && bun test ./browser-test-stack.test.ts` for interruption
checks with lightweight servers.

`just test-browser-port` holds the first Vite candidate on `::1` and checks
that Bun and Chromium reach Vite on a different port. It requires IPv6 loopback.

On macOS the harness keeps the display awake (`caffeinate`): WebKit can't click while
it sleeps.
Files run up to 4 at once by core count (`--jobs N` or `OODI_TEST_JOBS`). In CI
each of the six `--shard I/N` jobs runs two at once, set by `OODI_TEST_JOBS` in
`ci.yml`. Set that to 1 to go back to one at a time. Stacks start with Vite's dependency cache built
first (`vite optimize`) so concurrent stacks don't race to build it, and output
printed per file as it ends.

Put pages imported by browser tests in `frontend/test-fixtures/` as `.tsx`
files. When building its cache, Vite scans them alongside the app and gallery
to avoid reloading the page during a fixture import. Vite can reuse an old
cache after the scan entries or fixture imports change. If a stack's
`vite.log` says `optimized dependencies changed. reloading` during the import,
run `(cd frontend && bunx vite optimize --force)` once before the next run.

Stacks put a fake
`multipass` (`frontend/test-bin`) first on the server's `PATH`, logging its calls
to the stack's `multipass` dir (`sandbox-browser-test.ts`), so no test starts a VM,
a fake `agy`, whose `--version` waits while the stack's `agy/hold` exists,
a fake `grok`, and a system opener (`open`, `xdg-open`) that logs files to
`OODI_TEST_OPENER/log`, waits while `hold` exists there and fails if `fail` does;
its `test-editor` is the server's `$EDITOR`. The fakes must run under macOS's
`/bin/bash` 3.2: no fractional `read -t`, associative arrays, `mapfile`,
`${var,,}`, or `|&`, and guard empty arrays under `set -u`. A `// browser-test-stack: surface-stubs` line
puts stub `nvim`, `code`, `openvscode-server`, and Chromium first, which log
any run to `OODI_TEST_SURFACES` and exit 1. Stacks set `OODI_NO_UPDATE_CHECK` so they
never ask GitHub for releases. Tests set update status themselves.

A `// browser-test-stack: missing-home` stack sets the server's `HOME`
to the absent `account` folder beside `OODI_TEST_CONFIG_HOME`. The file
filter test creates it to check retry. Keep permission changes in disposable
fixtures and restore access before cleanup.

A `// browser-test-stack: team sso` stack serves the app over HTTPS, with a
certificate `openssl` makes, because WebKit takes no `Secure` cookies over
HTTP. Open contexts with `ignoreHTTPSErrors`, and launch Chromium with
`trustStack()`, or it turns passkeys off. The provider's pages are on
`127.0.0.1`, another site than `localhost`, so `SameSite` applies as with a
real one. WebKit drops some of Vite's module requests over HTTPS, so
have Playwright make those with `fetchModules`. Use this stack for any signed-in
team page in WebKit: on macOS WebKit takes a copied session over HTTP too, but
on CI it doesn't. `team sso checks` also
sets `OODI_TEST_FAST_SSO_CHECKS=1`, so the debug backend asks the provider about
members every second or two rather than hourly; release builds ignore it.

Every stack shortens delays in the debug backend (`src/test_timers.rs`). Rust
unit tests and release builds ignore both settings. `OODI_TEST_FAST_TASKS=1`,
which `tests/restore.rs` sets too, divides task runner delays by 15. Saved
timestamps still use real time, so whole-second delays round up.
`OODI_TEST_FAST_TIMERS=1`, only for browser stacks, shortens the wait for more
checks after a push to a second, and others where they're used, with
`test_timers::delay(REAL, fast_millis)`: how long an epic's folder or planner
must be quiet, forge status and mergeability polls, sandbox health checks and
the age at which quick open lists files again. Don't shorten a deadline that a
slow page has to meet, such as a widget's `SHOW_TIMEOUT`. In the page,
`import.meta.env.VITE_OODI_TEST` shortens the refresh of branch changes.
Stack shells read `shrc` in the stack's config dir (`ENV`) if a test writes one.

Before triggering a short usage limit, call `holdLimitResumes(agents)`. Call
the returned function after checking the pause or canceling it. While
`hold-limit-resumes` exists in the stack's fake agent directory, the debug
backend rechecks due automatic resumes once a second. The reset time and
manual controls stay unchanged.

With more than one job, output is printed per file as it ends, so log times say
nothing about steps. `step()` prints how long each took:
`PASS <name> (1.2s)`. Where statements share variables with the rest of the
file, `section(name)` marks the start of a step that lasts until the next
`section`. End the last one with `section()` before the `finally`.

`signIn(page, url)` signs in at any page, so open the session's URL directly
rather than `/` first. To check many elements or pixels, use one
`evaluateAll` or one clipped screenshot.

CI runners are busy with two files at once: WebKit can go 400 ms without a
frame. When a check needs quick frames, such as leaving partway through a
smooth scroll, detect that they were too slow and set the case up again.
Better, hold the page's timers until the steps are done. Don't loosen the
check. Before Escape, keep the mouse off anything with a tooltip: one that
opens takes the key.

To look for timing assumptions, run a suite at macOS's background priority:
`taskpolicy -b just test-browser --jobs 4`. It is slower than CI, so expect
some timeouts that CI never reaches.

Use `waitForAsync` (`browser-test-utils.ts`) for async page predicates.
`page.waitForFunction` treats a returned Promise as truthy and doesn't wait.
`just test-browser-surface`, also on demand, covers the browser surface and needs Chrome or Chromium.
`just test-frontend` runs the frontend unit tests (`bun test`, the LaTeX detector and theme mapping).

## Shared backend

`frontend/browser-test-backend.ts` builds the stacks' debug backend once per
set of backend inputs and shares it between the repository's worktrees.
Frontend, browser test and docs edits reuse it without running Cargo. Each
stack still has its own server process, state, ports and Vite, which serves
the current worktree. The run's first line says what happened:

```
Backend 106f370f6cd4: reused, no Cargo build (1.3s)
Backend 106f370f6cd4: built and cached (35.9s)
Backend cache: RUSTC_WRAPPER is set. Building in this worktree instead.
```

To rebuild and replace the cached backend, pass `--fresh-backend` or set
`OODI_TEST_FRESH_BACKEND=1` for recipes without arguments:

```sh
just test-browser-files --fresh-backend tasks-browser-test.ts
```

It recompiles the `oodi` crate. Run `cargo clean` first to recompile its
dependencies too.

- **Key.** The contents of `INPUTS` (tracked and untracked files, not ignored
  ones), rustc, Cargo, C compiler and SDK versions, target, features, the
  user's Cargo config and the environment variables that can change a build.
  Variables the harness doesn't know never reach that build. The worktree,
  branch, commit, target directory and job count don't matter. The build runs
  on a snapshot of those files, so an `include_str!` of anything else fails
  there and falls back. Add new inputs to `INPUTS`. `browser-test-backend.test.ts`
  compares the list with the `include` macros and embedded folders in `src`.
- **Assets.** A normal debug build reads embedded folders from its worktree at
  run time. The snapshot build enables the `browser-test` Cargo feature, so the
  binary embeds them and needs no worktree. It has a placeholder instead of
  `frontend/dist`. A
  test that loads the UI from a backend rather than Vite needs a
  `// browser-test-stack: built-ui` line. The harness then runs `vite build`
  for this worktree and sets `OODI_TEST_ASSETS` for the stack's server and
  test process. Forward it to any server the test starts itself. Only
  `browser-test` builds read that variable. `ui-browser-test.ts` loads the
  production page with scripts disabled to check its initial color scheme.
- **Binary.** Tests run the CLI with `testBinary()` (`browser-test-utils.ts`),
  never `target/debug/oodi`, which may be missing or stale. Each run copies the
  entry to its own directory and checks size and SHA-256, so evicting or
  replacing an entry can't affect a running stack.
- **Cache.** Entries are in `oodi-browser-test` in the repository's common Git
  directory (`git rev-parse --git-common-dir`), private to the user and about
  200 MB each. An entry appears by rename once its binary and manifest are
  complete and it has run once. Damaged ones and any that no longer run are
  replaced. The last eight used within two weeks stay. Deleting the folder is safe.
- **Builds.** A miss compiles in `oodi-browser-test` under the worktree's Cargo
  build directory. It reuses the dependencies compiled there. The feature
  keeps `oodi` itself apart, so ordinary Cargo commands stay up to date and
  `target/debug/oodi` is left alone. Runs that need the same backend wait for one
  build, others go ahead unless they share a target directory. The locks end
  with their process. If inputs change during a build, the harness checks
  again before testing.
- **Fallback.** CI, a compiler wrapper, a `.cargo/config.toml` in or above the
  worktree, user Cargo config with `[patch]`, `[source]` or other settings that
  reach files outside the key, local crates in `Cargo.lock`, and a failed
  snapshot build get a plain `cargo build` in the worktree, honoring its Cargo
  target directory. CI jobs never share backends.

## Chat messages

`chat-browser-test.ts` covers Markdown, the LaTeX toggle and retry, permission
clocks, line counts, diffs and opening a file by keyboard. `chat-markdown.test.ts`
checks math, prices mixed with Markdown, unfinished displays, footnotes and
every prefix of streaming list, emphasis, link and table samples. Task reports
share the renderer, so also run `report-tasks-browser-test.ts` and the gallery.
`chat-scroll-browser-test.ts` checks the polite log and named articles, a
pending call in an open and folded group, focus while new calls and code
arrive, wrapping and touch targets, list spacing and scrolling a wide table
inside the message on phones. The gallery checks nested task checkbox names.

## Chat controls

`chat-browser-test.ts` exercises the settings and actions, menu focus, pinned
requests, image previews and the phone dialog. Check actions by `menuitem`
and settings by `menuitemradio` and checked state on both desktop and phone.
The test switches windows and folds the settings with a menu open, holds
the first snapshot to count spinners, and checks a question in narrow
touch panes.
`checkChatLayout` hit-tests dock controls before Playwright scrolls them
into view. The touch check measures the header and request buttons and
tests their top and bottom edges. WebKit's scrollbar can intercept the
right edge. On a thumbnail, check all four corners of the
44px target around the smaller Remove button.
Use a window of its own when sizing a chat
wider than a split. A neighbor could otherwise intercept the press.
`chat-permission-alerts-browser-test.ts` checks both alerts and long commands
beside the actions. The gallery tests `RequestCard` with a denial reason,
input method conversion and several questions in one answer.

`phone-chat-browser-test.ts` visits a task, planner and session chat. It
checks the terminal round trip and Back, settings, answering and keeping
drafts, and new replies while following and reading. It simulates a keyboard
by shrinking the visual viewport in WebKit and the page in Chromium. Set
`OODI_PHONE_CHAT_SCREENSHOTS` to a directory to save the views. Start a size
change with the keyboard closed and the field blurred so the keyboard meter
can learn the available height.

## Phones

A narrow touchscreen is a phone, in the test's eyes too (`PHONE_QUERY`), and
has [its own places](frontend.md#phones). Test what phones don't have, such as
the drawer, timeline and key bar, on a tablet at least 768px wide or in a
narrow window without touch.

- `phone-frame-browser-test.ts`: places, Back and the history, reconnecting.
- `phone-overview-`, `phone-pages-` and `phone-answers-browser-test.ts`: the
  Now page, Work (`phone-work-checks.ts`), Agents (`phone-agent-checks.ts`),
  epics and tasks, and what they ask. Set `OODI_AGENT_SCREENSHOTS` to a path
  prefix to capture a permission and a question above working agents.
- `phone-find-more-browser-test.ts`: Find, More, Usage, Settings, sign-in, the
  New forms, workspaces, old addresses, and that nothing is left of what phones
  don't have. It goes through every screen in both orientations and checks
  sizes, contrast and touch targets. Set `OODI_FIND_SCREENSHOTS` to a
  path prefix to save them.

## Chat scrolling

`chat-scroll.test.ts` checks the changes of state in `ChatScroll` against a
fake layout, frame by frame. Four browser test files run in Chromium and WebKit.
`chat-follow-browser-test.ts` has header and width changes,
`chat-session-browser-test.ts` switches between sessions,
`chat-resize-browser-test.ts` a visible epic planner, and
`chat-scroll-browser-test.ts` leaving a reply and coming back, in light and
dark. All but the planner's run on a desktop and a phone and open their chat with
`openFollowingChat` (`chat-browser-utils.ts`). `data-chat-following` on the
scroller says whether it follows. Test stacks also expose
`data-chat-scroll-mode`. Read it with `scrollDetails` for the position, gap,
scroll and client heights and focused element in the same layout.

Following is sensitive to timing. After changing it, run them all in each engine
and color scheme, a few times (`--repeat`):

```sh
OODI_TEST_ENGINE=webkit OODI_TEST_SCHEME=dark just test-browser-files --repeat 3 chat-follow-browser-test.ts
```

`OODI_TEST_ENGINE` (`chromium` or `webkit`) limits files that loop over `engines`
to one of them, so both can run at once. `OODI_TEST_DEVICE` (`desktop` or
`phone`) does so for `testDevices`. `OODI_TEST_SCHEME` (`light` or `dark`) sets
the color scheme of contexts that don't choose one. Any other value is an error.
`chat-browser-test.ts` runs once, its desktop parts in Chromium and its phone
part in a dark WebKit, unless `OODI_TEST_ENGINE` or `OODI_TEST_SCHEME` choose
others. On a phone `chat-follow-browser-test.ts` runs without reduced motion
only, unless `OODI_TEST_DEVICE` is set.

`chat-composer-browser-test.ts` covers the message box: suggestions, its height,
sent messages, and dictation over a fake `SpeechRecognition`. It runs in the
same engines, devices, and schemes. Read the draft with `inputValue()`, as a
`<textarea>` has no text content.

What Playwright's browsers can't show:

- Mobile WebKit has neither a wheel nor swipes, so tests set `scrollTop` there.
  Momentum, the on-screen keyboard and VoiceOver need a real iPhone.
- WebKit on a Mac scrolls the transcript when a wheel turns over a request that
  fits, despite `overscroll-behavior: contain`. Only Chromium checks that case.
- WebKit matches `forced-colors` but forces none.
- WebKit on a Mac skips buttons with Tab, so use `tabKey`. A click doesn't focus
  them either.
- WebKit's `innerText` leaves out text that is scrolled out of view.
- WebKit may scroll to a focused element only after the focus, so poll for where
  it ends up.
- WebKit undoes all edits in a text box at once. Only Chromium shows what one
  undo takes back.
- The planner's split needs a wide window, so `chat-resize-browser-test.ts` is
  desktop only. `chat-scroll-browser-test.ts` turns a phone on its side.

One wheel step or swipe amid a reply must leave it. Use passive listeners like
the chat's. WebKit can apply the step before delivering the event. Record the
highest `scrollTop` while following in a `ResizeObserver` registered after the
chat's and sample once more at the event. Use that high point for the spring
gap and both distance bounds. Measuring from the event alone can demand a
second step. Test with reduced motion too, where output jumps.

Hold keys during a reply (`delay`), as WebKit animates them. Playwright's
WebKit doesn't scroll on Up at all. `settled` doesn't return while a reply streams.

Give Chromium's CDP touch samples evenly spaced timestamps. A pause after
several fast round trips can make a downward finger fling in reverse, even
in a static scroll box. Exercise both a drag and a flick.

Use `clickInPlace` for visible dock controls during replies. If the control
moves, Playwright can retry a locator click with `scrollIntoView` aligned to
the bottom. That moves the transcript up before the click and stops following.

`chat-follow-browser-test.ts` holds the fake Claude's resumed turn at the
chat socket and delivers it in chosen commits. The
update runs in a click handler, which React commits in a microtask. Reading
the geometry then lays the page out, and the next commit adds text before
any frame can dispatch the scroll event. Waiting for a `ResizeObserver`
isn't enough to force that order, as a layout read during the commit can
queue the event a frame earlier. The test checks the recorded order and
that the header shrank. If a font or header change moves the wrap, pick
widths where **Waiting** and **Working** differ. It logs numbers only.

Its width cases set the chat's width and read the geometry at each step in
one task, optionally with text or a 3px scroll up before the scroll event.
They check that order, then that later replies end above the dock. Don't
set the position once a trial starts. A 3px scroll up without text before
its event follows again, as a scroll ending within 10px of the bottom does.

For session switches, `chat-session-browser-test.ts` uses the natural pane at
1300×900. Start each trip 550px above the bottom of the 60-line fixture.
Use a text range to compare the same line and offset after terminal cover,
Go to and later replies. The whole reply is a single row and follow can
stay off even at the wrong position. Count only the scroller’s own events,
since the two height boxes scroll independently.

One trip makes the pane taller while the chat is hidden, so that the reader
comes back at the bottom. They must stay away until the pane has its old height
again, with the same line at the same offset.

For interrupted returns, navigate from the transcript’s scroll listener.
Enable animations for **New messages** and require an intermediate
position. For the wheel, leave once the gap closes. Hold the browser’s
scrollend through the switch to exercise the case where it never reaches
the listeners. Then hold both scroll and scrollend. Stop 35px short and
check unread replies, then reach the bottom and check follow after more
output. At the 400-row limit, evict the partially visible row and
compare the offset of the next one by element identity.

`chat-resize-browser-test.ts` resizes the window around a real idle epic planner. Keep its header idle, as a synthetic `turn_started` hides the
layout in which the header wraps. Find a line by hit testing and compare
that character's offset, the true scroll range and follow after every size.
An offset fits if the range reaches it, else the reader must be at the
bottom without following. Wait for the bottom within 1px before a wheel up,
since a spring still closing the last pixels in WebKit overwrites it. After
a resize a following chat must reach the bottom with no further output. Compare
its last line with the dock, and check a pane-only change on its first frame.
For a reply sent just after a resize, check the spring gap on the first
frame containing the new row. React can commit it after a paint of the old
transcript. Still check every frame for a step back.
Also change the height of the pane alone. WebKit then clamps differently than
as the window resizes. Markdown updates with each delta, but the last line
can still be waiting for a closing marker. Wait for the
last line before measuring the reply. After a wheel, wait for the position it
should reach: WebKit on Linux animates there over several frames.

## Workspace restarts

`workspaces::shutdown_tests` pauses create and Retry after checkout or
between opening the window and recording it. Check both SQLite and
`state.json` before resuming in a fresh manager. Keep the separate test
that holds an older session write through the final snapshot.

Exercise the gap between activation and the first agent launch. Hold the
epic Git lock during planner prompt preparation and the pane submission
lock for a queued follow-up. Check the first task step on both sides of
shutdown. A closure broadcast after the snapshot must leave **Open**
pointing at the original shell after restart.

Use a PTY running `/bin/cat` to accept the workspace command without
executing a helper. For both chat and terminal launches, withhold the
request for instructions until after the snapshot. Check that startup
sends the command once. Fetch the original prompt, restart again and
require zero further commands.

Stacks with `// browser-test-stack: restarts` record each child in
`backend.pid`. The Workspaces test checks the authenticated backend against
that PID, its address, executable, config, state and Vite proxy before
shutdown. Release the checkout hook on HTTP 202 so Git can finish before
the old process exits. Check the live window and shell before **Open**
and after a structural broadcast. **Open** can replace a missing window,
which would hide a failed restore.

## Epic deletion on macOS

When changing epic deletion, run `just test-browser-files epics-browser-test.ts`
locally on macOS with the default simulated Trash. Linux browser CI covers
both keyboard deletions. Only the simulated macOS run exercises the held
Delete, concurrent join refusal, numbered replies and retry.

The stack puts a private `osascript` first on this backend's `PATH`.
`frontend/browser-epic-trash.ts` accepts only the single Finder delete
command emitted by `trash` for a canonical numbered epic in this stack's
`state/oodi/epics`. It checks the original directories, the XDG state path
and the fixture, then renames the whole folder into a fresh directory under
`epic-trash/moved-*`. It refuses anything else. Failed stacks retain the
moves alongside their logs. The normal stack teardown removes successful
fixtures. Run `cd frontend && bun test browser-epic-trash.test.ts` for the
command and path checks.

The E5 test holds a Delete at that boundary until the test releases it
(up to ten seconds). While the epic is claimed, independent reads and a
browser ping must work. A task cannot join. The initiating socket can send
heartbeats, but its queued pings must receive their numbered replies after
the Delete error. The test checks that the folder, tasks and owned session
survive and retries from History. The E3 list deletion checks neighbor focus.

`checkPendingDelete` covers the page's pending feedback on fresh epics. It
holds only the Delete frame between the page and the server, so `settled`
still works, and runs on Linux too. On macOS it also holds one Delete at the
simulated Trash. Don't call `settled` on that page until the hold is released.
It skips the native Trash run.

To check native Trash explicitly on disposable fixtures, run on macOS:

```sh
OODI_TEST_NATIVE_EPIC_TRASH=1 just test-browser-files --jobs 1 epics-browser-test.ts
```

This runs both keyboard deletions without the substitute or injected
refusal. It contacts the logged-in Finder and can leave the two fixture
folders in the user's Trash. An Apple event can outlast the test's normal
deadline. Report native results separately and leave Automation permissions
unchanged.

## Terminal benchmark

After `just setup`, run the opt-in benchmark alone on an idle host.

```sh
just test-browser-files --jobs 1 --repeat 3 terminal-bench.ts
```

Each stack prints one JSON result on success. Keep a headed browser
(`BENCH_HEADED=1`) in front. Check the Chromium version, WebGL renderer,
grid sizes and idle cadence before comparing runs. The harness rejects an
idle median gap of 25 ms or more.

- Direct redraws bypass the PTY and socket. After 16 warm-up frames, each
  animation callback writes a precomputed screen to every visible pane.
  Each layout alternates plain text and the same glyphs colored in
  eight-cell runs twice. Compare adjacent pairs within the same stack.
  Gaps are in milliseconds between callbacks, including one callback after
  the last write. CDP main-thread times are per callback across all panes.
  Neither measure confirms GPU presentation.
- PTY durations run from the input request through observing the expected
  emulator tail and successful shell status. Byte counts cover the ASCII
  input files before terminal line discipline. The same 300-screen burst
  runs first with short history, then after each of three identical refills
  beyond the journal cap. Only the middle refill clears browser scrollback
  with CSI 3 J. The final burst repeats immediately without a refill.
  Output can coalesce. CDP task time includes polling work. Subtracting it
  from wall time cannot isolate server work or account for parallel work.
- Replay starts at navigation in a new tab in the signed-in context and
  ends after terminal reveal and verification of the expected tail.
  It includes app load. Outside timing, compare all retained text rows
  from the end, allowing eviction to cut the oldest row of a shorter
  replay. Also check numbered lines against the generated sequence so shared
  errors in both tabs fail the run. The 25,000-row minimum assumes a
  121×36 grid and a roughly 5 MiB burst. Larger grids can evict more
  history. Check the grid before interpreting a short replay as data loss.
  Output polling waits 20 ms between probes and
  replay readiness waits 50 ms. Probes add work and can run late under load.

The benchmark uses the Vite store to read the emulator. Confirm findings
separately with a release build before drawing production conclusions.

## Release browser benchmarks

Run on a quiet Unix host from the repository root. Build again after changing
the app. These commands are separate from the browser suite and CI.

```sh
just build
(cd frontend && bunx playwright install chromium)
bun frontend/scripts/check-release-stack.ts
bun frontend/startup-bench.ts 5
bun frontend/window-switch-bench.ts 5
```

The check exercises a thrown error, interrupts children with Chromium open
(SIGINT, SIGTERM, SIGHUP and SIGKILL), and verifies server, port and directory cleanup.
It checks that the pane finds the fake agents and that `/api/agent-limits`
returns the fake `agy` quota. It also checks diagnostics for a missing
binary, early exit and readiness timeout. Startup errors include the server
log tail with the token redacted.

For another benchmark, import `withReleaseStack` from
`frontend/release-stack.ts`. Its async callback receives `url`, `token`, `dir`,
server `pid` and `readyMs`. Use the token only for authentication.
Close your browser in a `finally` block. Each call starts
the local release binary on IPv4 loopback with a temporary home, XDG and Git
isolation, update checks disabled and `/bin/sh`. It serves embedded assets
without Vite or test hooks. By default, `frontend/test-bin` comes first on
the server and pane `PATH` so usage polls run fake agents. The stack checks
for an executable fake for every agent before startup. The fakes keep their
state in the stack directory. Explicit environment overrides win.

The startup script emits one JSON line per pair (default five). Times are
milliseconds. `readyMs` runs from spawn through the first successful authenticated
sessions response, including polling at 2 ms intervals. Each pair gets a new
server and headless Chromium. An API request sets the cookie and a fixture
command starts the only pane's shell before navigation. The second visit opens
a new page in the same context, so caches, connections and short pane history
can carry over.

Page times start at navigation. After terminal focus, Playwright inserts a
command (`inputMs`) and presses Enter (`submitMs`). `echoMs` ends when a visible
terminal row shows the unique shell result, sampled on animation frames.
The script verifies the same result in that pane's server capture.
`htmlMs` and `domMs` mark response end and DOMContentLoaded end. The script
records long tasks, the page's sessions request and the start, open and
first message of the control and target pane sockets. The socket probe
records only times. JS, WASM, CSS and WOFF2 fonts report completed resource
counts, first start, last response end and summed
Resource Timing `transferSize` in bytes through echo. Chromium estimates
header size. These categories exclude HTML, API traffic and other assets.
The benchmark expects JS and WASM to transfer on the first visit
and come from cache on the second.

### Chat streams by history length

```sh
bun frontend/chat-bench.ts 5
```

The chat script measures one fixed stream after three histories, in rotated
order, each with its own server and browser. `short` has 2 turns (12 rows),
`long` 60 (360, which the stream brings to 390, under `MAX_ROWS`), and `capped`
300 (1,800, of which the page keeps 400). `test-fixtures/chat-bench-agent.ts`
plays Claude Code and holds the workload. The script puts this fixture
ahead of `test-bin` on the server's `PATH` and checks that the pane finds it
before starting a chat. The stream writes 480 text deltas of about 13
characters, 40 ms apart, in 10 messages with a command and an edit between
each two.

`history` times start at navigation in a warm browser context. `renderMs` runs
from the snapshot's arrival to the first frame with the last line in view at
the bottom. `idle` covers 3 s before the stream. `load` gives Chromium's
main-thread task, script, style and layout time, and the probe's own, in ms
per second. Stream latencies start when the agent writes an event: `observerMs`
ends at a WebSocket client outside the browser, `pageMs` at the page's socket
handler, `domMs` in the first frame with the token, and `viewMs` in the first
with its line above the composer. `backlog` counts tokens received but not
shown at each frame. Frames are sampled after layout through a `ResizeObserver`,
since reading geometry at other times forces style work and skews the result.

Each run checks the events, rows, tool states and turn end in order, and prints
an `error` if one is wrong. `followed` tells whether the latest message ended in
view at the bottom. If not, `viewMs` is null and `lastTokenInView` and
`finalGapPx` tell where following stopped. Either failure makes the script
exit 1.

### Remote sockets

`compression-browser-test.ts` requests the remote encoding on a loopback
stack and checks pane replay, a config change, a chat snapshot and reconnects.
`connect-passkey-browser-test.ts` checks that a live redraw compresses through
the relay listener with the loopback hostname hint.
On macOS or Linux run the isolated release benchmark with
`cargo test --release --bin oodi compression_cost -- --ignored --nocapture`.
It measures payload bytes and mean process CPU time over ten encodes without
cache hits, serialization or network I/O. The fixtures use colored build
logs and a mix of skill instructions and Rust code in a chat and 225 task
descriptions. The initial control messages include the [task list](tasks.md)
but omit descriptions and reports, which load when a task opens.
A separate fixture compares 300 short spinner redraws with the former
sync-flushed relay stream. Pane totals include the compression announcement
and binary framing, excluding unchanged text frames.

### Typing beside a busy pane

```sh
bun frontend/typing-bench.ts 4 300
BENCH_DEFLATE=1 bun frontend/typing-bench.ts 4 300
BENCH_CHROMIUM_ARGS=--disable-features=DeferRendererTasksAfterInput bun frontend/typing-bench.ts 4 300
BENCH_FRAMES=0 bun frontend/typing-bench.ts 1 300
```

`BENCH_DEFLATE=1` requests the remote encoding over loopback. The probe
checks neighbor bytes after measurement so it does no extra inflation while
typing. Network latency is still local.

Arguments are independent stacks and measured keys per condition (defaults
shown first). It needs `python3` for `typing-fixture.py`. Two panes sit side by
side. Playwright types letters into an echo program in the left one every
60–110 ms, jittered and without waiting for replies, after 20 warm-up keys.
Reply n is `[n:key]` at a fixed position. The right pane's replay journal is
full before every condition. Stacks rotate the order of:

- `quiet`: no output.
- `log`: 100 ten-line writes per second, scrolling.
- `redraw`: 60 full-screen color redraws per second.
- `hidden`: the same redraws in a session no tab shows, which leaves the
  server and host work but removes the browser's.

All page times use the tab's `performance.now()` clock, in milliseconds.
`latencyMs` runs from the trusted `keydown` event's `timeStamp` to the mutation
callback that finds the reply in the terminal's live rows. `frameMs` ends at the
first task after that frame's style, layout and paint. Neither is display
presentation: compositing, GPU work and scanout come later, and headless
Chromium has no display. `toSendMs`, `roundTripMs` and `toDomMs` split the
latency at the pane socket's send and its message handler. `roundTripMs`
includes any wait for the main thread. Percentiles use nearest rank, and the
`pooled` lines combine the samples of all stacks.

A run fails unless the page and the program see every key in order, replies
render in order and stay visible, output starts before typing and ends after it,
and the neighbor's bytes reach the page with the right SHA-256. For `hidden`,
the end marker must be in the pane's server capture.

The second command turns off Chromium's deferral of tasks such as socket
messages after input. The third leaves out the animation frame loop behind
`frameGapMs`, to check that it doesn't change latency.

### Window switching

`window-switch-bench.ts` selects windows in the location bar (status bar at 760 px) in a session of six
quiet, identical windows, on a fresh stack per run (default five) and fixture.
Fixtures add 1 × 1, 6 × 5, 24 × 5 or 6 × 20 unrelated sessions × windows, each
with an idle shell. Each fixture runs with one viewing tab, with two on the same
session, and with one at 760 px, where the sidebar is a closed drawer. The arms
start from a new browser context and rotate in order between runs, as do the
fixtures. The first five switches of an arm attach a new pane socket (`first`).
The next 30 return to mounted panes (`revisit`).

Stdout gets one JSON line per switch. Stderr ends with medians, p5, p95 and
maxima. Times are milliseconds from the click event:

- `send`: the page sends `switch_window`.
- `state`: the page's main thread starts handling the state with the new
  selection. In the clicked tab this includes waiting for earlier browser work,
  so the other tab's value is the better bound on server and transport time.
- `handled`: duration of that message's handlers, with the React render they
  flush. `parse` is the time to parse the same JSON again after the switch.
- `attach`: when the pane socket was constructed, opened, and got its first
  message and `ready`.
- `usable`: the first animation frame with the expected pane alone visible, a
  nonempty terminal row, focus in its input, and the matching tab and URL.

`cpu` holds Chromium's main-thread totals around each switch, including the
click and probes. `ping` is a control round trip without state. `messages` lists
each control message's direction, type and UTF-8 payload bytes, without framing.
Contents never leave the page.

A run fails on a missing or reverted selection, a third pane becoming visible,
or a revisit that reconnects. After each switch it types a random token, checks
that only the expected pane receives it and every tab shows it, then erases it.
It also checks that a tab on another session keeps its URL and pane.
Both pages count as focused and visible, unlike a background tab.

Pass a directory as a second argument to also save a Chromium trace of 12 extra
switches per fixture from the first run. Traces hold URLs and script names, so
keep them local.

### Idle cost

After `just build`, measure what quiet shells cost (macOS only, as it reads
`proc_pid_rusage`):

```sh
bun frontend/idle-bench.ts              # 1, then 20, then 1 pane
bun frontend/idle-bench.ts processes    # 600 unrelated host processes
bun frontend/idle-bench.ts animations   # cursor blink, then all CSS animations off
bun frontend/idle-bench.ts updates      # check-for-updates on and off
```

Options are `--runs` (3), `--seconds` (60), `--settle` (15), `--panes` (20) and
`--processes` (600). Keep 60 seconds for the pane comparison to include
work that recurs each minute. It takes about an hour. Leave the host idle.

Each server warms up for 75 seconds, past the one-time update check. The pane
comparison samples without a browser, then with one focused tab that stays open
while windows are added unselected and closed. A second server goes through the
same samples without extra panes, to show drift, and the order alternates.

Each sample prints one JSON line. For the server, its shells and each Chromium
process type it gives CPU milliseconds and wakeups per second, CPU for each half
of the sample, and resident memory and footprint at its end. Summed resident
memory counts shared pages more than once. `reapedMs` is the CPU time of exited
children, which shows short-lived subprocesses. Traffic counts WebSocket
messages and HTTP requests over the whole sample, without protocol pings.
The sample fails if panes, shells or browser processes change, a terminal's text
changes, or the tab isn't in front showing only the first pane.

To compare builds, copy each `target/release/oodi` to `<dir>/release/oodi` and
run with `CARGO_TARGET_DIR=<dir>`, alternating builds with `--runs 1`. The
server's process scan makes its cost depend on the host's process count, so
compare `processes` samples with their own before and after.

`withReleaseStack` sets `OODI_NO_UPDATE_CHECK`. This benchmark unsets it, as
checks are on by default, and points `HTTPS_PROXY` at a closed port.

### File search and Git diff

```sh
bun frontend/files-bench.ts 5 1000,50000
```

The arguments are the number of runs and the unrelated file counts (defaults
shown). Each run and size gets a new server, browser and Git repository in the
stack's directory, made before timing starts. The order of the sizes alternates.
Unrelated files share their content and sit 100 to a folder under ten root
folders. Every size has the same 40 matching paths and one changed file with
30 additions and 30 deletions in one hunk. The first output line records the
file lister the server finds on `PATH`, the Git version and the bundled
libgit2 crate version. Then comes a line per stack and a summary per size, which
takes the median of a stack's repeats before the median and range across stacks.

- `search.first` lists the files. Three `reused` searches use that list.
  After a rename and a 6 s wait, `refreshed` gets results from the stale list
  (`refreshing`) and then from a new one, told apart by the renamed path.
  The stale rows may be replaced before a frame shows them.
- `git.status` opens Git mode, and `git.diff` moves from the section header to
  the changed file. Each is done four times, the first listed separately in the
  summary. `other` summarizes requests made at the same time. Opening Git mode
  loads the file tree first, which asks for the status of each root folder.
- `control` sends requests from a page with the file browser closed, with and
  without line counts, and runs the lister and `git` directly, process startup
  included.

Times start at the `input` or `keydown` event. `visible` ends on the first
animation frame where the rows or the whole diff match exactly. Search includes
the input's 300 ms debounce. `sentMs` is when the request left, `requestMs` runs
from there until the page handles the reply, so a busy main thread adds to it,
and `renderMs` from the reply to the visible result. Sizes are the bytes of the
JSON messages. The script fails if a payload, path, diff row or total is wrong.

## Windows

Pull requests run Linux only. Test a branch on Windows and macOS with
`gh workflow run ci.yml --ref BRANCH`. Helpers that only `#[cfg(unix)]` tests
use need it too, or Clippy fails there. Windows can't delete or move a
directory holding an open file, such as a live manager's `oodi.db`. Make a
test's directory with `epics::Scratch`, which deletes it when dropped, and
declare it before the managers, teams, and connections that use it, as locals
drop in reverse. In a fixture's struct, make it the last field, as those drop
in order. Where a spawned server keeps the team until the runtime ends, close
its database first (`Database::close`).

## Balancing browser shards

`--shard I/N` assigns the longest files first to the shard with the least
estimated work. A file without a timing gets the median of those recorded.
A unit test (`browser-test-shards.test.ts`) requires one for each file in the
justfile's `browser_tests`, none for others, and a recipe for every
`*-browser-test.ts`. Estimate a new file's seconds.
With `--repeat N`, each file visits every shard before returning to one.
Unsharded runs keep command-line order.

To refresh `frontend/browser-test-timings.json`, use a successful full CI run
with one run per file. The script updates files with `ok FILE (Ns)` lines
and keeps previous timings for files missing from a partial log. Remove
obsolete entries when deleting tests from the justfile. Files take longer
beside another, so refresh the timings from the first green run after changing
`OODI_TEST_JOBS`. Those from before two jobs are still from one.

```sh
gh run view RUN_ID --log | bun frontend/scripts/update-browser-timings.ts
```

## Writing browser tests

Open browsers with `launchBrowser` (`browser-test-utils.ts`), which records a
Playwright trace per context; a failed file keeps them in its stack logs
(`traces/`, `bunx playwright show-trace`), which CI uploads. Failures name every
`step(name, fn)` or `section(name)` left open, else the step after the last
`PASS <name>`.

The debug backend reads `frontend/dist` from disk on each request, and a
build of the checkout (`just check`, `just lint`) empties it for a moment, so
load pages from Vite and don't assert on the backend's own pages' content.

Wait on conditions, never on time. After an action, a REST call, or an
`update_config` command, `await settled(page)`: it pings the page's control socket
(the server sends a command's result after the broadcasts it made, so every
earlier command and state push has reached the store), waits for React to
commit, and for no finite animation to run. `command(page, msg)` sends a
control command on the page's socket and returns once its result (and state)
arrived. Use `waitForAsync` or locator waits for page conditions and `poll`
for ones in the test process (files, logs, REST replies). These use a test
hook Vite installs only for the stack (`VITE_OODI_TEST`). Stacks write
`animations = false` into config.toml; a file testing motion opts back in
with a `// browser-test-stack: animations` line, and tests rewrite the config
with `writeConfig`, which keeps the setting; the server reloads it later,
through its file watcher, so wait for the changed field in the store. `just
lint` runs `frontend/scripts/lint-browser-tests.ts`, which fails on `waitForTimeout`,
`Bun.sleep`, or a `setTimeout` sleep in a browser test without a comment on
its line or the one above: a sleep may only check that something doesn't
happen (`// absence: …`) or inject a delay (`// delay: …`). Polling loops
belong in `browser-test-utils.ts`, which is exempt.

Don't ignore "ResizeObserver loop completed with undelivered notifications".
It means that something changed size or was first observed while callbacks ran,
and has to wait for the next frame because it is no deeper in the DOM than the
shallowest element they were for. An observer near the root in the same pass
can therefore hide the problem. What runs in the microtasks after a callback
counts too. Playwright's `pageerror` reports it in WebKit only. In Chromium
listen for the window's `error` event. `terminal-open-browser-test.ts`
settles a terminal's WebAssembly load between two callbacks to check that
nothing mounts there. A pending animation frame hides that order in WebKit,
so leave `requestAnimationFrame` out of a probe for it.

When a resize crosses 768px, wait for the lists and nav rail that leave or appear
before measuring. Container queries apply at once and the media query's React
changes follow, so boxes read in separate calls can come from different layouts.
