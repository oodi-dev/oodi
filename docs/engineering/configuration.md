# Config + keybindings (the data-driven keymap)

Config is a TOML file at `$XDG_CONFIG_HOME/oodi/config.toml` (falling back to
`$HOME/.config/oodi/config.toml`), parsed in `src/config.rs`. All fields
optional: `prefix` (tmux-style, e.g. `"C-a"`), `shell` (CLI `--shell` still wins),
a `[keys]` table mapping **action name → key** to override defaults, appearance
settings (wallpapers, shaders, sorting, animations, pane titles, and window-grid
count), a `[terminal]` table of emulator options, an optional `[log]` table,
and `appearance` with dark and light color schemes. `deny_unknown_fields` makes typos a
config error, so update `generate_config_toml` and tests when adding fields.

`[terminal]` holds `cursor-blink`, `scrollback` (lines; libghostty's limit is
bytes, so `lib/paneTerminal.ts` converts it), `font-size`, `font-family`,
`font-weight`, `allow-transparency`, `disable-stdin`, `macos-edit-keys` (Cmd
editing chords as readline keys, `lib/macEditKeys.ts`; `useKeybindings.ts`
lets them through), `smooth-scroll-duration` (Neovim and file preview scrolling), `cursor-animation-duration` (Neovim cursor moves), and
`cell-background-opacity` (the Neovim surface's colored cell backgrounds over a
transparent background). Keys are **kebab-case in TOML but camelCase on the wire**
— `TerminalOptions` uses `rename_all(serialize = "camelCase", deserialize = "kebab-case")`
so the same struct round-trips both ways. Unset fields serialize as `null`, and
the frontend applies its `CONFIG_DEFAULTS` (`state/configDefaults.ts`).

`[native-editor]` holds `format-on-save`, `vim` (both default off), and
`virtual-text` (default on), sent flat as `ClientConfig.format_on_save`, `vim_mode`, and
`virtual_text`; `vim` and `virtual-text` are in `ConfigUpdate`, so Settings
can toggle them. Virtual text (`lib/nativeEditor/virtualText.ts`) shows each
line's most severe diagnostic after it, leaving out hints.

There are dark and light schemes. `appearance` (`auto`, `dark`, `light`)
picks the shown one; `auto` uses the system color mode browsers report
(`?color_mode=` on `/ws/control`, then `system_color_mode` on change and focus),
held in `SessionManager` and passed to `resolve_binds`. Only the last focused
client's reports count, or any client's while there is none, so a background
browser can't change the scheme. Clients send `focus_client` first on focus. The
shown variant is shared server state, like the theme PTY color queries answer.
`ClientConfig` carries `theme`/`color_palette` for it, its `color_mode`, and
both `dark_theme`/`light_theme` for previews and the first-paint cache.
`[theme-dark]`/`[theme-light]` are inline base16 (`base00`–`base0F`) or base24
(adds `base10`–`base17`) palettes. `colors-dark`/`colors-light` may instead name
a palette in the config colors directory, an absolute or `~/`-relative YAML
path, or an HTTP(S) YAML file; both top-level and `palette`-wrapped documents
are supported. An inline palette takes precedence. Schemes in `extras/colors/`
are compiled in (`BUNDLED_COLOR_SCHEMES`) and resolvable by name; a
colors-directory file of the same name wins. Unset, the server uses
`oodi-default-dark`/`oodi-default-light`. The frontend's
`FALLBACK_DARK_THEME`/`FALLBACK_LIGHT_THEME` (`state/startupTheme.ts`) mirror
them for first paint and are checked by a Rust test.
`BaseTheme::to_theme`
translates it to a `Theme` (fg/bg/cursor/
selection + 16 ANSI colors) using the canonical tinted-theming ANSI mapping. **base24
is auto-detected by the presence of all of `base10`–`base17`** (all-or-nothing; a
partial set falls back to base16); base24 then uses the dedicated bright slots
`base12`–`base17` instead of reusing the normal accents. The translation happens on
the **backend** — the browser receives a finished `Theme`. Live reload updates themes and transparency in place. Only construction-option changes
(fonts, scrollback, etc.) rebuild terminals; unrelated config changes
and shader updates keep emulator instances and sockets alive.

