# Frontend

## UI and theme

Astryx provides the app shell, navigation, forms, dialogs, tabs, and notifications.
Follow `frontend/AGENTS.md` and inspect component docs with `cd frontend && bunx
astryx component <Name>`. `OodiTheme.tsx` derives the Astryx theme from the
resolved terminal palette and font family, including settings previews; semantic
colors and contrast belong in `lib/astryx-theme.ts`, as does the radius scale:
4px controls and 6px panels, half Astryx's default.

Text needs 4.5:1 and essential icons and control edges 3:1 on every fill they are
drawn on, also hovered and pressed. `createOodiTheme` moves each palette color
toward black or white until it passes, or as far as helps, so a color that
already reads stays as it is. When text goes on a new kind of fill, add the fill
there and to `astryx-theme.test.ts`, which checks all bundled schemes:

- Secondary text passes on surfaces, also hovered and pressed, and on a neutral
  fill at rest. Controls with a neutral fill (key caps, filled selectors) use
  the primary color instead.
- A hue's text (`--color-text-green`) passes in rows and on its own tint
  (badges, tokens). Green and red also pass on a diff row's 15% tint of
  themselves.
- Selected list rows have their own text colors (`item.selected`).
- On an accent row, such as the focused file, everything is `text-on-accent` at
  full opacity. Don't use opacity to make text quieter.
- The disabled color is only for what can't be used. An option that is off says
  so ("wrap: off").

