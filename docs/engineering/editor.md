# Native editor

`editor = "native"` (the default) is oodi's own editor: CodeMirror 6 views
(`components/NativeEditor.tsx`, the CodeMirror code in `lib/nativeEditor/`,
lazy-loaded) over any number of panes, editing buffers the server owns
(`src/native_editor/`). Each pane's editor is shared state on the pane
(`PaneEditor { shown, files, active }` in `PaneSnapshot`, persisted and handed
off), changed by the `editor_view` control command (`native_editor::view`,
also `oodi open-editor` and file browser opens); `open` with a line also
broadcasts `editor_reveal`. Cursor and scroll stay per tab. `SessionPane`
renders one per pane with files or shown; this tab's Neovim, VS Code, or
browser over the pane hides it locally (`nativeEditorOver`).

Let the browser cache the editor and Vim modules. Keeping a rejected import
promise would prevent a retry. If the editor fails to load, **Try again** or
showing the editor again starts a new import, even with open files. Share the
pending Vim import across panes so a single settings change succeeds or fails
for all of them. On failure, keep the plain keymap and show one message
explaining how to retry by toggling Vim mode. A failed language download
leaves code in language server messages without highlighting.

The find panel (`searchPanel.ts`) runs CodeMirror’s query cursor once from
the start of the text for each query or document change. The first selection,
the count and every step use that pass, so they always agree on the same
non-overlapping matches. CodeMirror’s default reverse command can land on a
different overlap, and its forward command can repeat a zero-width match.
`Matches` (`searchMatches.ts`) keeps one bit per position for starts and one
for ends, a quarter byte per character however many match. Stepping and
selection moves look matches up there and never search again.

Texts up to 64 Ki characters are searched in place. Larger ones go to a
worker (`searchScan.ts`, `searchWorker.ts`), because one `cursor.next()` can
search the whole text for a rare or missing match. The worker reports the
first match as soon as it has it, then all of them. It keeps its copy of the
text for the next query, and goes away with the panel. A new query or edit
ends a busy worker, and replies to an older scan are ignored. If the worker
can't load, such as after an upgrade, the search runs in place.

While a scan is pending the status is blank. Moves (the first match and
steps) wait in order and then make one selection, without taking focus. A
newer query or selection drops them, as does closing Find, and an edit
elsewhere leaves them to the next scan. Replace, Replace all, Select all and
other keys, paste and cut in the text finish waiting moves in place first,
since they act on the selection. The replace commands and Select all still use
CodeMirror's own search. Replacement text edits leave the matches and selection alone.
`native-find-browser-test.ts` holds the worker's replies to check all this.

`useKeybindings.ts` stops unbound function keys outside surfaces that handle
their own. `findStepKey` lets only F3 and Shift+F3 through, and only from the
Find field, so `EditorSearch` can run the panel's keys. The prefix, a binding
after it, and modals still come first. `[root-keys]` don't apply in text
fields, so Find keeps F3 even if it is bound there, as the editor does.

The `Hub` (one per server) keeps one `Buffer` per canonical path: a `ropey`
rope, a version, and a bounded update log. Tabs sync through
`@codemirror/collab` with the server as the authority: a push on the current
version is applied and echoed to every follower (the sender's echo confirms
it), a stale push is dropped and the tab rebases on the updates it gets. Changes
are `ChangeSet.toJSON()` in UTF-16 code units (`text.rs`). A reconnecting tab
resumes from its version when the log still reaches it, else reopens. Buffers
hold `\n` only; the file's line ending and BOM are kept for saving. Files must
be UTF-8 text under 16 MiB. Saving writes the file in place, as editors do (a
rename would drop its mode, owner, and hard links), and refuses if the file
changed on disk since it was loaded or saved, unless forced. A watcher on open files' directories reloads a clean buffer as one
minimal update and marks a dirty one changed or deleted. Buffers nobody follows
are dropped unless dirty (one loaded by MCP gets 60 s for a tab to follow it);
dirty ones stay, listed by the `buffers` message. `oodi upgrade` hands
them off with their id, text, versions, update log, line ending, BOM, and disk
state, so tabs resume rather than reopen: a reopen can't tell an applied but
unconfirmed update from an unsent one, and would apply it twice. Language server
ids are handed off too (`HandedServers`), as resumed tabs keep theirs; `seal`
takes them just before the exec, after which no ids are given out. `freeze`
refuses changes until the exec, so tabs keep unsent edits, and first waits up to
5 s for saves in progress (spawned, so they finish without their tab), so the
buffers match the disk. Paths go as bytes, since JSON strings must be UTF-8, and
the disk hash is SHA-256, stable across builds. The new process restores them
(`restore`, from `main.rs` once sandboxes are known) before the listener
serves, starts their language servers, and then checks them against the disk,
as the watcher missed the upgrade.