`config.rs` is the **single source of truth for keybindings**: `DEFAULT_BINDS`
holds the tmux-style defaults, `resolve_binds` merges `[keys]` overrides over them,
and the resulting `ClientConfig { prefix, binds: [{key, action}] }` is serialized to
the browser. Actions are kebab-case strings (`split-vertical`, `new-session`, …),
each mapping 1:1 to a case in `runAction` (`useKeybindings.ts`). **To add a binding
you must touch both:** add the default in `config.rs` and the handler case in
`useKeybindings.ts`. `0-9` window-select is special-cased in the frontend, not in
the bind table, as are VS Code's keys (`lib/workbenchKeys.ts`, `vscode-keys`),
which run actions without the prefix on the focused pane or popup (terminal
ones only from its terminal), after the prefix and its bindings, and are left
to VS Code while it has focus.
Pages have a second table: `[page-keys]` binds the page actions
(`PAGE_ACTIONS` includes `new-*` and `recent-windows`) over `PAGE_BINDS`, and `resolve_page_binds` adds
`[keys]`' shared actions (`SHARED_ACTIONS`: `toggle-page`, `return-to-window`,
the `page-*` actions, and the like) into `ClientConfig.page_binds`.
On pages, `w` opens Workspaces. Recent windows has no page default.
Settings' key editor resolves its unsaved draft in the browser
(`lib/keyEditor.ts`, mirroring `resolve_table` and the hjkl aliases from
`ClientConfig.default_binds`, `page_default_binds`, and `alias_binds`), so
change both when the resolver's rules change.

`useKeybindings.ts` parses the configured prefix (the frontend matches `C-`/`M-`
modifiers + key),
captures keys in the capture phase, and on the second keystroke either sends a
`ClientMessage` or opens an **overlay** (`components/Overlay.tsx`): `prompt`
(rename window/session, new session), `keys` (keybinding help), `command`
(command palette), `picker` (colors/fonts), or `confirm`. While an
overlay is open the keybinding hook early-returns so typing goes to the overlay,
not the terminal.

**Shader wallpapers:** `shaders` provides native WebGPU generators and effects. The
wallpaper is an ordered stack of `[[wallpaper-shader]]` layers (`ShaderLayer`: shader,
enabled, blend mode, opacity, interactive, params; at most `MAX_WALLPAPER_SHADER_LAYERS`).
`wallpaperRenderer.ts` registers enabled layers as sibling nodes under one core renderer,
so an effect processes every layer beneath it, and reconciles edits in place. The
`wallpaper` image, if any, is an `ImageTexture` node beneath them; core never repaints
when media loads, so the renderer hooks its texture upload, and `ShaderWallpaper` shows
a DOM copy of the image until the canvas has drawn it (or when WebGPU fails). A changed
image gets a new node, since the loader ignores URL changes while a load is pending.
The loader rasterizes SVG only for URLs ending in `.svg`, so the renderer checks the
type (`HEAD`, or the `data:` prefix) and appends `#.svg`. An image
alone stays a plain DOM background. `ClientConfig.wallpaper` is the configured value;
`wallpaper_url` is what browsers load: `wallpaper.rs` serves local images and fetches
remote ones (no CORS needed, `image/*` only, size-capped, sandboxed CSP) at
`/wallpaper?source=<value>`. Settings validates the field through
`GET /api/wallpaper/check` (debounced, `useWallpaperCheck`), which returns that URL;
an edited wallpaper previews once checked, and a checked remote image fills the cache. Stack and
parameter changes may restart simulations. It adds runtime FPS, resolution, pause, seed,
and cursor controls. No terminal post-processing. `wallpaperCatalog.ts` resolves IDs and
kebab-case parameters. `just sync-shaders` regenerates parameter metadata and lazy loaders
from the pinned package (the `generators`/`effects` lists in `scripts/sync-shaders.mjs`)
and oodi's own shaders (its `local` set, listed among them), `defineShader` definitions
with a raw `wgsl` body in `frontend/src/shaders` (e.g. the pixel-art `Aquarium`). The script
runs under Bun and imports them, so they import only `shaders/std`. Their props without `ui`
aren't config parameters: the renderer sets `cssWidth`, the canvas width in CSS pixels, since
core's `logicalViewportSize` is that size times the capped device pixel ratio.
`just test-frontend` checks that metadata is current. The session-only override replaces
the whole `wallpaper_shaders` stack. GPU failure leaves the image or the theme background visible.
Core rendering has no telemetry collector. `animations = false` stops the shaders' animation.