Go to marks the highlighted option (the input's active descendant) and
`oodi pick` marks the current list row with a 3px inset line.
Forced colors use an inset outline. Hover leaves the marker in place.
In multi-pick, checkmarks still show which values Enter returns.
Recent windows keeps the shortcut outside the `session:window` label and
truncates the two names independently.

A window's panes are flush and square. `PANE_GAP` (`state/layout.ts`) is the 1px
between them, filled by each pane's `PANE_HAIRLINE`, and the outer ones meet the
bars. The active pane has a 2px line along its top, magenta while zoomed, which
surfaces over a pane repeat as their top border. It is gray, the text color
toward the background at 3:1 on panes and on the bars at either toolbar
opacity, hovered and pressed (`activeLineColor` in `astryx-theme.ts`), not the
accent; the current window tab (location bar or status bar)
underlines in it too (`--btm-tab-line`), and `WindowThumbnail` frames the
active pane in it (3:1 on dialogs too); with `activeIndicator="dim"`, as in
Recent windows, it dims the other panes instead. Sessions have no color or
icon of their own: their mono name identifies them, beside a neutral
`Terminal` glyph where a slot needs one (the side nav's Sessions item). Surfaces also draw the hairline
(`surfaceRectStyle`), as the terminal under an editor or browser is transparent.
The rest fade their text and shift their background toward it
(`--btm-inactive-*` in `index.css`): terminals by CSS on `[data-pane-inactive]`,
opaque surfaces by a veil on `[data-pane-tinted]`. The bars and the pages
(`.btm-toolbar-glass`) shift by `--btm-frame-shift`, so the active pane stands
out. Pages are flush columns, but its live tiles stand apart,
as their agents may share no session or repository.

Dialogs take a size class from `lib/dialogSize.ts` (S 420px, M 640px, L 960px,
XL `min(1440px, 94vw)` × 88dvh; `fixed` keeps tabbed ones one height), and
fill the screen on narrow ones. The command palette keeps a fixed 480px
height, capped by the visual viewport (`--btm-viewport-height`) less 2rem and
centered in it, so its input stays put and the results scroll.
The footer uses the palette's selectable items to show navigation, cycling,
and run hints only when a command matches. Escape always closes the palette.
`Badge` is for what the user should notice or act on, in semantic colors
(warnings, errors, "needs you", ready to review), for category tags in
non-semantic ones (`blue` for an epic's number or the Admin role), and for
window counts. Other states and metadata are supporting `Text`. A badge
that says what its group heading or page already says is left out: no Draft
under Drafts, no Blocked under Blocked, and no epic number on that epic's
page. A task's details keep them.
Dialog titles say what the dialog does in words ("Rename session"), not the
action's name (`rename-session`): `PROMPT_TITLES` titles prompts by action.
Empty states say what is empty and why, name the query that found nothing,
and say what to do next where there is something to do (`KeyCap` for its key).
A list row with its own controls (an epic's doc rows) isn't clickable as a
whole: its name is a `Link` that opens it, so no control nests in another.
**New task** stays a primary button beside a page's own primary action
(**Start**, **Accept**, **Start all**): oodi's convention, though Astryx asks
for one primary button per view.
Every action that destroys something asks first, from the palette and bound
keys too. Confirmations name their action in the title and the button
("Kill pane?", "Kill pane"), with the consequences in the description.
Confirming acts on the ID of what the dialog named, not on what is active by
then.

After authentication, show recovery even when the first control connection
fails before the session list arrives. **Retry now** skips the delay or
replaces a socket still waiting for its first state after five seconds.
Keep Retry busy during those five seconds or until failure. Only the state
snapshot ends the outage. Browser offline status is advisory. Keep the
automatic wake and liveness paths active and leave Settings mounted.

About retries only `GET /api/update` and keeps transport errors out of
the UI. Validate the response before rendering it. A later status from
the control socket can clear a failure while About is open. Move focus
to the status only when the focused action disappears. The config error
dialog uses `serverConfig` for the diagnostic and loads the optional file
path from authenticated `GET /api/info`.

Loading and reconnecting show a small spinner beside still text, as
`LoadingText` draws it: the text is the `status` and the spinner is hidden from
screen readers, so it is announced once. An error in its place has no spinner
(`isLoading={false}`), and the nav's rail has only the spinner (`isCompact`).
Show one spinner per view: a `data-loading-header` drops its own while the body
below it shows one (`index.css`), and `SysStatBar` while the frame reconnects.
While Files or Git loads its list, the preview beside it is empty; it has the
spinner only where it hides the list. Until the process viewer's first snapshot,
its list says "Loading processes" and the header has no count. That spinner sits
below the list's scroll area: inside it, WebKit stopped taking taps in the viewer
later on (`mobile-browser-test.ts`).
Other loading indicators use Astryx's `Spinner` (a `progressbar`, named by its
label or `aria-label`). Astryx's theme motion doesn't stop its rotor, so with
`animations = false` `OodiTheme` sets `data-no-animations` on the root and
`index.css` removes the rotor's animation (also in `Button`'s `isLoading`).
A `Spinner` is only for loading, fetching, and submitting. The Health tab has
one for all its checks, whose rows say "Checking…".

`SysStatBar` draws the server's stats as dots on a 3px grid (`lib/sysStats.ts`)
in the text color alone, at three levels: lit, half lit, and unlit. Load never
changes the color. Once its socket drops, the last frame stays, a level dimmer
and without readings. `useSysStats` keeps one socket and the last minute of
network samples for all its readers outside React, so the history survives the
nav's remounts. With no reader, as while the mobile drawer is closed, the socket
closes and the history pauses.

At 480–759px high, the expanded sidebar keeps CPU, memory, disk and
network readings in one row with the same accessible details and tooltips.
The page links use Astryx's small size. Recent keeps its 32px rows.
At 600px high, five full rows fit above the fade. With the team account
pinned, shorten the fade to 8px to keep four full rows visible. Below
480px the full meters scroll with the list. In drawers at least 600px wide
and at most 500px high, pages and Recent share a scroller in two columns.
The drawer enables footer and meter tooltips on a pointer press, pointer
movement or keypress. Opening under a stationary pointer leaves them
closed. A first tap on a meter still reveals its details.

Icon buttons take a `tooltip`, with the key if one does the same (`Close (Esc)`),
except the phone controls. A button shows `isLoading` while its own request runs,
which keeps its width and focus and ignores presses. `isDisabled` is for other
reasons, including a request another button sent (**Clean up** and **Clean up
anyway** in `WorkspacesView`, or a task's other **Remove review** buttons). A
`Selector` needs both, as loading alone still lets it open. **Clean up stale**
loads until its whole batch is done, which `cleaningUpStale` in the store keeps
while the page is closed.

Focus outlines use the theme's `--focus-outline-*`. `List` clips its rows' sides,
so `index.css` draws a `ListItem`'s outline inside the row. Plain buttons, such as
the task groups' headers, take `.btm-focus-ring`.

The mark's SVG masters are in `extras/brand` (`favicon.svg`, `app-icon.svg`,
`mark.svg` in `currentColor`); `just icons` renders the favicons, web app
icons, and desktop icons from them.

States of tasks, epics, and agents are gray shapes, not hues
(`lib/stateShapes.tsx`): filled while working, half filled when ready to merge
or accept, a ring when done (merged, finished, an idle or closed epic, a
finished or idle agent), and a dashed ring for drafts and what waits on
something else (blocked on a dependency, an agent waiting on background work).
`taskState` names a task's and makes a merged one a ring, though its group is
Merging.
Amber is only for what needs the user (Needs you, a blocked agent, the Needs
you count), and errors stay red. Each is Astryx's `StatusDot` with
`variant="neutral"` and an `icon` that cuts its plate into the shape with the
dot's ink, the surface color (`shapeDot`); `astryx-theme.test.ts` checks the
gray against it. Its `label` names the state; beside text that says it, the
dot is `aria-hidden`. The nav's Recent rows show no dot (no colored dots
there) and end their names with the state instead. Agent
status tokens and chat surfaces' state tokens are gray, yellow while they
need the user, with the shape as `endContent`;
Draft and Blocked badges take the dashed ring as their `icon`; epics show
theirs beside their status. The phone minimap draws agents' shapes in its
number's color, cut with its fill, by setting the two tokens on the dot's
wrapper, and names the state in the pane button. Notification dots keep their
levels.

Motion: only what needs the user now pulses: a blocked agent, a task in the
Needs you group, an error alert. Ongoing work is a steady dot, without a
spinner; the text shimmer on agents' "working" labels and tasks' statuses is its
only motion. A finished turn and a task ready to merge or accept are news, so
they stay still too. Pulse with `StatusDot`'s `isPulsing`, which stops with
reduced motion, and only if `getAnimations(config)`.

A choice that a button applies later is a `CheckboxInput`, or `CheckboxField`
(`FormFields.tsx`) with a `labelTooltip`. `Switch` is for what applies at once.
Two options with short labels are a `SegmentedField`, which puts Astryx's
`SegmentedControl` under a visible label. Options can't have descriptions, so
explain them in its `labelTooltip`. Its labels truncate when it lacks room:
`expectSegmentsFit` checks them in a browser test at phone width. Two long
labels stay a `Selector`.

Fonts: body text and headings use Geist Sans; the Astryx code role (and `Kbd`)
uses the configured terminal font. Identifiers and code-like chrome go in
`.btm-mono` (`index.css`), which also remaps `--font-family-body` and
`--font-weight-normal` so Astryx inputs and menus inside follow the terminal
font and weight. It covers the narrow status bar, system stats, pane titles,
file browser, process viewer, Neovim surface, command palette labels, and
session/window names; prose, labels, and descriptions stay sans.

Terminal geometry, live mirrors, and file previews retain specialized rendering.
UI navigation must preserve terminal and socket lifetimes.

Touch devices (`(pointer: coarse)`, `lib/touch.ts`, as wterm decides) get
`MobileKeyBar` in the footer, above the status bar on narrow screens. Its keys go through
`PaneTerminal.pressKey`, a synthetic keydown on wterm's textarea, so
keybindings and wterm's encoding (kitty protocol, cursor modes) apply, or to
Neovim's input when it has focus; taps
prevent `mousedown`, not `pointerdown` (which cancels a tap's click in WebKit),
to keep the keyboard open. Its keys go to a focused text field (pane search)
instead, and it has a key to hide an editor covering the active pane, since
VS Code ignores synthetic keys. Armed Ctrl, Alt, or prefix apply to the next single
character typed, including text sent without key events or committed by a
composition; longer text (a suggestion) passes through and disarms them.
On iOS, text inserted without key events stays in wterm's textarea and
changes reach the PTY as backspaces and text (`lib/dictation.ts`): dictation
replaces its guesses only while they are before the caret, and stops when
wterm empties the field. Other keys empty it. An edit deleting a grapheme of
several code points is undone instead, since shells delete those differently
(fish a grapheme per Backspace, bash a code point).

Below 768px (`NARROW_QUERY`, `max-md:`), a row whose name shares its line with
tokens or controls gives them a line of their own below, and a field's picker
goes below the field: Go to's paths, doc rows in `EpicPage`,
task rows' chips on the epic page (`TaskListRow`'s `chips`, which also wrap
in a row narrower than 42rem, a container query, as beside a planner), and
`RepoField`, whose example is also shorter there. Browser tests measure
these at 390 and 320px (`go-to-browser-test.ts`,
`page-forms-browser-test.ts`, `epics-browser-test.ts`).

Narrow screens and phones (`PHONE_QUERY`: a narrow or short touchscreen) get
only the active pane in `SessionPane`, a local zoom, with `PaneMinimap` to
select another. Without `PhoneDock` it floats in the pane's corner, except
over a shown chat, whose composer row docks it (`placement="composer"`) so it
covers no text or buttons. Phones replace the key bar and status bar with `PhoneDock` in
the footer: large buttons (the key bar's keys in a panel, `layout="panel"`),
and the minimap, below the panes so they cover no output. When the full dock
would leave the panes less than half the height (the keyboard is up), it
compacts to one scrolling row (`layout="row"`), Hide keyboard first.
Menu shows the session and active window on separate lines, each with
its own ellipsis. Include both full names in the button's accessible name.
Fit rows at 44px per button plus 4px gaps before budgeting a second slot
for Menu. Only trade the gaps for label space if that slot would add a row.
Hide the Menu icon below 92px. On a single row the names can use up to
200px of button width after allowing for the minimap.
In the compact row, Menu follows Hide keyboard and Keys so it stays in
view when the key panel opens.
Measure the full dock after fitting the toolbar rows. Cache its height with
one toolbar row for Keys open and closed at the current width and minimap
visibility. Count actions even while compact, excluding the inline key
panel. Add 48px per extra row so the minimap returns as soon as it fits.
When both layouts need the compact row, keep it mounted so Keys retains
focus and scroll. Rotation can shrink the shell before it widens the
dock. The opposite order can pass
through the tablet key bar, so `TouchControls` keeps Keys and armed modifiers
across both layouts. `mobile-browser-test.ts` exercises both orders in WebKit.
`useVisualViewport` sizes `#root` to the visual
viewport, since iOS doesn't resize the layout for the keyboard. Swipes in
alternate-screen or mouse-tracking programs become wheel events. Below 768px,
the status bar's session button opens the side nav drawer (no location bar), its
tools are one menu, and the file browser
and process viewer are fullscreen, showing a list or, after a tap, the
preview or details. Footer key hints everywhere type their key when tapped
(`usePressHint`); on touch screens, filters type into an input and a tap on a
Go to result opens it. The process viewer's hints and the file browser's
desktop hints wrap. Below 768px wide or at most 500px tall (`SHORT_QUERY`)
they scroll in one row. The process viewer also scrolls its hints on touch.

On touch, Files and Git use 44px rows and a short action bar
(`TouchActions`). Filter and file search stay in the header. More expands
vertically. Keep actions synchronized with the focused entry, Git section
and selection. Use `usePressHint` to run the same keyboard commands during
the tap so text fields can open the iOS keyboard. Enter and Space activate
focused buttons. Inline prompts restore focus to the overlay when they close.
Closing the browser clears queries and selections but retains copied or cut
paths. On touch the counts sit below the path. Destructive actions name the target
and require confirmation. A successful removal or discard returns a phone
preview to the list. Browse clears the file filter and enters a directory
in Files. Enter on a directory changes the shell's working directory.
See `file-hints-browser-test.ts` for Chromium
in both orientations and `mobile-browser-test.ts` for WebKit on iPhone.

Headers on narrow screens cut nothing down to 320px (`phone-views-browser-test.ts`
measures them). The process viewer's leaves out the sort, which the column
headers show, wraps, and has a line for the summary or, in its place, the
connection's state. In Git mode the path scrolls to its end whenever its width
changes, as **Branch changes** appears with Git's status. That button reads
"Branch" there, keeping its accessible name, and a connection state shows its
spinner only. Usage charts set their `viewBox` to their measured width, so
labels are 11px at any size.

Without pane titles, `PaneCorner` shows the pane's number, agent status, and
other badges in a strip above the terminal (`PANE_CORNER_INSET`), so they
cover no output. The strip is always there: badges coming and going mustn't
resize the PTY. Keep them within its height. As panes narrow, status, owner,
and pull request truncate first, and below 16rem the owner and pull request go,
so Show chat, the LaTeX toggle, and the number stay inside the pane
(`pane-corner-browser-test.ts`).

With titles on, keep the pane number fixed and truncate badge labels
before the title and working directory. Keep focus outlines inside the
title buttons. Below 21rem of title bar content width, Show chat uses
its icon so it still fits beside the LaTeX toggle.

Pane search starts below the corner strip or inside the terminal body
below a title bar. Display panes uses the same zero-based layout order as
the small tokens and digit shortcuts. Keep the large numbers opaque and
pointer-transparent. The active number has a double border and reverses
the theme’s accent text and body colors for contrast in either scheme.

## Notification toasts

`NotificationToasts` keeps the queue and mounts Astryx `Toast` cards only for
the visible slice. Astryx pauses timers on blur, hover and focus. Queued
cards start their timers when shown. A repeat restarts its own timer and
keeps focus on the same card. Keep errors, persistent messages, actions
and one-off notifications until dismissed or acknowledged. Only an alert
also recorded by a matching unread dot or in Needs you can leave the queue
when pushed past the newest five. A pane can retain an earlier, more severe
alert, and a task ID alone can point to a completed merge.

`useToastLayer` moves a stable host into the top modal. Dialogs, including
the phone drawer, lay out a row above their controls. Gaps in that row
absorb presses so they can't dismiss the dialog. A terminal popup instead
overlays the card inside `data-popup-body`, below the header and above the
key bar, so the program keeps its grid.

Outside a modal the frame's content box excludes the bars and phone dock.
On pages and in chats show one card. On pages with an agent or editor,
keep the queue controls with the card in a column up to 416px wide.
Look for a gap on the right first, then in the center and on the left.
Only controls crossing that column block placement. This keeps a full list
of task buttons beside the planner from pushing the planner down. Resizing
a live pane on each notification can break chat scroll anchoring or change
a PTY's grid. Other pages reserve a row.

If a visible chat has no room for a card, show a bell with the counts and
let the user review the queue in a dialog. Ignore inert and hidden chats
and stacked agents scrolled out of their detail viewport. Observe their
sizes and recheck on scroll and navigation. Protect detail links and buttons
and leave room for the footer hints even while focus hides them. A change to
the reserved row leaves a fully scrolled-away agent out of view. A stacked
terminal still owns its PTY when scrolled past. Include the reserved height
in its sizing and adjust the details scroll offset to keep the visible rows
below it in place.

On desktop live pages try five lines, then two with scrolling. Preserve
the text's scroll offset if measuring five lines clamps it and the card
still needs two. Transcript scrolling leaves the header and sticky dock
in place, so it needs no new fit check. Keep the bell
mounted while measuring the newest card and queue controls at the current
width in a hidden, inert portal with expiry disabled. When the card fits,
move keyboard focus from the bell to its scrollable text. Center the stack
when reserving a row. Terminal windows allow up to five cards (two on narrow
screens), depending on height. Long messages scroll separately from their
actions.

While a failed Neovim, VS Code or browser surface is in view over a terminal
window, show one card in the same column and keep it off the full **Retry**
and **Close** buttons (`data-surface-action`). `freeSpace` starts from the
usual bottom right corner here and moves up, then tries the center and left.
It tries five lines at any size, then two, then the bell. Hidden surfaces and
windows are `inert` and don't count, nor does anything under a page or modal.
Placement follows the surface's size, position and scrolling. A stack shrinks
to the card with focus or under the pointer, else the newest. React removes
the others a render later, so `useToastLayer` hides them at once. Placement
can run again before that render. Moving the card has already taken it from
under the pointer, so keep the first choice while its card is mounted. Call
`keepCard` only for a new choice, or a notification that arrives before the
render goes behind it. Only a device that can hover (`(hover: hover)`) counts,
since a tapped card stays `:hover`. Without a failure in view, the usual stack
returns.

F6 enters the stack. Focus and hover keep incoming cards from displacing
the current ones. **+N more** cycles through hidden cards and counts hidden
errors. Dismissing a browsed card reveals the next older one. **Dismiss all**
includes the queue. Announce arrivals once, assertively for errors. Use
Astryx's page announcer outside dialogs and a live region inside the active
modal, where the page is inert.

## Repeated Back in dialogs

Android's Back or an unhandled Escape reaches a dialog as a native
`cancel` event. An Escape handled by the app skips this path. In the tested
Chromium, WebKit and Firefox builds, only the first native request was
cancelable without intervening input. Without the guard, the second closed
the dialog while React still had it open. The backdrop and focus containment
disappeared, so typing could reach the terminal underneath.

`guardModals` (`lib/modalGuard.ts`, called in `main.tsx`) covers every modal
dialog, so none needs its own repair. On a `cancel` it can't prevent, it
removes and sets the dialog's `open` attribute, which gives the dialog a new
close watcher and leaves the old request nothing to close. The dialog never
stops being modal. Focus, layer order, animations and an info tip over it stay
as they are, and no `close` event fires. Don't replace this with `close()` and
`showModal()`, which move focus to the terminal for a moment, replay the
entrance and cover open tips. `closedby="none"` doesn't work either: the
request then goes to the dialog underneath or to the browser's history.

- Astryx's own `cancel` handler then answers as it does the first request, so
  each dialog keeps its policy. A busy or required one stays, Settings goes
  up a level, and others close once.
- One request goes on from the top dialog to those opened without input of
  their own below it. The guard renews every open modal, in order, so each
  Back asks only the topmost, however fast Backs follow each other. Don't
  suppress later `cancel` events on a timer instead: queued input runs first.
- This needs Chromium 133, from February 2025. In 128 and 131, setting `open`
  doesn't renew the request, so a repeated Back still closes the dialog.
- `openModals()` is the page's modal dialogs in layer order, which
  `useToastLayer` uses too.

`native-back-browser-test.ts` presses Back three or more times on each kind of
dialog. To add one, hide Escape's keydown from the page so that the key makes
the browser's request. Between presses, use only CDP with `userGesture: false`
in Chromium. In WebKit, `popup-browser-test.ts` records native events and
reads them before deliberate dismissal. Playwright's `evaluate` and locators
can grant fresh activation. Dispatching a synthetic `cancel` skips the
browser's close watcher. `Cdp.backs` queues several requests without a frame
between them. Check `:modal` and watch for unexpected `close` events:
`checkVisibility()` stays true for a dialog closed natively.

## Files and Git filters

Read filter activation, query and selection from the file store on each
keydown. A filter can open, change and receive Enter before the next
render. Resolve actions against the rows for that query. A focused touch
input supplies the whole value through `onChange`.

Don't set component state from an effect that runs on every filter key.
React renders such an update in a later task, and fast keys commit before
that task gets a turn. After 50 commits in a row that leave work behind,
the next key throws **Maximum update depth exceeded**, even if the state
is unchanged. Filtering makes a new array each time, so depend on the focused
entry or the folder names instead of the filtered list. Store loaded data with
its listing and ignore it once the listing changes, instead of clearing it in
an effect. A Git filter doesn't apply to the file list behind it.
`checkFilterCommits` in `rapid-filter-checks.ts` types 120 keys without
giving React a later task.

`FilePath` in the editor status and preview header shortens the directory
from the left before shortening a long basename in the middle. Derive the
preview label from the focused file or search result, independently of the
launch status and the preview response. Keep the Git path even for a diff
whose working file can’t open.

## Opening files on the server

`FileBrowserOverlay` asks `opens_on_server` about the file Enter would open and
passes the answer to the hints, `TouchActions` and preview. Don't infer it from
the preview: media and large files load no content, and a Git diff can differ
from the working copy. The question never opens anything. Only `openPath`
does, on Enter or a tap. `LaunchStatus` reports each request by filename above
the hints, since the selection can move meanwhile. It wraps in full, unlike a
notification in a dialog, which shows two lines. Use a notification only if
Files closed before the answer. Say what the opener did, never that the file
opened. Files stays open, so held Enter keys and a
second press during a request are ignored. On narrow touch screens **Open on
server** leaves room for one more action beside **More**. `TouchActions`
returns focus to the list when a new selection removes the focused button.

## Git status

Use `statusActions` for keyboard commands, desktop hints and touch actions.
A missing `head.commit_sha` disables single-file Unstage. Unstage all uses
a separate Git command that can clear an unborn branch's index. Fetch and Push
require a remote. Use `canPull` for Pull. A local branch can have an
upstream in the same repository even with no remotes.

File rows share one lightweight status scan of the listed directory. Use the
status prefix to identify direct children by name. Match directory names
literally for status, line counts and single-file Unstage. Keep the displayed path intact when
it includes a symlink. A single file can carry both
staged and unstaged markers. Keep folder scans separate for nested repositories.
Name the folder when a scoped result has no changes.

## Branch changes

`B` in Git status or history opens a full-width `GitCommitDiffPreview` even on
phones. `BranchChanges` requests `git_compare` every five seconds while visible,
after the previous request finishes. It sends the displayed fingerprint and
keeps the viewport mounted across edits and failed refreshes. An error after
the first result warns that the diff may be stale. Its dedicated file socket
abandons a stalled request after 60 seconds so polling can reconnect without
interrupting other Git operations.
The task detail's View changes action (`B`) uses the workspace worktree as
the browser directory even if the shell changed directories. It selects the
shell or another pane in that window through the usual page navigation.
Hide the action while the repository or worktree is missing, even if the
workspace still records a path.

Step buttons share the branch action's workspace checks and pane selection.
`S` opens the focused View changes button or the latest changed step.
A `StepRange` in the Git view selects a fixed comparison. Remount the
preview on `B` so the branch starts polling without the step's fingerprint.
Keep the step heading on errors. Retry fixed comparisons only on a lost
connection or timeout (`FileConnectionError`).

## Chat headers

`ChatSurface.tsx` uses the chat pane as a CSS container. A split can leave
less room for a chat at 768px than at 767px, where only the active pane
shows. Below 26rem wide or 420px tall, **Chat settings** reveals the
model, effort and mode menus. The same container query hides usage totals
and folds the plan. Plans follow the pane size until the user toggles them.
Keep one set of controls in DOM order so
resizing preserves focus and Shift+Tab from Message reaches the same
menus when expanded. Keep the state and actions visible when folded.
Pause and end notices sit above the transcript with their resume actions.
`chat-browser-test.ts` checks the labels before focus in a three-pane split.

## Process viewer

`prefix + t` opens it (`ProcessOverlay.tsx`) over `/ws/processes`, which sends a
snapshot of all processes each second while open, with sockets in every third,
since on Linux reading them walks every process's open fds. It is split in two
(`Tab` switches; one at a time below 768px): the process or port list, and
per-pane usage. The server assigns each process a `pane_id`, from its nearest
ancestor that is a pane's shell, else the shell leading its session
(`AncestorPanes`), so a daemon that calls `setsid` and reparents counts for no pane,
nor do the built-in editors and browser. Threads aren't listed. On Windows, Git
Bash and WSL programs aren't the shell's descendants, so those panes are marked
as not counted. `lib/paneUsage.ts` groups by session, window, and pane, summing
CPU (100% is one core), resident memory (shared pages count once per process),
disk rates, and listening sockets, listed under panes. That is TCP in `LISTEN`
and UDP below the ephemeral range, as nothing tells a UDP server from a client.
Sessions start folded. On the usage side, the list shows only the processes and
ports of the focused row's panes; going back keeps that scope, so the list doesn't
change under a click, until Esc clears it or the row goes away (a closed port's
row hands focus and scope to its pane).

While confirming a signal, reserve space for a header and one row above the
question. The name wraps. If even the wrapped question is too tall (a missing
name falls back to the command), Up and Down scroll it with both keys in view.

The process and port lists keep the selected row below the sticky header
(`useSelectedRowInView`). A change of selection or row index reveals it.
Resizing the list, wrapping a question or receiving a sample keeps a visible
row in view without undoing manual scrolling. Pressing `G` again or asking
to signal the process brings the row back. The ratio of rendered to layout
height accounts for the dialog's opening animation.

Files, Git status, and Git history use the same hook with index selectors
(`data-index`, `data-git-index`, `data-git-log-index`) and no header. They
select after every render, so a replaced row is watched again while an
unchanged one only stays in view if it was. Hidden lists (fullscreen or the
narrow preview) have no box and reveal once shown. A scroll event caused by
reflow, detected by a changed viewport or content size, doesn't count as
manual scrolling. Scrolling back to a visible selection resumes tracking.
Only explicit navigation to the same row bumps `rowReveal` in `fileStore`,
so another `G` reveals it and canceling a confirmation leaves it alone.

## Frontend lifetime and routing

`useControlSocket.ts` mirrors pushed `sessions`, `all_sessions`, and `config`
into the Zustand store. `App.tsx` derives the active session/window route from
`/s/<session>/w/<window>`; there is no server-side current session. The session
pool keeps up to four recently visited sessions mounted, while hidden panes are
suspended rather than torn down. `WindowView` wraps the pool and the surfaces
over panes in a stage beside Recent windows (`prefix + w`,
`RecentWindows.tsx`, toggled by that key and `PhoneDock`), a window's
zoomed-out mode: tiles of recent windows with `mirror=1` pane
sockets, mounted on first open and kept. Opening it shrinks the stage into
the shown window's tile with a transform (`animateZoom` in
`lib/paneMotion.ts`), then hides it (`inert`, transparent), never
unmounting it; closing grows the stage out of the picked window's tile once
that window shows (`recentWindowsTarget`). `proposeDimensions` divides out the
transform, so terminals that fit meanwhile keep their size. Until then the
stage stays hidden (`panesHidden`), so what yields to Recent windows (focus,
popups, modal prompts inside the stage, which would make it inert) checks
`recentWindowsCover`, not `recentWindowsOpen`. Modal surfaces (`Overlay`, Go to,
and file browser) and Recent windows own keyboard input while open.
Recent windows follows the selected window ID across live changes. If that
window goes, the tile now in its slot (or the last) takes it. On open and
when the selected ID or slot changes, the whole card scrolls into view
before the zoom measures its thumbnail. Other updates preserve manual scrolling.

Pane motion (`useLayoutMotion`, `lib/paneMotion.ts`) animates splits,
closes, layout cycles, and zoom with the theme's `--duration-medium-min` and
`--ease-standard`, and not at all with reduced motion or `animations = false`.
Any change of the shown window's `zoomed_pane` (any tab, the CLI) grows the
pane's box from its layout rect to the whole window (`rect.zoomed`, raised to
`ZOOMED_Z`) while the other panes show until it settles; unzooming shrinks
it back with them shown, keeping the magenta line and hiding dividers until
it settles (`settling`). The moving terminal box is opaque (theme
background); with terminal transparency the other panes hide during the
motion instead, as they'd show through. Neovim, VS Code, and the browser are
revealed by a clip, so `ZoomFrame` (`SessionPane`) moves a background under
them and the zoom line above. Pinned surface rects drop a consumed `from`,
so showing a surface again replays nothing. Window and session switches,
drags, and the one-pane view (`useOnePane`) don't animate; entering it
cancels running motions. A motion's `box()` is null once it finishes or is
canceled, so the next one starts from layout, not from the new rect.

