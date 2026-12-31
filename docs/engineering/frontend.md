# Frontend

## Building a screen

Start with the [design system](design-system.md). The [gallery](design-system.md#component-gallery)
shows the available components and their states. Use `src/ui/` for appearance,
including text roles, control variants, keyboard focus, and disabled states.
Compose them with layout utilities in the screen. Add a missing variant
alongside its component and examples. Run `just lint-frontend` and the gallery
and screen browser tests.

Check both pointer types. A narrow mouse window keeps the computer UI.
A narrow touchscreen gets [phone places](#phones). Keep each terminal and
its socket mounted across navigation, size changes, and theme previews.

### Choose the interaction

| Intent | Use |
| --- | --- |
| Navigate to a page | `Link to` in a sentence, `ButtonLink` beside actions |
| Open an external URL | `Link href`, with `bare` to preserve a Markdown label |
| Act on a name in place | `ActionLink` |
| Open a row with its own controls | `ListRow` with separate `actions` |
| Explain a field | `tip` for optional details, `description` for essential instructions |
| Report progress or an empty result | `LoadingText` or `EmptyState` with a specific title |

Use a component's own prop types. Keep the accessible name stable when the
action starts. Buttons marked `disabled` stay focusable and ignore presses.
Keep handlers on the button so a press on a nested icon takes the same path
as Enter. Let [popups and dialogs](design-system.md#popups-and-layers)
handle Escape before page shortcuts. Verify where focus returns after each
level closes, including when a menu item opens a dialog.

## Theme and contrast

`OodiTheme` applies `ui/tokens.ts` to the document from the resolved terminal
palette and font, including during Settings previews. The app and portaled
controls share these variables. Use `ui/theme.css` for their utilities.
Set text with a role such as `Text variant="supporting"` so it follows
[system text sizing](design-system.md#tokens). Use `mono` for identifiers.
Allow labels to wrap or truncate with an accessible full name. Check that
larger text leaves the actions reachable. Controls have 4px corners and
panels 6px. Terminal panes stay square.

`useFontLoader` checks both terminal font weights. Navigation can cancel a
download, which rejects `document.fonts.load` in WebKit. Leave fallback to
the browser on rejection. Show the missing-font warning only when both
lookups return no faces and the font is absent locally.

Text needs 4.5:1 and essential icons and control edges 3:1 on every fill they are
drawn on, also hovered and pressed. `colorTokens` moves each palette color
toward black or white until it passes, or as far as helps, so a color that
already reads stays as it is. When text goes on a new kind of fill, add the fill
there and to `tokens.test.ts`, which checks all bundled schemes:

- Secondary text passes on surfaces, also hovered and pressed, and on a neutral
  fill at rest. Controls with a neutral fill (key caps, filled selectors) use
  the primary color instead.
- A hue's text (`--color-text-green`) passes in rows and on its own tint
  (badges, tokens). Green and red also pass on a diff row's 15% tint of
  themselves.
- Selected list rows have their own text colors (`--on-selected-text-*`).
- On an accent row, such as the focused file, everything is `text-on-accent` at
  full opacity. Don't use opacity to make text quieter.
- The disabled color is only for what can't be used. An option that is off says
  so ("wrap: off").

## Windows and navigation

Go to and Commands highlight the field's active descendant with a rounded
tinted background. A stationary pointer leaves a separate hover treatment
on the row under it as the keyboard moves the highlight.
`oodi pick` keeps a 3px inset line on the current row.
Both palettes and the picker use an inset outline in forced colors.
In multi-pick, checkmarks still show which values Enter returns.
Recent windows keeps the shortcut outside the `session:window` label and
truncates the two names independently.

A window's panes are flush and square. `PANE_GAP` (`state/layout.ts`) is the 1px
between them, filled by each pane's `PANE_HAIRLINE`, and the outer ones meet the
bars. Dimming the others marks the active pane, which has no line of its own.
A zoomed pane has a 2px magenta line along its top (`[data-zoom-line]` in
`SessionPane`), drawn over the pane and its surfaces so that it never moves or
resizes their content. The status bar underlines the current window in gray
(`--btm-tab-line`), the text color toward the background at 3:1 on the bars at
either toolbar opacity, hovered and pressed (`activeLineColor` in
`ui/tokens.ts`), not the accent. The desktop location bar shows it on a solid
block. `WindowThumbnail` frames the active pane in the same gray (3:1 on
dialogs too). With `activeIndicator="dim"`, as in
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

## Dialogs and actions

Dialogs take a size class from `lib/dialogSize.ts` (S 420px, M 640px, L 960px,
XL `min(1440px, 94vw)` × 88dvh; `fixed` keeps tabbed ones one height), and
fill the screen on narrow ones. The command palette keeps a fixed 480px
height, capped by the visual viewport (`--btm-viewport-height`) less 2rem and
centered in it, so its input stays put and the results scroll.
The footer shows navigation, cycling, and run hints only when a command
matches. Escape always closes the palette. Go to uses the same `Palette`
(`src/ui/`) at a wider size. Both put the close hint at the end of the row.
`Badge` is for what the user should notice or act on, in semantic colors
(warnings, errors, "needs you", ready to review), for category tags in
non-semantic ones (`blue` for an epic's number or the Admin role), and for
window counts. Other states and metadata are supporting `Text`. A badge
that says what its group heading or page already says is left out: no Draft
under Drafts, no Blocked under Blocked, no Queued under Queued, and no epic number on that epic's
page. A task's details keep them.
Dialog titles say what the dialog does in words ("Rename session"), not the
action's name (`rename-session`): `PROMPT_TITLES` titles prompts by action.
Empty states say what is empty and why, name the query that found nothing,
and say what to do next where there is something to do (`KeyCap` for its key).
A list row with its own controls (an epic's doc rows) isn't clickable as a
whole: its name is an `ActionLink` that opens it, so no control nests in another.
**New task** stays a primary button beside a page's own primary action
(**Start**, **Accept**, **Start all**).
Every action that destroys something asks first, from the palette and bound
keys too. Confirmations name their action in the title and the button
("Kill pane?", "Kill pane"), with the consequences in the description.
Confirming acts on the ID of what the dialog named, not on what is active by
then.

## Loading and recovery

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

`LoadingText` announces the text once and hides the spinner from screen
readers. An error in its place has no spinner (`loading={false}`), and the
nav's rail has only the spinner (`compact`). Session and task terminals
share `TerminalCover`. After a second it shows the large indicator above
the message on a backdrop over the last screen. Errors appear immediately.

Show one spinner per wait. A `data-loading-header` hides and pauses its
spinner in place while a body spinner intersects the viewport
(`data-in-view` in `index.css`). Until the first observation, give the
body the spinner so two don't flash together. Folding a group or scrolling
the last running call out of view brings the header spinner back.
While Files or Git loads its list, the preview beside it is empty; it has the
spinner only where it hides the list. Until the process viewer's first snapshot,
its list says "Loading processes" and the header has no count. That spinner sits
below the list's scroll area: inside it, WebKit stopped taking taps in the viewer
later on (`mobile-browser-test.ts`).
Other loading indicators use `Spinner` with a `label`.
Spinner's `animate-dots` and the text caret's `animate-caret` stop for reduced motion and for
`data-no-animations` on the root, set by `OodiTheme` when animations are off.
Spinner draws one frame per dot around the ring with the meter's paths,
then steps one grid at a time inside a clipped SVG. An intersection observer
stops offscreen spinners. The browser handles background tabs.

A hidden pane can still intersect the viewport. Use `surfaceStyle` for new
pane surfaces so hiding one also sets `--spinner-play-state: paused` for
its descendants. `components/panes.css` does the same for a covered terminal
and for the pane stage behind Recent windows. Keep this scoped to hidden
containers. A visible form can be inert while submitting.

A `Spinner` is only for loading, fetching, and submitting. The Health tab has
one for all its checks, whose rows say "Checking…".

## Navigation and status

`SidebarLimits` sits directly above the footer icons. It shares
[plan limits](agents.md#plan-limits) with Usage. Each agent links to Usage
and shows every limit with positive usage. A partial meter keeps at least
one step from either endpoint, a column when expanded and half a dot on the
rail. Short labels use `<1%` and `>99%` when rounding would imply zero or
full usage. Empty groups take no space.
The worst visible severity sets the agent icon and corner sign. Each type
icon and percentage uses its own severity. The tooltip includes unused
limits and resets. It shows the last read time after seven minutes to
allow for the five-minute refresh and retries. Usage shows it after three
minutes. Touch goes straight to Usage.

The expanded sidebar and drawer stack two-dot bars. The rail stacks
eight-dot meters under each agent. Up to 759px high the expanded desktop
sidebar shows the highest percentage per agent in one row. Where they
stay pinned, stacked limits use the available height, reserving at least
120px for navigation. Overflow fades at the edges like the navigation list.
The rail hides the scrollbar. Up to 603px high (731px on touchscreens), the
rail's limits scroll with the pages, as they stack with the footer icons.

The Resources item is the only place outside its page for the server's
readings. While memory pressure is warning or critical, its icon gets the
color and a `CornerSign`, a triangle or an octagon, and its name and tooltip
say the level. Normal, unknown and stale pressure show nothing, and swap alone
never does. `useMemoryPressure` renders the nav only when the level changes.

`useSysStats` keeps one `/ws/sysstat` socket and the last minute of network
samples for all readers outside React. The nav reads it on every page, so the
history fills while Resources is closed. With no reader, as with the drawer
closed in a narrow window, the socket closes. Phones have no nav and never
open it.

Up to 759px high, the page links of the expanded sidebar use `NavItem`'s small
size. Recent keeps its 32px rows.
On touchscreens every row has 44px of its own, and so do the rail's icons,
so it scrolls sooner.
Inset dividers separate the expanded desktop navigation groups and the status
below them. Recent renders its own only when present. `FrameStatus` takes no
room, not even for its divider, without plan limits or a reconnect.
When the space above pinned status is too short for all seven
Recent links, navigation uses 6px around its dividers and removes row gaps.
Up to 759px high the scroll fade shortens to 8px. At 600px high,
six full Recent rows fit above the fade, four with a pinned account or plan
limits. In drawers at least 600px wide and at most 500px high, pages and
Recent share a scroller in two columns.
Below 480px high the drawer uses small navigation items above Recent so
the selected link fits alongside Recent.
The drawer closes when the window gets too wide for it.
The drawer enables the tooltips of its footer and plan limits on a pointer
press, pointer movement or keypress. Opening under a stationary pointer leaves
them closed.

Icon buttons have a tooltip, with the key if one does the same (`Close (Esc)`),
except the phone controls. A button shows `loading` while its own request runs,
which keeps its width and focus and ignores presses. `disabled` is for other
reasons, including a request another button sent (**Clean up** and **Clean up
anyway** in `WorkspacesView`, or a task's other **Remove review** buttons). A
`Selector` needs both, as loading alone still lets it open. **Clean up stale**
loads until its whole batch is done, which `cleaningUpStale` in the store keeps
while the page is closed.

Use `focus-ring` for keyboard focus. Use `focus-ring-inset` where a scroller
or a list would clip the outline. `ListRow` handles this itself. Timeline
row titles use `.btm-focus-ring` in `index.css` to put the ring at the edge.
The [Timeline](design-system.md#components) buttons get their focus ring
from `ui/Timeline.tsx`. Both task views share this component and supply the
time scale, day boundaries and segment details.

The mark's SVG masters are in `extras/brand` (`favicon.svg`,
`app-icon-light.svg`, `app-icon-dark.svg`, `mark.svg` in `currentColor`);
`just icons` renders the favicons, web app icons, and desktop icons from them.
The light app icon is the default. The dark one is only for uploads: it renders
to `app-icon-dark.png` and, without its background, `mark-white.png`.

Task, epic and agent states use the [still shapes](design-system.md#components)
in `ui/StateDot.tsx`. Keep both the marks and their labels still, including
blocked agents, window alerts and the Needs you heading. Use a `Spinner` for an
individual running operation. A finished or idle agent has a ring. Background
work that resumes on its own has a dashed ring. A blocked agent has an
amber exclamation mark. Agent and chat tokens pass `shape`. A chat paused until
automatic resumption uses the dashed ring. A call awaiting permission
keeps its clock. The request card carries the exclamation mark.

Keep `taskGroup` for sorting and counting. `taskState` gives an individual
failure a red cross and its own label while the group stays Needs you.
Use `taskFailed` for the mark, banner and phone problem card. Failures are
`error`, `agent_error`, `checks_failed`, `conflicts`, `agent_exited`,
`pane_closed` and `missing`, plus `merge_failed` readiness when there is no
attention reason. Other Needs you rows show the exclamation mark. Omit
the stage icon throughout this group, including for draft pull requests.
A merged task has a ring during cleanup unless it needs attention.
On phones, `taskRowState` prioritizes a live agent request. The finished
entry in Now still shows delivery. Both step lists use `stepShape`
for current work, planned steps and past results. A failed check keeps its
cross through a retry. Once the forge confirms a merge, its step stays
Done. The step distinguishes cleanup in progress from blocked cleanup.
Keep the error and retry action on the task and the worktree path in Details.

Use the dot's `label` only when the accompanying text doesn't name the
state. Recent rows in the nav end their names with the state and omit
the dot. Draft, Blocked and Queued badges use the dashed ring as their `icon`.
Epics show their mark beside the status.

A choice that a button applies later is a `Checkbox`, as in **Start planner**.
Use a `Switch` for what applies at once. Two options with short labels are a
`SegmentedControl`. Options can't have descriptions, so explain them in the
field's `tip`. Segment labels truncate when they lack room.
`expectSegmentsFit` checks them in a browser test at phone width. Two long
labels stay a `Selector`.

Body text and headings use Geist Sans. The code role and `KeyCap` use the
configured terminal font. Use `mono` on text components or `.btm-mono` on a
group of identifiers. It sets the terminal weight and tabular numerals.
It covers the narrow status bar, plan limits, pane titles,
file browser, process viewer, Neovim surface, command palette labels, and
session/window names; prose, labels, and descriptions stay sans.

Terminal geometry, live mirrors, and file previews retain specialized rendering.
UI navigation must preserve terminal and socket lifetimes.

## Input and layout by device

Tablets (`(pointer: coarse)`, `lib/touch.ts`, as wterm decides, without phones) get
`MobileKeyBar` in the footer. It and the location bar are 44px high, as its
scroll area and the screen's edge cut off `touch-target`. Phones have
[a row of keys](#phones) instead. The keys of both go through
`PaneTerminal.pressKey`, a synthetic keydown on wterm's textarea, so
keybindings and wterm's encoding (kitty protocol, cursor modes) apply, or to
Neovim's input when it has focus; taps
prevent `mousedown`, not `pointerdown` (which cancels a tap's click in WebKit),
to keep the keyboard open. They go to a focused text field (pane search)
instead (`lib/touchKeys.ts`). The bar also has a key to hide an editor covering
the active pane, since VS Code ignores synthetic keys. Armed Ctrl, Alt, or prefix
(`useArmedKeys`) apply to the next single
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

On narrow screens and phones (`useOnePane`), `filledBy` gives the whole window
to the server's `zoomed_pane` or, in an unzoomed split, to the active pane.
On a narrow desktop the active pane has no line (`rect.raised === 'narrow'`).
Only a server zoom draws the magenta line and adds ⛶ to the window tab in
either bar. Phones omit the line on terminals and keep it on surfaces in a split.
On narrow screens the status bar's Tools menu lists
the others. Phones have the pane map and Go to. `useVisualViewport`
sizes `#root` to the visual viewport, since iOS doesn't resize the layout for the
keyboard. `#root` and `AppShell` also stop at the page's own height: as a phone
turns, the property is a layout late, and WebKit would clamp a chat to it. Swipes in
alternate-screen or mouse-tracking programs become wheel events. Below 768px,
the status bar's session button opens the side nav drawer (no location bar), its
tools are one menu, and the file browser
and process viewer are fullscreen, showing a list or, after a tap, the
preview or details. Footer key hints everywhere type their key when tapped
(`usePressHint`); on touch screens, filters type into an input and a tap on a
Go to result opens it.

Processes and desktop Files and Git share `ViewerHints`. The row reserves
room for **All keys** and close. A resize observer hides whole hints from
the end of the left group. Each view lists the first key of each priority
hint in order. Only enabled hints from the groups appear there. Pressing
`?` toggles the grouped list above the row, including unavailable actions.
The groups scroll within 45% of the viewer. `scrollViewerHints` handles
Page Up and Page Down when the groups overflow, leaving focus and the
arrow keys with the viewer. Keep the hints out of live regions
since hints change as the selection moves. Handle `?` after prompts and
outside filters and searches so fields can still type it. Files and Git
keep `TouchActions` on touchscreens.

### Phones

On a narrow or short touchscreen (`PHONE_QUERY`), show one place at a time.
Keep desktop navigation, location and status bars out of the phone frame.
Tablets outside that query and narrow mouse windows keep the computer layout.
Make the place and its state clear at a glance. Every button has to earn its space.

| Root | Address | Contents |
| --- | --- | --- |
| Now | `/` | Needs you, Running, Finished since the last look |
| Agents | `/live` | All live agents, grouped by state |
| Work | `/epics`, `/tasks`, `/workspaces` | One list at a time, including finished work |
| Terminals | `/terminals` | Sessions, windows and their splits |
| Find | `/find` | Recent places, search and browsing by kind |

Work and Terminals are full list pages. Agents shares its data with Live agents
on a computer. Phones can select existing panes and show one at a time.
Leave splitting and closing panes, editors, the browser, Files and Git,
processes, the timeline, Recent windows, palettes, key bindings and their
settings (`COMPUTER_SETTINGS`) to computers and tablets.

`Screen` in `src/ui/` frames a window in `App.tsx` or a page selected by
`PhonePlace` in `components/phone/`.

- **The place** (`Place`) wraps and is never cut off. `lib/phonePlaces.ts` words
  it: a window belongs to its task or its epic's planner, and one of neither is
  "Session homelab, window main". `phone-frame-browser-test.ts` measures every
  word at 390 and 320px and on its side.
- **The bar** has tabs on Now, Agents, Work, Terminals and Find. Inside a place it has
  **Back**, named after where it goes, **Go to** and at most one main action.
  Back wraps its destination in the space left by the other buttons. It shows
  just the chevron in the chat composer, when less than 6rem remains or
  when the name would take more than two lines.
  Back and Next keep the full destination in their accessible names.
  More has only Back. A full-screen dialog has its own bar.
  Every control in the frame measures at least 44px in both directions.
  Tabs and Find's kind buttons wrap when larger text needs more room.
- **On its side** (the `sideways` variant) the place and the bar are a column
  beside the content. The content then ends above the home indicator too. It stays
  a grid either way: changing `display` makes WebKit forget the scroll positions inside. Don't use `orientation`, which beside
  Android's keyboard is landscape in portrait too.
- **The keyboard** (`ui/keyboard.ts`). `useVisualViewport` feeds `KeyboardMeter`,
  as iOS shrinks only the visual viewport and Android the page too
  (`resizes-content`). While it is open, `Place` keeps the number, title and
  state, and the bar gives way: to `KeyRow` in a terminal, to nothing beside a text
  field. A turn isn't a keyboard, though it changes the height as well. Until the
  height settles, the meter goes by the last height without a field or, if the
  focus stays, by the old width, and ignores the square a turning phone is for a moment.

**Tabs.** `PhoneTabs` replaces the root entry through the router in `lib/steps.ts`.
The trail records the new path at the same index. A root has no `placesAbove`
to seed on reload. A row pushes a place, so Back names the tab that opened it.
Each root keeps its first key in the entry's `tabKeys` by pathname for
`useKept` and `useKeptScroll`. Levels still use the current router key.
Changing tabs keeps each page's state while the app runs. Reload keeps the
address and trail and starts fresh page state. Back from a root leaves it.

**New.** Each root's **+** opens `NewSheet`. Put the current Work kind
first, chat first on Agents when available, session first on Terminals,
and task first on Now and Find. New chat uses the last session. New window
lists the sessions to choose from. `PhoneNew` keeps the New forms mounted
through a turn. Creating a task closes the form on its original page.
A new epic or workspace opens its page. For a new session, window or chat,
keep the trigger busy until `openNewPane` has both the response and the pane
snapshot. Only navigate if the original place is still open.

**Go to.** The bar, the chat composer and the window or agent name open
the same sheet. It replaces the old window menu. Keep the sheet
in `PhoneDialogs`. It closes with its place and takes no history entry.
Renaming a window or session replaces its address. Keep the sheet open
when the window ID stays the same. Use that ID to build the sheet too,
so a row keeps focus while the address catches up with a rename.
Hide it outside the phone layout so
it can return after a turn that briefly matches a tablet.
The title gets focus on open. Dismissal returns focus to the trigger.
When opening a window, focus its heading unless a field or terminal still
has the keyboard, as can happen during rotation.

`lib/phoneGoTo.ts` uses `Ladder.path` and `Ladder.siblings`. A report or
Changes includes its task above it. An epic's doc includes both the epic
and Docs. A window belongs to its task or its workspace page. A session
would open the same window, so use its name above its other plain windows.
Show up to four neighbors, then four recent places outside the path and
the displayed neighbors. Count a task's workspace visited on a computer
as the task before removing duplicates. Keep only unfinished tasks of the same epic for
a task or its window. Put tasks that need you first, then running tasks,
then the rest. Within each group show the nearest in the epic's plan first.
Hold the rows still through a press and check the live ID on release.
Terminals includes every window, even those outside the short lists.

The tabs stay below the scroller. `useSwitchRoot` uses `Trail.stepsBackTo`
to find the nearest root. Wait for that entry through `steps.after` before
reading its tab keys and last Work list. Replace it as for a regular tab
switch. Back then leaves the root.

**Agents.** `PhoneAgents` at `/live` lists the same `agentPanes` as Live agents.
Use `groupAgents` for urgency and time order and `paneOwner` for the title.
Check that the pane still has an agent on release. Wait for tasks, epics and
workspaces on first load and retain the last complete list during reconnect.
Include the team member's name in the row when available.
Both **+** and the empty page offer chat first. Keep the output toggle in
`oodi-phone-agent-output`.
Reserve three lines so a capture arriving above a press cannot shift it.
Only working rows in view read captures, every five seconds through
`useLastLines`. Stop when hidden, covered by a level or disconnected.
No terminal or mirror is needed.

Subscribe to a blocked chat with `useChat`. Show its oldest request and
the number behind it. `AgentRow` offers only a short permission or one
single-select question with options. Include the entire prompt, detail,
labels and descriptions. Count a repeated first line only once with
`permissionTitle`. Allow four choices so Codex can offer all its command
and file approval options. Limit labels to 40 characters and the request
to 140 characters and three explicit lines. Open the pane for everything else, including
write-ins and terminal requests. Hold both the list and the displayed
request through a press with `useStill`. A chat view mutates in place,
so save the request itself. Wait half a second from display and recheck
the pane, both connections and the oldest pending occurrence on release.
A request ID can be reused. Restart the half-second wait when the order
of Needs you changes or a row resizes. An answer from another client can
move a different agent's button under the next tap. Give each occurrence
its own buttons. Ignore held keys and presses begun while disabled.

**Work.** `PhoneWork` shows one list at a time. `useSwitchRoot` replaces the
entry for a kind just as for a tab. The first visit opens Epics. The Work
tab returns to the last list (`workPath`), with a separate repository, status,
batch limit and scroll position for each path. Only a replacement from the
kind control sets `focusKind` to focus the checked radio. Tabs, links and
Back focus the heading. These paths also belong to the wide pages, so keep
them out of `isPhonePlace`.

Offer the repositories in that list across both states. For choices and
counts, use a workspace's `repo_root` for every item with the same submitted
`repo`. Keep the submitted path or URL when no workspace has resolved it.
Count open and finished items within the chosen repository. Show the only nonempty state
as a count. Closed epics and cleaned up workspaces are finished.
An epic's progress counts its tasks across repositories. Work and the
epic page share `phoneTaskLists`. On Work, drafts that can start lead
**Not started**, followed by other drafts, blocked and queued tasks.
A startable draft has a request, a valid profile if named, met dependencies
and either an open epic or no epic.
Check dependencies against all tasks. Hold the snapshot through the press
with `useStill` and check `startable` again on release. Show finished tasks
and cleaned up workspaces in batches of `FINISHED_BATCH`. Sort tasks by
latest finish and workspaces by newest ID.

**Terminals.** `PhoneTerminals` at `/terminals` lists sessions in last-used order.
Wait for `workspacesLoaded` before grouping windows. On reconnect, the first
session snapshot clears that flag until its workspace list arrives. Keep the
previous list visible in the meantime. A single plain window takes its
session's name. Several sit under a heading.
The remaining windows, those of tasks and workspaces, share a closed section
with a window count (`Ladder.plainWindows`). Rows show agent states, the
pane title or “Shell” and a split's pane count and layout. The configured shell
may have changed since the pane opened. Hold rows still with
`useStill`, then resolve the live window by ID before calling `openPlace`.

**Now.** `PhoneOverview` shows only **Needs you**, **Running** and **Finished
since** in that order. Omit empty sections. If nothing needs the user and
no tasks are running, say **No tasks running** and offer **Browse Work** even
when there are new deliveries. Use the Work tab's replacement and last list.
Keep epic progress, drafts and older tasks in Work. Terminals lists plain
windows and Agents lists live agents.

`lib/phoneNeeds.ts` orders questions and problems before merge and acceptance
decisions, then requests outside tasks. Only the Now tab shows their total
in amber. A blocked agent takes priority over its task's state. For a request
outside a task, lead with the question. Include session, window, pane in a
split, owner and team member when known. Keep rows still during a press
or momentum scroll with `useStill`.

Use `TaskRow` across Now, Work, Find and epics. Checks, automatic acceptance
and pending merges still run. `phoneDelivered` counts a merge as soon as the
forge reports it. If cleanup stalls, the same task shows the problem in
Needs you and the delivery in Finished. The progress plot in Work and on
the epic counts the task once as finished. It excludes tasks that ended
without delivery. Name requests after merging and from the planner separately.
The epic header includes tasks with cleanup problems in the Needs you
count. The planner never counts as a task.

A phone starts with merges and accepted reports from the past 24 hours.
Keep that initial cutoff in `oodi-phone-first` until the first recorded
look so that leaving early cannot age unread news out of the list.
`useRecordLook` in `useOverview.ts` keeps the same cutoff through Back. It saves the time and
delivered task IDs in local storage (`oodi-phone-look`) after five seconds
on a connected, visible Now page with no covering level and once at least
half of each new delivery row has stayed in view for one continuous second.
For a row taller than the scroll area, half the scroll area suffices.
This includes manual deliveries. IDs keep a delayed update in the same
second from being lost and a merged task from appearing twice through
cleanup. `usePhoneVisit` tracks visibility across all phone places. Reloading,
opening a new tab or returning after a minute in the background uses the
saved look, even from a task or chat. A shorter absence keeps the current one.
See `phone-overview-browser-test.ts`.

**Epics and tasks.** `PhoneEpic` and `PhoneTask` replace the wide pages of one epic
or task on phones. What an epic or a task opens
is an address of its own (`subpagePath`): `?docs` and `?doc=<path>`, `?changes`, and
`?report`, or `?report=<step>` for an earlier one.

- Both pages list their actions in one table (`usePageActions`), each with when it
  applies, its question and what it does. The bar takes one (`taskBar`), a problem's
  card a few (`taskFixes`), and **More actions** all but the bar's. The abilities and
  the questions come from `taskActions.ts` and `epicActions.ts`, as on the wide pages,
  and `useTaskActs` sends them. Accept, Retry, Mark step done, and having oodi merge or
  accept ask first only here. Merge's question also names what speaks against it
  (`confirmMergeNow`), as the button doesn't stand beside the checks.
- The report under **Accept** is the one that accepting delivers (`reportStep`), which can
  be older than a review. The others open from their steps.
- What needs the user comes first. `AgentAsk` reads the agent's request from its chat
  (`useChat`) and shows it as `ui/RequestCard` with `page`, whole. An agent in a terminal
  gets a card that opens the terminal. The agent being answered stays first when another
  one asks, so what is typed isn't lost. A request that just appeared takes no press for half
  a second. The card of an agent that stopped is bound to that agent's pane, as another can
  ask meanwhile. `usePrompt` follows words to it until their echo, and offers them again if
  they were refused or the connection dropped.
- After an answer or a decision the bar's button is **Next** with what `nextNeed` in
  `lib/phoneNext.ts` finds, in the order of `phoneNeeds`. A merge or acceptance the
  same task still waits for comes before it. Next replaces the entry, so Back leaves
  the round, also from an agent's window. What was settled is kept per entry.
  Keep **Next** when `phoneDelivered` confirms a merge. Task and Changes drop
  “Asked to merge.” when the request leaves the queue or the forge confirms
  delivery, even during cleanup or if the action reply arrives late.
  Capture the phase and step when Retry is confirmed. Show “Retrying.” only
  while that work is pending. A launch ends when the agent starts, a merge
  retry ends on delivery or a new decision, and cleanup has its own retry.
  Remember expiry so a later attempt cannot revive the old message. Next
  follows the decision saved for the history entry, including on Back.
- An epic's rows hold still through a press (`useStill`), as **Start** sits in them. What
  acts goes by the live tasks: a question closes once it is about others than it named.
- A reply can come after the user left. `useShown` and `useLeave` compare the place, and a
  refusal then shows as a toast.

**Addresses.** `phoneRoute` in `lib/phonePlaces.ts` maps an address of the wide pages to
the phone's, as links and notifications have those. `/tasks`, `/epics` and
`/workspaces` open their lists in Work. `/needs-you` leads to Now. A list link
with `?filter=E3` opens E3. Other nonempty filters open Find with those words.
Until the first edit, include matches from the list filters too, such as a
cleaned up workspace by number or a task by repository and title together.
An item in a list opens its page. A workspace that a task owns leads to the task, and another
has a page of its own (`PhoneWorkspace`). `/live` opens Agents. A trailing slash leads to the address without it. Commands that open files,
Git, processes, or an editor show a toast with **View pane** (`useControlSocket`). The native
editor is every client's, so a phone shows and acknowledges the terminal under it.

**Find.** Keep the kind buttons and search field together above the tabs.
The keyboard hides the tabs and leaves both controls in reach. Focus the
heading on open. With no words, **All** shows ten recent places. Choosing
a kind browses that list even before typing. **Windows** lists plain
windows. **Workspaces** includes cleaned up and task-owned workspaces.
An unfiltered search avoids listing the task's workspace twice and includes
sessions that have no plain windows. `findPlaces` ranks matches across the
chosen kind before batching, with exact numbers and names first. Changing
kind preserves linked filter matches. Editing the words ends that behavior.
Reset the batch and scroll on either change. Keep the kind, words, loaded
rows and scroll through Back and tab switches. In Find, hold the ladder
state, member names, recent items and time with `useStill` through a press
or momentum scroll. Keep the words, kind and batch size responsive. Resolve
window and session IDs again on release in case their names changed.

**More.** Open More from Now's header for Usage and limits, Settings,
About oodi and the team account. Keep creation in **+**. `PhoneUsage`
shows plan limits first. More explains which tools need a computer or tablet.

Tests include `phone-work-checks.ts` in `phone-overview-browser-test.ts` for Work,
`phone-find-more-browser-test.ts` for tabs, Terminals, Find, More, what they open, and the old addresses,
`phone-pages.test.ts`, `phone-pages-browser-test.ts` for a round through the pages,
and `phone-answers-browser-test.ts` for what changes under the finger and
Agents (`phone-agent-checks.ts`).

**Switching inside a window.** The phone strip and desktop tabs share
`useWindowOrder`. Number all windows in the configured display order before
filtering to `Ladder.plainWindows`. Gaps preserve the numbers used by
`prefix 0`–`9`. Show the strip when the current window is one of at least
two plain windows and the keyboard is closed. Keep the session's last
complete strip during reconnect and wait for `workspacesLoaded` before
accepting presses. A press replaces the entry through `openPlace`. Mark
the pending window so a second press can undo the first before its reply.
Reveal it again if sorting by last use moves it after the reply.

A split's header and its Terminals row open the same `PaneMap` sheet.
Use the full width even when the phone's height caps the map on its side.
The header counts from one. Pane labels use the computer's zero-based
`paneIdsInOrder`. Highlight `shownPane`, including a server zoom. A change
of window closes the header sheet. Within a window, update it in place as
panes change. Check live IDs on release. In the header send `select_pane`
without navigating so `usePhonePane` records the choice. Both previews use
layout data alone.

From Now, Agents and the map in Terminals use `useOpenPane`. Check live
session, window and pane IDs. During a reconnect show the unsent command
message once and stay on the page. Send `switch_window` then `select_pane` on
the same socket. Wait for the reply and check the shown pane before
navigating so an intermediate terminal never connects. Ignore late replies
after leaving the page or making another choice.

**Chat in a window.** The agent's name opens Go to.
**Terminal** opens the same pane with `?terminal`. The return link is **Back
to Chat** when chat is the previous place, otherwise **Chat** in the place.
From a shell, **Chat** selects the window's first chat pane. It clears
`?terminal` if present, replacing the entry so Back still goes up.
The settings button gives way to **Done** above the keyboard. The bottom
bar lives in the [chat dock](chat.md#the-message-box), also in landscape.
This lets the transcript use all the space above it and keeps one textarea
mounted as the keyboard opens and closes. Go to measures the existing
`ChatScroller` container to drop its icon at 320px and leave room for
“Agent stopped” and “Start failed”. A new container around the composer
makes WebKit clamp the transcript before the draft rewraps during a resize.

**Back.** The button, a swipe and Android's Back are the same step in the browser's
history. `lib/trail.ts` keeps the paths of this tab's entries, as browsers don't
tell, so Back can name the one before. A page opened from a link or in a new tab
has nothing before it: `usePhoneTrail` puts the levels above it into the history
once (`placesAbove`). It keeps the entry's router key, by which pages find what
they kept. Browsers may skip entries made without a touch when swiping, and then
leave the app. Where the trail knows nothing, Back goes up a level.

Whatever opens a place goes through `openPlace` or `navigateToPane`, with a push.
Choosing another window of the same session in Go to or the strip replaces
the entry, so Back still leaves the session. A chat and its terminal are two addresses of one window
(`?terminal`). An address doesn't name the pane, so the trail keeps it per entry
(`usePhonePane`), and Back selects it again. `SessionView` leaves the address alone
until the server has switched to its window. While reconnecting, as after unlocking a
phone, both wait and ask once connected. They also wait when the last known state
already shows the right window or pane, as another client can have switched since.
If a session closes, `SessionView` leaves its place through Back so the
previous page keeps its history entry and scroll position.
A session or window renamed meanwhile keeps what is wanted, as both go by ID: the
address gets the new name first, and the switch follows.
`SessionView` changes the address only while the browser is still at the entry it
shows (`placeNow`). After a swipe back the page renders a moment later, and would
put the window's address over the place below.

What covers a place is a step as well. `useLevel(name, close)` gives Settings,
dialogs and the New dialog a history entry with the place's address,
so Back closes them first. `close` may refuse, or go up a level inside, and then the
entry comes back. Going Back from elsewhere passes these entries. When the place under one
gets another address, such as a renamed window's, `correctAddress` changes the level's
entry, and the place's own once it shows again. Use `usePlaceEntry`, not `useLocation().key`,
for what belongs to a place, as a level has a key of its own. A new full-screen dialog
on phones needs `useLevel`. Sheets and popovers close with their place instead. With
two over a place, the entry belongs to the upper one, and Back closes only that.

A level closed otherwise goes back by itself, which the browser does a moment later. A
place pushed in between would be the one it leaves. So the router's history is
`lib/steps.ts`: while the browser is going back, whatever the router is asked to do
waits, however long that takes. Entries that Back passes are passed before that. A `replace` is for the place that asked, so it is dropped if
the browser left that. Use `steps.after` for code that reads `history` or the address before
it navigates. Don't call `history.go`, `back`, or `pushState` past
the router. Only `Trail.seed` does, before anything is left.

**What Back restores.** `useKept` keeps a value per history entry, such as how far a
list is expanded or Find's words, and `useKeptScroll` the scroll position. It reads that on
each event that can precede leaving, as a quick tap comes before the last `scroll`
event.

**Terminal input.** Windows stay mounted and connected under phone pages.
A covered terminal isn't `shown`, so it gives up the phone's size
([Terminal](terminal.md)). Opening one doesn't open the keyboard: **Type** does, or a
tap on the output. iOS allows that only for a focus within the tap that moves to
a field already there, so `TypeButton` blurs and focuses wterm's textarea in its
click handler. Don't defer it. A widget (`oodi pick`) takes the keyboard over
if it is open already. A popup has **Type**, **Done** and keys of its own, as the
ones behind it can't be reached. Its `Dialog` keeps clear of the home indicator, so
nothing in it adds `--safe-bottom`.

`phone-frame-browser-test.ts` runs on touch WebKit and Chromium and emulates both
kinds of keyboards. It can't show a real one, momentum, or a swipe from the edge:
check those on a phone. Also check safe areas, rotation with the keyboard
open, VoiceOver and Android Back.

### Tablets and narrow windows

On tablets, Files and Git use 44px rows and a short action bar
(`TouchActions`). Filter and file search stay in the header. More expands
vertically. Keep actions synchronized with the focused entry, Git section
and selection. Use `usePressHint` to run the same keyboard commands during
the tap so text fields can open the iOS keyboard. Enter and Space activate
focused buttons. Inline prompts restore focus to the overlay when they close.
Closing the browser clears queries and selections but retains copied or cut
paths. On touch the counts sit below the path. Destructive actions name the target
and require confirmation. A successful removal or discard returns a narrow
preview to the list. Browse clears the file filter and enters a directory
in Files. Enter on a directory changes the shell's working directory.
See `file-hints-browser-test.ts` for Chromium
in both orientations and `mobile-browser-test.ts` for WebKit.

Headers on narrow screens cut nothing down to 320px (`narrow-views-browser-test.ts`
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
resize the PTY. Keep them within its height, 4px from the pane's top on every
pane, so they clear the 2px zoom line and stay put as focus moves.
As panes narrow, status, owner, and pull request truncate first, and below
16rem the owner and pull request go, so Show chat, the LaTeX toggle, and the
number stay inside the pane (`pane-corner-browser-test.ts`).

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

Pass the complete result of `applyTasks` to both `setTasks` and `clearTaskToasts` so a
change to one task leaves another task's alerts in place.

Use `levelShape` to choose the mark independently of priority. Neutral
attention news keeps the info disc in a toast and the success mark when
unread. A blocked agent takes precedence in the tab. The toast names the
original level for readers exploring the card. Only the live region
announces its arrival.

`NotificationToasts` keeps the queue and mounts `Toast` cards only for the
visible slice. Each pauses its timer on blur, hover and focus. Queued
cards start their timers when shown. A repeat restarts its own timer and
keeps focus on the same card. Keep errors, persistent messages, actions
and one-off notifications until dismissed or acknowledged. Only an alert
also recorded by a matching unread dot or in Needs you can leave the queue
when pushed past the newest five (`RECENT_TOASTS`), shown or not. A pane can
retain an earlier, more severe alert, and a task ID alone can point to a
completed merge.

The stack is an overlay in the top right corner on every page and window,
8px below the top of the content area (`data-toast-area`). That is under the
location bar, or below the safe area where there is no bar. On an upright phone it is
below the place, and on its side beside it, so where you are stays readable. It may cover
anything else, including menus, a dialog's Close and the buttons of a failed pane,
since toasts are dismissed sooner or later. Don't move it out of the way of
controls, and never reserve space for it. Showing, expiring or dismissing a
toast must not change the layout, scroll position or terminal grid of what is
underneath. `toast-stack-browser-test.ts` compares every box outside the side
nav, whose plan limits update on their own.

`useToastLayer` keeps one host, so moving it keeps the cards and their timers.
The host is a manual popover. In the top layer no dialog can clip it, lay out
around it or offset it with a transform. It still lives inside the top modal,
as the rest of the page is inert there. Moving a popover closes it, so show it
again, which also puts it above the new modal. Close it when the queue is
empty. A dialog removed with focus in a card sends no blur, so send one to
resume its timer. Only the cards and buttons take pointer events. A press on
one never reaches the dialog's backdrop, while a press beside them does.

Show up to three cards, newest on top, and fewer if the content area's height
leaves less than about four lines of text for each. Long messages scroll
separately from their actions. The queue controls come after the cards.

F6 enters the stack at the newest card. Focus and hover keep incoming cards
from displacing the current ones: an arrival goes below them, or waits if
there is no room. Only a device that can hover (`(hover: hover)`) counts,
since a tapped card stays `:hover`. **+N more** cycles through hidden cards and
counts hidden errors. Dismissing a card reveals the next older one. **Dismiss
all** includes the queue. Announce arrivals once, assertively for errors, in a
live region of the page, or of the active modal while the page is inert.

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

- Each library's `cancel` handler answers as it does the first request, so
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

Files, Git, and Processes share a flush `Dialog` in `SessionPane`.
Their `ViewerPanel` owns shortcuts while focus is inside it. A list, preview,
or details panel can disappear while it has focus. `useViewerFocus` watches
the focused child and its ancestors for removal or hiding. It returns focus
to the viewer if it is still on the hidden child or fell to the document.
Its mouse handler leaves presses inside a field to the field. Enter and Space
activate a focused button. A key sent by a hint still runs the viewer command.
Scope Enter submission to the prompt so Cancel and Close remain safe. In a
narrow window, `CodePreview` waits until the preview is visible before centering
a search match. The file can load while the list still covers it.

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
the hints, since the selection can move meanwhile. Use a notification only if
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
interrupting other Git operations. The Files header tracks only the overlay's
socket, which stays idle until its first request. Opening a comparison directly
leaves the header quiet until an action such as switching to Status starts that socket.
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

Phone windows use a **Chat settings** dialog for the controls below, usage,
Stop and rendering LaTeX. It subscribes to the pane's chat while open.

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

Process rows use the same keyboard cursor as Files. Ports and pane usage use
`Table` with active and inactive selections. The port sort buttons keep their
full action names and the sorted heading exposes `aria-sort`. Give each
address a full line, even if reaching its end requires horizontal scrolling.
Pane usage reserves digit widths so the columns stay put between snapshots.
The three grid templates in `ProcessTree` are exceptions in `lint-ui.ts`.
They match the
header and rows to the measured list width and use character widths for
percentages at larger terminal font sizes.

`prefix + t` mounts `ProcessOverlay.tsx`. Only the mounted viewer opens
[`/ws/processes`](architecture.md#websocket-channels). Each connection starts
with a full snapshot. `useProcessSocket` applies one delta per second with
`lib/processSnapshot.ts` and publishes the complete view to `processStore`.
Compute elapsed seconds from the server's `sampled_at` and `start_time`.
An omitted field stays unchanged and an explicit null clears it. Keep the
last ports or sampling error between samples. A sequence gap or a patch for
an unknown PID closes the socket and starts a fresh snapshot. The store
keeps each port group's last known owner start time across missing processes
and failed port samples. A reused PID clears the old owner's selection and
expanded connections.

The viewer is split in two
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

## Resources

`/resources` (`components/resources/`) shows what `/ws/processes` sends as a
tree. `useResources` opens the socket through `useProcessSocket` with its own
`publish` and keeps the last snapshot and 60 samples in React state, so it
ends with the page and shares nothing with the process viewer's store.

`lib/resources.ts` has the logic without React. `buildResources` joins the
pushed sessions and the snapshot. A lone window or pane has no row, and its
parent takes over its agent, directory and processes. The oldest root process
of a pane is its shell, which the pane's row stands for. Processes in no
listed pane sum up to Outside panes, so the totals add up. Rows of processes
are keyed by PID and start time, so a reused PID never inherits a selection,
a fold, a history or a confirmation.

Sorting uses the mean of the last 10 samples, and `settleOrder` moves a row only
past one that has clearly less. Pass it the last ranks, and none after a change
of the sort or before the first sample. Sessions become idle below 80% of the
limits and leave at them. The selected session, an unfolded one and the busiest
at first never fold away. Nor do uncounted ones, or any while ports can't be
read. Those already folded then stay, and their row says that ports are unknown.

`useResourceTree` owns the folds, filter and selection. The first sample
picks the session that starts unfolded, and later ones change no fold. If the
selected row goes away, what contained it is selected. If that is gone too, as
with a filter, it is the nearest row above that is no process. So a second `x`
can't reach another process. A new query selects its first match
once and keeps folds of its own. Clearing it unfolds the way to the selection.

The strip at the top has two sources. The CPU and Memory bars split what
`/ws/processes` sends. `MachinePlots`, swap and memory pressure come from
`useSysStats`. `lib/sysStats.ts` lays out the plots of the cores and the
network on the 3px grid of `ui/dots.ts`, and `StatPlot` draws them. In the network
plot every dot shows: sent above the middle row and received below it, as lit
lines over half lit areas. Seconds between two connections stay unlit, and so do
those asleep, which a connection to the same computer outlives. Memory and swap
use 1024-based units, disk and network decimal ones. When the socket drops, the
last frame stays a level dimmer, without readings.

The page is one container. Below 80rem (`@7xl`) Cores, Network and Disk go
under the two bars. The tree keeps a minimum height, whatever wraps above it,
and the page scrolls if the window is too short for that. The tree, and the
details beside it, are positioned in their boxes, so their content adds nothing
to that height. Below 56rem (`@4xl`) the details go under the tree, and the
table drops the small bars, then disk, then ports by its own
width. Ports have no Open button, as the [browser surface](browser.md) can't be
given an address from outside. Phones have no such page: `phoneRoute` leads to
Now.

## Frontend lifetime and routing

`useControlSocket.ts` applies [task and workspace updates](tasks.md) by ID.
`applyTasks` and `applyWorkspaces` use `applyList` to preserve unchanged
records and follow the server's order. Give the store the complete lists
so navigation and filters can combine them with sessions and epics.

`useControlSocket.ts` mirrors pushed `sessions`, `all_sessions`, and `config`
into the Zustand store. `App.tsx` derives the active session/window route from
`/s/<session>/w/<window>`; there is no server-side current session. The session
pool keeps up to four recently visited sessions mounted, while hidden panes are
suspended rather than torn down. `WindowView` wraps the pool and the surfaces
over panes in a stage beside Recent windows (`prefix + w`,
`RecentWindows.tsx`), a window's
zoomed-out mode: tiles of recent windows with `mirror=1` pane
sockets, mounted on first open and kept. If the terminal's WebAssembly load
fails, the mirror stays blank and the terminal itself reports the error.
Opening Recent windows shrinks the stage into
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
In a multi-pane view, zooming from any tab or the CLI grows the pane's
box from its layout rect to the whole window (`rect.raised === 'zoom'`, at
`ZOOMED_Z`) while the other panes show until it settles; unzooming shrinks
it back with them shown, keeping the magenta line and hiding dividers until
it settles (`settling`). The moving terminal box is opaque (theme
background); with terminal transparency the other panes hide during the
motion instead, as they'd show through. Neovim, VS Code, and the browser are
revealed by a clip, so a `PaneFrame` (`SessionPane`) moves a background under
them. Another moves the zoom line above every kind of pane. Pinned surface
rects drop a consumed `from`, so showing a surface again replays nothing.
Window and session switches, drags, and the one-pane view (`useOnePane`) don't animate; entering it
cancels running motions. A motion's `box()` is null once it finishes or is
canceled, so the next one starts from layout, not from the new rect.

Go to (`go-to`, `prefix + s`, `GoTo.tsx`, `lib/goTo.ts`) is a wide `Palette`
(`src/ui/`) over every level of the ladder: epics, tasks, live
workspaces, sessions and their plain windows, and agent panes. A result shows
its step's mono label (a session gets lucide `Terminal`), its title with
fuzzy matches (smart case, per code point, substrings and word starts first) in bold, its path
up the ladder and details (a window's branch and, in team mode, its panes'
owners) in secondary text, and its state shape (`StateDot`: `taskState`,
`EPIC_SHAPE`, `AGENT_SHAPE`; amber for needs you). An empty query lists Recent (`lib/recent.ts`). `e`, `t`,
`w`, `s`, or `p` and a space narrow to epics, tasks, workspaces, sessions
with their windows, or every pane; the input's end names the kind and level.
The footer's **Filter by type** hint (Ctrl+/ or a tap) shows and hides the
prefixes, listed from `KIND_PREFIXES`, above the hints. Focus, query and
selection stay in place, and Escape still closes Go to. Over a tablet's
keyboard the help scrolls to leave room for results, letters first, and in the
shortest windows the whole footer does.
Tab lists the selected result's `children`, Shift+Tab its parent's level with
the parent selected (a first step: its kind's first steps; a level without
text lists every place, a search at most 50), and Backspace in
the empty field goes back to every level. The Sessions level uses the live
list in `session-sort` order even if the session that opened it disappears.
Enter opens the step's route,
switching to its window and pane first. It has no window previews or row
actions: the palette is 720px wide, and the field takes typing.

Go to mounts on each opening with no query, every level, and the current
place selected as Recent has it. It keeps the query and level itself, and both
name the palette's `list`: a new query or level selects its first row
(or the place Shift+Tab went to, its `start`); a live change keeps the selected
result by ID, or the row in its position, or the last; with no rows, nothing is
selected.

Pages and windows share one frame (`AppFrame.tsx`). `/needs-you`,
`/epics[/<id>]`, `/tasks[/<id>]`, `/workspaces[/<id>]`,
`/live`, `/usage`, and `/resources` show a page
(`PagesView.tsx`, `lib/views.ts`: `PAGES`, `parsePagePath`) in place of the
session pool (`WindowView.tsx`), which stays mounted with every pane hidden and suspended; the
pages stay mounted once shown. Windows stay at `/s/<session>/w/<window>`. An
unknown path under a page's goes to the page shown last. The side nav's
header, `footer` (`FrameStatus`: `ReconnectingIndicator`, `SidebarLimits`), and its one list (`AppNav.tsx`) are the same everywhere:
Go to and Commands open dialogs, then come the seven pages in `PAGES` order,
Sessions, and Recent. `NavSection` names each group. Only Recent
has a visible heading. The rail groups its Recent button with Sessions.
Needs you keeps its amber badge on the rail icon. Tasks shows
the number of started tasks beside its label in the expanded sidebar and
drawer, and no number when none has started. The rail keeps counts in the
link name and tooltip. `taskCounts` counts every task with a `taskStage`,
including queued and blocked tasks. The tooltip and link name list those
separately from the stage counts, then the drafts. The tooltip belongs to
the whole row, so it also works without a number, and isn't set as the
link's description, which would repeat its name.

When there are recent places, the rail's
Recent button opens a `Menu` of links beside it. The expanded sidebar and
drawer list the same links inline. If a focused place disappears from
the menu, focus moves to the row in its slot or the last remaining row.
Every window selects Sessions, including a task or workspace window. Its
link closes the drawer and keeps the current window. From a page, Sessions
and the shared `page-sessions` action return to `lastWindowPath`, the active
window of this tab's last session, falling back to the previous session,
browser MRU, then server order. `/sessions` replaces itself with that path
even with `start-view = "page"`. A retired page in storage fails the usual
page checks, so it cannot enter the page cycle or become the start page.

Recent (`lib/recent.ts`, `hooks/useRecordVisits.ts`) keeps up to 30 places
by stable ID in `localStorage` (`oodi-recent`), newest first, shared across
tabs. A visible tab records `currentPlace` after 300ms. This lets a session
open on its active window and switch to the requested one. Hiding the tab
cancels the timer. Showing it starts another visit. Pane focus leaves the
place unchanged. A visit can be an epic, task or workspace page, or a
window. `visitedPlace` resolves a window to its task, its workspace if it
has no task, or the window itself. Older saved panes follow the same rule
through their parent. Skip saved sessions. Only a loaded slice proves an
item gone when recording. On display, `recentPlaces` resolves the IDs
again and drops duplicates, missing places and cleaned-up workspaces.

`withCurrent` includes the current place before its visit settles.
`navPlaces` keeps it selected among at most seven rows. Go to opens on
the same place in the full list. Both use `recentResults` and
`RecentWindowLabel` for a single mono `session:window` label with a full
tooltip on truncation. In the nav the link triggers it on hover or keyboard
focus. Shorten the window first. Keep up to three characters of shared
prefix space so a clipped prefix can show its ellipsis, and reserve up
to five characters for the distinct ending before shortening the session.
When several windows in a session would show the same ending, compare them
again to keep the distinguishing part, as in `…api-logs` and `…web-logs`.
Epics, tasks and workspaces retain aligned IDs and titles. Nav rows include
the state in their accessible name and have no state dot.

Recent and Go to open rows through `lib/openPlace.ts`. They send the window
switch before any pane selection, then push the address. On desktop and
phone, Back and Forward restore the window named by the history entry,
even within the same session. `SessionView` checks the place key once per
arrival. If the name is gone, it keeps the active window and replaces the
address. Later server selections and renames also replace the address.

Back can arrive before the previous switch reaches the tab, even after
a visit to a page unmounts `SessionView`. `useControlSocket` tracks this
tab's latest unanswered switch per session in `pendingWindowSwitches`.
A matching command is enough. A different pending command needs a return
switch even if the last snapshot still shows the destination. The command
result follows its broadcasts, so an earlier selection cannot overwrite
the requested address. Selection itself stays in `SessionManager`.

Pages keep their own key table
(`page_binds`, `[page-keys]`) and windows theirs (`[keys]`); `prefix + a`
(`toggle-page`) toggles between the last page and the last window
(`lastPagePath`, `lastWindowPath`), and `return-to-window` only goes back.
Tasks, epics, and workspaces are created in one dialog (`tasks/NewDialog.tsx`):
the pages' New buttons and the `new-*` actions set `newRequested`
(`lib/newItem.ts`), which `PagesView` opens once shown. Its three forms stay
mounted behind a `TabList`, also while it's closed, and a submitting form
keeps the dialog on it and open. See [Unfinished New forms](#unfinished-new-forms).
Only windows have the app footer
(status bar on narrow screens, key bar on tablets); on narrow
screens a page's header has its title, actions, and a Menu button for the nav
drawer, which hands the keyboard to the page picked in it. On wider screens, the
location bar shows the title and actions. Pages have their own footer of the page's key hints
(`data-page-hints`), which wrap, or scroll in one row wherever the nav is
a drawer (`navDrawer`); pressing one focuses the view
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
resolves to the workspace under its task or epic. Recent and Go to
use the workspace title beside its W number. Go to also searches the live
`session:window` shown in the path. Untitled workspaces use the window, then the branch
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
slices that arrive apart never disagree. A step always appears among its siblings. A
first step's siblings are places of its kind with nothing above them (all
epics, tasks without an epic, live workspaces without a task or epic, all
sessions). A session has no parent. Other first steps go up to their
kind's list page with the step selected. A pane's route
is its window's; selecting the pane is up to the caller.

The location bar (`LocationBar.tsx`, `lib/location.ts`) sits on top of the
main area on desktop (not `NARROW_QUERY` or `PHONE_QUERY`), on every page and
window, in `App`'s `LayoutHeader`. It replaces the status bar there: narrow
screens keep `StatusBar` and phones have [their own frame](#phones). Its `Location` landmark
shows the page heading even on detail routes. Desktop lists stay beside
details, and Timeline details have their own Timeline button. The sidebar
uses `pageNavPath` to restore the last detail. Pages portal their header's actions (layout, New
button) into the bar's end through `LocationActions`
(`locationActionsSlot` in the store); `PagesView`'s key handler and the New
dialog's focus return treat them as the page's. The Epics header always offers
New epic, matching the page-level `n` hint. Inside Tasks or Docs, `n` follows
the focused section's hint. Both the list preview and a direct epic route
keep the epic title and one wrapping action group above the tabs. Keep
navigation out of that group: the tabs reach the docs, and the Planner
section's own button goes to its pane or window. New task presets the open
epic from any tab. The docs editor replaces the detail controls with its own
toolbar. A document name can wrap. Its first line stays on one line and
shows in full on hover. Escape from Included focuses the selected document
name. Changing Included moves the document and focuses its name in the new list.
In compaction review, Up and Down move between conflicts without changing
a side, even with focus on a choice. Left and Right choose a side.

Epic Close includes the started and draft task IDs and planner workspace
in the confirmation subject. A change dismisses the dialog and returns
focus. A required checkbox gates both the button and `y`. Drafts alone
allow closing without cancellation. Keep Reopen and its shortcut disabled
until Close replies, even if the epic already moved to Closed during
planner cleanup. Delete and its shortcut share the same eligibility
check. Show the reason inline when tasks or a planner
workspace prevent deletion. A refused action shows one error toast naming the
epic, wherever the user is by then. Epic actions use `inlineError` on their
control requests so the raw error doesn't show too. A retry dismisses the
toast. Never show the error on the page, where it would move the content. The
planner's form keeps its own errors while mounted.

`epicActionsPending` in the store holds the epic actions awaiting a reply, so
they stay pending while the Epics page is closed. A pending Delete shows on the
epic's row and in its Delete button. The disabled button keeps focus for a retry.
Delete, Close, Reopen, starting the planner and their shortcuts wait for the
reply. The epic goes away only when the server's list drops it. If the connection
closes first, say the epic may still be deleted.

In windows the session dropdown comes first. Its `Menu` has a `filter` that
takes focus on open. The radio group scrolls
through all sessions in `session-sort` order with their window counts.
The checked session starts in view. With an empty filter Down focuses
that row and Enter stays in the session. With a query both keys target
the first match. On resize keep the focused row or filter target visible.
If a live update removes the focused session, return focus to the filter.
Pane activation and replay leave focus in the open menu.
Picking a session follows `sessionPath` to its shared active window,
including task and workspace windows, without sending `switch_window`.

New session, Rename and Kill stay below the scrolling group inside the
menu so arrow keys reach them. They use the keyboard actions. The latter
two target the current session by ID. Rename is absent for system sessions.
The kill confirmation follows live window and pane counts and closes if
the session disappears or becomes the last one.

`useWindowList` gives the bar's `DotWindows` and the status bar's `WindowTabs`
all windows, including workspace windows, in the same order as `prefix 0`–`9`.
The bar shows the current one in the middle and up to two on each side, and
the others when they get the keyboard's focus. For a
live workspace, `windowLinks` takes the epic, task and workspace from the
window's ladder path. Each ID is a link
with its title in the tooltip and accessible name. The workspace button uses
`workspacePath` because the step's own route would reopen this window.
The bar has no tools. Editors, browser, chat, files, Git and processes are in
Commands and on keys, and the narrow status bar's `WindowTools` menu.

Shared action `parent` (`prefix Backspace`) uses `parentRoute` independently
of the bar. A detail opens its owner or the current page's list. A workspace
window opens its task or planner epic, or its own workspace page when
standalone. Page roots and plain windows stay put. `session-menu` (`prefix >`)
opens the dropdown, or shows one info toast without moving focus on pages
and screens with no location bar.

The bar is a [dot-matrix display](design-system.md#components), 39px high and a
1px border on pages and windows alike. The prefix mark keeps its room while
hidden, so it moves nothing. The expanded sidebar and drawer show it as
`ArmedKey` while `prefixActive` is set.
`AppNav` reads `viewBinds` for the current view. A direct key takes priority
over `toggle-page`, which points at Sessions from pages and the page in
`lastPagePath()` from windows. `NavItem` keeps the count's space and
accessible name. The rail shows no keys. Check the accent on the bars'
fills, their hover and press states and the selected navigation fill.

`fitSession` in `lib/location.ts` gives both ends of the bar their columns. The
session name gets at most 28% of the bar. Both ends leave room for the number,
marks and focus ring of any window in the middle (`leastRoom`), so the name is
cut further or the `system` marker goes in a narrow bar. Each window's links
fold on their own: the epic's goes first, then the workspace's and the task's.
All windows leave the room of the longest links that still show, so they
stay in place from one to the next. `ring` in `ui/dotWindows.ts` lays out the
windows in between: with two neighbors on each side, then one, then none, and
only then does it cut the current name.

`SessionView` follows the server's name after a rename. Older history entries
keep the old name, so look up the session of an address with `sessionNamed`. The
tab's remembered sessions (`oodi-last-session`, `oodi-prev-session`) keep their
IDs (`-id`).
`followRenames` in `lib/views.ts` updates the names before rendering each
session list, so Sessions, `prefix + a`, and `last-session` follow a rename
made elsewhere. `recordSessionMruVisit` keeps the browser order for Go to
and the last-window fallback.

On desktop, only the selected epic or task shows progress, below its status
and above its actions. Keep the plots out of all list rows, including the
tasks on an epic. The epic header uses `epicProgressCounts` and the phone
Work page's counting rules. The status line gives the same total as the
Tasks tab and names how many ended without delivery, which the plot
excludes. Count a delivered task once even when cleanup needs attention.
With no tasks to plot, keep the existing status summary.

`TasksView` and `PhoneTask` use `useTaskDetails` for the open task's
description, reports and quoted context. Keep this text local to the
page. Abort obsolete loads and drop the text when the task ID changes.
When the [detail version](tasks.md) changes, keep the description and
unchanged reports mounted through refreshes and failures. Hide a replaced
report until its new text arrives. Keep the list, actions and agent live
during loading or retry. Report controls use the step index and report
ID so a replacement starts collapsed even if only findings changed.
Go to, Find, filters and request toasts use the list alone.

The task header passes the same `taskRows` as Steps to `taskProgress`.
Count planned reviews but wait for an actual fix or plan revision. The
header includes the planned outcome from the draft so the total stays
stable when the pull request opens. Show checks and merge unless the task
finishes without a pull request. Keep check rounds with the steps that
triggered them. Stopped rounds stay in Steps only. For unchecked merges
omit planned and still running checks.

Report workflows end in acceptance. When the work ends without a report,
mark Report as needing attention until there is something to accept.
If a decision has no active step, mark the next step, including Merge for a
closed pull request. Drop interrupted steps after cancellation. Keep the
count and current status visible when the plot has too little room for labels.

The epic preview and detail route share `useEpicPage`. Keep complete groups
in oldest-first plan order for `TaskGroups` and derive the keyboard selection
and chip targets from visible rows only. Shift+Up and Shift+Down reach
headings without changing Tab between sections. With all groups folded,
mark the first heading for section focus. Record the focused task ID even
when it was selected by position. A hidden task can join its group ahead
of it without unmounting the focused button. `useFoldedGroups` uses separate
session storage keys for each epic, the main list, and Workspaces. Keep bulk
actions and Close consent on the full membership in `useEpicActions`.

Workspaces starts with Cleaned up folded only when there are no saved
preferences. Keep the selection independent of folding and show all matches
while filtering.

The epic page shows what runs under each task as chips (`EpicTaskRow` in
`TaskChips.tsx`, from `taskChips` in `lib/taskChips.ts`, which reads the
ladder's children). Each live workspace the task owns gets a mono chip
(`W281 oodi:task-264`) that opens its window, or its Workspaces page while it
has no window. The selected task (whether or not its section has focus, so a
click never moves a chip under the pointer) and each running one also list
the window's panes in layout order. Each shows a muted monospace number,
the task's role for the pane (else its title), and an agent's state
(`AGENT_SHAPE`). Working uses the shape alone. Only the name truncates. A pane chip selects
the pane (`onGoToPane`). `workspaceChipLabel` and `paneChipLabel` give each
chip its accessible name and tooltip, such as “Switch to pane 1 — Implementer
(working)”. `ChipTips` shares one tooltip across the Tasks panel. Keyboard
focus cancels pending hover. Moving the pointer over a chip starts the hover
delay again, so the pointer can cross other chips on its way to the text.
The tooltip touches the edge of the row's entire chip group, on whichever
side has more height. Its maximum height is the available space on that
side, so even a long pane title scrolls clear of the buttons. It uses
`usePopup` for Escape. A first tap goes straight to the window or pane.

A task without a live workspace has no
chips. The row drops its repository and branch when a chip's window name
already says them. Each workspace and its panes form a right-aligned
group of ghost buttons beside the title. The row's `end` reserves space for
elapsed time so the groups line up. In narrow rows the groups start below
the task, flush left, and the age stays beside the title. In the tasks section, Left and Right move focus along the selected row (its own
button, then its chips), and Enter on a chip presses it (`epic-task-chip`).

Rows link to related pages with `tasks/References.tsx`: a task's epic, a
workspace's task or planned epic, and an epic's Needs you count. Everything else in
a row is inside its button, so links go in a `ListRow`'s `end` or `actions`.
In lists, `referenceKeys` moves along the row with Left and Right and follows
a focused link with Enter. A task link never runs a workspace's Open.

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
`SideNav`'s `header`. Without room for the list it moves into the
scroller above it (`pinTop`), which measures the two together; the drawer
keeps it beside its close button. `useTeamMe` reads who is signed in from the store;
`useSyncTeamMe`, run only by `AppFrame`, refetches it on each `members`
message. Draw members with `MemberAvatar`, which shows the photo whose version
that message gave (`memberPhotos`), else initials. Initials use the theme's
accent and its ink, which `ui/tokens.ts` keeps readable in every palette.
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
shown order changes and after the resized tile fits its mirror. After
regrouping, restore the same control (eye or open pane) even on an
unselected row. Fall back to the selection, then the view. Reveal the
title if a selected tile exceeds its viewport.

Live agents uses `useSelectedRowInView` on the desktop sidebar or the
narrow list above the mirrors. The session selector scrolls with the rows.
Showing a mirror or shrinking the list keeps a visible selection in view.
Scrolling away by hand lasts through unrelated updates. `select` gets a
constant index because other agents changing state reorder the list; a new
row element is a new selection. Digits and list
or tile arrows reveal the selection even at a boundary. Move focus with
the selection only if a row already has focus, with `preventScroll` so
only the list scrolls.

Live agents tiles share one mirror scale (`pack` in `PagesView.tsx`).
Chat tiles use a nominal 640 × 480 box immediately. Only terminal mirrors
report a natural size or wait for `SizeDeadline`. Choose the content from
the current pane snapshot so continuing in the TUI replaces the transcript
with a mirror in the same card.

Packing reserves at least `MIN_TILE_W` (96 px) per card for the number,
state and menu. A larger minimum forces narrow areas into extra rows.
After packing, `widen` reserves the widest cards first and divides the
remaining width evenly among narrower cards up to `READABLE_TILE_W`
(240 px). This keeps the packed rows, scale and 78 px chrome (`CHROME_H`).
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
bar, and above the field on narrow screens. A List miss uses the
free detail pane so the field keeps its width. In a narrow window a detail hides
the field and its shortcuts. Escape returns with the query intact.

Editing a linked Needs you query can restore the saved Timeline and
replace the focused input. Restore focus and selection in the same
commit so the next keystroke goes to the new field.

On narrow screens an empty List keeps the toolbar while the query is
active or the field is focused. Deleting the last character keeps the field editable until blur.
Escape and the clear button collapse the empty toolbar immediately.
When resizing moves the toolbar, keep the focused layout option or filter
and its selection direction. The location bar's portal can mount one render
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
table dividers only while that ring shows. `RunningTotalChart` reserves
4px of scroll margin for its own outline. The four totals use bold
`Heading mono`. A table that overflows horizontally joins the Tab order.
Clicking a value in one that fits focuses the Usage section without scrolling.
Tab and Down then reach its first control.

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
opening and has **Cancel**. For a saved draft, fetch the full request
before mounting the form, including when invoked by a list shortcut.
Use the snapshot to initialize the form. Check the live draft for closed
epics and dependency changes, since dependencies can save before an edit
is refused. `tasks-browser-test.ts` covers draft edits,
`new-dialog-browser-test.ts` covers the New forms, and
`team-browser-test.ts` covers the change of member.