**Modal backdrop.** Both dialog libraries share a `dialog::backdrop` rule in
`index.css`, driven by `backdrop-blur` and `backdrop-dim`. `useModalBackdrop`
(`hooks/useModalBackdrop.ts`) publishes them as `--btm-backdrop-blur` /
`--btm-backdrop-dim` on `:root`, from the effective config so Settings previews
them in nested dialogs. Settings itself uses a clear backdrop. There is
deliberately no pane shader behind modals.

**Key overlay:** `KeyOverlay.tsx` shows pressed keys (sidebar **More → Show pressed keys**,
`toggle-key-overlay`, `?keys`; per tab, in `localStorage`). Its window capture
listener runs before every surface's; `useKeybindings` calls `keyCaster.note`
for the prefix, bindings, and repeats in the same dispatch, and the key is
committed after it (`lib/keyCast.ts`; a synthetic copy right after a real key
replaces it, as `MobileKeyBar`'s do). It is a manual popover shown again when a
modal dialog opens, so it stays above the top layer. Input to a terminal is
held until its pane socket says whether it was hidden (`lib/terminalInput.ts`):
while the overlay shows, sockets send `{type:"watch_input",on}` and get
`{type:"input_mode",hidden,inputs}`, `hidden` meaning any check since the last
report hid input (`null` on Windows, which can't tell) and `inputs` the frames
received before it. `PtyHandle::hidden_input` (canonical mode without echo: a
password prompt, not a raw-mode program) is checked, while a socket watches, by the reader before
each chunk's output goes out, so a prompt's report precedes it, and around each input
frame. Unknown or unanswered input (2 s) shows as hidden. `[key-overlay]` sets
`mode` and `position`.

**LaTeX overlay:** frontend-only. `lib/latexDetect.ts` is a pure, tiered
heuristic detector (explicit delimiters → bare `[`/`]` blocks → `$…$` → bare
`( … )`) tested by `frontend/latex-detect.test.ts`; add fixtures there when
tuning it. `lib/latexScan.ts` (`useLatexScan`) reads the viewport ± a margin from
the emulator buffer, debounced, and validates candidates with KaTeX, which is
lazy-loaded via `lib/katexRender.ts` on the first candidate. wterm has no
render event, so `TerminalPane` pokes the scanner after each `term.write`. `toggle-latex` flips per-pane local UI state (`latexPanes` in
the store, not server state); `LatexOverlay.tsx` highlights source cells with
`term.setDecorations` (positioned divs over the rows), whose absolute buffer
lines go stale on every rescan.

**Live config reload:** `main.rs` watches the config file's _parent dir_ with
`notify` (to catch editors' atomic rename-on-save), debounces, re-resolves, and
broadcasts a new `Config`. A parse error logs and **keeps the last good config**
(the defaults at startup); `ClientConfig.config_error` carries the error: a banner
above the panes until the file loads, with the message in a `config-error` overlay.

The update checker waits for a config reload when checks are disabled. It
keeps the original fetch deadline, so enabling checks after that deadline
triggers an immediate check. About and the background checker share a fetch
lock. Both recheck the setting after acquiring it, so a queued request can
be skipped without starting a retry interval. The test environment variable
`OODI_NO_UPDATE_CHECK` takes precedence over the file setting.

**Team display preferences:** `team_url` enables a layer in `state/displayPreferences.ts`
between the latest `serverConfig` and the tab’s unsaved Settings preview.
The store’s `config` is the resolved display. Only explicit choices occupy
`oodi-team-display-*` localStorage keys, one per field so independent edits
from other tabs survive. Storage events refresh them. A failed write keeps
that field in memory across storage events until a successful write, reset
or reload. Build the startup cache from live defaults and successfully
stored choices only. It holds both themes, appearance, font and motion.
Never use that cache as overrides. Apply family weight limits when
rendering and keep the requested weight across changes to the family.

Auto resolves against this browser’s media query, even if the server’s
current variant differs. `dark_source`, `light_source` and `color_scheme_palettes`
keep the original palette slots with the chosen terminal theme. Missing
choices fall back to live defaults. The server still answers shared PTY
color queries. Sidebar and picker actions use `updateDisplay`. Settings
splits dirty fields before previewing or sending a file or socket update.
Keep only edited actions in each key binding draft. Merge them over live
bindings for display and send only those edits to preview, Apply and Save.
When restoring a key, resolve the other pending bindings first. An explicit
binding may still be needed to reclaim the key. Keep the requested font
weight across family changes in both modes. Single-user server writes use
the weight supported by the selected family.
Personal-only edits never send a config command. Restoring defaults clears
only browser preferences and display drafts. Shared reset lives on Config file.

**Settings navigation.** `ConfigPage` uses `SectionNav` in a `Dialog` with
`clearBackdrop` so changes to the theme, terminal font and wallpaper stay
visible behind it. The labeled navigation marks the shown section with
`aria-current`. Below 768px wide or at most 500px tall the dialog fills the
screen and shows either the list or one section, titled with its name. Keep
the nav, search field and section at the same place in the tree, so resizing
and zooming preserve the focused field. When a layout change removes the
focused control, focus moves to the section's row or title. Escape and the
browser's close request (Android's back gesture) share `dismiss`: search
first, then the section, then Settings. [Repeated Back](frontend.md#repeated-back-in-dialogs)
moves between Settings and its discard prompt. The header's Close skips to the
discard check. Settings opens on the list on small screens unless
`settingsTab` names a section.

In the list, Up, Down, Home and End move between sections and Right enters
the shown one (the focused one on small screens). Tab cycles sections as in
other dialogs, also from the title, so the wide list scrolls the shown row
into view itself, as it does when the list gets shorter. During a search the
wide list counts matches. The generated config file has no settings to match,
so a search for it offers **Open Config file** without the config footer.
The settings scroll above the pinned actions. If fewer than 6rem would remain,
the whole column scrolls. At 500px tall or less the actions' explanation
scrolls with the settings. `settings-layout-browser-test.ts` hit-tests these
layouts in Chromium and WebKit. In other tests, change sections with
`openSettingsSection`.

**Settings actions:** Keep config drafts in `ConfigPage` and profile edits
in `useAccountForm` across sections, search and incoming config updates. Track
name and email independently. Refresh untouched fields when the profile
changes or the section reopens. Send only edited fields on Save. Only
show the config footer for config sections or matching search results.
The profile has its own Save. Close and Escape ask before discarding either
draft, after open layers and search have handled Escape. Task notifications
use the same close guard through `navigateToTask`. Defer navigation and
toast dismissal until the user confirms. Account sign-out and Connect
reauthentication use the same guard. Actions that already ask before
leaving include the draft warning in their existing prompt. Apply and Save wait for the
command result. A failed Save opens Config file with both browser
and server edits intact. Only Config file offers server reset, enabled by
`has_overrides`. Confirm before clearing the temporary layer and keep drafts
and browser choices. Notification delivery uses the applied server preference
and local permission, even when the switch previews a pending change.

**Session-only overrides:** outside team mode the command-palette pickers and settings appearance
overlay send `update_config` and don't touch config.toml. They can override
the appearance, color schemes, fonts, animations, wallpapers, and shader/border settings.
`SessionManager` keeps the last-loaded `FileConfig` plus an accumulated
`ConfigUpdate` override layer, and `resolve_with_overrides` re-resolves the
`ClientConfig` from the two on every change. The overrides are for trying
settings out: they're dropped on restart and by `set_file_config`, i.e. on _any_
config-file reload. The settings dialog's Save sends `save_config`, which
merges the overrides plus its draft into config.toml with `toml_edit`
(`config/save.rs`, keeping comments and other settings), resolves its remote
palettes, and only then writes through symlinks, renaming a temp file over the
target, and installs it; the watcher skips the echo (`is_saved_config`). Saves
and reloads hold `CONFIG_LOCK` (`main.rs`) throughout, so concurrent saves
from several tabs each keep their changes. A read-only file, as Nix and Home
Manager install, fails with an error toast and the dialog shows its TOML to
copy. Anything added to the editor or pickers therefore needs a field in
`ConfigUpdate`, `ConfigUpdate::merge`, `resolve_with_overrides`, and
`config/save.rs`, plus the
generated protocol if the wire type changes.