Go to (`go-to`, `prefix + s`, `GoTo.tsx`, `lib/goTo.ts`) is Astryx's
`CommandPalette` over every level of the ladder: epics, tasks, live
workspaces, sessions and their plain windows, and agent panes. A result shows
its step's mono label (a session gets lucide `Terminal`), its title with
fuzzy matches (smart case, per code point, substrings and word starts first) in bold, its path
up the ladder and details (a window's branch and, in team mode, its panes'
owners) in secondary text, and its state shape (`shapeDot`: `taskState`,
`EPIC_SHAPE`, `AGENT_SHAPE`; amber for needs you). An empty query lists Recent (`lib/recent.ts`). `e`, `t`,
`w`, `s`, or `p` and a space narrow to epics, tasks, workspaces, sessions
with their windows, or every pane; the input's end names the kind and level.
The footer's **Filter by type** hint (Ctrl+/ or a tap) shows and hides the
prefixes, listed from `KIND_PREFIXES`, above the hints. Focus, query and
selection stay in place, and Escape still closes Go to. Over a phone's
keyboard the help scrolls to leave room for results, letters first.
Tab lists the selected result's `children`, Shift+Tab its parent's level with
the parent selected (a first step: its kind's first steps; a level without
text lists every place, a search at most 50), and Backspace in
the empty field goes back to every level. Enter opens the step's route,
switching to its window and pane first. It has no window previews or row
actions: the palette is 720px wide, and the field takes typing.

