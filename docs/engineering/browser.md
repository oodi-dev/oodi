# Browser surface

`prefix + b` (`browser` action) toggles a browser over the active pane
(`BrowserSurface.tsx`), or moves it there; it is pinned and hidden by a double
Esc like the Neovim surface, and only one surface covers a pane. Unlike an
iframe, which can't take keys from a cross-origin page or show the many sites
that refuse framing, it is a canvas showing one headless Chromium per server
(`src/browser.rs`), so `localhost` means the server. `ClientConfig.browser` says
whether Chrome or Chromium was found (`PATH`, then the macOS app bundles); Unix
only. The profile (`<state dir>/browser`) keeps logins and the last web page
(`oodi-last-url`), which is reopened whenever Chromium starts, and a tab
reconnects by itself after a crash or an upgrade, so both only flash a spinner.
An address typed before Chromium answers is sent on every connection until one
does. See [Failures](neovim.md#failures) for the card shown if it doesn't.
`[browser] search-url` sets where the address bar searches (`addressToUrl`).
`block-ads` (`--host-resolver-rules` from `extras/browser/ad-hosts.txt`) and
`block-autoplay` (`AUTOPLAY_SCRIPT`, in every frame: `Target.setAutoAttach`
reaches iframes in other processes) default on and are read when Chromium
starts, so changing either restarts it. A playing video keeps the page
painting, and each paint is a full-size JPEG. Activation doesn't reach
cross-origin children, so the script posts input down to frames with
`allow="autoplay"`, which count as activated for 5 s, like a click on them.

Chromium is driven over `--remote-debugging-pipe` (fds 3 and 4, NUL-delimited
JSON), so it opens no port and exits when oodi does. There is one page: a page
opening another (`target=_blank`, `window.open`) navigates it instead, and
JavaScript dialogs are answered automatically. A popup still on `about:blank`
after 5 s is closed, and a page crashing three times in a minute is replaced with
a notice and no longer reopened. Internal pages Chromium opens
itself are left alone, so only targets whose `openerId` is ours count.
A person drives this browser, so it doesn't report automation:
`--disable-blink-features=AutomationControlled`, and the user agent and its
metadata read as the desktop browser. Agent-driven control (such as MCP tools)
should report it, so keep that out of this path.

`Page.screencastFrame`s are acked at once, and each socket sends a tab the
latest frame only after the tab acks drawing the last, so a slow link skips
frames. The screencast can't be trusted for a quiet page's final state: it
misses a paint made while it attaches, and its last frame may be low resolution.
So `Browser::settle` captures a screenshot after 150 ms of quiet; frames right
after a capture don't count as paint, since a capture itself makes one. Sockets
exist only while the surface is shown.

CDP reports neither the cursor nor the selection, so both use `Runtime.evaluate`.
`track_cursor` asks what is under the pointer at most every 50 ms, and tabs get
only keywords from `CURSORS`, since a page's `url()` cursor would load in the
tab. Cmd+C (Ctrl+C off macOS) sends `copy` for the selection, never a password
field's, and starts a `ClipboardItem` write with a promise, within the key
press, as Safari requires. It covers selections, not a page's own copy buttons,
whose writes stay in Chromium.

The device scale is process-wide, from the first viewer (at most 2):
`--force-device-scale-factor` is the only way to get 2x frames, and
`setDeviceMetricsOverride` must pass scale 0 to keep it. Sizing follows the PTY
rule: the first tab owns it until another sends input, and a click claims it
only on release, since its coordinates are for the frame the tab was showing.
Keys whose text comes from the browser (dead keys, IMEs, AltGr) and the client's
paste chords aren't canceled, so they reach `input` and `paste`, and `prefix
prefix` goes to the page when the browser covers the active pane. Headless
Chromium on macOS maps no editing chords, and elsewhere doesn't map a Mac's, so
`editing_commands` sends CDP `commands` based on the tab's platform (`?mac=`) and
the server's; with neither a Mac, Chromium maps them itself.
