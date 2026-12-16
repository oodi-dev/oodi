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

### Typing beside a busy pane

```sh
bun frontend/typing-bench.ts 4 300
BENCH_CHROMIUM_ARGS=--disable-features=DeferRendererTasksAfterInput bun frontend/typing-bench.ts 4 300
BENCH_FRAMES=0 bun frontend/typing-bench.ts 1 300
```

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