Go to mounts on each opening, so it starts over: no query, every level, and
the current place selected as Recent has it. It keeps the query and level itself and
hands the palette a new `SearchSource` for each, so it knows when results are
the current ones (`TrackedInput`): a new query or level selects its first row
(or the place Shift+Tab went to); a live change keeps the selected result by
ID, or the row in its position, or the last; with no rows, nothing is
selected.

Pages and windows share one frame (`AppFrame.tsx`). `/needs-you`,
`/epics[/<id>]`, `/tasks[/<id>]`, `/workspaces[/<id>]`, `/sessions[/<name>]`,
`/live`, and `/usage` show a page
(`PagesView.tsx`, `lib/views.ts`: `PAGES`, `parsePagePath`) in place of the
session pool (`WindowView.tsx`), which stays mounted with every pane hidden and suspended; the
pages stay mounted once shown. Windows stay at `/s/<session>/w/<window>`. An
unknown path under a page's goes to the page shown last. The side nav's
header, `footer` (`FrameStatus`: `TailscaleButton`, `ReconnectingIndicator`,
`SysStatBar`), and its one list (`AppNav.tsx`) are the same everywhere:
Go to (`setGoToOpen`), each page with its count, Commands, and Recent.
Needs you keeps its amber badge on the rail icon. Tasks shows
`started/unfinished` under its rail icon and beside the label elsewhere.
`taskCounts` counts every task with a `taskStage`, including blocked tasks,
and uses `unfinished` for the total, including drafts. The tooltip and link
name list blocked tasks separately from the stage counts.

