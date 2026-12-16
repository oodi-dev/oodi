# Testing

`just test` runs the Rust regression suite. `just protocol` regenerates the frontend
wire types and the REST API's OpenAPI document (`docs/public/openapi.json`); the
tests reject stale generated files. `just check` and `just lint`
remain required compilation/lint checks. `just test-browser` runs
`frontend/reliability-test.ts`, which exercises authentication, origin rejection,
reconnect/replay, config updates, correlated command errors, and multiple viewers,
followed by upgrade, Astryx interaction, theme, Git, and mobile (WebKit) checks
(`just test-nvim-browser` covers the Neovim surface, `just test-fish-browser` the fish integration; `just test-shader-browser`,
run on demand, the shader wallpapers). `frontend/browser-test-stack.ts`
gives each file a fresh stack (debug backend and Vite on free ports, a random token,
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

`just test-browser-port` holds the first Vite candidate on `::1` and checks
that Bun and Chromium reach Vite on a different port. It requires IPv6 loopback.

On macOS the harness keeps the display awake (`caffeinate`): WebKit can't click while
it sleeps.
Files run up to 4 at once by core count (`--jobs N`, 1 in CI, where the job is
split into six `--shard I/N` jobs instead), with Vite's dependency cache built
first (`vite optimize`) so concurrent stacks don't race to build it, and output
printed per file as it ends. Stacks put a fake
`multipass` (`frontend/test-bin`) first on the server's `PATH`, logging its calls
to the stack's `multipass` dir (`sandbox-browser-test.ts`), so no test starts a VM,
a fake `agy`, whose `--version` waits while the stack's `agy/hold` exists,
and a fake `grok`;
its `test-editor` is the server's `$EDITOR`. The fakes must run under macOS's
`/bin/bash` 3.2: no fractional `read -t`, associative arrays, `mapfile`,
`${var,,}`, or `|&`, and guard empty arrays under `set -u`. A `// browser-test-stack: surface-stubs` line
puts stub `nvim`, `code`, `openvscode-server`, and Chromium first, which log
any run to `OODI_TEST_SURFACES`. Stacks set `OODI_NO_UPDATE_CHECK` so they
never ask GitHub for releases. Tests set update status themselves.

A `// browser-test-stack: team sso` stack serves the app over HTTPS, with a
certificate `openssl` makes, because WebKit takes no `Secure` cookies over
HTTP. Open contexts with `ignoreHTTPSErrors`, and launch Chromium with
`trustStack()`, or it turns passkeys off. The provider's pages are on
`127.0.0.1`, another site than `localhost`, so `SameSite` applies as with a
real one. WebKit drops some of Vite's module requests over HTTPS, so
`team-sso-browser-test.ts` has Playwright make those. `team sso checks` also
sets `OODI_TEST_FAST_SSO_CHECKS=1`, so the debug backend asks the provider about
members every second or two rather than hourly; release builds ignore it.

Every stack sets `OODI_TEST_FAST_TASKS=1` to divide task runner delays by 15
in the debug backend. Saved timestamps still use real time, so whole-second
delays round up. Rust unit tests and release builds ignore this setting.
Stack shells read `shrc` in the stack's config dir (`ENV`) if a test writes one.

Use `waitForAsync` (`browser-test-utils.ts`) for async page predicates.
`page.waitForFunction` treats a returned Promise as truthy and doesn't wait.
`just test-browser-surface`, also on demand, covers the browser surface and needs Chrome or Chromium.
`just test-frontend` runs the frontend unit tests (`bun test`, the LaTeX detector and theme mapping).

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
(SIGINT, SIGTERM and SIGHUP), and verifies server, port and directory cleanup.
It also checks diagnostics for a missing binary, early exit and readiness
timeout. Startup errors include the server log tail with the token redacted.
For another benchmark, import `withReleaseStack` from
`frontend/release-stack.ts`. Its async callback receives `url`, `token`, `dir`,
server `pid` and `readyMs`. Use the token only for authentication.
Close your browser in a `finally` block. Each call starts
the local release binary on IPv4 loopback with a temporary home, XDG and Git
isolation, update checks disabled and `/bin/sh`. It serves embedded assets
without Vite or test hooks.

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

### Window switching

`window-switch-bench.ts` clicks the status bar's window tabs in a session of six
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
estimated work. New files get the median of the recorded timings.
With `--repeat N`, each file visits every shard before returning to one.
Unsharded runs keep command-line order.

To refresh `frontend/browser-test-timings.json`, use a successful full CI run
with one run per file. The script updates files with `ok FILE (Ns)` lines
and keeps previous timings for files missing from a partial log. Remove
obsolete entries when deleting tests from the justfile.

```sh
gh run view RUN_ID --log | bun frontend/scripts/update-browser-timings.ts
```

## Writing browser tests

Open browsers with `launchBrowser` (`browser-test-utils.ts`), which records a
Playwright trace per context; a failed file keeps them in its stack logs
(`traces/`, `bunx playwright show-trace`), which CI uploads. Failures name the
step after the last `PASS <name>`, or the `step(name, fn)` that threw.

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
