# Built-in Neovim

`prefix + e` (`editor` action) opens the `editor` setting. With `neovim`, it toggles a Neovim GUI over the active pane
(`NvimSurface.tsx`), or moves it there if it is pinned to another pane; a
second Esc within 300 ms also hides it (the first still reaches Neovim). The
surface is pinned to that pane (`nvimPaneId`; the active `SessionPane`
publishes its rect as `nvimRect`): other panes stay visible and usable,
zooming the pane makes it fill the window, and it is hidden while the pane's
window isn't shown. It owns the keyboard only while its pane is active; clicking
it selects the pane. The backend lazily spawns one shared
`nvim --embed --headless --listen <private socket>` per server; `--embed` ties
its lifetime to oodi's stdin pipe. It starts with `g:oodi = 1`, which user
config can check, and the bundled plugin on 'runtimepath'. Each browser tab
attaches its own UI (`ext_multigrid`, `ext_cmdline`, `ext_popupmenu`,
`ext_messages`, which sets 'cmdheight' to 0 and drops hit-enter prompts).
Neovim replays its state on attach, so there is no journal, except window
grid cells it already sent to other UIs: each attach first attaches and detaches
without `ext_multigrid`, which frees those grids so the real attach gets them in full. Each time the
surface is opened or moved, it sets Neovim's global cwd to its pane's. When Neovim exits
with status 0 (`:q`), the backend sends close code 1000 and the surface closes; a
crash or any other close shows a failure with **Retry** (see [Failures](#failures)). If the socket file disappears
while Neovim runs, the backend has it listen again over the `--embed` channel. Neovim enables `ext_*` features only if every
attached UI supports them, sizes the grid to the smallest UI, and defers
non-fast requests (including `nvim_ui_attach`) while blocked at a prompt.

`lib/nvimGrid.ts` keeps one layer per grid: grid 1 (statuslines, separators)
on the surface canvas, minus cells under visible windows (Neovim leaves closed
splits' separators there), and a canvas per window or float, positioned from
`win_pos`/`win_float_pos` in a host div that lets the mouse through to them.
Mouse events go to the grid under the pointer, with grid-relative cells.
Floats get a `Card` frame behind their canvas (`NvimFloatFrames`): the
border reported by `win_viewport_margins` is cropped, its title is fetched for
the frame, and cells with the NormalFloat background stay transparent.
'winblend' arrives as `blend` on each cell's highlight: it sets the frame's
background alpha (blurred by `--btm-popup-blur`) and other cell backgrounds'
alpha, never the text's; 'pumblend' does the same for the popupmenu cards. As
in wterm, rows draw printable ASCII runs of one highlight with one `fillText`
(so fonts join ligatures; cell by cell for proportional fonts), other cells
alone, and light/heavy box drawing, rounded corners, and block elements as
shapes to the cell edges; text uses `[terminal] font-weight`, bold 700. Each
layer draws dirty rows to an offscreen canvas, and each flush composes it onto
the visible canvas with in-flight
`grid_scroll` animations (a snapshot of the region plus an eased pixel offset;
`[terminal] smooth-scroll-duration`, off with `animations = false`; scrolls of
the whole region or more animate one row); layers with no dirty rows or scrolls
are skipped. The cursor has its own canvas, last in the layer host with its
grid's z-index, so it stays above its window and below higher floats, and
moves between cells and windows with an eased slide (`[terminal]
cursor-animation-duration`; a cell or two along a row jumps). Unset `Normal` colors fall back to the oodi theme, as in a TUI,
and 'background' is set from the theme's luminance. 'guifont' (Neovide format,
`lib/nvimFont.ts`, with `:h`, `:b`, `:i`, and `:w`) and 'linespace' override
the oodi terminal font; 'guifont' at Neovim's default doesn't. Keys go
through `lib/nvimKeys.ts` to `nvim_input`: F-keys and Cmd (`<D-…>`) reach
Neovim, except Cmd shortcuts the browser or desktop app keeps; the global
keybinding hook lets them through for the `data-nvim-input` textarea, which
follows the cursor so IME candidates and compositions appear there. Its focus
and blur go to `nvim_ui_set_focus` (`FocusGained`/`FocusLost`); unfocused, the
block cursor is an outline and stops blinking ('guicursor' blink times). Wheel
steps follow 'mousescroll'; 'mousemoveevent' sends hover moves, and 'mousehide'
hides the pointer while typing. `suspend` (CTRL-Z) hides the surface, and a
bell flashes it.
`lib/nvimWidgets.ts` reduces cmdline, popupmenu, and message events and
publishes them once per `flush`; `NvimWidgets.tsx` renders them with
`src/ui/` components. Short messages (echo, `vim.notify`, errors) are expiring toasts;
multi-line output (`:ls`, `:!cmd`, `:messages`, prompts) is a panel the next
normal-mode key dismisses. Neovim never sends `msg_clear` in normal use, so
oodi owns dismissal. Fenced code in completion and signature docs is
highlighted by its fence language with highlight.js in the terminal theme's
colors (`lib/syntax.ts`, shared with file previews).

The plugin in `extras/nvim` (`require("oodi")`) sets itself up after user
config unless the config called `setup()` first. It forwards completion docs
(`oodi_complete_info`, by wrapping the internal `nvim__complete_set`, and
hides Neovim's own doc float), LSP signature help (`oodi_signature`,
triggered on `InsertCharPre` because `TextChangedI` waits for typeahead), and
progress (`oodi_progress`: `LspProgress` becomes a progress-message, and every
`Progress` event is forwarded with the status and percent `msg_show` lacks;
Neovim's own file I/O progress shows only its result, since 0.12 never finishes
the one for reads), and completion kind icons from mini.icons
(`oodi.kinds.icons()`, requested after attach; `oodi_kind_icons` on
colorscheme changes). `src/ui/` typography falls back to the bundled Nerd Font so
such glyphs render outside the grid too. These
`rpcnotify(0, …)` messages are a private protocol between the plugin and
`NvimSurface.tsx`: change both together. `oodi.health` (`:checkhealth oodi`)
detects plugins and settings that duplicate or break this UI; the plugin
toasts once after the first `UIEnter` if it finds any.

The `editor` setting (default `native`; see [Native editor](editor.md)) with `neovim` makes file browser and Git mode opens send
`nvim_open`, which opens the file via `--remote-expr` on the shared socket;
`vscode` sends `vscode_open`; `pane` keeps the older `open_file` path (the
pane's foreground Neovim, else `$EDITOR` in its shell), which `prefix + e`
sends without a path. `oodi open-editor [FILE] [LINE] [--kind EDITOR]` asks its pane's
server (`POST /api/panes/{id}/open-editor`, `--kind` overriding the setting): with `neovim` it opens the file
and broadcasts `open_nvim` to show the surface; otherwise, or outside oodi, it
execs `$EDITOR`.
`ClientConfig.editors` lists the editors the server can run (`nvim::available`,
`vscode::available`); the status bar shows a button for the configured
one, or for another editor that covers the pane (`paneEditor`), and the unbound `editor-native`/`editor-neovim`/`editor-vscode` actions toggle
one regardless of `editor`. A built-in editor's button opens a menu to show or
hide it or shut its server down (`shut_down_editor`, also the unbound
`shut-down-neovim`/`shut-down-vscode` actions; Neovim refuses with unsaved
changes); `GET /api/editors` lists the running ones, and every tab closes the
surface on `editor_shut_down` (VS Code's iframe remounts, `vscodeEpoch`).
VS Code's last shutdown is resent by id on connect and lag, so tabs that missed
it close the surface too, and until `GET /api/vscode` starts it again, proxied
requests from iframes still open get 503 rather than restarting it.

## Failures

`paneSurface` in `state/store.tsx` says what this tab shows over a pane, and
every toggle, the key bar and the prefix key read it. Toggles say **Hide …**
with `aria-pressed`. A built-in editor's menu button keeps the editor's name,
since it opens a menu. `hideSurface` hides without shutting anything down.
Phones have one button for whichever editor or browser covers the pane, so
showing one never changes the dock's height. Use `getShownPaneId`, not
`getActivePaneId`, for the pane that has the keyboard: the zoomed pane needn't
be the active one.

Neovim, VS Code, and the browser share `SurfaceStatus.tsx` for starting and
failing. The title says "didn't start" until the program has answered since it
was opened or retried, then "disconnected". The browser's automatic reconnects
don't reset that. The server's error is a plain sentence on its first line,
with the program's output on the lines after it. In a short pane the text
scrolls (Up and Down do too) and **Retry** and **Close** stay in view.

A covered terminal is `inert`, as are Neovim's and the browser's unseen inputs
under a failure, so Tab can't reach the shell. A failure focuses **Retry** only
while its pane is active, nothing modal is open, and no address is being typed.
If a menu or popover is open, it waits for that to close (`focusAfterMenus`).
**Retry** or **Close** used from another pane selects its pane first. Closing
gives focus back to what the surface covered. Opening a failed surface again
retries, except that a crash of a hidden Neovim shows first.