When there are recent places, the rail's
Recent button opens a `DropdownMenu` beside it. The expanded sidebar and
touch drawer list the same links inline. If a focused place disappears from
the menu, focus moves to the row in its slot or the last remaining row.
A window selects no page. Sessions are on the Sessions page.

Recent (`lib/recent.ts`, `hooks/useRecordVisits.ts`) is per browser: ladder
places by stable ID (`{ kind, id }`; window and pane IDs, not names) in
`localStorage` (`oodi-recent`, up to 30), most recent first, read across
tabs. `useRecordVisits` (in `App`) feeds `visitRecorder`, which records the
URL's place once it has stayed 300ms, since opening a window passes through
its session's active one: an epic, task, or workspace page,
`/sessions/<name>`, or a window, which `visitedPlace` maps to its task (a
task's workspace) or its workspace, so one place isn't listed twice. A pane
counts when the active pane of the shown window changes while it stays
shown, unless the pane it left is gone. Only a visible tab records: hiding
cancels what's pending, and showing it again records its place. Opening a
session as such (Go to's or Recent's session row, a Sessions page card, not
its window buttons) records the session at once (`openedSession`), and the
visit of the window it opened, within 3s, counts as the session's (another
window picked meanwhile is itself). Recording
drops items a loaded slice no longer has; `recentPlaces` also drops gone and
cleaned-up places on reading and maps windows recorded before their
workspace was known. `withCurrent` adds the current place (`currentPlaces`:
the URL's place, its window's active pane, and its window's session,
whichever is most recent, else the URL's place, listed first until
recorded); the nav lists 7 of that (`navPlaces`) with the current one
selected, and Go to's empty query all of it, opening on the same one. Windows and
panes lead with the mono window name. The pane's `.N` stays visible when
the name truncates. When window names share a long prefix, Recent truncates
that part first so the differing text stays visible. Inline, the window
label takes up to 65% of the row
and its `Tooltip` shows the full label. The session context beside it can
also truncate. In the rail menu, the context sits below the label. If either
line truncates, one `Tooltip` shows both in full. Session rows say “session”.
Epics, tasks, and workspaces keep their aligned IDs and titles. Rows have
no state dot; names end with the state (Go to's `entryBuilder`). A row opens
through `lib/openPlace.ts`, as Go to does: a window's URL alone doesn't switch
a shown session's window. Pages keep their own key table
(`page_binds`, `[page-keys]`) and windows theirs (`[keys]`); `prefix + a`
(`toggle-page`) toggles between the last page and the last window
(`lastPagePath`, `lastWindowPath`), and `return-to-window` only goes back.
Tasks, epics, and workspaces are created in one dialog (`tasks/NewDialog.tsx`):
the pages' New buttons and the `new-*` actions set `newRequested`
(`lib/newItem.ts`), which `PagesView` opens once shown. Its three forms stay
mounted behind a `TabList`, also while it's closed, and a submitting form
keeps the dialog on it and open. See [Unfinished New forms](#unfinished-new-forms).
Only windows have the app footer
(status bar on narrow screens, key bar on touch screens, `PhoneDock`); on narrow
screens a page's header has its title, actions, and a Menu button for the nav
drawer, which hands the keyboard to the page picked in it. On wider screens, the
location bar shows the title and actions. Pages have their own footer of the page's key hints
(`data-page-hints`), which wrap, or scroll in one row wherever the nav is
a drawer (`navDrawer`, landscape phones too); pressing one focuses the view
first, so its handler gets the key. After drawer dismissal, move focus from
Menu to the page before sending the key. Preserve focus within an active
page section for section shortcuts.

`lib/ladder.ts` models the navigation ladder, Epic › Task › Workspace ›
Window › Pane, as pure functions over the store's epics, tasks, workspaces,
sessions, and agent panes, for the location bar, Go to, Recent, and the epic
page. `ladderOf(state)` builds one index per change of those slices. A place
(`{ kind, id }`) gives its `path` from its highest step (no root step), each
step's `siblings`, its `children`, and its `parent`. A step has a mono `label`
(`E38`, `T264`, `W280`, `:dev`, `:dev.1`, or a session's name), a `title`, and
a `route`. A workspace is one window, so a window a live workspace holds
resolves to the workspace under its task or epic. Recent, Go to and the trail
use the workspace title beside its W number. Go to also searches the live
`session:window` shown in the path and breadcrumb menu. The crumb includes
it for screen readers. Untitled workspaces use the window, then the branch
or repository if the window is gone. Pane titles omit exact repeats of the
session or window, keeping distinct directory names. Go to keeps the final
`.N` outside truncation in both columns, including during highlighting.
Go to and Recent shorten shared window prefixes first. Compare distinct
window names without pane numbers so two panes numbered `.1` keep the
different endings of their windows. Go to does this in the title column
for the current results, including plain windows.
Other windows are plain, under their session, even in a
repo session with task windows. A pane sits under its window's step and is
numbered in layout order (`paneIdsInOrder`), as display-panes numbers it.
Children come from the workspace's owner, the same link `path` follows, so
slices that arrive apart never disagree. A step's menu always includes it. A
first step's siblings are places of its kind with nothing above them (all
epics, tasks without an epic, live workspaces without a task or epic, all
sessions); its parent is its kind's list page with it selected. A pane's route
is its window's; selecting the pane is up to the caller.

The location bar (`LocationBar.tsx`, `lib/location.ts`) sits on top of the
main area on desktop (not `NARROW_QUERY` or `PHONE_QUERY`), on every page and
window, in `App`'s `LayoutHeader`. It replaces the status bar there: narrow
screens keep `StatusBar` and phones `PhoneDock`. It is Astryx `Breadcrumbs`
(the `Location` nav landmark, `›` separators); each ladder step is a `BreadcrumbItem`
whose `menu` lists its siblings as `DropdownMenuRadioItem`s (the crumb
checked; state shapes as Go to's `entryBuilder` gives them, a session's
window count), its kind's list page for a first step, and "Up a level". A
page root shows a plain heading in the same landmark. In a
window the trail is the ladder path of the shown pane (`E38 › T264 › W281 ›
.0 claude`, a pane by its number); a plain window's step is its session's
window tabs (`WindowTabs` in `WindowControls.tsx`, a `role="group"` inside the
landmark) listing only plain windows, numbered as `prefix 0`–`9` select them,
so numbers may skip task windows. The bar's end holds the window's tools
(`WindowTools`, the `Terminal controls` toolbar). On a page the trail is the
page, then the ladder path of the item the URL selects
(`Tasks › E38 › T264`); a page's own item steps stay on that page (Needs
you, Workspaces). The first crumb is a `RouterLink` to `pagePath`, keeping
filters in the mounted view. The sidebar still uses `pageNavPath` to restore
the last detail. Pages portal their header's actions (layout, New
button) into the bar's end through `LocationActions`
(`locationActionsSlot` in the store); `PagesView`'s key handler and the New
dialog's focus return treat them as the page's. The Epics header always offers
New epic, matching the page-level `n` hint. Inside Tasks or Docs, `n` follows
the focused section's hint. Both the list preview and a direct epic route
keep the epic title and one wrapping action group above the tabs. Keep navigation out of that group: the tabs reach the docs,
and the Planner section's own button goes to its pane or window. New task
presets the open epic from any tab.
The docs editor replaces the detail controls with its own toolbar.