Language servers (`native_editor/lsp/`) have oodi as their only client.
`[[language]]` and `[language-server.NAME]` (Helix-style) override built-in
ones by name (`lsp/config.rs`); a buffer's servers start when it loads, one
process per server and root (the outermost root marker, as in Helix, no higher
than the Git worktree), found as plan limits find agent CLIs, in its own process group;
a root at home or above is sent as no workspace folder, so servers don't scan it.
The backend sends `didOpen`/`didChange`/`didSave`/`didClose` itself; the LSP
document version is the collab version. Each tab runs one
`@codemirror/lsp-client` per server (`lib/nativeEditor/lsp.ts`) over `lsp`
frames: the router answers its `initialize` from the cached result, drops its
sync notifications, rewrites request ids, and replies `ContentModified` when a
request's stamped `version` (synced plus unconfirmed, since tabs push every
unconfirmed update and the server skips ones it applied) isn't the buffer's.
A file gets every server of its language that hasn't failed (Python: ty, then
ruff). lsp-client allows one `LSPPlugin` per view, for the first; the rest get
plugins of their own (`lib/nativeEditor/servers.ts`), and all clients sync
together, since lsp-client maps positions with the first plugin's unsynced
changes. Diagnostics, code actions, hovers, inlay hints, lenses, folds,
completions, and workspace symbols merge across servers (each server's
diagnostics map through edits until it publishes again, and a failed
completion request yields nothing rather than ending the others); other features go to
the first server with the capability, and edits and commands back to the one
that gave them.
The backend answers the server's requests (`workspace/configuration` from
`config`, `applyEdit`, …), caches diagnostics for tabs connecting later
(stamped with the buffer version they refer to: the server's, else, as a
guess, the last it was sent, since tabs may not have synced edits it has;
none for a closed buffer, whose versions a reopened one restarts;
tabs keep recent versions, up to 1 Mi code units of replaced text, while a
file has servers, and skip diagnostics for versions they lack), and
keeps `$/progress` work in `lsp_status`, which editors show as progress toasts
(`ProgressCard`, shared with the Neovim surface). Renames (whose panel asks
`prepareRename` for the range and name, if the server has it) and code actions go through
`apply_edit`, which edits every file named, loading unopened ones as unsaved
buffers, and runs file operations (`file_ops.rs`) in order between runs of
text edits (each run all or none), after checking them all against a dry run;
a sandboxed server's stay in its mounts, deletes go to the trash, a symlink
is moved or deleted itself (not its target) and text edits resolve symlinks
only when their turn comes, a create reloads a clean buffer of the file it
replaces, a rename onto a path an open
buffer has is refused (also from the file browser: one buffer per path), and
open buffers and pane editors' files follow a rename (`repath`, `PaneEditor::moved`).
Servers whose `fileOperations` filters match hear of those, and of the file
browser's creates, copies, renames, moves, and deletes (`lsp/file_events.rs`):
the file browser first applies `will…Files` edits (10 s at most), then sends
`did…Files`, which also moves open buffers and pane editors' files.
Changes whose annotation `needsConfirmation` (`lsp/annotations.rs`)
are first confirmed in the tab (`applyWorkspaceEdit`), or, for a server's
`workspace/applyEdit`, through an `lsp_prompt`; either can skip just those
changes. Diagnostics tagged unnecessary fade and deprecated ones strike
through (a hint only does), their codes link to `codeDescription`, and their
related information links to its locations; pulls follow
`interFileDependencies`, re-pulling the server's other files tabs follow
after an edit. Inlay
hints resolve (`inlayHint/resolve`) once the pointer enters them: hovering
shows their tooltip instead of the server's hover (`hovers` in `features.ts`
replaces lsp-client's), label parts run their command on click and jump to
their location on Mod-click, and a double click applies their edits.
Crashed servers restart up to 3 times a minute; idle ones stop after 60 s. A server
silent for its `timeout` (default 20 s; 0 is off) before answering
`initialize` fails; one with a request older than that, and nothing sent
since it, is reported `unresponsive` (a once-a-second `lsp_check`) until it
sends anything. A tab whose client failed to initialize while its server
wasn't failed initializes again once it's ready (`connect` in `lsp.ts`). The backend also pulls diagnostics (`textDocument/diagnostic`) after
changes settle, publishing them with pushed ones; watches the root for
registered `didChangeWatchedFiles` globs (`lsp/watch.rs`: never home or above,
minus what the root's `.gitignore` ignores; on Linux, where each directory
takes an inotify watch, at most 4096 that Git doesn't ignore), answering
registrations once the watch runs or failed to, or the last one is withdrawn; turns
`showMessageRequest` and `showDocument` into `lsp_prompt` and
`lsp_show_document`, which only a focused tab acts on; a prompt waits in each
tab for focus and an editor in the active pane showing a file of its server
(servers ask when files they watch change, as nil does for `flake.lock`;
one shown goes back to waiting once no such editor is active, and tabs
attaching to the server later get those still waiting), the first answer (a dismissal answers too) wins, and
`lsp_prompt_done` withdraws it from the others; and
forwards `*/refresh` requests to tabs as `$/oodi/refresh`. Files under a
sandboxed session's mount (`set_sandboxes`, from `broadcast_state`) get servers
run by `multipass exec` and a login shell in the guest. The browser's other
features (`lib/nativeEditor/features.ts`: semantic tokens, inlay hints, code
lenses, highlights, folding and selection ranges, code actions, symbols, call
and type hierarchy, range and on-type formatting), inline completions
(`inlineCompletion.ts`: ghost text asked for once typing pauses or with
Alt-\\, kept while typing matches it; Tab accepts, Mod-Right accepts a word,
Alt-] and Alt-[ cycle, Esc dismisses), and completions
(`completion.ts`, after lsp-client's source, adding `completionItem/resolve`
for docs and additional edits, also after snippets) request through the same
client; pickers are a CodeMirror panel (`picker.ts`, which highlights matched
characters, on Enter waits for the query typed and the results it replaces
them with later, and drops pending results and picks once closed), and the palette's
`editor-*` actions reach the shown editor over a pane through `registry.ts`
once no modal dialog is open, since the palette is still open as it runs them
and restores focus as it closes (`editor-quick-open` shows a hidden editor
first, unless the pane has no folder). Quick open (`Mod-p`,
`quickOpen.ts`) needs no language server: it searches `search_files` on its
own `/ws/files` socket (requests time out, and a socket silent past one is
dropped) under the pane's `workspaceFolder` (none for a remote cwd). An empty
query lists the pane's other open files, then recent ones under that folder:
files viewed in a focused editor, in `localStorage`, read on each use since
tabs share it. Open and recent files get a small server-side boost. While the
active file loads (which replaces the picker with the state), quick open waits
up to 2 s for it. A trailing `:line` (`:line:column`, column
ignored) opens on that line through `open`'s `line`; `:line` alone moves in the
shown file. MCP has
`open_in_editor`, `editor_buffers`, and `editor_diagnostics`.

Git signs (`native_editor/git.rs`, `lib/nativeEditor/gitSigns.ts`), after
gitsigns.nvim: the hub sends each buffer's index text (`git_base`, LF and no
BOM like buffers; empty for untracked files, `null` outside Git or when
ignored) on open and whenever its index text or `HEAD`'s commit changes (the
watcher also watches each buffer's git dir; a commit writes the index there,
then runs hooks, and only the removal of `HEAD.lock` shows it finished),
with a `generation`, which line blame's cache checks. Tabs diff it against the
buffer with `@codemirror/merge`'s `Chunk`, updated incrementally per change,
for gutter signs, the status line counts, navigation, and inline previews.
Resetting is a local edit. Staging sends the whole new index text
(`git_stage`), written with git2 in the index blob's own line ending and BOM
(a new file's is encoded as on disk and cleaned by `git hash-object --path`,
as `git add` would) and with zeroed stat data and size, so git rereads the
worktree file; it is refused if the generation or the index moved. The blob
is written first; then, holding git's `index.lock`, the index is reread into
a scratch copy, checked, changed, and renamed over it, so no other writer's
change is lost. `git_blame` runs `git blame --porcelain
--contents -` on the buffer encoded as on disk, only at the version the tab
names (`stale` otherwise, and the tab retries). Line blame is per tab
(`localStorage`). Vim gets gitsigns' suggested mappings with `\` as leader
(codemirror-vim has no `<leader>`).