Epic Close includes the started and draft task IDs and planner workspace
in the confirmation subject. A change dismisses the dialog and returns
focus. A required checkbox gates both the button and `y`. Drafts alone
allow closing without cancellation. Keep Reopen and its shortcut disabled
until Close replies, even if the epic already moved to Closed during
planner cleanup. Delete and its shortcut share the same eligibility
check. Show the reason inline when tasks or a planner
workspace prevent deletion. Close and Delete use `inlineError` on their
control requests. When the reply arrives, the mounted action group identifies
the epic that can show a banner. If the user has switched epics, left
the page or opened the docs editor, send one toast naming the epic instead.
A retry dismisses that toast.

`epicActionsPending` in the store holds the epic actions awaiting a reply, so
they stay pending while the Epics page is closed. A pending Delete shows on the
epic's row and in its Delete button. The button uses `aria-disabled` rather than
`isDisabled` so it keeps focus. Delete, Close, Reopen, starting the planner and
their shortcuts wait for the reply. The epic goes away only when the server's list drops it. If the
connection closes first, say the epic may still be deleted.

Picking a page from a menu sends no `switch_window`. `openPlace` switches
only for `/s/` routes and closes Recent windows on the window it opens.
Up a level (`upOf`) goes to the previous crumb on a page. In a window it
goes to the nearest step above that isn't this window (a task, an epic, a
windowless workspace), else the first step's list page with it selected
(`ladder.parent`). The bar is 28px in windows and 36px on pages, with 4px
above and below the 28px controls. The page trail and actions use a 2px
focus outline offset. Window controls draw the outline inside each button
so it clears the viewport edge and the divider.

`useFit` measures the single-line trail before paint, including the page
link and separators. It reserves the current step and shares the remaining
space among tagged ancestors. Short titles keep their natural widths.
When long titles would get less than 64px each, hide the epic title first,
then the workspace title, then the task title. Keep the tags visible and
the full titles in the buttons' accessible names.

Compact window tools or page actions before dropping the last ancestor
title. If even the tags and current step would overflow, move the Tasks
layout switch into the page. With compact controls, shorten
a long current title down to 96px if that keeps an ancestor readable.

Keep the current controls mounted while remeasuring. Remember the width
of each wider row so a title change or resize that still needs compact
tools preserves focus and an open Tools menu. Page actions follow the
store's `locationFit`, so measure each `FIT` level once they show it.
Include tab dots and zoom marks when checking for changes to the trail.
When the tools do fold, move focus from the active tool to Tools and
return it on expansion. Keep each New button mounted in both sizes.
Follow the focused layout option when the switch moves.

Plain windows scroll their tabs first, leaving 112px for a long strip
so the window number clears both arrows. After refitting, reveal the
focused tab or, without tab focus, the selected one. Shorten the session
name down to 64px before shortening the pane title. The prefix
key cap keeps its room while hidden, so pressing the prefix never resizes
the bar. Shared actions `parent` (`prefix
Backspace`, not Up, which is `navigate-up`) and `location-menu` (`prefix >`,
tmux's pane menu key) go up a level and open the last step's menu. Only that
menu shows the shortcut for Up. At a page root, `parent` does nothing.
Without a step menu, `location-menu` shows one info toast and keeps focus.

The Sessions page (`SessionsView.tsx`, `lib/sessionsPage.ts`) is where
sessions went when the nav stopped listing them (E38). `/sessions/<name>`
selects that session's card, by name as `/s/<name>` (the ladder's "up"
from a session); the nav's item still opens on the session shown last, as
`rememberPageRoute` keeps only `/sessions`. A `ClickableCard` per
session holds its window buttons and, in `Thumbnails`, `WindowThumbnail`s of
up to four windows (the active one always), whose `mirror=1` sockets connect
once the previews first scroll into view and close with the page, which mounts
only while shown. Cards stretch to their row's height. The 2:1 preview area
holds a single tile, a centered pair or a two-by-two grid with a lone
third tile centered. Above four windows, `cardWindows` keeps three buttons,
including the active and selected windows, and puts the rest in the `+N`
menu (`+`). Arrow keys can reveal a button without replacing mirrors.
Window buttons keep focus where it is on mouse-down so the row and
footer hints stay put through the click. If the selection disappears,
the replacement card scrolls into view even while a confirmation owns focus.

Groups: owned sessions are System, sessions holding a
workspace's window (`Workspace.window_id`, not cleaned up) Tasks and
workspaces, the rest Yours, each in `sortSessions` order. The selection is
a window, shown by focus on its button: arrows move it (`cardBelow` keeps
the column across the groups' grids, read from the grid's computed
columns), the view taking focus back hands it to the selection, and the
page opens on the last shown session's active window. A card's menu selects
its card, and closing it, or a confirmation it opened, gives focus back to
that window unless a dialog took it. Its actions get the session's ID, and
read the session as it is now, so a confirmation follows its windows and
closes once it's gone (`usePageKeys` refocuses then as on a refusal). "Last used" is
per browser: `recordSessionUse` in `sessionMru.ts` stamps a session when it
shows and when it stops showing. Monochrome: no gradient tiles, and the
active window is the `secondary` button among `ghost` ones. Renaming from
the page keeps the route (`Overlay` follows the shown session only in a
window). The tab's remembered sessions (`oodi-last-session`,
`oodi-prev-session`) keep their IDs (`-id`), and `followRenames`
(`lib/views.ts`) renames them as each session list arrives, before it
renders, so `prefix + a` and `last-session` follow a rename made elsewhere.

The epic preview and detail route share `useEpicPage`. Keep complete groups
in oldest-first plan order for `TaskGroups` and derive the keyboard selection
and chip targets from visible rows only. Shift+Up and Shift+Down reach
headings without changing Tab between sections. With all groups folded,
mark the first heading for section focus. Record the focused task ID even
when it was selected by position. A hidden task can join its group ahead
of it without unmounting the focused button. `useFoldedGroups` uses separate
session storage keys for each epic and the main list. Keep bulk actions and
Close consent on the full membership in `useEpicActions`.

The epic page shows what runs under each task as chips (`EpicTaskRow` in
`TaskChips.tsx`, from `taskChips` in `lib/taskChips.ts`, which reads the
ladder's children). Each live workspace the task owns gets a mono chip
(`W281 oodi:task-264`) that opens its window, or its Workspaces page while it
has no window. The selected task (whether or not its section has focus, so a
click never moves a chip under the pointer) and each running one also list
the window's panes in layout order: the number as the title bar's `PaneNumber`
badge (always gray), the task's role for the pane (else its title), and an
agent's state (`AGENT_SHAPE`). Only the name truncates. A pane chip selects
the pane (`onGoToPane`). `workspaceChipLabel` and `paneChipLabel` give each
chip its accessible name and tooltip, such as “Switch to pane 1 — Implementer
(working)”. Pane tooltips open below, clear of the workspace's chip. Chips
wrap, so a tooltip can cover the next one: these ignore the pointer
(`data-epic-chip-tip` in `index.css`), where Astryx's own stay open under it.
Taps go there without a tooltip. A task without a live workspace has no
chips. The row drops its repository and branch when a chip's window name
already says them. Its age ends the title's line, as in rows without chips. When the chips wrap,
`TaskListRow` makes the end content's boxes `display: contents`, so the age
stays there and the chips take the next line. In
the tasks section, Left and Right move focus along the selected row (its own
button, then its chips), and Enter on a chip presses it (`epic-task-chip`).

Rows link to related pages with `tasks/References.tsx`: a task's epic, a
workspace's task or planned epic, and an epic's Needs you count. A `ListItem`
with `onClick` renders its label and description inside a button, so links go
in `endContent`. In lists, `referenceKeys` moves along the row with Left and
Right and follows a focused link with Enter. A task link never runs a
workspace's Open.

Following one calls `PageKeysHost.remember`, which keeps the filter, the
cursor or selected task, and the focused control for that history entry
(`lib/pageReturn.ts`), with the number of finished tasks shown. Use
`useRemember` on other links between details. Modified clicks leave the page alone.

Back and Forward restore the entry on every visit. Keep up to 50 reference
origins in the signed-in tab, keyed by the router's location key. Reload or
a member change clears them along with unfinished New forms. Only a traversal
to a remembered entry reinitializes the list. Update its record as the user
edits it. Restore focus once after the query renders, matching the section,
row ID and link destination. If the link disappears, Enter on the restored
row opens that row even when a different detail is selected.

If a focused reference loses its whole row, hand focus to the list filter.
When its selected detail also disappears, replace the detail URL with the
list URL. Carry only the lookup key in router state (`pageReturnKey`) so the
next visit can still find the record. Moving from the task filter into
the already previewed row focuses it without replacing the URL.

An epic's count comes from `needsYouByEpic`, over the same items as Needs you
with the filter `E<id>`: its tasks and its planner's request. An `E` number
matches only the epic, so the two agree. The count opens
`/needs-you?filter=E<id>` as a list with its own folds (`TaskQuery.link`),
so the remembered layout and folds hide nothing and stay as they were. Its
details keep the parameter. An address without it brings the user's own filter
back. Editing the filter or switching the layout makes it theirs.

In team mode, `AccountMenu` (avatar and account menu) tops the side nav, in
`SideNav`'s `header` slot. Without room for the list it moves into the
scroller above it (`pinTop`), which measures the two together; the drawer
keeps it beside its close button. `useTeamMe` reads who is signed in from the store;
`useSyncTeamMe`, run only by `AppFrame`, refetches it on each `members`
message. Draw members with `MemberAvatar`, which shows the photo whose version
that message gave (`memberPhotos`), else initials. Initials use the theme's
accent and its ink, which `astryx-theme.ts` keeps readable in every palette.
Long names and emails scroll within the menu's details, so its items stay in
view in short windows. The items have IDs, so a live role change doesn't
remount the focused one; if Members goes while focused, the first item takes
over.

In `AppFrame`, changing the page, resizing the window or toggling the
sidebar reveals the selected link. Give a focused Recent link priority
during resize so it stays visible across drawer column changes.
Keep following the selected link as the account and the
status move in or out of the scroller. Scroll padding clears both fades. Scrolling
away suspends tracking through background changes.
Scrolling the link fully back into view resumes it.
Compare only the observed sizes to distinguish reflow from manual scrolling.
A reconnect indicator below the link can change the scroll height alone.

Needs you, Workspaces and Live agents use `paneOwner` on visible snapshots.
Task ownership follows `ownsAgentPane` through merged cleanup. Only the
planner pane gets the epic label in an adopted workspace. A sibling shell
keeps its workspace number. Show task status independently of pane requests.
Use the shared pane navigation to uncover a blocked chat or terminal.
Workspace rows and details read agent status without mounting extra mirrors.
A workspace can launch its agent in the original shell pane. Check agent
and task roles before falling back to Shell. Derive the panel heading and
activity summary from the same role through promotion and release.
When resolving a request removes the focused Open button, restore focus
to the detail section.

Live agents filters the urgency-ordered list by shown pane IDs before packing
tiles. Keep mirrors keyed by pane through reorders. DOM moves can reset
native scrollback, so restore the live bottom in a layout effect when the
shown order changes. After regrouping, restore the same control (eye or
open pane) even on an unselected row. Fall back to the selection, then the
view. Reveal the title if a selected tile exceeds its viewport.

Live agents uses `useSelectedRowInView` on the desktop sidebar or the
narrow list above the mirrors. The session selector scrolls with the rows.
It sets `placement="below"` so its open menu follows the trigger when a
notification's row changes. Astryx's default overlay measures its position
on opening and doesn't track the trigger.
Showing a mirror or shrinking the list keeps a visible selection in view.
Scrolling away by hand lasts through unrelated updates. `select` gets a
constant index because other agents changing state reorder the list; a new
row element is a new selection. Digits and list
or tile arrows reveal the selection even at a boundary. Move focus with
the selection only if a row already has focus, with `preventScroll` so
only the list scrolls.

Live agents tiles share one mirror scale (`pack` in `PagesView.tsx`).
Packing reserves at least `MIN_TILE_W` (96 px) per card for the number,
state and menu. A larger minimum forces narrow areas into extra rows.
After packing, `widen` reserves the widest cards first and divides the
remaining width evenly among narrower cards up to `READABLE_TILE_W`
(240 px). This keeps the packed rows, scale and 84 px chrome (`CHROME_H`).
Center the mirror in its card and cap its width at the scaled terminal
width plus both 8 px insets. This lets a tall terminal use the available
height even when its scaled width is smaller than the insets.

Live agents tiles below 400 px wide put their actions in a menu. Below
208 px omit the age so the state badge fits. Below 144 px give the first
row to the number and pane name (session name for an unnamed agent).
Show the state as plain text beside the 28 px menu. Check the badge's
inner label for clipping as well as the wrapper. Wait for a fitted split
before leaving the window and a visible mirror before measuring the tile.

Track focus inside the tile area and clear it on blur. If repacking removes
the focused control and leaves focus on `<body>`, focus the visible Live
agents page so Space and i still work on the selected agent. Leave surviving
controls, portaled menus, dialogs and chats alone.

Tasks, Needs you, Epics and Workspaces show a centered empty state when
the underlying collection is empty. When a nonempty collection has no
matches, `FilterMiss` offers **Clear filter** and returns focus to the field.
Keep explicit details beside the results. On desktop, keep the Epics and
Workspaces filter column fixed and use the available detail pane for a miss.
Folding all Tasks groups keeps the list width. Switching layouts from the
compact toolbar returns focus to the page. Only advertise Tab to results
when it can focus a row. For Needs you, count both tasks and standalone agents before
filtering and check both result lists afterward.

Tasks and Needs you keep one full-width field above the list or timeline,
with the same padding and spacing as Epics and Workspaces. On wide screens
keep it above a Timeline detail too. The layout switch stays in the location
bar when it fits and otherwise goes above the field. A List miss uses the
free detail pane so the field keeps its width. A phone detail hides the
field and its shortcuts. Escape returns with the query intact.

Editing a linked Needs you query can restore the saved Timeline and
replace the focused input. Restore focus and selection in the same
commit so the next keystroke goes to the new field.

On narrow screens an empty List keeps the toolbar while the query is
active or the field is focused. Deleting the last character keeps the field editable until blur.
Escape and the clear button collapse the empty toolbar immediately.
When resizing moves the toolbar, keep the focused layout option or filter
and its selection direction. The location bar portal can mount one render
later. Restore focus only if it fell to the body. If the focused section
disappears without a replacement, return focus to the page for shortcuts.
Timeline always keeps the layout switch.

Needs you and its badge use `needsYouItems` for the same unfiltered set.
Count a task once if `waitsOnUser` matches or any of its agents is blocked.
Keep its usual group even when a previous step asks during review or checks.
`ownsAgentPane` includes merged tasks through cleanup. The chat restriction
in `taskAgentPane` ends at merge, matching the server.
Count each remaining blocked pane once.
The separate group below the task list or timeline uses the visible
session snapshot, including shared team panes. Resolve a workspace by
window and an epic planner by its agent pane. A `T` number filters out
agent rows. Bare numbers can match session names and questions.
Agents have their own focus section and open the pane directly. Uncover
the chat or terminal in this tab. Hide the shared native editor only for
a terminal request, since the chat already appears over it.
Keep task actions inactive while an agent row has focus.

A selected task that leaves Needs you hands the selection to its neighbor
(`TasksView`), or, while its agent had focus or for a link to one that doesn't
need you, moves its route to Tasks. On short windows the shared status
scrolls with the nav body instead of staying above the footer icons. `useKeybindings` runs in `App.tsx` for this tab's last session. Keys
after the prefix differ between pages and windows: on pages, `ClientConfig.page_binds`, the
whole table the server resolves (`resolve_page_binds`: `[page-keys]`,
then `[keys]`' shared actions, over `PAGE_BINDS` and shared defaults);
an armed prefix there takes any key, a miss toasts and never leaves the page,
and the digit window-select is windows'. Key help (`KeysDialog`, a Pages and a Windows tab, the
current one first), the key overlay's labels, and the palette's keys use the
current place's table (`viewBinds` in `lib/viewKeys.ts`). Membership is separate from keys
(`shared_actions`, `page_actions`, `lib/viewKeys.ts`): `runAction` runs
other actions (as from the palette) after leaving the page with `showLastWindow`,
which navigates in `flushSync` (the router runs without transitions) so
they find their panes shown. `start-view` picks what `/` opens: `window`
(the last window) or `page` (the last page).

Epics and Workspaces keep the filter text while moving between the list
and detail. `usePageFocus` in `hooks/usePageKeys.tsx` checks the active
element after rendering because removing a focused section can skip blur.
Dialogs keep their opening section. On narrow screens, opening a result
removes the list and hands the keyboard to the page. Down selects the next
match, Enter focuses the detail and Escape returns to the filtered list.
Only the visible list offers Escape to clear the filter. On desktop, Down
or Tab from the filter focuses the matching row. Switching pages resets
these filters. `PagesView` restores focus after route changes only if
the browser lost it.

Page sections draw a 2px focus outline 6px outside the section. Keep
8px clear in the gutter. The epic tab panel scrolls with the details, so
both the stacked grid and the side-by-side details column extend into
that gutter with matching negative margins and padding. Clip the epic
vertically while the detail itself has focus so scrolling rows stay clear
of its outline. Usage focuses the scroller so Page Down and Home work.
Its parent draws the ring around the content. Clip the full-width
table dividers only while that ring shows. Charts reserve 4px of
scroll margin for their own outlines.

The file browser has a separate `fileStore` for directory/search/Git selection
state. In Files, the preview, Enter and Ctrl+Enter use the focused row from
`listedEntries`. Without a match, both keys leave the filter open and the
preview neutral. Escape restores the entry focused when filtering started.
With a match, Escape keeps it selected in the full list. An empty filter
result leaves only Escape in the footer. Empty file and content searches
also show Tab to switch modes. Show navigation when rows return and
row actions when a row has focus.

Keep the last successful listing and its preview on a failed folder change.
Name the attempted folder and the retained path beside **Retry**. Keep
both path endings visible on short screens. Return focus to the list for
shortcuts that remove **Retry**. On an initial failure there is no
listing to label or filter. Send Home as the requested path `~` so the
server resolves it. Ignore late listing and preview replies.
Clear search rows when the query, mode or root changes, including
targets for Enter and the preview. A partial content search keeps the same
row actions as a complete one. Keep the warning above the scroll area
even when there are no matches in readable files. Center misses and wrap
long queries inside the column. After a file socket disconnect, keep the
query and rerun the current search on reconnect.

Video and raster image previews shrink to fit the panel in split and maximized
views while keeping their aspect ratio. Their wrappers need `min-h-0 min-w-0`
so the media's natural size can't force the panel to clip it.

The file browser can mutate files, so changes to its WebSocket protocol or path
handling must be reviewed with `ws/files.rs`, `fs_ops.rs`, and
`frontend/src/protocol/file-messages.ts` together.

In Git history, the summary and metadata inherit `text-on-accent` from the selected row.
Size and weight distinguish the summary from the wrapping metadata. HEAD
reverses the accent pair. Branch, remote, and tag labels keep their semantic
text colors on `bg-body` while selected. The graph has its own `bg-surface`
so the lane colors and HEAD ring stay visible across the selection.
`git-contrast-browser-test.ts` checks the text against each label's composited
background as the selection moves off HEAD and back.

## Unfinished New forms

Each form of the New dialog holds its values in one object through
`useKeptForm` (`tasks/newForm.tsx`), over the pure rules in `lib/keptForm.ts`
(`kept-form.test.ts`). A new field belongs in that object, not in a state of
its own, or it won't be restored or discarded.

- **Unfinished** means the values differ from the defaults the form started
  from. Each opening has a number. On a new one, an untouched form starts over
  with the opening's defaults and an unfinished one stays.
- Escape, Close, a click outside, and leaving the pages all keep the values.
  Discard asks, then resets one form to the current opening's defaults.
- An entry point's epic, report, or repository is a preset for the form it
  opens. If an unfinished form doesn't match a preset it hasn't seen, it shows
  `PresetConflict` and can't be submitted until the user chooses. It applies to
  the requested form only.
- Success resets the form only if its values are still the submitted ones, so a
  late reply never clears newer edits. It closes and navigates only within the
  opening it was submitted in.
- A failed submission keeps its values and inline error, also in a form
  submitted as it opened (`held`). `useFailureNotice` decides as the reply
  arrives whether the user needs telling. A form in view, also under the
  connection dialog, has only its error. Otherwise one notification names the
  form, with no input or server text. Showing the form again dismisses it.
  Once the form unmounts (sign-out, another member), replies tell nobody.
- The values live in React state only. `sessionStorage` would be copied to
  duplicated tabs and outlive a sign-out. `NewDialog` remounts the forms when
  `teamMe` becomes another member, as a reconnect can sign the page in as
  someone else without a reload.

`NewTaskDialog`, which edits saved drafts and promotes workspaces, shares the
task form without `onDiscard`, so it starts from its task or workspace on each
opening and has **Cancel**. `new-dialog-browser-test.ts` covers all of this,
and `team-browser-test.ts` the change of member.