`[native-editor] vim` (`ClientConfig.vim_mode`, a Settings toggle through
`ConfigUpdate`) adds `@replit/codemirror-vim`, loaded once it is first turned
on, through a compartment (`PaneEditor.setVim`), at `Prec.high` and ahead of
every keymap, so its Ctrl chords win; the prefix is still taken first by
`useKeybindings.ts`, Alt chords try the editor's keymaps first (on macOS
vim takes them all in normal mode), and quick open's `Mod-p` runs before it
in `PaneEditor.keydown`. `lib/nativeEditor/vim.ts` keeps vim's
global definitions in one place: `:w`, `:wq`/`:x`, `:q`, `:bd` reach the editor
through `setVimHost` (save goes through the server like `Mod-s`; `:q` hides;
`:wq` hides only if `PaneEditor.save` wrote every local edit and the shown
file and visibility didn't change meanwhile), `gd`, `K` (a hover tooltip of
its own, since lsp-client's follows the pointer; keys other than modifiers
and Cmd chords drop it, pending or shown), and `]d`/`[d`. `PaneEditor.save`
resolves true only if the server echoed every update sent before it
(`Doc.saveMark`): echoes precede the reply on the socket, and a push it
dropped as stale gets none. The double-Esc hide in `PaneEditor.keydown` runs
at `Prec.highest`, before vim: a quick run of Escs hides only if its first
came in normal mode with nothing pending, no search highlight, and no macro
recording (`vimIdle`), so leaving insert or visual mode never hides. Vim's
state lives in a view plugin, so each new state (a file switch, a reopen in
`Doc.opened`) starts in normal mode; one replacing a state in insert mode
goes back into insert mode, so what's typed next isn't run as commands.
Leaving insert mode, however it happens, closes completions. Registers are
global to the tab. The mobile key bar's synthetic keydowns reach vim like
real ones.
