# Changelog

Notable changes in each oodi release. Releases before 0.0.197 are listed on
[GitHub](https://github.com/oodi-dev/oodi/releases).

There are no compatibility guarantees before 0.1.0: config fields, key
actions, saved state, and API types can change in any release.

## [Unreleased]

## [0.0.273] - 2027-01-01

### Changed

- The sidebar’s **More** menu now holds Key bindings, Show pressed keys,
  Pause animations and About oodi so the footer fits with Tailnet visible
  ([T597](https://github.com/oodi-dev/oodi/pull/772)).
- The task timeline uses three rows of dots and shows waits in line with
  work. Yellow marks waits that need you. Usage limits share the neutral
  line with waits for tasks and task slots
  ([T599](https://github.com/oodi-dev/oodi/pull/774)).
- In Tasks, Epics, Workspaces and Resources, a stronger tint shows which
  row the keyboard moves. The open epic tab and a detail shown on its own
  also show focus with a tint. Page sections keep outlines only in forced
  colors. Menus and selectors use the same accent tint for pointer hover
  and keyboard navigation ([T596](https://github.com/oodi-dev/oodi/pull/771)).
- **Plan limits** on the Usage page shows each agent’s logo next to its name
  ([T598](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A598-plan-limits-agent-logos)).

### Fixed

- An epic’s session now lists the program running in a popup even when the
  popup starts it directly
  ([T595](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A595-fix-flaky-tests)).

## [0.0.272] - 2027-01-01

### Added

- An epic’s page links its system session and shows what kept it open after
  closing. **More actions → Kill session** lets you review running programs
  and unsaved docs before closing the session
  ([T590](https://github.com/oodi-dev/oodi/pull/769)).
- The **Resources** page (`<prefix> + r`) shows CPU, memory, disk and ports by
  session, window, pane and process, with the last minute of each. Go to what
  uses them, or terminate a process
  ([T571](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A571-resources-page)).
- Use the **Sandbox** command to see, start, stop or delete the Multipass
  sandbox. A notification says when it stops answering
  ([T569](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A569-dot-matrix-top-bar)).
- While a terminal is scrolled up, it shows how far, such as `1,240 / 18,000`:
  lines above the bottom / lines of scrollback. Click it to go to the bottom
  ([T592](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A592-scroll-bars-scrollback-position)).

### Changed

- Scroll bars are thin and follow the color scheme
  ([T592](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A592-scroll-bars-scrollback-position)).
- **Recent windows** is now a page at `/recent-windows`. Open it below
  **Sessions** in the sidebar or press `<prefix> + w` in a window.
  Tab now goes to the next page. Use the arrow keys to choose a window.
  Switching windows keeps your last page available with `<prefix> + a`
  ([#765](https://github.com/oodi-dev/oodi/pull/765)).
- On **Live agents**, the selected tile stands out because the others are dimmed, as
  inactive panes are, instead of by a blue border. The number keys are plain text in
  its sidebar and in **Recent windows**, and no longer on tiles
  ([T587](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A587-quiet-number-keys-dim-tiles)).
- While the prefix is armed, the top bar shows `[prefix]` instead of its key. In a
  window whose bar has no room to spare, it still shows the key
  ([T583](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A583-prefix-label)).
- The empty **Live agents** view shows only "No agents detected", without the
  list of agent CLIs to start in a pane
  ([T580](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A580-drop-live-agents-description)).
- **Resources** replaces the process viewer. It lists only what runs in panes:
  everything else is one total and can't be signaled. The `process-view` action
  and the `process` mode of `open-file-browser` in the REST API are gone.
  `<prefix> + t` opens **Tasks**, in windows as on pages
  ([T573](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A573-remove-process-viewer)).
- The server's CPU, memory, disk and network use moved from the sidebar to
  **Resources**, which leaves more room for Recent. While memory pressure is
  warning or critical, the Resources icon shows a sign
  ([T572](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A572-system-stats-on-resources)).
- The top bar is a dot-matrix display. Windows roll through its middle, with
  their neighbors on both sides. Editors, browser, chat, files, Git and processes
  moved from the bar to the command palette and their keys, and **Show pressed keys**
  to the sidebar
  ([T569](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A569-dot-matrix-top-bar)).
- The task timeline shows unlit dots
  ([T569](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A569-dot-matrix-top-bar)).
- Inactive panes are dimmed, and the active one no longer has a gray line along its
  top. A zoomed pane keeps its magenta line. The `pane-switch-border` and
  `pane-switch-border-speed` options are gone
  ([T570](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A570-small-ui-changes)).
- The New dialog lists **Epic** first, then **Task** and **Workspace**. It opens on
  the same tab as before
  ([T570](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A570-small-ui-changes)).
- Cards on **Live agents** end where their terminals do, with the spare space
  around them
  ([T578](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A578-small-ui-changes)).
- The sidebar no longer shows plan limits. They stay on **Usage**. The server
  now checks them itself before it starts a task step
  ([T578](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A578-small-ui-changes)).
- The loading spinner is a square dot-matrix display with light spreading from its
  center
  ([T570](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A570-small-ui-changes)).
- The `kauz-dark` and `kauz-light` color schemes are no longer bundled. To keep
  using one, save it as a YAML file in `~/.config/oodi/colors/`
  ([T570](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A570-small-ui-changes)).
- Window names in the top bar and the status bar no longer show agent states or
  unread notifications. Panes, tasks and **Live agents** still do
  ([T581](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A581-drop-window-state-marks)).

### Fixed

- Key symbols such as Shift and the arrows line up across platforms, and
  hover backgrounds leave space around clickable key hints
  ([#767](https://github.com/oodi-dev/oodi/pull/767)).
- A terminal stays at the bottom and keeps following its output when you split its
  pane or make the window shorter
  ([T592](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A592-scroll-bars-scrollback-position)).
- Closing an epic removes its idle system session. Running programs and unsaved
  edits to the epic's docs keep the session open
  ([T589](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A589-clean-closed-epic-sessions)).
- A task's chat no longer asks you to approve its own report when the agent
  finishes right after it starts
  ([T584](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A584-fix-flaky-browser-tests)).
- After you delete an epic, task or workspace, focus always goes to its
  neighbor, so the keys keep working
  ([T584](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A584-fix-flaky-browser-tests)).
- Switching from a chat with its suggestions open to a VS Code pane moves the
  keyboard there too
  ([T584](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A584-fix-flaky-browser-tests)).
- An editor that finishes loading no longer closes an open menu
  ([T584](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A584-fix-flaky-browser-tests)).
- Line blame updates after a commit with slow Git hooks, and language servers no
  longer miss files that change right after they start
  ([T584](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A584-fix-flaky-browser-tests)).
- The tasks timeline no longer lists tasks that were canceled as drafts under the
  latest day. They stay in the list
  ([T579](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A579-timeline-canceled-drafts)).

## [0.0.271] - 2026-12-30

### Added

- Use **Go to** on phones to open related or recent places and switch tabs.
  Tap a window's name to open the same sheet
  ([#747](https://github.com/oodi-dev/oodi/pull/747)).
- See live agents on the **Agents** tab on phones. Read their latest output,
  answer short chat requests and open an agent in its pane
  ([#745](https://github.com/oodi-dev/oodi/pull/745)).
- Switch windows on a phone from the strip below the window name. Tap the
  split in the header or in Terminals to pick a pane
  ([#743](https://github.com/oodi-dev/oodi/pull/743)).
- Browse epics, tasks and workspaces in **Work** on phones. Filter by repository,
  see finished work and start drafts from the list
  ([#744](https://github.com/oodi-dev/oodi/pull/744)).
- Switch between Now, Terminals and Find on phones. Terminals lists sessions
  and their windows, shows splits and agent states, and lets you start a
  session or window
  ([#739](https://github.com/oodi-dev/oodi/pull/739)).

### Changed

- On phones, **Now** shows what needs you, running tasks and recent finishes.
  Browse by kind in **Find** and start work from **+** on any tab
  ([#749](https://github.com/oodi-dev/oodi/pull/749)).
- Chevrons fill the whole running segment in task and epic progress and move
  without a pause, so long segments no longer look mostly still
  ([T561](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A561-repeat-progress-chevrons)).
- Key hints use plain text. Press `?` in Files, Git or Processes to see all
  keys above the single row of hints. Press the prefix to see shortcuts in
  the expanded sidebar
  ([#746](https://github.com/oodi-dev/oodi/pull/746)).
- Live agents tiles show recent chat messages and pending requests. Select
  a tile and press `i` to reply in the full chat
  ([#742](https://github.com/oodi-dev/oodi/pull/742)).
- Fold any group in Workspaces by clicking its heading or pressing `Space`.
  Press `F` to fold all groups or `U` to unfold them.
  Cleaned up starts folded. Each tab remembers your choices
  ([#740](https://github.com/oodi-dev/oodi/pull/740)).
- The List and Timeline buttons in Tasks use icons to save toolbar space
  ([T557](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A557-task-layout-icons)).

## [0.0.270] - 2026-12-29

### Added

- Collapse desktop task reports with `u` or maximize them with `Z`.
  Accepted reports start collapsed
  ([#732](https://github.com/oodi-dev/oodi/pull/732)).

### Changed

- Running segments in task and epic progress show moving chevrons, unless
  animations are off. All segments now fill three rows of dots
  ([#738](https://github.com/oodi-dev/oodi/pull/738)).
- Tabs transfer less data when opening terminals over Tailscale and when
  loading chats and the task list over Tailscale or oodi connect
  ([#737](https://github.com/oodi-dev/oodi/pull/737)).
- The process viewer uses less bandwidth on remote connections by sending
  only changes after the initial snapshot
  ([#736](https://github.com/oodi-dev/oodi/pull/736)).
- Tabs load task descriptions and reports when you open a task, reducing
  the data sent on startup and reconnect
  ([#735](https://github.com/oodi-dev/oodi/pull/735)).

### Fixed

- With `appearance = "auto"`, a background browser or another device that
  reconnects no longer switches the color scheme for everyone. The scheme follows
  the client you focused last
  ([T582](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A582-auto-theme-last-focused)).
- Workspace changes use less bandwidth on servers with many workspaces
  ([#734](https://github.com/oodi-dev/oodi/pull/734)).
- Pane switches on slower connections no longer wait behind the entire task
  history on each task update
  ([#733](https://github.com/oodi-dev/oodi/pull/733)).
- Highlighted counts in the sidebar and token estimates in the epic list line
  up with the plain ones around them
  ([T541](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A541-align-highlighted-counts)).

## [0.0.269] - 2026-12-28

### Changed

- The top bar highlights the current window with a soft background so the
  focused pane's top border stands out
  ([#730](https://github.com/oodi-dev/oodi/pull/730)).
- In an epic's Tasks tab, workspace links line up beside task titles, with
  pane links underneath. On narrow screens both move below the task
  ([#729](https://github.com/oodi-dev/oodi/pull/729)).

## [0.0.268] - 2026-12-28

### Added

- `[tasks] max-active` limits how many tasks work at once across the server.
  Others are queued, with failed checks, conflicts and added reviews going
  before new tasks. Tasks waiting for checks or a merge don't count
  ([#725](https://github.com/oodi-dev/oodi/pull/725)).

### Changed

- On macOS, an idle server uses about 75% less CPU, as looking for agents no
  longer reads the command line of every process on the host
  ([T176](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A176-agent-reaper-scan-cost)).

### Fixed

- In an epic's Tasks tab, you can move the pointer onto a full workspace
  or pane name without losing it. Moving keyboard focus shows just the
  focused button's tooltip
  ([#728](https://github.com/oodi-dev/oodi/pull/728)).

- In narrow desktop windows, the active pane of a split keeps its gray line
  until you zoom it
  ([#727](https://github.com/oodi-dev/oodi/pull/727)).

- On desktop, browser Back and Forward now return to windows opened through
  Go to in the same session
  ([#723](https://github.com/oodi-dev/oodi/pull/723)).

- Pressed keys now fade out without leaving a solid rectangle behind
  ([T511](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A511-key-overlay-fade)).

## [0.0.267] - 2026-12-27

### Added

- Desktop epic details show how many tasks are finished, running, waiting
  for you or remaining. Task details show completed steps and what's next
  ([#721](https://github.com/oodi-dev/oodi/pull/721)).

### Changed

- Inset lines separate navigation groups in the expanded sidebar and make
  plan limits easier to distinguish from system stats
  ([#720](https://github.com/oodi-dev/oodi/pull/720)).

- Task timelines use dot patterns to distinguish steps without color. Waits
  appear above the steps they overlap
  ([#719](https://github.com/oodi-dev/oodi/pull/719)).

## [0.0.266] - 2026-12-27

### Changed

- Go to and Commands highlight the active result with a rounded background
  alone. Forced colors keep the outline
  ([#717](https://github.com/oodi-dev/oodi/pull/717)).

- Notifications, banners and chat requests now distinguish information,
  success, decisions and failures by shape, even without color
  ([#708](https://github.com/oodi-dev/oodi/pull/708)).

- Task and agent states stay still. An exclamation mark identifies a request
  and a cross marks an error, even without color. In chat, only running tool
  calls spin
  ([#706](https://github.com/oodi-dev/oodi/pull/706)).

- Progress bars fill rows of dots. On phones, epic summaries group finished,
  running and remaining tasks and highlight decisions, including requests
  from the planner and cleanup after a merge
  ([#705](https://github.com/oodi-dev/oodi/pull/705)).

- Git summaries keep even a single addition or deletion visible in the dot
  grid. On phones, the Live agents page shows oodi's terminal eyes when
  there's room
  ([#707](https://github.com/oodi-dev/oodi/pull/707)).

- Loading indicators now light up dots in a circle. They stay still when you
  turn off animations in oodi or request reduced motion on your device
  ([#703](https://github.com/oodi-dev/oodi/pull/703)).

### Fixed

- The Merge step stays complete when worktree cleanup needs help. Phones
  clear “Retrying.” as soon as the retried operation ends and keep Next available
  ([#715](https://github.com/oodi-dev/oodi/pull/715)).

- On phones, Task and Changes clear “Asked to merge.” as soon as the forge
  confirms the merge, even while cleanup is running
  ([#713](https://github.com/oodi-dev/oodi/pull/713)).

- Keyboard focus is visible on the primary permission choice and selected
  answers in chat
  ([#712](https://github.com/oodi-dev/oodi/pull/712)).

- In forced colors, an outline follows the current row in Git, Files and
  Processes
  ([#709](https://github.com/oodi-dev/oodi/pull/709)).

- In forced colors, switches show both positions and the loading indicator
  more clearly. Sliders have a solid thumb when enabled and a hollow one
  when disabled
  ([#711](https://github.com/oodi-dev/oodi/pull/711)).

- Loading labels stay in place when a button or the main view takes over.
  Reconnecting panes show a larger indicator above the message so it stays
  readable over terminal output
  ([#704](https://github.com/oodi-dev/oodi/pull/704)).

## [0.0.265] - 2026-12-26

### Added

- See how close agents are to their plan limits above the sidebar’s system
  stats. Select an agent to open Usage
  ([#700](https://github.com/oodi-dev/oodi/pull/700)).

- The sidebar warns when the server is under memory pressure. Hover or tap
  the memory meter to see pressure and swap usage. Memory sizes now match
  the process viewer ([#698](https://github.com/oodi-dev/oodi/pull/698)).

### Changed

- The interface now loads a smaller stylesheet and JavaScript bundle using
  oodi’s own design system
  ([#684](https://github.com/oodi-dev/oodi/pull/684)).
- Phones have a new UI. It shows one place at a time, from an overview down to an
  epic, a task, and its agent's chat or terminal. The top says where you are and in
  what state. The bottom has **Back**, named after where it goes, and the one thing
  you most likely want next. A swipe back does the same as **Back**, and pages come
  back as you left them
  ([#674](https://github.com/oodi-dev/oodi/pull/674),
  [#682](https://github.com/oodi-dev/oodi/pull/682)).
  - The overview shows what needs you, what is running, and what was merged or
    accepted since your last look on this device. When nothing is running, you can
    start drafts there ([#675](https://github.com/oodi-dev/oodi/pull/675)).
  - A task's page starts with its question, permission, or failure, with the choices
    and **Answer in words**. **Next** goes on to the next thing that needs you. Merge,
    Accept, and Start are at the bottom, and merging and accepting ask first. An epic
    shows its progress, its planner's last words, and its tasks by what they need.
    Reports, docs, and a branch's changes open to read
    ([#677](https://github.com/oodi-dev/oodi/pull/677)).
  - Chat fills the page, and **Terminal** at the top shows the same agent's terminal.
    Type the answer to a question in the message box. Your unfinished message comes
    back afterward ([#676](https://github.com/oodi-dev/oodi/pull/676)).
  - In a terminal, **Type** opens the keyboard with one row of keys. It replaces the
    buttons, pane map, and navigation drawer.
  - **Find** searches tasks, epics, workspaces, and windows by number, title, or name,
    and shows the recent ones before you type.
  - **More** has new tasks and chats, usage and plan limits, Settings, and, on a
    team server, your account. Settings, sign-in, and the New dialog say where you are
    and go back like every page.
  - Editors, the browser, files and Git, processes, splits, Live agents, the timeline,
    Recent windows, the command palette, key bindings, CPU and memory meters, and the
    Sandbox and Tailnet buttons are only on computers and tablets now. A link to one of
    them says so and offers the closest page.
- In narrow windows, the Tools menu in the status bar lists the window's panes
  instead of a map over the terminal
  ([#674](https://github.com/oodi-dev/oodi/pull/674)).
- Chat menus, pinned questions and permissions, and draft image previews now
  match the rest of oodi. On touchscreens the chat's header buttons, request
  controls and image removal buttons have 44px targets
  ([#672](https://github.com/oodi-dev/oodi/pull/672)).
- A chat's message box is now a plain text box on every device. On phones it
  grows with the text up to ten lines and suggests commands for `/` and files
  for `@`, as on desktops, and its buttons are 44px tall. In a short pane, a
  long draft leaves half of the space to the chat. Alt+Enter no longer sends
  ([#669](https://github.com/oodi-dev/oodi/pull/669)).
- Chat dictation shows what it hears below the text and types it at the caret.
  It no longer plays sounds or capitalizes, and it says why it couldn't start
  ([#669](https://github.com/oodi-dev/oodi/pull/669)).
- The navigation, account menu, location bar, status bar, pane title bars, and
  notifications match the rest. On tablets the navigation's rows and the bars
  at the top and bottom are 44px tall
  ([#670](https://github.com/oodi-dev/oodi/pull/670)).
- Chat messages and task reports use oodi’s Markdown and code styles.
  Pending tool calls show a still clock, and file links in a call open the
  editor directly from the keyboard
  ([#668](https://github.com/oodi-dev/oodi/pull/668)).
- The editor's tabs, search, and menus, Neovim's popups, the browser, VS Code's
  prompts, and scrollback search match the rest. On touchscreens tabs and fields
  are 44px tall. In the editor's tabs, arrows move the focus and Enter opens the
  file. Long signatures no longer push the word out of Neovim's completion menu
  ([#666](https://github.com/oodi-dev/oodi/pull/666)).
- The command palette and Go to match the rest. On tablets their results are at
  least 44px tall
  ([#667](https://github.com/oodi-dev/oodi/pull/667)).
- Epics and Usage use the same controls as Tasks. Usage totals now appear in
  bold monospace
  ([#664](https://github.com/oodi-dev/oodi/pull/664)).
- Sign-in and the smaller dialogs match the rest: **About**, **Key bindings**,
  confirmations, prompts, pickers, **Broadcast prompt**, config errors, popups,
  and the Multipass and Tailnet panels. On touchscreens rows and fields are
  44px tall
  ([#662](https://github.com/oodi-dev/oodi/pull/662)).
- Files, Git, and the process viewer use the same controls as the New dialog.
  Git additions and deletions keep their signs as readable as their text
  in light and dark themes
  ([#660](https://github.com/oodi-dev/oodi/pull/660)).
- Needs you, Tasks, Workspaces, and Live agents match the New dialog. A task's
  steps use the gray state shapes of the lists, with amber only for the step that
  needs you
  ([#658](https://github.com/oodi-dev/oodi/pull/658)).
- Settings, including Account, Members, and Connect, now matches the New
  dialog. Touch fields are 44px tall and selectors open as sheets on phones
  ([#654](https://github.com/oodi-dev/oodi/pull/654)).
- **Start planner** now matches **New epic**, including a checkbox for
  **Planner may start tasks**. The choice takes effect when you start the planner
  ([#649](https://github.com/oodi-dev/oodi/pull/649)).
- The New dialog, drafts, and **Add review** have a new look. On phones a draft
  fills the screen, and menus open as sheets at the bottom
  ([#647](https://github.com/oodi-dev/oodi/pull/647)).

### Fixed

- Tasks that merge once checks pass now wait for queued GitHub Actions
  workflows even before their jobs appear
  ([#699](https://github.com/oodi-dev/oodi/pull/699)).

- Chat planners now hear about finished tasks between turns even while a
  background command is still running
  ([#695](https://github.com/oodi-dev/oodi/pull/695)).
- Merged tasks retry worktree removal when files are still being written.
  **Clean up** also removes the branch when the merged pull request includes
  all its commits
  ([#694](https://github.com/oodi-dev/oodi/pull/694)).

- If the native editor fails to load, **Try again** replaces the opening
  spinner. If Vim keybindings fail to load, a message explains how to retry
  ([#685](https://github.com/oodi-dev/oodi/pull/685)).
- The first tap or click on Tasks, Usage and the other pages is no longer lost when
  the key hints at the bottom need more or fewer lines. The bar now keeps its height
  until you let go
  ([#683](https://github.com/oodi-dev/oodi/pull/683)).
- If you close **Add review**, **New doc**, **Save as profile**, or a section of Settings
  while its request is running, a toast says if it failed or the connection was
  lost. A late answer no longer opens an editor or affects the form you use by then
  ([#683](https://github.com/oodi-dev/oodi/pull/683)).
- **View pane** in a notification closes what covers the pane, such as Settings,
  as **View task** does
  ([#674](https://github.com/oodi-dev/oodi/pull/674)).
- Opening, scrolling or typing in a terminal on a phone keeps the desktop's
  grid. Swipe sideways to read it or choose **Fit to phone** to resize it
  for everyone ([#673](https://github.com/oodi-dev/oodi/pull/673)).
- Pinned chat requests keep their choices and permission text reachable
  in short panes with draft images. The request arrows wrap together in
  narrow panes ([#672](https://github.com/oodi-dev/oodi/pull/672)).
- Chat can display agent questions with field names such as `constructor`
  ([#672](https://github.com/oodi-dev/oodi/pull/672)).
- In Safari, confirming an input method conversion in a chat answer no longer
  submits it ([#672](https://github.com/oodi-dev/oodi/pull/672)).
- A chat message keeps its text and images if it can't be sent while oodi
  reconnects
  ([#669](https://github.com/oodi-dev/oodi/pull/669)).
- `Cmd+Enter` sends a chat message now on macOS, as `Ctrl+Enter` does
  ([#669](https://github.com/oodi-dev/oodi/pull/669)).
- The key bar on tablets no longer scrolls up and down
  ([#670](https://github.com/oodi-dev/oodi/pull/670)).
- The navigation drawer doesn't open again by itself after the window was wide
  ([#670](https://github.com/oodi-dev/oodi/pull/670)).
- In Recent windows, Tab reaches the windows, and Enter opens the one that has the focus
  ([#670](https://github.com/oodi-dev/oodi/pull/670)).
- Typing a name in a selector and pressing Enter right after opening it chooses
  the match. Enter could close the list and keep the old choice
  ([#670](https://github.com/oodi-dev/oodi/pull/670)).
- Keys pressed right after closing a menu or a selector go to the control that
  opened it instead of getting lost
  ([#670](https://github.com/oodi-dev/oodi/pull/670)).
- The browser's page gets the keyboard when it answers right as the browser opens
  or retries. The address bar could keep it
  ([#666](https://github.com/oodi-dev/oodi/pull/666)).
- Enter or Escape that ends an input method's conversion no longer steps through or
  closes the editor's Find and scrollback search, or leaves the browser's address bar
  ([#666](https://github.com/oodi-dev/oodi/pull/666)).
- **Close epic** no longer counts the last consent to cancel tasks for a moment when
  its confirmation opens again
  ([#666](https://github.com/oodi-dev/oodi/pull/666)).
- In the command palette and Go to, a mouse at rest no longer takes the highlight
  from the best match as results change under it
  ([#667](https://github.com/oodi-dev/oodi/pull/667)).
- In Safari, the Enter that ends an input method's conversion no longer commits,
  creates a file, or runs a Git action
  ([#667](https://github.com/oodi-dev/oodi/pull/667)).
- In Safari, turning the wheel up one step or pressing Page Up while a chat reply
  streams in stops following it. The chat could scroll straight back down
  ([#657](https://github.com/oodi-dev/oodi/pull/657)).
- A chat reply that arrives as the chat changes its height scrolls in smoothly
  instead of jumping
  ([#657](https://github.com/oodi-dev/oodi/pull/657)).
- An empty chat says **Send a message to start** once its agent runs
  ([#657](https://github.com/oodi-dev/oodi/pull/657)).
- Tasks, Needs you, and Workspaces no longer flash or announce an empty list
  while loading ([#656](https://github.com/oodi-dev/oodi/pull/656)).
- A chat agent can report a follow-up step immediately without getting stuck
  waiting for approval of its own report
  ([#646](https://github.com/oodi-dev/oodi/pull/646)).

## [0.0.264] - 2026-12-24

### Added

- Report tasks can accept their report automatically once their work is done,
  so tasks that depend on them and an epic's planner go on while you're away.
  Choose **Accept once the work is done** under **Acceptance**, or use
  `--report --auto-accept` or `oodi task set-accept ID auto`. If accepting
  would discard work or stop programs, the task asks you instead
  ([T455](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A455-auto-accept-reports)).

### Changed

- The desktop location bar shows a searchable session menu and numbered tabs
  for every window. Workspace windows link to their epic, task and workspace.
  Pages show their title and actions. The `>` prefix action is now
  `session-menu` (formerly `location-menu`)
  ([#650](https://github.com/oodi-dev/oodi/pull/650)).
- **Recent** and **Go to** with an empty search list each window once as
  `session:window`, such as `oodi:main`. Switching panes leaves the list
  unchanged. Type `s ` or `p ` in **Go to** to find sessions or panes
  ([T454](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A454-recent-windows)).

### Fixed

- Opening a task's branch or step changes no longer leaves **Connecting…**
  in the Files header
  ([T458](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A458-files-idle-status)).
- When a chat's agent can't start, the chat says why and what to do, for
  example that the Claude Code it found is older than chats support. It could
  say only "The agent isn't running". **Try again** starts the agent in the
  same chat and sends the message it never got. Tasks, epics and workspaces
  show the reason too, and Health warns about agents too old for chats
  ([T456](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A456-chat-agent-start-failure)).
- When Neovim or the browser can't start, the pane reliably says why. It could
  say only that the connection closed
  ([T427](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A427-speed-up-browser-ci)).
- The Epics page no longer shows **No epics yet** for a moment while its epics
  load
  ([T427](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A427-speed-up-browser-ci)).

## [0.0.263] - 2026-12-23

### Added

- An epic's planner can delete a draft it created itself, for example when it
  consolidates its plan. It can't once a user has edited the draft, the task
  has run or another task depends on it
  ([#629](https://github.com/oodi-dev/oodi/pull/629)).
- Tasks can merge their pull request without waiting for checks. Choose
  **Merge without waiting for checks** under **Merging**, or use
  `--auto-merge-unchecked` or `oodi task set-merge ID auto-unchecked`. The
  forge's rules, such as required checks, still apply
  ([T422](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A422-merge-without-checks)).

### Changed

- The app icon is now a dark outline on a warm off-white background, on the
  desktop, the iOS home screen, and as an installed web app
  ([T424](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A424-light-app-icon)).
- The Tasks page, an epic's tasks, and Go to list tasks waiting for you first,
  then active ones, closest to done first. **Drafts** moves down to just above
  **Finished**
  ([T421](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A421-task-group-order)).
- An epic's action row no longer repeats **Docs** and **Planner**. Use the
  Docs tab, and **Go to pane** or **Go to window** in the Planner section
  ([T418](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A418-remove-epic-docs-planner-buttons)).
- **Tasks** in the sidebar and phone drawer shows only the number of started
  tasks, such as `2` instead of `2/21`, and no number when none has started.
  The tooltip lists drafts last
  ([T426](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A426-started-task-count)).

- **Sessions** returns to this tab's last window. Use the session menu in
  the location bar to create, rename, or kill a session, or **Go to** to
  find one. The side nav groups dialogs, pages, Sessions, and Recent
  ([#632](https://github.com/oodi-dev/oodi/pull/632)).
- Notifications stack in the top right corner on every page, window and
  dialog, up to three at once with the newest on top. They cover what is there
  and never move it. The bell is gone. A failed epic action shows
  a notification instead of a banner on the epic's page
  ([#638](https://github.com/oodi-dev/oodi/pull/638)).

### Fixed

- A task's agent no longer waits for you to approve its own
  `oodi task report`. This applies to every agent in chats, and to
  Antigravity CLI in terminals
  ([T423](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A423-auto-approve-task-report)).
- The current window's underline in the location bar no longer merges with the
  active pane's top border, and pane badges keep a gap below that border
  ([T428](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A428-separate-window-underline)).

## [0.0.262] - 2026-12-23

### Added

- Choose the planner’s agent, model, and effort when starting or retrying a
  planner on the epic page
  ([#628](https://github.com/oodi-dev/oodi/pull/628)).

- Collapse task groups in an epic’s Tasks tab and keep their live counts.
  Each browser tab remembers your choices separately for each epic
  ([#598](https://github.com/oodi-dev/oodi/pull/598)).

- The phone dock shows the current session and window together, even with
  the keyboard open. Tap the names to open the navigation drawer
  ([#581](https://github.com/oodi-dev/oodi/pull/581)).
- **Needs you** shows blocked agents outside tasks and opens their panes
  directly. It also lists tasks with pending agent requests during review
  and checks ([#561](https://github.com/oodi-dev/oodi/pull/561)).

### Changed

- Find in the native editor selects the first match and shows the current
  match and total or **No matches**. The editor status and file preview
  keep the filename visible on narrow screens
  ([#619](https://github.com/oodi-dev/oodi/pull/619)).

- The editor and browser buttons show what covers the pane and hide it, even
  if another editor is configured. If Neovim, VS Code, or the browser doesn't
  start, the pane explains why and offers **Retry** and **Close**
  ([T338](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A338-embedded-surfaces)).
- An epic shows **Deleting…** on its page and in the list until the server
  answers, even if you open another epic or page meanwhile. A refusal shows
  once and keeps the epic
  ([#607](https://github.com/oodi-dev/oodi/pull/607)).
- Under an epic's tasks, each pane button shows its number in a badge, so
  **0 Shell** no longer reads as a count. Hover or focus a workspace or pane
  button to see where it goes. Task ages line up at the right edge
  ([#606](https://github.com/oodi-dev/oodi/pull/606)).
- Tasks and Needs you put the filter above the list or timeline at every screen size
  ([#603](https://github.com/oodi-dev/oodi/pull/603)).
- **Files** and **Git** label **Open on server** before a binary file opens in
  the default app on the machine running oodi. The browser stays open and
  reports whether the server accepted the request
  ([#605](https://github.com/oodi-dev/oodi/pull/605)).
- Open a task from its workspace's row, and an epic from its planner's. An
  epic's **needs you** count opens **Needs you** with its tasks and planner
  request. Browser Back returns to the same filter and row
  ([T323](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A323-linked-references)).
- The **New** dialog keeps unfinished Task, Epic and Workspace forms when you
  close it or go elsewhere in the same browser tab. **Discard** clears the
  form shown. If you reopen it from another epic, report or repository, you
  choose which to use. Clicking outside now closes the dialog
  ([#600](https://github.com/oodi-dev/oodi/pull/600)).
- **Tasks** replaces the dots with started and unfinished counts, such as
  `3/12`, in the sidebar and phone drawer. When the sidebar is collapsed,
  the counts appear under the icon. The tooltip breaks down started tasks
  by stage and shows how many are blocked
  ([#580](https://github.com/oodi-dev/oodi/pull/580)).
- Settings lists its sections beside the settings and counts search matches
  in each. On phones and in small windows, the list opens each section and
  Back returns to it
  ([#592](https://github.com/oodi-dev/oodi/pull/592)).
- Settings shows pending edits, separates browser choices from temporary
  server changes and file writes, and asks before discarding edits or
  resetting overrides. Notifications shows when the browser blocks alerts
  ([#567](https://github.com/oodi-dev/oodi/pull/567)).
- **Go to**, Recent and breadcrumbs use the same workspace titles and omit
  repeated pane names. Go to keeps distinct window endings and pane numbers
  visible during searches ([#587](https://github.com/oodi-dev/oodi/pull/587)).
- **New epic** stays in the Epics header. Find **Docs**, **Planner**, and
  **New task** under the selected epic's title on every tab
  ([#564](https://github.com/oodi-dev/oodi/pull/564)).
- **Workspaces** shows task progress and live agent requests. **Live agents**
  names owners and keeps tiles in list order as agents change state
  ([#565](https://github.com/oodi-dev/oodi/pull/565)).
- On touch screens, **Files** and **Git** have larger rows and show actions
  for the selected item. Tap **Filter** to narrow the list or **Search** in
  Files to find names and contents. Keyboard navigation resumes when you
  finish or cancel a rename
  ([#559](https://github.com/oodi-dev/oodi/pull/559)).
- Page titles are now headings. On a detail page, click the page name to
  return to the filtered list. Only the last step's menu shows the shortcut
  for **Up a level**. Desktop page controls have more room above and below
  ([#553](https://github.com/oodi-dev/oodi/pull/553)).
- Open **Recent** on the collapsed sidebar to see the same seven places
  as in the expanded sidebar and phone drawer. Window names come first,
  pane numbers stay visible, and whole sessions are labeled
  ([#555](https://github.com/oodi-dev/oodi/pull/555)).
- **Sessions** cards keep names and live previews aligned even with many
  windows. Click **+N** or press `+` to choose from the remaining windows.
  Arrow keys bring the selected window into the row. After you kill a
  session, the next selection scrolls into view
  ([#554](https://github.com/oodi-dev/oodi/pull/554)).
- In team mode, appearance, animations, dark and light schemes, and terminal
  fonts now stay in your browser. Choose **Use server defaults** in Settings
  to follow the team’s choices again
  ([#558](https://github.com/oodi-dev/oodi/pull/558)).

### Fixed

- A chat following live replies keeps its last lines above the message box when
  its pane gets shorter or its header wraps
  ([#624](https://github.com/oodi-dev/oodi/pull/624)).
- If a task, epic or workspace can't be created after you leave its **New**
  form, a notification says so and names the form to go back to. The form
  keeps the error and your input. A task's failure no longer shows twice while
  its form is open
  ([#627](https://github.com/oodi-dev/oodi/pull/627)).
- Find in the native editor no longer freezes large files while you type a
  query, edit, select or hold `Enter`. The count stays blank until the whole
  file has been searched
  ([#626](https://github.com/oodi-dev/oodi/pull/626)).
- Double-clicking **Retry** after VS Code doesn't start no longer starts it
  twice, which could double the wait
  ([#622](https://github.com/oodi-dev/oodi/pull/622)).
- `F3` and `Shift+F3` step through matches from the native editor's Find
  field, not only from the text
  ([#621](https://github.com/oodi-dev/oodi/pull/621)).
- Resizing the window or the sidebar keeps the line you're reading in chat
  where it was and no longer jumps back to live replies. If the line can't
  stay there, chat keeps it as close as it can and offers **New messages**
  when more arrives
  ([#620](https://github.com/oodi-dev/oodi/pull/620)).
- Notifications no longer cover **Retry** and **Close** when Neovim, VS Code
  or the browser doesn't start, even in a small pane or on a phone
  ([#618](https://github.com/oodi-dev/oodi/pull/618)).
- The notification under the pointer stays when Neovim, VS Code or the browser
  doesn't start in another pane. Sometimes the newest one replaced it
  ([#623](https://github.com/oodi-dev/oodi/pull/623)).
- Chat keeps your place in older messages when you switch sessions and
  come back, even if new replies arrived while you were away
  ([#614](https://github.com/oodi-dev/oodi/pull/614)).
- Desktop notifications can appear over the planner beside a full task list
  without moving the page. The bell still opens the queue when a chat has
  too little room for a card
  ([#612](https://github.com/oodi-dev/oodi/pull/612)).
- Chat keeps following replies when its width changes quickly, such as while
  dragging the window's edge. The latest rows no longer slip behind the
  message box
  ([#610](https://github.com/oodi-dev/oodi/pull/610)).
- Pressing Back repeatedly on Android no longer breaks a dialog that has to
  stay open, such as **Connection lost**, a popup or a form being saved. What
  you type no longer reaches the terminal behind it. Settings and its discard
  question keep answering Back
  ([#604](https://github.com/oodi-dev/oodi/pull/604)).
- Usage keeps the token type and time range controls in place when plan
  limits load, so a click or tap still reaches the selected option
  ([#599](https://github.com/oodi-dev/oodi/pull/599)).

- Back and Forward restore the filter, selection and link focus on repeated
  visits to Tasks, Needs you, Epics and Workspaces, including finished tasks
  revealed with **Show more**
  ([#608](https://github.com/oodi-dev/oodi/pull/608)).

- The session menu in **Live agents** opens below its button and stays
  beside it when a notification appears or expires
  ([#597](https://github.com/oodi-dev/oodi/pull/597)).
- Files, Git changes and Git history keep every character and Backspace
  when you filter quickly
  ([#594](https://github.com/oodi-dev/oodi/pull/594)).
- Typing quickly in a Files, Git changes or Git history filter no longer
  causes an internal error. The Git status of folders stays visible while
  you filter Files
  ([#601](https://github.com/oodi-dev/oodi/pull/601)).
- System details in **About oodi** put labels above their values on phones,
  so words no longer break in the middle
  ([#592](https://github.com/oodi-dev/oodi/pull/592)).
- Tasks, Needs you, Epics and Workspaces now offer **Clear filter** when
  a search has no matches and distinguish that from an empty page. Tasks
  and Needs you keep filter focus and selection when the toolbar moves
  ([#588](https://github.com/oodi-dev/oodi/pull/588)).
- **Close epic** requires consent before canceling unfinished work and
  reports a refusal once. Epics explain when tasks or a planner workspace
  prevent deletion ([#582](https://github.com/oodi-dev/oodi/pull/582)).
- Connect and team sign-in keep the passkey button disabled until it can
  respond to the first click, tap or keypress
  ([#583](https://github.com/oodi-dev/oodi/pull/583)).
- **Files** explains why a folder won’t open, identifies the directory still
  on screen and offers **Retry**. Content searches keep matches with a warning
  when some files are unreadable. Long queries wrap in empty results
  ([#575](https://github.com/oodi-dev/oodi/pull/575)).
- Restarting during workspace setup or Retry now preserves the workspace
  window and shell or finishes opening them on startup. Pending task steps
  and workspace agents still waiting for their instructions resume too
  ([#585](https://github.com/oodi-dev/oodi/pull/585)).
- The location bar shortens long titles as it narrows, keeping the task
  title visible longer
  ([#584](https://github.com/oodi-dev/oodi/pull/584)).
- Short sidebars leave more room for **Recent**. Landscape phone drawers
  show Recent beside the page links. Opening the drawer no longer triggers
  footer tooltips, and page hints work after dismissing the drawer
  ([#573](https://github.com/oodi-dev/oodi/pull/573)).
- Switching to the terminal hides the chat’s scroll button immediately.
  Returning to chat keeps your place and the **New messages** indicator
  ([#570](https://github.com/oodi-dev/oodi/pull/570)).
- Chat keeps following replies when background work finishes and the agent
  resumes. Before, later output could slip behind the message box
  ([#591](https://github.com/oodi-dev/oodi/pull/591)).
- Chat now shows its pane number and honors pane titles. Search leaves the
  number visible. **Display panes** highlights the active pane and keeps
  numbers readable over terminal output
  ([#577](https://github.com/oodi-dev/oodi/pull/577)).
- Retry a lost connection without reloading or losing edits. About lets you
  retry failed update checks. **Show error** includes the server config path
  when available and explains how to retry loading it
  ([#569](https://github.com/oodi-dev/oodi/pull/569)).
- Git actions reflect the selected change and explain when a first commit
  or base branch is missing. Files marks changed files and names clean
  folders ([#572](https://github.com/oodi-dev/oodi/pull/572)).
- Sign-in and pairing pages fit narrow screens and explain how to replace unusable
  links. Spent team invites are caught before you enter your name and email
  ([#560](https://github.com/oodi-dev/oodi/pull/560)).
- Rotating a phone with **Keys** open brings back the pane minimap whenever
  the full dock fits
  ([#566](https://github.com/oodi-dev/oodi/pull/566)).
- Notifications and **Dismiss all** stay clear of dialog controls, page
  actions, the chat composer and the phone dock. Use **+N more** to review
  waiting notifications, including errors, without dismissing any
  ([#557](https://github.com/oodi-dev/oodi/pull/557)).
- Small chat panes keep permission and question actions in view. Use **Inspect
  request** to read the full command and reason, and **Chat settings** to
  change the model, effort or mode. Plans start folded in small panes.
  The message controls stay on the right and leave more room for the
  transcript and **Resume**
  ([#556](https://github.com/oodi-dev/oodi/pull/556)).
- Hover a draft image or focus its Remove button to read the filename
  beside the previews without covering chat permission buttons
  ([#563](https://github.com/oodi-dev/oodi/pull/563)).
- Tasks show pending agent requests alongside report readiness. **Go to agent**
  takes you to the request, and **Accept** asks before closing it unanswered
  ([#552](https://github.com/oodi-dev/oodi/pull/552)).
- **Go to** and `oodi pick` mark the keyboard selection even when the pointer
  rests on another row. **Recent windows** separates each shortcut from its
  `session:window` label
  ([#562](https://github.com/oodi-dev/oodi/pull/562)).
- The **Go to** footer lines up again. Press Ctrl+/ or click **Filter by
  type** to see which letter to type, then Space, for only epics, tasks,
  workspaces, sessions or panes. It also works on phones
  ([pull request](https://github.com/oodi-dev/oodi/pulls?q=is%3Apr+head%3A368-go-to-filter-hint)).

## [0.0.261] - 2026-12-21

### Added

- A **Sessions** page (`/sessions`) shows a card per
  session with its windows and their live thumbnails, grouped into your
  sessions, those holding task and workspace windows, and system sessions.
  Click a window or thumbnail to open it, or the card for its active window.
  Arrow keys move between windows and cards, and the card's menu or `m` and
  `x` rename and kill. The unbound `page-sessions` action opens it
  ([#542](https://github.com/oodi-dev/oodi/pull/542)).

### Changed

- Zooming a pane (`prefix + z`) animates like a split: its box grows to fill
  the window over the other panes and shrinks back on unzoom, and pressing it
  again mid-motion reverses. A pane's second layout motion now animates too
  ([#551](https://github.com/oodi-dev/oodi/pull/551)).
- Key actions and config names follow the windows and pages wording:
  `[agents-keys]` is `[page-keys]`, the `agents` action (toggle last page and
  window) is `toggle-page`, `panes` (return to window) is `return-to-window`,
  the `agents-*` page actions are `page-*` (`page-tasks`, `page-sessions`, and
  the rest), and `start-view`'s `panes` and `agents` are `window` and `page`.
  Settings' key groups are **Windows**, **Pages**, and **Shared**. Edit the
  table, action names, and `start-view` value in your config.toml; the old
  names are config errors. When two actions you set share a key, the
  alphabetically first still wins, and the new names sort differently (with
  `choose-tree` and `page-usage` on one key, Go to now wins over Usage), so
  check such keys ([#550](https://github.com/oodi-dev/oodi/pull/550)).
- One frame instead of the Panes and Agents views. The side nav is one list
  everywhere: **Go to**, **Needs you**, **Epics**,
  **Tasks**, **Workspaces**, **Sessions**, **Live agents** (was Live panes),
  **Usage**, **Commands**, then **Recent**. Sessions and windows are no longer
  listed in the nav; open them from Go to or the Sessions page. Tasks carries
  the running-task dots, and the collapsed rail shows the same items as icons.
  Pages drop the `/agents` prefix: `/tasks/12`, `/epics/3`, `/sessions`,
  `/live` ([#547](https://github.com/oodi-dev/oodi/pull/547)).
- A location bar on top of every window and page replaces the status bar on
  desktop. It shows where you are, such as `E38 › T264 › W281 oodi:task-264 ›
  .0`, a plain session's window tabs, or a page and its item, with the
  window's tools or the page's actions on its right. Each step opens a menu
  of the places beside it, with their states, and **Up a level**.
  `prefix + Backspace` goes up a level and `prefix + >` opens the last step's
  menu. Toasts move to the bottom right below it, or the top right over a
  dialog. Phones and narrow screens keep their footers
  ([#549](https://github.com/oodi-dev/oodi/pull/549)).
- Task, epic, and agent states show as gray shapes instead of colors: filled
  while working, half filled when ready to merge or accept, a ring when done,
  and a dashed ring for drafts and blocked tasks. Amber is left for what needs
  you, and errors stay red
  ([#541](https://github.com/oodi-dev/oodi/pull/541)).
- **Go to** (`prefix + s`) replaces the session switcher: one search over
  epics, tasks, workspaces, sessions, windows, and agent panes, each shown with
  its path, such as the epic and task above a workspace, and its state. With
  nothing typed it lists what you opened recently. Type `e`, `t`, `w`, `s`, or
  `p` and a space for one kind; Tab lists the selected result's tasks, windows,
  or panes, and Shift+Tab goes up a level. The `choose-session` key action is
  now `go-to`. Go to has no window previews or keys to create, rename, or
  close, and shows branches as text, without git status
  ([#545](https://github.com/oodi-dev/oodi/pull/545)).
- Sessions no longer have colored gradient icons: where a session needs a
  glyph, it's a plain terminal one. The active pane's top
  line and the current window tab's underline are a quiet gray from the
  theme's text color instead of blue; a zoomed pane keeps its magenta line
  ([#540](https://github.com/oodi-dev/oodi/pull/540)).
- The epic page shows what runs under each task: a chip with its workspace's
  session and window that opens the window, and for the selected task and
  running ones a chip per pane, with its agent's state, that selects the pane.
  Left and Right reach a selected task's chips. A task without a workspace
  says so ([#544](https://github.com/oodi-dev/oodi/pull/544)).
- **Recent** lists the places you were last at every level: epics, tasks,
  workspaces, sessions, windows, and panes, each with a mono tag such as
  `E38`, `T264`, `W280`, `:dev`, or `:dev.1`. A task's window counts as the
  task, and a pane once you move to it. The nav shows seven, with the place
  you're at selected, and the collapsed rail shows them as small tags. Go to
  lists the same places with nothing typed
  ([#548](https://github.com/oodi-dev/oodi/pull/548)).

## [0.0.260] - 2026-12-21

### Changed

- Only what needs you pulses: blocked agents, tasks in **Needs you**, and
  errors. Work in progress holds still: window tabs show a blue dot instead of
  a spinner for a working agent, and task dots, steps, session icons, and the
  dots of language servers and the sandbox no longer move. A finished turn's
  dot holds still too
  ([#521](https://github.com/oodi-dev/oodi/pull/521)).
- The Health tab shows one spinner while its checks run instead of one per
  check ([#521](https://github.com/oodi-dev/oodi/pull/521)).
- Forms and confirmations use checkboxes for choices that apply when you
  submit, and show both options side by side for choices such as a task's
  **Outcome**, a session's **Runs on**, and an invite's **Role**
  ([#522](https://github.com/oodi-dev/oodi/pull/522)).
- Every icon button has a tooltip, with its key where it has one, except the
  phone controls. Buttons that act on a task or workspace show a spinner
  while their request runs
  ([#523](https://github.com/oodi-dev/oodi/pull/523)).
- Badges mark what needs your attention. Epic and planner states, token
  counts, and agent setup are plain text unless something is wrong, and a
  compaction that's ready to review gets a warning badge
  ([#519](https://github.com/oodi-dev/oodi/pull/519)).
- Confirmations for killing panes and windows, removing a worktree, sandbox
  actions, and commands name the action in their title and button, such as
  "Kill pane?" with **Kill pane**, instead of "Confirm action"
  ([#520](https://github.com/oodi-dev/oodi/pull/520)).
- Loading and reconnecting show a small spinner beside still text instead of
  pulsing text. Connection errors show their text alone
  ([#524](https://github.com/oodi-dev/oodi/pull/524)).
- The side nav's system stats are a dot-matrix display in the text color. The
  network has a plot of its last minute, with upload above the line and
  download below it, and cores sharing a CPU bar show the busiest of them
  ([#526](https://github.com/oodi-dev/oodi/pull/526)).
- A compaction that's ready to review also has a warning badge in the list of
  epics and beside **Compaction** in the epic's header
  ([#534](https://github.com/oodi-dev/oodi/pull/534)).
- **Clean up stale** shows a spinner until every workspace is done, and can't
  start twice. While a review is removed from a task, its button shows a
  spinner and the others are disabled instead of all disappearing
  ([#534](https://github.com/oodi-dev/oodi/pull/534)).
- The Git footer names the state of its diff options, as in "ignore
  whitespace: off" and "context: 3", and a Git popup's arguments say whether
  they are on or off ([#533](https://github.com/oodi-dev/oodi/pull/533)).
- Prompts are titled "Rename session", "New session", "New worktree", and
  "Rename window". The command palette and file searches name the query that
  found nothing, and the file browser says why a folder shows nothing and
  what to do next. Tasks under **Drafts** and **Blocked**, and on their epic's
  page, leave out the badge their heading or page already shows. A task's
  description shows three lines before **Show more**, which appears only when
  more is hidden. On an epic's **Docs** tab, a doc opens from its name instead
  of anywhere in its row ([#535](https://github.com/oodi-dev/oodi/pull/535)).

### Fixed

- A task whose agent rebased, amended, or reset commits oodi had already
  pushed no longer stops with a rejected push: oodi now overwrites its own
  last push, but never someone else's. If someone else pushed to the task's
  branch, the task asks you to merge their commits and retry. Agents are also
  told to merge the base rather than rebase pushed commits
  ([#546](https://github.com/oodi-dev/oodi/pull/546)).
- Text and controls are easier to read, also while hovered or pressed: key
  caps, secondary text, unselected tabs, filled menus such as **Open
  repositories**, details on the focused file row, and the `+` and `-` signs
  in diffs. In light schemes, badges, links, diff text, and slider thumbs have
  more contrast too. This works for your own color schemes as well
  ([#533](https://github.com/oodi-dev/oodi/pull/533)).
- The keyboard's focus outline shows on all sides of a list's rows, and the
  headers of task groups use the theme's outline
  ([#534](https://github.com/oodi-dev/oodi/pull/534)).
- Files and Git show one spinner while they connect, in the list, and the
  "Connection lost" dialog shows one beside "Reconnecting…". A chat's tool call
  that waits for your permission shows a clock instead of a spinner
  ([#534](https://github.com/oodi-dev/oodi/pull/534)).
- The process viewer no longer says "No processes" while it connects
  ([#534](https://github.com/oodi-dev/oodi/pull/534)).
- **Kill session** in the command palette, and a key bound to `kill-session`,
  ask before ending the session with its windows and panes
  ([#530](https://github.com/oodi-dev/oodi/pull/530)).
- **Shut down VS Code** in the command palette, a key bound to
  `shut-down-vscode`, and **Shut down** in the status bar's VS Code menu ask
  first while VS Code runs, as it closes for everyone connected and stops its
  terminals ([#538](https://github.com/oodi-dev/oodi/pull/538)).
- On phones, the Usage charts' labels are readable and the heading no longer
  shares its line with the controls. The process viewer's header shows its
  summary on its own line instead of cutting everything short, and Git mode
  keeps the current directory's name in view. CPU usage of 100% or more no
  longer touches the next column at any screen size
  ([#531](https://github.com/oodi-dev/oodi/pull/531)).
- On phones, the session switcher shows repositories and branches on a line
  below each name instead of cutting them to a letter or two, an epic's docs
  keep their names whole, with their token count and controls on a line below,
  and **Open repositories** sits below the repository field instead of
  squeezing it ([#532](https://github.com/oodi-dev/oodi/pull/532)).

## [0.0.259] - 2026-12-19

### Changed

- Workspace badges show a task as `T17` instead of `Task T17`
  ([#516](https://github.com/oodi-dev/oodi/pull/516)).
- Panes sit flush, with hairlines between them instead of gaps. A line along
  the top marks the active pane, and the others are slightly dimmed. The
  Agents view follows suit, with live panes filling its width and height, and
  corners are sharper throughout
  ([#515](https://github.com/oodi-dev/oodi/pull/515)).
- `pane-switch-border` animates the new top line. Its `trace` style is gone:
  use `wipe`, `sweep`, or `none`
  ([#515](https://github.com/oodi-dev/oodi/pull/515)).

### Fixed

- **Clean up** on a task stops programs left in its worktree, such as a dev
  server, after listing them in its confirmation. The cleanup after a merge
  still waits for you, and names each program and its window
  ([#517](https://github.com/oodi-dev/oodi/pull/517)).

## [0.0.258] - 2026-12-19

### Changed

- Tasks use `T17` so their numbers stay distinct from issue and pull request
  numbers. The CLI accepts `T17`, `t17`, and `17`. Epic sessions use `E17`
  ([#514](https://github.com/oodi-dev/oodi/pull/514)).

### Fixed

- `oodi workspace promote` prints the new task number and exits successfully.
  Agent context identifies workspaces owned by tasks and epic planners
  ([#513](https://github.com/oodi-dev/oodi/pull/513)).
- Completing a Vim command in the native editor no longer scrolls the editor
  sideways ([#512](https://github.com/oodi-dev/oodi/pull/512)).

## [0.0.257] - 2026-12-19

### Added

- Tasks notify you when an agent ends a turn waiting on background work,
  including any question it left ([#510](https://github.com/oodi-dev/oodi/pull/510)).

### Fixed

- Tasks alert you when an agent needs help even while another task waits
  for Git or the forge ([#511](https://github.com/oodi-dev/oodi/pull/511)).

## [0.0.256] - 2026-12-18

### Added

- Agents in an epic get log entries from direct pull request dependencies
  in other epics ([#507](https://github.com/oodi-dev/oodi/pull/507)).
- Review the changes from a single task step and switch to the whole branch
  ([#506](https://github.com/oodi-dev/oodi/pull/506)).
- Review Branch changes in Git mode or open them from a pull request task
  ([#505](https://github.com/oodi-dev/oodi/pull/505)).
- Create a pull request task from a ready or accepted report with the report
  as a dependency ([#504](https://github.com/oodi-dev/oodi/pull/504)).
- Create, review, copy and accept Markdown reports in the Agents view
  ([#503](https://github.com/oodi-dev/oodi/pull/503)).
- Read a report task's Markdown with `oodi task show ID --report`. Dependent agents
  get the command, and epic logs preview accepted reports
  ([#502](https://github.com/oodi-dev/oodi/pull/502)).
- Tasks can deliver a reviewed Markdown report. Use `oodi task create --report`
  and `oodi task accept` to release dependent tasks. Existing tasks and profiles
  reset to manual merging
  ([#501](https://github.com/oodi-dev/oodi/pull/501)).

### Changed

- Agents notify you as soon as they are waiting on background work and
  name what is still running
  ([#508](https://github.com/oodi-dev/oodi/pull/508)).

### Fixed

- Returning to oodi no longer brings up older unread pane and Needs you
  alerts in waves ([#509](https://github.com/oodi-dev/oodi/pull/509)).

## [0.0.255] - 2026-12-18

### Changed

- Git mode opens faster in large repositories with few changes
  ([#497](https://github.com/oodi-dev/oodi/pull/497)).

### Fixed

- Disabling update checks no longer causes hundreds of idle server wakeups
  per second starting one minute after launch
  ([#496](https://github.com/oodi-dev/oodi/pull/496)).
- Replies appear faster and scroll more smoothly in long chats
  ([#498](https://github.com/oodi-dev/oodi/pull/498)).
- Live chats keep following replies when the oldest entries drop out of view
  ([#500](https://github.com/oodi-dev/oodi/pull/500)).

## [0.0.254] - 2026-12-16

### Changed

- Blue toasts tell you when an agent finishes or waits for a prompt, or a task
  is ready to merge. Yellow flags warnings and requests for help. Toasts show
  clickable Markdown links, and OS notifications show their labels. Upgrading
  from 0.0.253 requires a server restart
  ([#487](https://github.com/oodi-dev/oodi/pull/487)).

### Fixed

- On macOS, switching Home Manager or running `oodi install` from a pane no
  longer leaves oodi stopped. Changes to Home Manager's wrapper and the
  default coreutils store path keep shells running
  ([#488](https://github.com/oodi-dev/oodi/pull/488)).

## [0.0.253] - 2026-12-16

### Added

- Team mode: members can sign in with Microsoft Entra ID or Google Workspace
  instead of a passkey and an invite. Their accounts are made on first sign-in,
  and an Entra app role or a list of addresses names the admins. Not yet tried
  against real Entra and Google tenants, so keep an admin with a passkey. See
  Single sign-on in the docs
  ([#469](https://github.com/oodi-dev/oodi/pull/469)).
- Team mode: when you turn on single sign-on, members who joined with a passkey
  link their company account once and keep their tasks and home. Tell them to sign
  in with their passkey first: starting with the company account makes a second,
  separate member. From then on only admins have passkeys, and invites are off.
  Settings → Members shows how each person signs in
  ([#470](https://github.com/oodi-dev/oodi/pull/470)).
- Team mode: with single sign-on, oodi asks the provider about once an hour
  whether it still admits each linked member, and follows their role. Someone it
  refuses is signed out and their terminals close until they sign in through it
  again. What runs in their panes goes on. An outage at the provider suspends
  nobody, but signing in through it has to wait until it's back
  ([#475](https://github.com/oodi-dev/oodi/pull/475)).
- Team mode: personal access tokens let members use the `oodi` CLI, REST API,
  and MCP server as themselves from their own machines. Create and revoke them
  in Settings → Account
  ([#477](https://github.com/oodi-dev/oodi/pull/477)).
- Team mode: your avatar in the top-left corner shows who is signed in. Its menu
  opens your account settings and, for admins, Members, and signs you out. With
  single sign-on, avatars show people's profile photos
  ([#468](https://github.com/oodi-dev/oodi/pull/468),
  [#471](https://github.com/oodi-dev/oodi/pull/471)).
- Team mode: admins can see who signed in, changed access, ran tasks and epics,
  made or restored backups, or resumed automation, with `oodi audit` or the REST
  API. Entries stay for a year unless you set `audit-days`
  ([#483](https://github.com/oodi-dev/oodi/pull/483)).
- `oodi backup` writes sessions, tasks, workspaces, epics, chats, members, and
  keys to one archive, with the server running or stopped. Health shows when
  the last one was made and warns a team without a recent one. See Backups in
  the docs for what it leaves out and for daily, encrypted backups
  ([#474](https://github.com/oodi-dev/oodi/pull/474)).
- `oodi restore` rebuilds a server from a backup. Members sign in again and make
  new access tokens. Tasks, merges, planners, and chats waiting for a usage limit
  stay paused until you choose Resume in the banner or run
  `oodi automation resume`
  ([#476](https://github.com/oodi-dev/oodi/pull/476)).

### Changed

- Tasks, workspaces, epics, and team members are now saved in one database,
  `oodi.db`, in the state directory. The first start moves them there, and
  `oodi upgrade` keeps shells, running tasks, and sign-ins going as before.
  `tasks.json`, `workspaces.json`, and `epics.json` stay, with `.imported` added
  to their names. `state.users` is deleted once its members are in the database,
  as it holds credentials. Epics' docs stay in their folders
  ([#479](https://github.com/oodi-dev/oodi/pull/479),
  [#481](https://github.com/oodi-dev/oodi/pull/481),
  [#482](https://github.com/oodi-dev/oodi/pull/482)).
- **Before you upgrade from 0.0.252**, copy the state directory and
  `config.toml`. 0.0.252 can't read `oodi.db`, so `oodi upgrade` refuses to go
  back to it. You can still go back by hand, without what you did since the
  upgrade. Upgrading, under Installation in the docs, has the steps for both
  ([#485](https://github.com/oodi-dev/oodi/pull/485)).
- If `oodi upgrade` can't move your records, for example on a full disk, it exits
  with status 3 and the server goes on unchanged. Fix what it names and run it
  again. Don't restart the server, even if a tab still running 0.0.252 says to
  ([#485](https://github.com/oodi-dev/oodi/pull/485)).
- A task that needs a repository or worktree that is gone waits, marked
  **Repository or worktree gone**. Put it back and retry, or cancel the task.
  After a restore, a task whose files are back when you resume automation goes on
  without a retry
  ([#476](https://github.com/oodi-dev/oodi/pull/476)).
- Chat keeps open questions and permission requests above the message box.
  You can switch between requests, collapse them, or skip a question.
  Sending a message leaves open Codex questions pending
  ([#461](https://github.com/oodi-dev/oodi/pull/461)).

### Fixed

- A change to a task, workspace, or epic that can't be saved, for example on a
  full disk, now fails with an error instead of being lost at the next restart.
  oodi keeps retrying the changes it makes itself, and Health shows failed
  saves and low disk space
  ([#473](https://github.com/oodi-dev/oodi/pull/473)).
- Damaged or unreadable saved tasks, workspaces, or epics are no longer replaced
  with an empty list. `oodi upgrade` refuses and names the file while your shells
  go on. If you start oodi anyway, a personal server keeps the file and tells you
  where it is, and a team server doesn't start until it's fixed. Neither starts
  with a damaged `oodi.db`
  ([#472](https://github.com/oodi-dev/oodi/pull/472),
  [#479](https://github.com/oodi-dev/oodi/pull/479)).
- A task and its workspace no longer get out of step when the server stops
  during a save
  ([#481](https://github.com/oodi-dev/oodi/pull/481)).
- Tabs no longer sometimes show tasks, workspaces, or epics as they were before
  the last of several quick changes
  ([#484](https://github.com/oodi-dev/oodi/pull/484)).
- On Linux, an agent started through a wrapper script no longer sometimes
  loses its status a second later, as if it had exited
  ([#484](https://github.com/oodi-dev/oodi/pull/484)).
- The file browser keeps videos and images fully visible in split and maximized
  previews, including video controls in short windows
  ([#478](https://github.com/oodi-dev/oodi/pull/478)).
- The Agents sidebar keeps the selected page visible when you resize the
  window, including when the sidebar is collapsed
  ([#464](https://github.com/oodi-dev/oodi/pull/464)).
- On narrow screens, empty lists in Tasks and Needs you keep the active
  filter visible so you can tap to clear it
  ([#465](https://github.com/oodi-dev/oodi/pull/465)).
- Keyboard focus rings in Agents no longer cover text and step bars
  ([#462](https://github.com/oodi-dev/oodi/pull/462)).
- When no commands match your search, the command palette shows only
  Esc to close it
  ([#463](https://github.com/oodi-dev/oodi/pull/463)).
- The pane number and the badges beside it no longer cover the end of the
  terminal's first row. They sit in a slim strip above the output
  ([#467](https://github.com/oodi-dev/oodi/pull/467)).
- Keep the New task form's dropdowns, including Reviewers' questions and
  Merging, inside the dialog on small phones
  ([#466](https://github.com/oodi-dev/oodi/pull/466)).

## [0.0.252] - 2026-12-14

### Added

- Epic planners with start permission can ask the implementer to resolve
  conflicts once more when a task in their open epic needs help, using
  `oodi task resolve-conflicts`, REST or MCP
  ([#447](https://github.com/oodi-dev/oodi/pull/447)).
- Switch providers when a usage limit holds a task launch or pauses a step
  with `oodi task switch-provider`, REST or MCP
  ([#444](https://github.com/oodi-dev/oodi/pull/444)).
- Epic planners allowed to start tasks can now add reviews after launch
  with `oodi task add-review` in their own open epic
  ([#434](https://github.com/oodi-dev/oodi/pull/434)).
- Check subscription usage and reset times before assigning work with
  `oodi agent-limits` or the `agent_limits` MCP tool
  ([#433](https://github.com/oodi-dev/oodi/pull/433)).

### Fixed

- Starting several workspaces or tasks in one repository no longer fails
  when Git reads another checkout's incomplete worktree metadata
  ([#458](https://github.com/oodi-dev/oodi/pull/458)).
- The file browser says “No matches” for an unmatched filter and clears the
  preview while no filter or search result is focused. Closing a filter keeps
  the focused file ([#430](https://github.com/oodi-dev/oodi/pull/430)).
- In Files, Enter and Ctrl+Enter keep an unmatched filter open so you can
  edit the query or press Escape to restore the previous selection
  ([#454](https://github.com/oodi-dev/oodi/pull/454)).
- When a Files filter or search has no matches, the footer shows only
  available shortcuts so Escape stays visible on narrow screens
  ([#457](https://github.com/oodi-dev/oodi/pull/457)).
- After you answer a permission request or question with the keyboard,
  you can keep typing in **Message** without clicking it again
  ([#452](https://github.com/oodi-dev/oodi/pull/452)).
- Codex chats, epic planners included, alert you about permission requests
  only when one waits for your answer, not for commands Codex reviews and
  approves itself. Alerts no longer quote the command
  ([#435](https://github.com/oodi-dev/oodi/pull/435)).
- Narrow Live panes tiles keep the pane name readable and move their actions
  into a menu, and a single agent is counted as “1 agent”
  ([#440](https://github.com/oodi-dev/oodi/pull/440)).
- In Live panes, Space and i keep working when a resize replaces a focused
  tile button with the actions menu or vice versa
  ([#450](https://github.com/oodi-dev/oodi/pull/450)).
- In short windows, Live panes uses spare row space to keep the pane name,
  state and actions menu visible above tall, narrow terminals
  ([#453](https://github.com/oodi-dev/oodi/pull/453)).
- Live panes keeps the selected agent visible when you show a mirror or
  shrink the list. Press its number or an arrow to bring it back after scrolling
  ([#456](https://github.com/oodi-dev/oodi/pull/456)).
- `oodi task list` and `show`, `oodi epic list` and `show`, and
  `oodi task profile list` and `show` exit 141 quietly when the reader
  closes early, as with `| head`, instead of panicking
  ([#442](https://github.com/oodi-dev/oodi/pull/442)).
- The remaining `oodi task` and `oodi epic` commands now exit 141 quietly
  if the reader closes early, including when printing IDs, wait results,
  report confirmations, docs paths, context, and compaction messages
  ([#446](https://github.com/oodi-dev/oodi/pull/446)).
- Switching Agents pages with a prefix key while a filter has focus keeps the
  keyboard on the view, so the new page's keys, such as n, work right away
  ([#438](https://github.com/oodi-dev/oodi/pull/438)).
- On narrow screens in Epics and Workspaces, Down moves to the next match,
  Enter focuses the detail, and Escape returns to the filtered list
  ([#443](https://github.com/oodi-dev/oodi/pull/443)).
- On narrow screens, the **New workspace** and **New epic** footers wrap
  their submit shortcut onto its own line instead of clipping it or
  running into Cancel
  ([#429](https://github.com/oodi-dev/oodi/pull/429)).
- Recent windows keeps the selected tile when another client closes a window,
  so Enter opens the highlighted window
  ([#428](https://github.com/oodi-dev/oodi/pull/428)).
- On narrow screens, Recent windows keeps the selected label and preview
  in view when another client closes a window and the tile moves up a row
  ([#436](https://github.com/oodi-dev/oodi/pull/436)).
- On narrow screens with a mouse, the pane map sits beside a chat's
  composer rather than covering its text, Send, and dictation buttons
  ([#431](https://github.com/oodi-dev/oodi/pull/431)).
- In narrow split panes, chat menus wrap below the action buttons so
  you can read the current model, effort, and mode
  ([#448](https://github.com/oodi-dev/oodi/pull/448)).
- Reopening Sessions selects the attached session, clears the last filter,
  and takes arrow keys, Enter, and `/` right away
  ([#437](https://github.com/oodi-dev/oodi/pull/437)).
- Sessions keeps the selected session or window in view when another client
  adds, closes, or reorders rows, so Enter opens the item you picked
  ([#441](https://github.com/oodi-dev/oodi/pull/441)).
- The command palette fits short windows and the space above a touch
  keyboard: its search field and footer stay visible and the results scroll
  ([#432](https://github.com/oodi-dev/oodi/pull/432)).
- In short or narrow windows, Files and Git show their keyboard hints in one
  scrollable row, so lists and a long selected path stay visible
  ([#439](https://github.com/oodi-dev/oodi/pull/439)).
- Status icons, line counts, and change bars stay legible on the selected
  Git row in light and dark themes
  ([#445](https://github.com/oodi-dev/oodi/pull/445)).
- Git history keeps the selected commit's HEAD badge, branch and tag labels,
  hash, author, and date legible in both default themes
  ([#451](https://github.com/oodi-dev/oodi/pull/451)).
- In short or narrow windows, the process viewer shows its keyboard hints in
  one scrollable row. The selected process or port stays visible when the
  window shrinks or a confirmation wraps a long process name
  ([#449](https://github.com/oodi-dev/oodi/pull/449)).
- Files, Git status, and Git history keep the selected row in view when the
  window resizes, including after a fullscreen preview, without undoing
  manual scrolling. Pressing `G` again brings it back
  ([#455](https://github.com/oodi-dev/oodi/pull/455)).

## [0.0.251] - 2026-12-13

### Added

- New agent VMs include OpenCode. Multipass sets up hooks and skills for
  every supported agent it finds in the guest
  ([#427](https://github.com/oodi-dev/oodi/pull/427)).
- Run GitHub Copilot CLI in tasks and workspaces, choose models and reasoning
  effort, and track usage and monthly limits with `oodi copilot`
  ([#425](https://github.com/oodi-dev/oodi/pull/425)).
- Choose OpenCode for tasks and workspaces, select a provider and model,
  and track usage automatically or with `oodi opencode` in a pane
  ([#417](https://github.com/oodi-dev/oodi/pull/417)).
- Start GitHub Copilot CLI with `oodi chat copilot` or **New chat**,
  choose a model and reasoning effort, and continue in the terminal
  ([#416](https://github.com/oodi-dev/oodi/pull/416)).
- Pick OpenCode in **New chat** or run `oodi chat opencode`. Switch models
  and effort levels, resume a session, or continue in the terminal
  ([#415](https://github.com/oodi-dev/oodi/pull/415)).
- Track GitHub Copilot CLI in panes and install its hooks and skill with
  `oodi skill setup --agent copilot`
  ([#412](https://github.com/oodi-dev/oodi/pull/412)).
- Run `oodi skill setup --agent opencode` to give OpenCode the oodi skill,
  pane context, and status notifications. Check any agent with
  `oodi skill status --agent NAME`
  ([#411](https://github.com/oodi-dev/oodi/pull/411)).
- **Agents → Usage** now tracks Antigravity CLI requests, tokens, tool calls,
  and reported costs automatically for chats, tasks, and workspaces. Run
  `oodi agy` to track usage in a terminal pane
  ([#410](https://github.com/oodi-dev/oodi/pull/410)).
- Choose an epic planner's agent, model, and effort in the New epic dialog,
  CLI, REST API, or MCP. The epic remembers them for restarts
  ([#409](https://github.com/oodi-dev/oodi/pull/409)).

### Changed

- Task agents are asked to batch fixes and run local checks, lint, tests,
  and relevant browser tests before reporting each step to reduce CI restarts
  ([#422](https://github.com/oodi-dev/oodi/pull/422)).
- Removed Gemini CLI support, including `generate-gemini-cli-hooks` and
  `--agent gemini`. To prevent unwanted pane alerts, delete hooks whose
  commands end in `# oodi-notify` from `~/.gemini/settings.json`.
  Keep Antigravity CLI's hooks in `~/.gemini/config/hooks.json`
  ([#406](https://github.com/oodi-dev/oodi/pull/406)).

### Fixed

- Live panes skips OpenCode commands such as `opencode stats`,
  `opencode providers login`, and `opencode --pure acp`
  ([#427](https://github.com/oodi-dev/oodi/pull/427)).
- Answer mid-turn questions in Codex, Antigravity, and Grok chats.
  Pending questions mark the pane as blocked and alert you on tasks.
  Codex chats also show when the agent sleeps
  ([#426](https://github.com/oodi-dev/oodi/pull/426)).
- Headless GitHub Copilot CLI runs no longer appear as pane agents when
  oodi can't read the local process's command line. Update existing hooks
  with `oodi skill setup --agent copilot`
  ([#419](https://github.com/oodi-dev/oodi/pull/419)).
- The collapsed side nav shows matching compact counts on **Agents** and
  **Needs you**. A thin ring separates each count from its icon
  ([#414](https://github.com/oodi-dev/oodi/pull/414)).
- The toasts' **Dismiss all** button has an opaque background, so content
  beneath it no longer shows through its label.
- Team members now sign in to Antigravity CLI separately, even on systems
  with a shared OS keyring. Member processes no longer inherit the server's
  `GOOGLE_APPLICATION_CREDENTIALS` path. You may need to run `agy login` again
  ([#413](https://github.com/oodi-dev/oodi/pull/413)).

## [0.0.250] - 2026-12-13

### Added

- Team mode names each pane's owner in its title bar or corner, and the
  owners of a window's panes in the session switcher.
- Team mode gives each member a home of their own (`~/members/<handle>`,
  `[team] homes`), made from `[team] skeleton` when they first sign in, with
  their Git identity and oodi's agent hooks. Their panes start with it as
  `HOME`, so agent, Git, and forge logins are per member. **Settings →
  Account** shows the home and the agents' setup.
- In team mode, plan limits, the new task form's model menus, and the Health
  tab run the agent CLIs in the home of the member viewing them, so each
  member sees their own logins' limits and models, and Git mode's fetch,
  pull, push, branch, stash, and worktree actions run as the member who
  asked. Forge status keeps using the server's own login; the Access docs
  say how to log it in as a service account.
- In team mode, tasks and epics belong to the member who creates them, and
  their work runs as that member: agents in panes they own, in their home,
  and commits, pushes, and pull requests on their Git identity and forge
  account. Their agents trust a task's worktree when the server's account
  trusts the repository.
- In team mode, removing a member passes their tasks, epics, and workspaces
  to the admin removing them, closes their panes, and moves their home to
  `<homes>/.archived/<handle>-<date>`. The confirmation in **Settings →
  Members** says how many panes, tasks, and epics it affects.
- The Agents view works from the keyboard. Each page takes keys without the
  prefix, the same key meaning the same on every page (`n` new, `/` filter,
  `d` delete, `c` cancel, `g` go to the pane, `o` open in Panes, `r` retry;
  Live panes keeps its own `o`, `h`, and `r`), and the
  footer lists those that apply to the selected item in its state; tapping
  one presses it. Deleting, canceling, and other actions that can't be
  undone ask first, answered with `y` or `n`. Each page's keys are in the
  Agents docs ([#381](https://github.com/oodi-dev/oodi/pull/381)).
- The Epics page: `n` creates an epic, `/` filters, `v` shows closed epics,
  and `s`, `c`, `x`, `d`, `p`, and `g` start, cancel, close or reopen, and
  delete the selected epic and start or go to its planner, whose failed setup
  `r` retries, whose agent `o` opens in Panes, whose chat `h` shows, and
  whose terminal `=` fits
  ([#381](https://github.com/oodi-dev/oodi/pull/381),
  [#385](https://github.com/oodi-dev/oodi/pull/385)).
- An epic's page: `1`–`4` and Tab go to its tasks, docs, history, and
  compaction, now a section of its own, and `Esc` back to the list. In
  its tasks `Enter` opens and `n` creates a task in the epic; in its docs
  `Enter` opens one in the editor, `n` makes one, `i` includes it, and
  `z`/`Z` compact; in its history `Enter` shows a commit's diff and `R`
  reverts it; a compaction is accepted with `a` or discarded with `d`, with
  `Left`/`Right` choosing a side for each conflicting doc
  ([#385](https://github.com/oodi-dev/oodi/pull/385),
  [#397](https://github.com/oodi-dev/oodi/pull/397)).
- The Tasks and Needs you pages: `n` creates a task, `/` filters, `t`
  switches to the timeline, `Space`, `F`, and `U` fold the list's groups,
  and `s`, `e`, `y`, `b`, `c`, `d`, `r`, `m`, `x`, and `z` start, edit,
  duplicate, put back to draft, cancel, delete, retry, merge, clean up, and
  dismiss the selected task. In the timeline, `.` goes to the latest day and
  `+` and `-` set the time scale. A task that leaves the list hands the
  selection to the next one, and group headers fold their group when
  clicked ([#395](https://github.com/oodi-dev/oodi/pull/395)).
- A task's details: `i` focuses its agent's terminal or chat and a quick
  double `Esc` comes back, `R` restarts the step, `f` marks it done, `p`
  reminds the agent, `C` fixes checks, `M` resolves conflicts, `a` adds a
  review stage, `o` opens the agent in Panes, and `V` shows every step's
  report whole ([#398](https://github.com/oodi-dev/oodi/pull/398)).
- The Workspaces page: `n` creates a workspace, `/` filters, `v` hides or
  shows stale ones, and on the selected workspace `g`, `t`, `o`, `r`, `x`,
  `X`, `K`, `B`, `S`, and `d` go to its window, make it a task, open its
  agent in Panes, retry, clean up (anyway), keep it after a refusal, keep the
  branch, clean up stale ones, and delete. A refused cleanup now shows in
  the workspace's details instead of a dialog
  ([#383](https://github.com/oodi-dev/oodi/pull/383)).
- The Usage page can show one model, picked in its By model table: `m` and
  `a` step through models and agents, `[` and `]` shorten or lengthen the
  time range, `t` changes the token type, and Tab reaches every control
  ([#386](https://github.com/oodi-dev/oodi/pull/386)).
- On the Live panes page, `i` opens the selected agent's chat over its
  pane, and `g` goes to its pane, as `Enter` does.
- A chat stopped by a subscription usage limit (Claude Code's 5-hour or
  weekly limit, Codex's) pauses instead of failing, and continues by itself
  a minute after the limit resets. A banner says when, with **Resume now**
  and **Don't resume**; `[chat] resume-after-limit = false` turns it off.
- The agent VM image, sandboxed sessions, and `just vm` have the GitHub,
  GitLab, and Gitea CLIs (`gh`, `glab`, `gt`), so agents there can open pull
  requests ([#377](https://github.com/oodi-dev/oodi/pull/377)).
- They also have Rust and Go, and the native editor's language servers for
  Rust, Go, C and C++, shell, YAML, JSON, CSS, HTML, Lua, TOML, justfiles,
  and Markdown ([#377](https://github.com/oodi-dev/oodi/pull/377)).
- `OODI_PUBLIC_URLS` in the agent VM image's `/etc/oodi/firstboot.env`
  allows extra browser addresses, such as `http://localhost:18004` for an
  `ssh -L 18004:localhost:8004` forward when your own oodi uses port 8004
  ([#378](https://github.com/oodi-dev/oodi/pull/378)).
- Team mode: with `[team] url` set, each member signs in at that address
  with a passkey, the access token (or an `oodi team-setup` link) sets up
  the first admin and then works only as `Bearer` for the CLI and
  automation, pairing links are off, and only admins can upgrade or shut
  down the server. See the trust model in Access tokens → Team mode first
  ([#379](https://github.com/oodi-dev/oodi/pull/379)).
- Team mode invites and member management: admins invite people from
  Settings → Members or with `oodi invite [--admin]` (a single-use link,
  valid for 72 hours, that asks for a name and email and creates a passkey),
  change roles, and disable, enable, or remove members. Settings → Account
  changes your name and email, adds, renames, and removes passkeys, and
  signs you out everywhere. Disabling or removing a member, or removing a
  passkey, closes the connections its sessions opened within seconds, and
  an admin's pending invites end when they stop being one. The
  REST API's new Team routes cover all of it
  ([#394](https://github.com/oodi-dev/oodi/pull/394)).
- Team mode: each pane belongs to the member who created it, and its shell
  gets a pane token that acts as that member instead of the access token,
  so `oodi` in a member's pane can't do what only admins can, and stops
  working once the member is disabled
  ([#392](https://github.com/oodi-dev/oodi/pull/392)).

### Changed

- Tasks wait out usage limits instead of needing you: a step whose chat
  agent paused on its limit stays running and resumes with it, and no new
  agent of that CLI starts until the limit resets. The task's status says
  when it goes on.
- Prefix keys are per view. The Agents view has its own keys
  (`<prefix> + t` Tasks, `T` new task, `e`/`E` epics, `w`/`W` workspaces,
  `n` Needs you, `l` Live, `u` Usage, `A` new chat), and other keys no
  longer switch to the Panes view. `[agents-keys]` sets its create actions;
  shared actions such as `agents`, sessions, the command palette, and the
  new page actions (`agents-needs-you`, `agents-epics`, `agents-tasks`,
  `agents-workspaces`, `agents-live`, `agents-usage`) are set in `[keys]`,
  for both views. A key set in `[keys]` now takes the key from the default
  bound to it
  ([#380](https://github.com/oodi-dev/oodi/pull/380)).
- Key help (`<prefix> + ?`), the key overlay, and the command palette show
  the keys of the view you're in. Key help has an Agents and a Panes tab,
  the current view's first, each listing its own keys and then the shared
  ones
  ([#384](https://github.com/oodi-dev/oodi/pull/384)).
- Settings' **Key binds** tab lists keys by view, Panes, Agents, and
  Shared, and saves the Agents view's keys to `[agents-keys]`. An action
  whose key another took says which, rather than disappearing
  ([#390](https://github.com/oodi-dev/oodi/pull/390)).
- The New dialog and **Add review** work by keyboard alone: `Cmd+Enter`
  (`Ctrl+Enter`) submits from any field, menus included, and the footer
  shows it; the **Wait for** menu searches as you type, on a blocked task
  too; and focus starts in the first field and stays on the form or picker
  after adding or removing a dependency or a review stage
  ([#382](https://github.com/oodi-dev/oodi/pull/382)).
- The agent VM image installs Rust and Codex at first boot, so it stays under
  GitHub's 2 GiB limit for release files
  ([#387](https://github.com/oodi-dev/oodi/pull/387)).
- The agent VM image serves oodi over HTTPS on your tailnet once you log
  in with `sudo tailscale up`, not only with an auth key: restart
  `oodi-firstboot` or reboot, and the console shows the new address. The
  docs explain why HTTPS matters and lead the Multipass steps with it.
- On the collapsed side nav, the Agents view's Needs you item shows its
  count in a badge on its icon, as the Agents item does, not only in its
  tooltip.
- Team mode turns off the built-in browser, Neovim GUI, and VS Code, which
  would run as one account shared by every member: their keys and buttons
  say so or are hidden, `editor` falls back to oodi's own editor, and
  `oodi open-editor --kind neovim|vscode` runs `$EDITOR`
  ([#391](https://github.com/oodi-dev/oodi/pull/391)).

### Fixed

- Team mode and oodi connect limit passkey sign-in attempts per client
  address, not for everyone at once, so one client reaching the server
  directly can't keep members from signing in. Clients through oodi
  connect's relay still share one limit, as the relay doesn't pass their
  addresses on. `[team] trusted-proxies` names a local reverse proxy whose
  `X-Forwarded-For` gives the client.
- `Cmd+Enter` creates an epic or a workspace on macOS, as `Ctrl+Enter` does
  elsewhere
  ([#382](https://github.com/oodi-dev/oodi/pull/382)).
- A chat's question and permission cards, finished requests, error
  messages, and plan fit narrow chats: long paths and URLs in them wrap
  instead of cutting off the card's text, options, and Other field.

## [0.0.249] - 2026-12-12

### Added

- `just image amd64|arm64` builds a Linux VM image with oodi, its tools,
  and the coding agents: boot it in QEMU, UTM, Multipass, or Proxmox, and
  open oodi from your browser with the address and token the console shows
  ([#368](https://github.com/oodi-dev/oodi/pull/368)).
- Each release has the agent VM image for amd64 and arm64, with checksums,
  at a stable `releases/latest/download` URL; the docs show how to run it
  in QEMU, UTM, Multipass, Proxmox, and libvirt
  ([#371](https://github.com/oodi-dev/oodi/pull/371)).
- Tasks notify you when their pull request is ready for you to merge
  (again after each new commit that becomes ready) and once it merged.
  Needs you lists tasks ready to merge too, in their own group, and counts
  them.

### Changed

- An epic can close with drafts left: they stay drafts, editable but not
  startable until the epic is reopened. Only started tasks that haven't
  finished refuse a close.
- The Epics page lists epics in Open and Closed sections, like the Tasks
  page's groups; Closed collapses from its header, remembered per browser tab,
  replacing the Show closed epics button.
- The side nav's tailnet button is now an icon among those at its
  bottom, between Pause animations and Settings, with no text beside it;
  a dimmed icon, a warning dot, and its tooltip show its state
  ([#364](https://github.com/oodi-dev/oodi/pull/364)).
- The task lists in an epic's prompts name the current step of each task
  in progress, such as "in review" or "fixing failed checks", rather than
  "running", and say when one needs you; a ready task whose merge was
  requested reads "merging" ([#365](https://github.com/oodi-dev/oodi/pull/365)).
- A new sandbox VM starts from the release's agent image, with the tools
  already installed, so its first pane is ready in about a minute once the
  image is downloaded, rather than four; it falls
  back to Ubuntu's stock image when Multipass is older than 1.16 on macOS
  or the image fails to download or boot. `[multipass] image` no longer
  defaults to `26.04`, except with a `cloud-init` of your own
  ([#372](https://github.com/oodi-dev/oodi/pull/372)).

### Fixed

- The Agents view's Needs you and Tasks pages center their empty state on
  wide screens ([#362](https://github.com/oodi-dev/oodi/pull/362)).
- Chrome shows oodi's tab icon in light ink on a dark browser theme: it
  now uses the SVG icon, which follows the browser's color scheme, also when
  the scheme changes. The docs site's icon follows a change too.
- An epic's progress ("2 ready, 1 running") counts a task as ready only once
  its pull request can be merged or is merging, not while its checks run or
  fail, it conflicts, or it is a draft; such tasks count as running, and
  epic prompts say what they wait on.
- A ready task whose pull request the forge no longer finds (deleted,
  moved, or hidden from its CLI's login) now needs you, with "Forge
  unreachable", after a few polls in a row, rather than waiting silently;
  it no longer counts as ready in its epic's progress.

## [0.0.248] - 2026-12-11

### Added

- Chats send a message now with Ctrl+Enter (also Cmd+Enter on macOS) or
  **Send now** while the agent works: the turn stops and the agent answers
  the message at once. Enter still steers or queues it
  ([#360](https://github.com/oodi-dev/oodi/pull/360)).

### Changed

- The native editor shows diagnostics' messages at the end of their lines by
  default; `[native-editor] virtual-text = false` turns them off
  ([#356](https://github.com/oodi-dev/oodi/pull/356)).
- A message sent to a Claude Code chat while it works steers the turn:
  Claude Code reads it after the tool call it's running, rather than after
  the whole turn
  ([#358](https://github.com/oodi-dev/oodi/pull/358)).
- New epics list `log.md` by reference, described by its number of entries,
  and a task's prompt quotes the log entries of the tasks it depends on.
  Include the log in full with its **Included** switch
  ([#357](https://github.com/oodi-dev/oodi/pull/357)).
- New sandbox VMs also get Neovim and pkg-config, from the provisioning
  scripts in `extras/image`, which `just vm` now shares
  ([#359](https://github.com/oodi-dev/oodi/pull/359)).
- Sandbox VMs and `just vm` also get fd, fzf, lsof, Bun, the TypeScript and
  Python language servers (typescript-language-server, ty, ruff,
  basedpyright), Antigravity CLI, and Grok Build
  ([#361](https://github.com/oodi-dev/oodi/pull/361)).

### Fixed

- The file browser shows SVGs as images: one with only a `viewBox` fills the
  preview instead of showing nothing, and an SVG's styles and scripts no
  longer reach oodi. `v` shows its source
  ([#355](https://github.com/oodi-dev/oodi/pull/355)).

## [0.0.247] - 2026-12-11

### Added

- An epic's page shows its planner's chat or terminal, to answer or steer it
  there: beside the details on a wide page, below the planner's section on a
  narrow one, as a task's page shows its agent
  ([#346](https://github.com/oodi-dev/oodi/pull/346)).

### Changed

- An epic's planner works on a branch named after the epic,
  `epic-N-planner` (worktree `<repo>-epic-N-planner`), not `ws-N`.
- A new app icon and favicon: two touching circles, owl eyes whose pupils
  are a shell prompt. Loading indicators are the standard spinner again
  ([#348](https://github.com/oodi-dev/oodi/pull/348)).
- A task's dependencies are compact rows, in the task's details and the New
  task form alike: the upstream task's status and linked title, with its
  cancel rule beside the status. The section's heading counts what the task
  still waits for, and the tasks it blocks are links
  ([#350](https://github.com/oodi-dev/oodi/pull/350)).
- An epic page's Tasks tab groups its tasks as the Tasks page does (Needs
  you, Drafts, Running, …, Finished), oldest first within each group
  ([#351](https://github.com/oodi-dev/oodi/pull/351)).
- The Agents view lists the page's keys in a bar at its bottom again, in
  place of the keyboard button in its header; on phones and narrow screens
  the bar is one row that scrolls sideways
  ([#352](https://github.com/oodi-dev/oodi/pull/352)).

### Fixed

- The expanded side nav's CPU plot spans its row, ending where the memory and
  disk meters do, and the Tailscale button lines up with the stat icons, with
  its state beside it ([#347](https://github.com/oodi-dev/oodi/pull/347)).
- `<prefix> <prefix>` in a chat or the native editor sends the prefix key
  there, rather than leaving the prefix armed for the next key
  ([#346](https://github.com/oodi-dev/oodi/pull/346)).

## [0.0.246] - 2026-12-11

### Moving from btmux

btmux is now oodi. Nothing moves over by itself, so do this once, in order:

1. **While btmux is still installed** (before `brew upgrade`), remove its
   agent hooks and skill and its service: `btmux skill remove`, then
   `btmux uninstall`. Quit a server you started yourself.
2. Move your sessions, settings, and access token:
   `mv ~/.local/state/btmux ~/.local/state/oodi` and
   `mv ~/.config/btmux ~/.config/oodi` (or the same under `$XDG_STATE_HOME`
   and `$XDG_CONFIG_HOME`).
3. Install oodi (`brew upgrade` moves Homebrew installs over), then run
   `oodi install` and `oodi skill setup`.
4. Rename what your own config calls btmux: `BTMUX_*` variables
   (`OODI_*`), `colors-dark`/`colors-light` set to `btmux-default-*`,
   `require("btmux")` in Neovim, and `programs.btmux` in Home Manager.

Browsers sign in again, and the desktop app starts without its saved
servers. Sandboxed sessions get a new `oodi-sandbox` instance; set
`[multipass] instance = "btmux-sandbox"` to keep the old one. If btmux is
already gone, download its last release
([0.0.245](https://github.com/oodi-dev/oodi/releases/tag/v0.0.245)) to run
step 1.

### Added

- Standalone workspaces: a worktree and window oodi tracks for work outside
  a task, on a new `ws-N` branch, a branch you name, or a detached ref, with
  an optional first agent as a chat or in a terminal. The Agents view's new
  **Workspaces** tab, `oodi workspace`, REST, and MCP create, open, and clean
  them up; cleanup is refused while it would lose changes, unpushed commits,
  or running programs, and merged, clean ones are marked stale after
  `[workspaces] stale-after-days`
  ([#323](https://github.com/oodi-dev/oodi/pull/323)).
- Make a standalone workspace a task (**Make a task**, `oodi workspace
  promote`, REST, MCP `promote_workspace`): the task works on its branch from
  its base, its idle chat takes the first step, and reviews cover everything
  since it started. Canceling a task can **Keep the workspace** as a
  standalone one
  ([#324](https://github.com/oodi-dev/oodi/pull/324)).
- Epics: groups of tasks toward one outcome that share a folder of Markdown
  docs, a Git repository oodi commits. Every prompt of their agents quotes
  the docs as of the step's launch, follow-ups carry only what changed, and
  each finished task gets an entry in `log.md` before its dependents go on.
  `oodi epic`, `oodi task create --epic`, `oodi task set-epic`, REST, and
  MCP manage them; `[epics] context-warn-tokens` warns when the quoted docs
  grow large.
- Epics in the Agents view: an epic's page has its group actions, tasks,
  docs (with token counts, the included switch, and editing in the native
  editor), and history with diffs and revert. **New epic**, the `new-epic`
  action, and an Epic menu in the New task form; a task's details link its
  epic and show its step's tokens at launch.
- An epic's planner: an agent in a workspace of the epic's repository that
  splits its goal into draft tasks, keeps its docs current, and hears when
  its tasks finish (`oodi epic create --planner`, `--from-workspace` for a
  standalone workspace's agent, `oodi epic planner E3 start`, REST, MCP).
  It changes only its own epic, starts tasks only with `--planner-starts`,
  and never cancels or deletes; closing the epic cleans up its workspace.
  `[epics] interface`, `agent`, and `notify-planner` configure it.
- Epics get their own tab in the Agents view, first, listing each epic with
  its progress, planner, and tokens beside its page; the Tasks tab lists
  tasks flat, with an `E3` badge that opens their epic, and its filter
  matches `E3`. The New epic form and the epic's page start its planner,
  and the page shows where it works and whether its agent runs.
- Compact an epic's docs: **Compact** on a doc, or **Compact all** for the
  included ones, on the epic's page (`oodi epic compact`, REST, MCP
  `compact_epic`) has an agent rewrite them shorter in a worktree of the
  folder, as a chat in a window you can watch. The History tab shows its
  diff with token counts before and after; **Accept** merges it as one
  commit, keeping edits made meanwhile, and **Discard** deletes it. Set the
  agent with `[epics] compact-agent`.
- System sessions: each epic gets a session of its own, `Epic #N`, where its
  compactions open their windows, instead of taking over any session named
  `epics`. oodi creates it when needed and kills it with the epic. The
  switcher and side nav list system sessions in their own group with a
  **system** token, `next-session`/`prev-session` skip them, and they can't be
  renamed. Session listings (REST, MCP, `oodi ls`) report their `owner`.
- Epic docs open on the epic's page, in the native editor, rather than over
  your last pane in the Panes view. It is the editor of a `docs` window in
  the epic's session, in its folder, so quick open finds the epic's docs;
  oodi makes the window again if you close it. The `open_doc` epic action
  opens a doc there.
- **Dismiss all** above two or more notification toasts, also the
  `dismiss-notifications` action, clears them all, including those waiting
  behind the five shown.

### Changed

- btmux is now oodi, at [oodi-dev/oodi](https://github.com/oodi-dev/oodi):
  the command, crate, Homebrew formula and cask (`oodi-dev/tap/oodi`),
  release assets, desktop app (`com.oodi-dev.desktop`), service
  (`com.oodi-dev.server`, `oodi.service`), state and config directories,
  `OODI_*` variables, the Neovim plugin (`require("oodi")`, `g:oodi`), the
  Home Manager module (`programs.oodi`), color schemes (`oodi-default-*`),
  and the Multipass instance (`oodi-sandbox`). The pixel wordmark in the
  sidebar, About dialog, and docs is gone for now. See *Moving from btmux*
  above ([#343](https://github.com/oodi-dev/oodi/pull/343)).
- Tasks, epics, and workspaces are created in one **New** dialog, with a
  Task / Epic / Workspace switch that keeps what you typed in each form
  until it closes. The Agents nav's **+** opens it on what the page lists
  (on an open epic's page, a task in that epic); the pages' New buttons and
  the `new-task`, `new-epic`, and `new-workspace` actions open it on their
  own kind.
- Panes and Agents are peer views in one frame. The side nav keeps the
  views, Commands, the server's CPU, memory, disk, and network (moved from
  the status bar, also on the collapsed nav), the tailnet button, and the
  reconnecting spinner in both; below them, Panes lists sessions and Agents
  its pages, which replace its tabs: **Needs you** (new, the tasks waiting
  on you), Epics, Tasks, Workspaces, Live panes, and Usage, with counts, a
  **+** to create, and recent tasks and epics. The status bar, key bar, and
  phone dock show only in Panes; the Tasks filter moved into the Agents
  header, and its key hints behind a keyboard button there.
- The task timeline shows the time a task waited for the tasks it runs after
  as its own dashed bar, **Waiting on tasks**, rather than as setup, and a
  task still blocked shows on the timeline with a bar that grows until it
  starts.
- The overview is now **Recent windows**, and its button moved from the status
  bar into the Panes nav, below **Switch session**; the phone dock keeps it.
  The `overview` key action is now `recent-windows`, and an unknown action
  in `[keys]` is a config error rather than a dead binding.

### Fixed

- The native editor runs TypeScript 7's own language server (`tsc --lsp`)
  for projects with TypeScript 7, instead of typescript-language-server,
  which can't use it and fell back to another TypeScript with a warning.
- Toasts no longer pile up in an idle client: a pane's toast goes away in
  every client once the pane is viewed in any of them or its agent is working
  again, a task's once it no longer needs you, and a pane shows one toast at
  a time.
- A chat's composer no longer blurs over the chat frame's rounded bottom
  corners in Chrome or over its own buttons on iOS; messages fade under it
  instead ([#330](https://github.com/oodi-dev/oodi/pull/330)).

## [0.0.245] - 2026-12-08

### Added

- Key bindings without the prefix, like tmux's `bind -n`: a `[root-keys]`
  table maps actions to keys, such as `navigate-left = "C-h"`. None are bound
  by default, since these keys never reach programs in panes
  ([#317](https://github.com/oodi-dev/oodi/pull/317)).

### Fixed

- On phones, a task's agent in the Agents view fills the visible task detail
  instead of a short box, so a chat shows its messages and a terminal more
  rows; it shrinks with the on-screen keyboard
  ([#318](https://github.com/oodi-dev/oodi/pull/318)).

## [0.0.244] - 2026-12-08

### Changed

- The Homebrew cask also installs the `oodi` command, from the app, so it
  updates with the app ([#315](https://github.com/oodi-dev/oodi/pull/315)).

### Fixed

- Claude Code panes no longer notify again a minute after a turn ends
  (Claude's idle reminder), or twice for one permission prompt.
- Task agents kept for later steps, such as the implementer while a reviewer
  works, no longer notify while the task runs.

## [0.0.243] - 2026-12-08

### Added

- Claude Code chats show the agent's guess at your next prompt as dimmed
  text in the empty message box; Tab (or Right) puts it in the box, and on
  touch screens a button does. `[chat] prompt-suggestions = false` turns it
  off.
- Claude Code chats show **waiting** while background work the agent started
  (shells, monitors, subagents) runs after its turn, as terminal panes do: in
  the chat's header, the pane's title, the Agents view, and `oodi agents`.
  Tasks no longer stop to ask whether such an agent is asking you something.
- Codex chats show **waiting** too, while a background terminal or sub-agent
  the agent started runs after its turn, and show a background terminal's
  output when it ends.
- Grok Build chats show **waiting** too, while background shells, monitors,
  and subagents run, and show the turn Grok starts once they end
  ([#306](https://github.com/oodi-dev/oodi/pull/306)).
- A task waiting for an answer, or stopped on an agent error, can be
  dismissed (**Dismiss**, `oodi task dismiss`) when its agent isn't
  actually asking; the task asks again if the agent works and stops again
  without reporting.

### Changed

- The task dots on **Agents** are smaller, and a task blocked on another
  shows as a hollow ring, listed after the running ones.

### Fixed

- Reopening the Agents view's Usage tab shows fresh plan limits within
  seconds, rather than the last ones until the next read a minute later.
- Closing a chat no longer sometimes shows a "Pane no longer exists" error.
- Long notification toasts, such as a task's report, no longer fill the
  screen: they show at most 6 lines
  ([#304](https://github.com/oodi-dev/oodi/pull/304)).
- Grok Build chats no longer show a subagent's messages and tool calls as
  the main agent's ([#306](https://github.com/oodi-dev/oodi/pull/306)).
- Antigravity chats show the reply agy sends once a daemon task (such as a
  dev server) ends as a turn, rather than as output with no turn running
  ([#306](https://github.com/oodi-dev/oodi/pull/306)).
- With `animations = false`, dismissed toasts go away again, and a chat's
  jump to the newest message no longer scrolls smoothly
  ([#308](https://github.com/oodi-dev/oodi/pull/308)).
- Esc in the editor dismisses a slow inline suggestion, even while the
  completion list is open, and Alt-\ is no longer replaced by the request
  typing scheduled ([#308](https://github.com/oodi-dev/oodi/pull/308)).
- On phones, menus and popovers opened from the dock (Chat, Sandbox,
  Tailnet) show their rows at their normal size, each label beside its icon,
  rather than as 44px buttons with the label at the top
  ([#309](https://github.com/oodi-dev/oodi/pull/309)).
- A chat's message box keeps focus when the pane's terminal under it
  finishes loading, so what you type no longer goes to the hidden terminal.
- After you send a chat message, a prompt suggestion from before it no
  longer shows while the message is on its way.
- A toast dismissed or timing out just as a dialog opens or closes no longer
  stays behind invisibly.
- The editor keeps focus when its file is reloaded while vim's `:` line or
  search is open, and after the Reload, Keep mine, or Overwrite buttons.
- A terminal keeps focus after **Fit to this screen**.
- The editor's jump list (Ctrl+O, Go Back) no longer errors on edits to a
  file that shrank while it wasn't shown.

## [0.0.242] - 2026-12-07

### Added

- `<prefix> + T` (the `new-task` action, also in the command palette) opens
  the Agents view's New task dialog from anywhere.
- Dots on the side nav's **Agents** item show each running task, colored by
  its stage, pulsing while an agent works on it.

### Changed

- The Agents view's title, tabs, and, on the Tasks tab, the List/Timeline
  switch and New task button share one header row, leaving more room for
  tasks. New task keeps one size in both layouts.
- Tasks run their agents as chats by default; set `[tasks] interface = "tui"`
  for terminals.
- A task's details and its agent sit side by side, at equal widths, from a 13"
  laptop's screen with the sidebar and task list shown.
- A task's terminal uses a smaller font than panes (80%, at least 10px unless
  panes are smaller), so more columns fit.

### Fixed

- A chat's "New messages" button goes away once you scroll back to the bottom,
  not only when clicked.
- Closing the overview no longer leaves the keyboard on nothing after the
  command palette, session switcher, or file browser was open
  ([#296](https://github.com/oodi-dev/oodi/pull/296)).
- The count of agents and tasks needing you shows again on the collapsed
  sidebar's Agents icon ([#297](https://github.com/oodi-dev/oodi/pull/297)).

## [0.0.241] - 2026-12-06

### Changed

- A chat's header wraps onto more rows instead of cutting off the model,
  effort, and mode menus, and the actions menu no longer repeats the effort.
  ([PR 291](https://github.com/oodi-dev/oodi/pull/291))

### Fixed

- A chat's message input keeps focus when the agent's turn ends, so you can
  type the next message without clicking it first.
  ([PR 290](https://github.com/oodi-dev/oodi/pull/290))

## [0.0.240] - 2026-12-06

### Changed

- The Tasks timeline shows one calendar day at a time, opening on the latest
  day with tasks, with buttons and Left and Right to page between days that
  have tasks. It replaces **Show _N_ older tasks**.
  ([PR 289](https://github.com/oodi-dev/oodi/pull/289))
- The Overview button moved from the sidebar to the phone dock; desktops
  keep the status bar's. The sidebar's items no longer shift when you switch
  between Panes and Agents.
- On wide screens, a task's details show the agent's terminal or chat beside
  them at full height, and only the details scroll. Narrower, the wheel over
  a task's chat scrolls the details until you click into it, as it already
  did over its terminal.
- The Tasks list renders finished tasks 20 at a time, adding more as you
  scroll, move past the last, or click Show more, so a long history no
  longer slows it down.

### Fixed

- The Tasks timeline is readable on phones: each task's title sits above a
  full-width bar, with no sideways scrolling. Active time collapses only as
  many idle spans as the width has room for, draws a break only on tasks that
  ran across it, and keeps time labels from overlapping.

## [0.0.239] - 2026-12-06

### Added

- The Tasks tab has a timeline: every task is a row of bars along one time
  axis, colored by role (planning, implementing, reviewing, fixing, checks,
  waiting for you, the merge queue), so you see where time went and how tasks
  overlap. Active time collapses idle spans; wall clock shows days. A task's
  details show its own row. The list and timeline also have a filter.
- Tasks can wait for other tasks: one with dependencies starts, from the
  base branch as it is then, once they are merged, and is listed as blocked
  until then. Each dependency says whether its cancellation cancels the task
  too or lets it start anyway. Pick them in the new task form, or use
  `oodi task create --after` and `oodi task deps`. Finished tasks have a
  **Duplicate** action that saves a new draft with their settings as they ran.
- Chats mark where the agent's context was cleared or compacted (Claude
  Code's `/clear` and `/compact`, or compaction when the context fills up)
  with a divider, and fade the messages above it, which the agent no longer
  sees. The pane prints it too.
- Ctrl+C in a chat's message box works as in agent terminal interfaces: it
  stops a turn, else clears the box, else, pressed twice, ends the chat and
  closes its pane. Ctrl+D in an empty box closes it too.
- Chats show how full the agent's context window is, as tokens and percent
  used, in their header and on their tile in agent view.
- Tasks keep what each step used: its time, active and waiting for you, and
  its agents' tokens, cost, and tool calls from telemetry, restarted attempts
  included. The task's details show them per step and in total, and `oodi
  task show` and the API return them.

### Changed

- Clicking a draft in the Tasks tab selects it, like any task, rather than
  opening the form; its details' **Edit draft** button opens it.
- Panes and Agents are top-level views, listed under **Views** in the side
  nav, where Agents counts the tasks and agents that need you. The Agents view
  replaces the agent view dialog, with Tasks as its first tab; its tabs and
  tasks have addresses (`/agents/tasks/<id>`), so back, forward, and reload
  work, and notifications about a task open it. `<prefix> + a` switches
  between the views, and terminals keep running behind Agents. The
  `agent-grid` action is now `agents`, a new `panes` action goes back, and
  `start-view = "agents"` opens Agents at `/`.
  ([PR 277](https://github.com/oodi-dev/oodi/pull/277))
- A task's description starts collapsed to its first line in the Tasks tab,
  with **Show more** to read the rest, so its steps stay in view.
  ([PR 270](https://github.com/oodi-dev/oodi/pull/270))
- Dialogs come in four fixed sizes, so none fills a desktop screen: the file
  browser, Git mode, process viewer, and popups are the largest, and tabbed
  dialogs keep their height when you switch tabs. The file browser's `m`
  fills the dialog with the preview rather than the screen, and Settings
  shows config.toml in a **Config file** tab instead of widening.
- The window grid is now the overview, a zoomed-out mode of the Panes view
  rather than a fullscreen dialog: `<prefix> + w`, the status bar's
  **Overview** button, or the side nav's **Overview** shrinks the shown window
  into its tile among recent windows, and picking one grows it back into the
  panes, keeping its terminals running. The `window-grid` action is now
  `overview`.
- A task's details show its agent in a terminal you can type in, instead of a
  read-only preview, so you can answer or steer it without leaving the
  Agents view. Above it are the agent's role, where it runs, **Fit to this
  screen**, and **Open in Panes**; tasks run as chats show the chat.

## [0.0.238] - 2026-12-05

### Added

- Chats get an effort menu beside the model menu, listing the efforts the
  model takes.
- **End the chat and close the pane** in a chat's menu.
- A started task can switch between manual and automatic merging, from its
  **Merging** row, `oodi task set-merge`, REST, or MCP. Switching to manual
  turns off a merge oodi already asked for.

### Changed

- Tasks list items show the task's repository before its branch, so tasks
  in different repositories can be told apart.
- The chat's message box sits flat, without a shadow, and **Show chat** on a
  pane has an opaque background.
- **Render LaTeX** left the chat's menu; the header's `∑` button stays in
  narrow panes too.
- The Tasks tab's live preview and agent view's pane mirrors keep a gutter
  around the terminal, like regular panes.
  ([PR 264](https://github.com/oodi-dev/oodi/pull/264))

### Fixed

- New chat's agent list no longer draws a focus ring around the selected
  agent.

## [0.0.237] - 2026-12-05

### Added

- Codex chats get the mode menu (Ask, Accept edits, Auto, Bypass
  permissions); a change applies from the next message, keeping the sandbox
  settings from your Codex config, and Resume keeps the chat's mode.
  ([PR 260](https://github.com/oodi-dev/oodi/pull/260))
- Tasks have an approval mode (**Approval mode** in the new task form,
  `--permissions`, `[tasks] permissions`, profiles), for their agents in
  terminals and chats, shown in the task's details.
  ([PR 260](https://github.com/oodi-dev/oodi/pull/260))
- Grok Build support: detection of its terminal interface, status hooks and
  the skill through `oodi skill setup`, usage through `oodi grok`, its plan
  limit in agent view, its models in the new task form, and Grok Build as a
  task agent (`grok`) and in chats (`grok agent stdio`).
  ([PR 261](https://github.com/oodi-dev/oodi/pull/261))

### Changed

- Chats and tasks default to `auto` permissions. `[tasks] permissions`
  replaces `chat-permissions`, and the approval flags are gone from the
  `[tasks] *-args` defaults: oodi adds each CLI's flags for the task's
  mode, and approval flags in them are a config error.
  ([PR 260](https://github.com/oodi-dev/oodi/pull/260))
- The chat message box is roomier, and groups of tool calls start expanded,
  each call still collapsed.
  ([PR 260](https://github.com/oodi-dev/oodi/pull/260))

## [0.0.236] - 2026-12-04

### Added

- Chats render `$…$` and `$$…$$` math with KaTeX, toggled per pane with
  `<prefix> + m` or the `∑` button in the chat's header.
  ([PR 257](https://github.com/oodi-dev/oodi/pull/257))
- An `auto` chat permission mode: each agent's own auto mode (Claude Code's
  `auto`, Codex's `--approve-for-me` reviewer, Antigravity CLI's `auto`).
  ([PR 259](https://github.com/oodi-dev/oodi/pull/259))

### Changed

- Tasks' chats default to `auto` permissions (`[tasks] chat-permissions`), as
  their terminal agents do, rather than `accept-edits`.
  ([PR 259](https://github.com/oodi-dev/oodi/pull/259))
- The experimental `oodi-orchestrate` skill is removed; tasks replace it.
  ([PR 258](https://github.com/oodi-dev/oodi/pull/258))

## [0.0.235] - 2026-12-04

### Added

- Chats: Claude Code, Codex, or Antigravity CLI run headless and shown over
  their pane as a conversation, with formatted replies, thinking, tool calls
  and diffs, the plan, and cards for permissions and questions. Start one
  with `<prefix> + A`, the command palette, or `oodi chat`; switch to the
  agent's terminal interface at any time. `read_chat` and `create_chat` over
  REST and MCP, and `send_prompt` sends a chat a message.
  ([PR 253](https://github.com/oodi-dev/oodi/pull/253))
- Tasks can run their agents as chats (**Agents run as**, `--interface chat`,
  `[tasks] interface`), with their own `chat-permissions`.
  ([PR 253](https://github.com/oodi-dev/oodi/pull/253))
- Show or hide the active pane's chat and start new chats from the status
  bar, narrow-window Tools menu, and phone dock. `<prefix> + A` and the
  palette's **New chat** list installed agents with the default first when
  available. `new-chat` replaces the per-agent actions.
  ([PR 256](https://github.com/oodi-dev/oodi/pull/256))

### Fixed

- Starting a chat or a task's agent in fish no longer shows cursor position
  replies like `^[[7;1R` in the pane or passes them to the agent.
  ([PR 255](https://github.com/oodi-dev/oodi/pull/255))

## [0.0.234] - 2026-12-04

### Added

- Draft tasks: saved and listed, but not run until you start them, and
  editable until then. Create one with **Save as draft**, `oodi task create
  --draft`, or `draft` over REST and MCP; agents in a task's panes may create
  drafts.
  ([#252](https://github.com/oodi-dev/oodi/pull/252))
- The native editor supports C# with Roslyn (`roslyn-ls`) when it is on
  `PATH`.
  ([#250](https://github.com/oodi-dev/oodi/pull/250))

### Changed

- Phones and narrow windows automatically fit the pane they show when it
  appears or the page becomes visible and focused again.
  ([#249](https://github.com/oodi-dev/oodi/pull/249))
- Task steps show their report's first line until expanded and display how
  long each step took.
  ([#247](https://github.com/oodi-dev/oodi/pull/247))

### Fixed

- oodi reconnects at once after you unlock your phone. It shows a small
  "Reconnecting…" note while you wait and opens a dialog if reconnecting
  takes a few seconds or an attempt fails while you're back in the app.
  ([#251](https://github.com/oodi-dev/oodi/pull/251))
- The Nix flake's `source` package builds with recent nixpkgs, which made it
  look for system zstd and AWS-LC libraries.
  ([#246](https://github.com/oodi-dev/oodi/pull/246))

## [0.0.233] - 2026-12-03

### Added

- The Nix flake's `source` package lets Home Manager build and run commits
  from `main` before release. Set `programs.oodi.package` to
  `inputs.oodi.packages.${pkgs.stdenv.hostPlatform.system}.source`.
  ([#244](https://github.com/oodi-dev/oodi/pull/244))
- `oodi --version` (`-V`) prints the version, as `oodi version` does.
  ([#244](https://github.com/oodi-dev/oodi/pull/244))
- Task profiles save a task's agents, review stages, questions, and merging,
  and optionally its repository and base branch, under a name. Pick one in the
  new task form to fill it in, or save the form's settings with **Save as
  profile**. Scripts and agents use them with `oodi task create --profile`,
  `oodi task profile`, the `profile` field of `POST /api/tasks` and
  `create_task`, `/api/task-profiles`, and the task profile MCP tools.
  ([PR 243](https://github.com/oodi-dev/oodi/pull/243))
- The agent view's Tasks tab selects the next or previous task with `Up` and
  `Down`, or `j` and `k`.
  ([#242](https://github.com/oodi-dev/oodi/pull/242))

## [0.0.232] - 2026-12-03

### Added

- GitLab and Gitea join GitHub: panes on their branches show the merge or
  pull request and CI status, with each forge's logo, and tasks open, check,
  and merge their pull requests there, through `glab` and `gt`. `[gitlab]` and
  `[gitea]` list self-hosted instances. The Health tab checks both CLIs.
  ([#237](https://github.com/oodi-dev/oodi/pull/237))
- Tasks can plan first: a planner reports a plan, which an optional plan
  reviewer checks and revises, or sends back to the planner to revise, and
  the implementer follows. Choose **Planner** as the implementer to have it
  implement its plan in its own session. Also `oodi task create --plan`,
  `--plan-review`, and `--implementer planner`.
  ([#236](https://github.com/oodi-dev/oodi/pull/236))
- Review stages can be added to an unfinished task with **Add review**, and
  removed before they start, without recreating it. A task ready to merge
  goes back to review. If oodi marked the pull request ready, it converts it
  to a draft until the added reviews finish. Also `oodi task add-review`
  and `remove-review`.
  ([#240](https://github.com/oodi-dev/oodi/pull/240))

### Changed

- A task's agent no longer notifies on its own while it works on a step, so a
  question or permission prompt notifies once, and routine turn ends not at
  all. The task's notification about an agent marks and opens its pane. An
  agent that stops on an error, such as a rate limit, is shown as an agent
  error, at error level, rather than reminded to report.
  ([#239](https://github.com/oodi-dev/oodi/pull/239),
  [#241](https://github.com/oodi-dev/oodi/pull/241))
- Settings put optional help in info tips beside field labels and add tips
  for options such as window sorting and wallpaper effects. Shader parameters,
  plan limits, passkeys, and the sandbox mount also have info tips.
  ([#235](https://github.com/oodi-dev/oodi/pull/235))
- The **New task** form shows each stage in its own color, as do the task's
  steps, grouped by stage. While agents work, the current step and the task's
  status move. ([#236](https://github.com/oodi-dev/oodi/pull/236))
- A task's steps end with its pull request's checks, showing how many have
  finished and which failed, and its merge; failed checks, their fix, and the
  next round each have their own step. Tasks running checks or merging have
  their own groups. **Ready to merge** holds tasks that wait for you to merge
  after checks pass or when there are no checks. Tasks without a pull request
  wait in **Ready to clean up**. ([#238](https://github.com/oodi-dev/oodi/pull/238))
- Steps show the models reported in the agent's telemetry for each step.
  ([#238](https://github.com/oodi-dev/oodi/pull/238))

## [0.0.231] - 2026-12-03

### Added

- Create, follow, and manage tasks from the shell (`oodi task create`,
  `list`, `show`, `wait`, `cancel`, and more), the REST API, and MCP. The
  oodi skill teaches agents how. A task's own agents can't create tasks.
  ([#232](https://github.com/oodi-dev/oodi/pull/232))

### Changed

- A task's live preview sizes the pane to its box while shown in the focused
  client, and returns the size to the previous client when closed. Another
  client can take the size back with **Fit to this screen**, a click, or
  typing. ([#233](https://github.com/oodi-dev/oodi/pull/233))

### Fixed

- A task whose pull request conflicts with its base no longer fails to
  merge: the implementer merges the base in and resolves the conflicts.
  ([#234](https://github.com/oodi-dev/oodi/pull/234))

## [0.0.230] - 2026-12-02

### Added

- Tasks, a new tab in the agent view: give a task to an implementer agent,
  which works in a new worktree and window, have review stages check it one
  at a time, and get a pull request that merges when you say or once checks
  pass, then cleans up after itself. The implementer can review its own work,
  and you choose which agents ask you questions and which decide themselves.
  Tasks waiting for an answer are marked and notify you, and a click shows the
  agent's pane. ([#228](https://github.com/oodi-dev/oodi/pull/228),
  [#229](https://github.com/oodi-dev/oodi/pull/229))
- The key bar on touch screens, and the keys panel on phones, have an Enter
  key, to confirm agent prompts without opening the keyboard.
  ([#230](https://github.com/oodi-dev/oodi/pull/230))

### Fixed

- A language server's question, such as nil's offer to fetch flake inputs
  after `nix flake update`, waits for the native editor to show one of its
  files in the active pane, rather than coming up over a terminal.
  ([#227](https://github.com/oodi-dev/oodi/pull/227))
- The touch key bar's keys reach `oodi pick`, `confirm`, and `input` with the
  on-screen keyboard hidden, and the native editor's panels, Vim prompt, and
  go-to-line dialog. ([#230](https://github.com/oodi-dev/oodi/pull/230))

## [0.0.229] - 2026-12-01

### Changed

- Language servers that leave out `textDocumentSync` no longer get document
  notifications from the native editor, as the LSP spec says; they used to get
  the full text. ([#219](https://github.com/oodi-dev/oodi/pull/219))

### Fixed

- The native editor sends language servers only the document notifications
  they ask for, so nil no longer crashes on save notifications.
  ([#219](https://github.com/oodi-dev/oodi/pull/219))

## [0.0.228] - 2026-12-01

### Added

- Agent view's session menu counts each session's agents by state, such as
  "(1 done, 2 working)". ([#217](https://github.com/oodi-dev/oodi/pull/217))

### Changed

- Windows are listed and numbered in creation order by default, as in tmux;
  set `window-sort = "alphabetical"` for the old order.
  ([#218](https://github.com/oodi-dev/oodi/pull/218))

## [0.0.227] - 2026-11-30

### Added

- Agent view can list one session's agents: pick it in the menu above the
  list, or press `s` to step through sessions. Each client remembers the
  choice. ([#216](https://github.com/oodi-dev/oodi/pull/216))
- The About oodi button shows a dot when a newer release is available, and
  About marks the version with a check when it is up to date or an arrow when
  it isn't. ([#212](https://github.com/oodi-dev/oodi/pull/212))
- An experimental `oodi-orchestrate` skill has your agent run each task in its own
  worktree and window, with one agent opening a pull request and another
  reviewing it; the agents, models, and effort are parameters.
  ([#213](https://github.com/oodi-dev/oodi/pull/213))

### Changed

- The status bar's CPU, memory, disk, and network meters show their details
  in tooltips that appear right away, instead of the browser's slow native
  ones. ([#212](https://github.com/oodi-dev/oodi/pull/212))

## [0.0.226] - 2026-11-27

### Changed

- In the side nav (not the drawer on narrow screens), the Workspace items
  stay in place while the session list scrolls, unless that would leave the
  list too little room, and the list's edges fade where more sessions are out
  of view, instead of the collapsed rail showing a scrollbar. ([#211](https://github.com/oodi-dev/oodi/pull/211))

### Fixed

- After the computer sleeps or the network drops, tabs reconnect as soon as
  the network is back instead of after many seconds. ([#210](https://github.com/oodi-dev/oodi/pull/210))

## [0.0.225] - 2026-11-27

### Changed

- The "Fit to this screen" button is mostly opaque and blurs what is behind
  it, so terminal text doesn't show through. ([#209](https://github.com/oodi-dev/oodi/pull/209))

### Fixed

- On touch screens, a hidden native editor no longer leaves its tabs' close
  buttons over the pane. ([#208](https://github.com/oodi-dev/oodi/pull/208))

## [0.0.224] - 2026-11-27

### Added

- The status bar's sandbox button shows a dot for the Multipass sandbox's
  health while a session uses it: green when it answers, yellow while it
  starts, gray when stopped, and red when it doesn't answer although
  Multipass says it runs. A sandbox that doesn't answer can be force
  stopped from it. ([#206](https://github.com/oodi-dev/oodi/pull/206))
- The tailnet button's popover can copy a one-time sign-in link, to sign
  in another computer without the access token. Pairing links now open a
  page with a **Sign in** button, so link previews and scanners can't use
  the code up.
  ([#207](https://github.com/oodi-dev/oodi/pull/207))

### Fixed

- A sandboxed pane says when it waits for the sandbox to answer, no longer
  echoes keys typed meanwhile, and keeps its error shown until Enter is
  pressed after it. When the sandbox crashed but Multipass still says it
  runs, the error says how to recover. ([#206](https://github.com/oodi-dev/oodi/pull/206))

## [0.0.223] - 2026-11-27

### Changed

- Phones, in portrait and landscape, replace the key bar, status bar, and top
  bar with large buttons below the terminal: keys, hide keyboard, command
  palette, agent view, session switcher, editor, file browser, Git mode,
  process viewer, the sessions menu, and the tailnet and sandbox status. A window shows its active pane, with a map of
  its panes beside the buttons to switch panes with a tap. On other narrow
  screens, the status bar's session button opens the sessions list and its
  tools are one **…** menu. ([#205](https://github.com/oodi-dev/oodi/pull/205))

### Fixed

- Native editor diagnostics from servers that don't report a document version,
  like Harper, no longer land a few characters off after an edit. ([#204](https://github.com/oodi-dev/oodi/pull/204))

## [0.0.222] - 2026-11-24

### Added

- Agent view's `b` sends one prompt to several agents at once. ([#203](https://github.com/oodi-dev/oodi/pull/203))
- The native editor soft-wraps long lines; `[native-editor] soft-wrap = false`,
  also in Settings as **Soft wrap**, turns it off. ([#202](https://github.com/oodi-dev/oodi/pull/202))

### Fixed

- The key help's editor tab lists the Vim commands `:bn`, `:bp`, `:copen`,
  `:cclose`, `:cw`, `:lopen`, `:lclose`, and `:lw`. ([#202](https://github.com/oodi-dev/oodi/pull/202))

## [0.0.221] - 2026-11-24

### Added

- The native editor's problems list can show only the shown file's
  problems: `f` or the header's toggle, the `editor-file-problems` action,
  and `:lopen`, `:lclose`, and `:lwindow` in Vim mode. ([#200](https://github.com/oodi-dev/oodi/pull/200))
- Closing the other files in the native editor: a tab's right-click menu,
  the `editor-close-others` action, and `:BufOnly` in Vim mode. ([#200](https://github.com/oodi-dev/oodi/pull/200))
- `Tab` completes command names on the native editor's Vim `:` line. ([#200](https://github.com/oodi-dev/oodi/pull/200))

### Changed

- rumdl no longer reports lines over 80 columns (MD013) in the native
  editor. ([#201](https://github.com/oodi-dev/oodi/pull/201))

### Fixed

- Formatting in the native editor no longer moves the cursor to the start
  of the file, or piles diagnostics at its end, when a formatter replaces the
  whole file (rumdl). ([#200](https://github.com/oodi-dev/oodi/pull/200))
- A line's diagnostics shown from the keyboard scroll instead of spilling
  past the tooltip. ([#200](https://github.com/oodi-dev/oodi/pull/200))

## [0.0.220] - 2026-11-23

### Added

- Markdown language servers in the native editor: rumdl (linting,
  formatting, links, and headings) and harper-ls (spelling and grammar),
  each used when installed. rumdl ignores its config files, which can run
  commands. ([#198](https://github.com/oodi-dev/oodi/pull/198))
- A problems list in the native editor: every file's diagnostics, errors
  first. `Mod-Shift-M` shows or hides it, as do `:copen` and `:cclose` in Vim
  mode.
  ([#199](https://github.com/oodi-dev/oodi/pull/199))

## [0.0.219] - 2026-11-23

### Added

- Keys for the native editor's next and previous file: `Alt-PageDown` and
  `Alt-PageUp`, VS Code's in the desktop app, and `gt`/`gT`, `]b`/`[b`,
  `:bn`, and `:bp` in Vim mode.
  ([#197](https://github.com/oodi-dev/oodi/pull/197))

### Fixed

- Reopening Git mode no longer briefly shows the last status, or drops popup
  keys like `%` typed before the new status loads.
  ([#196](https://github.com/oodi-dev/oodi/pull/196))

## [0.0.218] - 2026-11-22

### Changed

- The native editor's find and replace (`Mod-f`) uses oodi's own controls,
  with toggles for case, whole words, and regular expressions; `Alt-Enter`
  selects every match and `Mod-Alt-Enter` replaces them all.
  ([#193](https://github.com/oodi-dev/oodi/pull/193))

### Fixed

- Holding Cmd (Ctrl outside macOS) over a link a program prints, as Claude
  Code does, shows the pointer and underline.
  ([#192](https://github.com/oodi-dev/oodi/pull/192))
- Language servers whose prompts need their answer's details, like nil's
  offer to fetch missing flake inputs, ask in the native editor instead of
  warning that the client can't confirm.
  ([#195](https://github.com/oodi-dev/oodi/pull/195))

## [0.0.217] - 2026-11-22

### Added

- The status bar shows the free space on the server's home volume beside
  memory. ([#191](https://github.com/oodi-dev/oodi/pull/191))

### Changed

- The key help (`<prefix> + ?`) has tabs: the prefix's key bindings, the
  VS Code-style shortcuts, and the native editor's keys.
  ([#189](https://github.com/oodi-dev/oodi/pull/189))

### Fixed

- Window grid panes have rounded corners and a gap between them, as in the
  session switcher, and the status bar's critical CPU and memory levels use
  the color scheme's red.
  ([#190](https://github.com/oodi-dev/oodi/pull/190))
- Color schemes may use three-digit colors (`#a24`); high CPU load no longer
  stays yellow with them.
  ([#190](https://github.com/oodi-dev/oodi/pull/190))

## [0.0.216] - 2026-11-21

### Added

- Antigravity CLI (`agy`) gets what Claude Code and Codex have: `oodi skill
setup` installs its status hooks, the oodi skill, and the hook that tells
  it its pane, and agent view's Usage tab shows its plan limits. The About
  dialog's Health tab lists it.
  ([#188](https://github.com/oodi-dev/oodi/pull/188))
- The About dialog's Health tab shows each check as it finishes, instead of
  waiting for the slowest.
  ([#188](https://github.com/oodi-dev/oodi/pull/188))
- `Cmd+Shift+P` (`Ctrl+Shift+P` on Windows and Linux) opens the command
  palette, as in VS Code.
  ([#182](https://github.com/oodi-dev/oodi/pull/182))
- More VS Code keys work without the prefix: `Cmd+P` quick open,
  `Cmd+Shift+E` the file browser, `Ctrl+Shift+G` Git mode, ``Ctrl+Shift+` ``
  a new window, and `Cmd+,` settings; in a terminal, `Cmd+F` searches and
  `Cmd+\` splits. On Windows and Linux, the `Ctrl+Shift` keys and `Ctrl+,`
  work, and `Ctrl+Shift+5` splits. `vscode-keys = false` turns them off.
  ([#187](https://github.com/oodi-dev/oodi/pull/187))
- Panes grow and shrink into place when they split, close, or change layout.
  The programs in them resize once, at the start, so prompts don't flicker.
  ([#182](https://github.com/oodi-dev/oodi/pull/182))
- `oodi events` prints server events as they happen: sessions, windows, and
  panes created, renamed, selected, or closed, agent state changes,
  notifications, and widgets and popups, one line each or as JSON with
  `--json`. `GET /api/events` streams the same.
  ([#185](https://github.com/oodi-dev/oodi/pull/185))
- `oodi skill setup` sets up Claude Code, Codex, and Gemini CLI: the hooks
  that report their state, and for Claude Code and Codex a skill that teaches
  them the oodi CLI and a hook that tells them which pane they run in. The
  skill and that hook take their text from the installed oodi, so upgrading
  it updates them. `oodi skill show` prints the guide.
  ([#185](https://github.com/oodi-dev/oodi/pull/185))
- `new-window` and `split-window` run a command in the new pane, and with
  `--wait` exit with its status; `--keep-open` keeps the pane and its output
  after the command exits. `oodi wait-exit` waits for any pane's program to
  exit and exits with its status. REST and MCP get the same, through
  `command` and `keep_open` and `GET /api/panes/{id}/exit` or
  `wait_for_exit`. ([#183](https://github.com/oodi-dev/oodi/pull/183))
- Settings' **Show TOML** panel can show the settings as Home Manager's
  `programs.oodi.settings` in Nix, ready to paste.
  ([#180](https://github.com/oodi-dev/oodi/pull/180))
- `[native-editor] virtual-text`, also in Settings as **Inline diagnostics**,
  shows each line's diagnostic at the end of the line.
  ([#181](https://github.com/oodi-dev/oodi/pull/181))
- `oodi forward` forwards a TCP port that a pane's program listens on, such
  as a dev server, to a local port on your computer.
  ([#184](https://github.com/oodi-dev/oodi/pull/184))

### Changed

- Panes, and the editors and browser shown over them, have rounded corners
  and a small gap between them and around the pane area.
  ([#182](https://github.com/oodi-dev/oodi/pull/182))
- Agent view matches the rounded panes: its live panes have rounded corners,
  and the agent list has no divider and lines up with the title and tabs.
  ([#186](https://github.com/oodi-dev/oodi/pull/186))
- `oodi install-claude-code-hooks`, `install-codex-hooks`, and
  `install-gemini-cli-hooks` are replaced by `oodi skill setup`, which
  installs the same hooks and can also show and remove them.
  ([#185](https://github.com/oodi-dev/oodi/pull/185))
- Python files in the native editor get ty and ruff instead of pyright, so
  formatting works: ruff formats and lints, ty checks types.
  ([#181](https://github.com/oodi-dev/oodi/pull/181))
- A native editor file with several language servers gets features from all
  of them: diagnostics, code actions, hovers, inlay hints, code lenses, and
  completions from each, and formatting and the rest from the first that can.
  Before, only the first server was used.
  ([#181](https://github.com/oodi-dev/oodi/pull/181))
- The native editor's close button is on each tab, so inactive tabs close
  too; a middle click or `Delete` on a focused tab closes a tab as well.
  ([#181](https://github.com/oodi-dev/oodi/pull/181))
- **Show TOML** shows the whole file Save would write, keeping settings the
  dialog doesn't have. It no longer adds `allow-transparency = false` when you
  add a wallpaper without touching the setting.
  ([#180](https://github.com/oodi-dev/oodi/pull/180))

### Fixed

- `oodi skill setup` no longer sets up Gemini CLI when only Antigravity CLI,
  which shares its `~/.gemini` directory, is installed.
  ([#188](https://github.com/oodi-dev/oodi/pull/188))

## [0.0.215] - 2026-11-20

### Added

- `popup-opacity` and `popup-blur` set the native editor's popups (completions,
  hovers, pickers); `popup-blur` also blurs behind Neovim floats. Popups are
  now 85% opaque, up from 50%.
  ([#178](https://github.com/oodi-dev/oodi/pull/178))
- The native editor's status line marks each language server with a dot:
  green when ready, pulsing while starting or working, yellow when not
  responding, red when it failed. A server silent for its `timeout`
  (`[language-server.NAME]`, default 20 s) while starting now fails instead
  of starting forever.
  ([#178](https://github.com/oodi-dev/oodi/pull/178))
- Settings has a search field that finds settings across all tabs. Typing
  anywhere in the dialog starts a search.
  ([#179](https://github.com/oodi-dev/oodi/pull/179))
- `toolbar-opacity`, `toolbar-blur`, and `toolbar-saturate` set the side bar
  and status bar's background, blur, and saturation, with sliders in
  Settings → Effects.
  ([#179](https://github.com/oodi-dev/oodi/pull/179))

### Changed

- Settings no longer blurs or dims the app behind it, so changes preview
  unobscured; the "Clear background" switch is gone.
  ([#179](https://github.com/oodi-dev/oodi/pull/179))

### Fixed

- Agent view shows live panes of mixed heights as large as they fit, and when
  they can't fit, scrolls back to the first row instead of cutting off its top.
  ([#186](https://github.com/oodi-dev/oodi/pull/186))
- A new pane no longer flashes an opaque background and "Connecting…" while
  it connects. The label shows only when connecting takes over a second.
  ([#182](https://github.com/oodi-dev/oodi/pull/182))
- Dragging a pane divider no longer makes the shell prompt flicker: terminals
  resize once, when the divider is released, and the layout no longer jumps
  back while the server confirms it.
  ([#182](https://github.com/oodi-dev/oodi/pull/182))
- The process viewer's port list shows a port's addresses one per line and
  never breaks one mid-address. Short columns fit their values; long
  addresses and process names end in an ellipsis, with the full text on hover.
  A list wider than its panel scrolls sideways with the arrow keys; `h` and
  `l` still fold and unfold.
  ([#179](https://github.com/oodi-dev/oodi/pull/179))
- The TOML Settings shows no longer writes `editor = "native"`, the
  default, or leaves out `editor = "neovim"`.
  ([#179](https://github.com/oodi-dev/oodi/pull/179))
- A native editor tab whose language server crashed while starting gets its
  features once the server restarts, without a reload.
  ([#178](https://github.com/oodi-dev/oodi/pull/178))
- The native editor highlights Python stubs (`.pyi`), JSONC with comments,
  zsh files, shell startup files (`.bashrc`, `.zshrc`, …), `.gitconfig`,
  `Cargo.lock`, and `flake.lock`; file previews highlight these too, as well
  as `.mts`, `.cts`, `.htm`, LESS, and more C++ extensions.
  ([#177](https://github.com/oodi-dev/oodi/pull/177))

## [0.0.214] - 2026-11-19

### Added

- A **waiting** agent state: an agent at its prompt with background shells or
  monitors, which resumes by itself once they end, shows `waiting on 1 shell`
  instead of `working · 1 shell` or `idle · 1 shell`. `oodi wait` and
  `wait_for_agent` keep waiting through it, and its "Done" notification is
  held until the turn it resumes notifies instead.
  ([#176](https://github.com/oodi-dev/oodi/pull/176))

## [0.0.213] - 2026-11-19

### Added

- `Ctrl-n` and `Ctrl-p` (as in Vim) and `Ctrl-j` and `Ctrl-k` (as in fzf,
  for browsers that keep `Ctrl-n`) move through the native editor's
  completions, quick open, and other pickers.
  ([#174](https://github.com/oodi-dev/oodi/pull/174))

### Changed

- Searches and filters use smart case, as pane search already did: a query
  with an uppercase letter matches case, any other ignores it. This covers the
  file browser's search and filters, Git mode, quick open and the native
  editor's pickers, the session switcher, the command palette, the process
  viewer, and `oodi pick` menus. Content search used to always match case.
  ([#175](https://github.com/oodi-dev/oodi/pull/175))

- The native editor's completions use the editor's font and show a colored
  icon for each kind (field, struct, module, …), the ones the Neovim surface
  shows, instead of CodeMirror's symbols, which gave fields and properties an
  empty-looking square.
  ([#174](https://github.com/oodi-dev/oodi/pull/174))

## [0.0.212] - 2026-11-19

### Added

- An [API reference](https://oodi-dev.github.io/oodi/automation/api/) for the
  REST API, generated from its OpenAPI document, which servers serve at
  `/api/openapi.json`.
  ([#171](https://github.com/oodi-dev/oodi/pull/171))
- The key help (`<prefix> + ?`) lists the native editor's keys, and the
  command palette shows them beside each editor command, for Vim mode and
  your own mappings too.
  ([#173](https://github.com/oodi-dev/oodi/pull/173))

### Changed

- The native editor's popups (quick open, pickers, completions, hovers, the
  which-key popup, and Vim's `:` and `/` lines) are translucent and blur the
  text behind them, which they now float over.
  ([#172](https://github.com/oodi-dev/oodi/pull/172))
- Completion signatures are highlighted in the file's language.
  ([#172](https://github.com/oodi-dev/oodi/pull/172))

### Fixed

- Vim's cursor in the native editor keeps its full height while a `:` or `/`
  line is open. ([#172](https://github.com/oodi-dev/oodi/pull/172))

## [0.0.211] - 2026-11-18

### Added

- Vim mode in the native editor has Neovim's language server mappings (`grn`,
  `gra`, `grr`, `gri`, `grt`, `grx`, `gO`, `K`, `]d`),
  `gd`, `gD`, `gW`, `gq` formatting through the server, and `<leader>f`.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- A `<leader>` (Space by default) and your own Vim mappings to any action or
  keys, in `[native-editor.vim-keys]`.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- A which-key popup lists the keys that can follow a pending prefix, in Vim
  mode and after VS Code's `Mod+K` chords. The status line shows pending keys.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- Go back and forward across files: `Ctrl+O` / `Ctrl+I` in Vim mode, VS Code's
  keys otherwise.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- More of VS Code's keys in the native editor: `Mod+K` chords for hover,
  formatting, and folding, `Shift+F8`, expand and shrink selection,
  `Ctrl+G`, `Mod+Shift+Enter`, `Mod+F2`, and, in the desktop app, `Mod+T` and
  `Mod+W`.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- `editor-*` actions for definitions, references, rename, hover, formatting,
  code lenses, diagnostics, folding, and going back and forward.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))

### Changed

- The native editor's Vim hunk mappings start with the leader, Space, instead
  of `\`.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- In the macOS desktop app, Close Window is `Cmd+Shift+W`: `Cmd+W` closes the
  native editor's file, and the window elsewhere.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- Language servers' output, starts, and exits go to `lsp.log.YYYY-MM-DD`
  beside oodi's own log (the last 14 are kept), rather than to `oodi.log`
  at the `debug` level only.
  ([#168](https://github.com/oodi-dev/oodi/pull/168))

### Fixed

- An agent notification's **View pane** button closes its toast.
  ([#170](https://github.com/oodi-dev/oodi/pull/170))
- Option chords in the native editor on macOS, such as `Shift+Option+F` to
  format.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))
- Vim's `gg` and `G` after switching files in the native editor.
  ([#169](https://github.com/oodi-dev/oodi/pull/169))

## [0.0.210] - 2026-11-18

### Added

- The desktop app upgrades a desktop server kept running after it quits:
  when the app is newer, the server's card in the picker shows **Upgrade**,
  which moves it to the app's version in place, keeping its shells when the
  versions are compatible.
  ([#166](https://github.com/oodi-dev/oodi/pull/166))

### Changed

- The Homebrew tap moved to `oodi-dev/tap`: `brew install oodi-dev/tap/oodi`.
  Existing `buntec/oodi` taps keep updating.
  ([#164](https://github.com/oodi-dev/oodi/pull/164))
- The status bar shows a button for the configured editor only, not one for
  each editor the server can run; the palette's `editor-*` actions still
  toggle the others.
  ([#165](https://github.com/oodi-dev/oodi/pull/165))

### Fixed

- Markdown previews show images in a paragraph, such as badges, on one line,
  as GitHub does, rather than one per line.
  ([#164](https://github.com/oodi-dev/oodi/pull/164))

## [0.0.209] - 2026-11-18

### Added

- A key overlay that shows pressed keys and the key bindings they ran, for
  recording demos. It is off by default; the status bar's keyboard button
  turns it on. Keys typed at a password prompt are hidden.
  ([#160](https://github.com/oodi-dev/oodi/pull/160))
- Justfile support in the native editor: syntax highlighting, with recipe
  bodies highlighted as shell, and just-lsp as a built-in language server.
  ([#161](https://github.com/oodi-dev/oodi/pull/161))

### Changed

- A `[[language]]` table's `file-types` are extensions only; whole file names,
  such as `Makefile`, go in `file-names` and match ignoring case.
  ([#161](https://github.com/oodi-dev/oodi/pull/161))
- The agent view shows agent logos in their brand colors instead of gray.
  ([#163](https://github.com/oodi-dev/oodi/pull/163))

## [0.0.208] - 2026-11-18

### Added

- A documentation site with a desktop walkthrough and references for commands
  and configuration. ([#135](https://github.com/oodi-dev/oodi/pull/135))
- The desktop app puts its bundled `oodi` command on `PATH`: on macOS through
  **oodi → Install Command-Line Tool…**, on Windows from the installer.
  ([#152](https://github.com/oodi-dev/oodi/pull/152))
- Nix syntax highlighting in the native editor.
  ([#151](https://github.com/oodi-dev/oodi/pull/151))

### Changed

- The agent view groups agents by state, most urgent first, and shows what
  each is asking, how long it has waited, and its branch. Clicking an agent
  goes to its pane; live tiles are shown only through the eye button.
  ([#155](https://github.com/oodi-dev/oodi/pull/155))

### Fixed

- `<prefix> + [` opens the pane's capture in the `editor` setting's editor
  over the pane, or `$EDITOR` in a popup with `editor = "pane"`, rather than
  typing a command into the pane, so it works in agent panes and other
  programs. ([#158](https://github.com/oodi-dev/oodi/pull/158))
- GitHub status finds pull requests for branches pushed to a URL and for
  renamed fork checkouts. ([#149](https://github.com/oodi-dev/oodi/pull/149))

## [0.0.207] - 2026-11-17

### Added

- **A native editor**, now the default for `<prefix> + e`: shared live between
  clients, with language servers, quick open, Vim mode, and Git signs.
  ([#134](https://github.com/oodi-dev/oodi/pull/134), [#137](https://github.com/oodi-dev/oodi/pull/137), [#138](https://github.com/oodi-dev/oodi/pull/138), [#143](https://github.com/oodi-dev/oodi/pull/143),
  [#145](https://github.com/oodi-dev/oodi/pull/145))
- `oodi upgrade` keeps the native editor's unsaved buffers.
  ([#136](https://github.com/oodi-dev/oodi/pull/136))
- A **Fit to this screen** button on a pane that another client sized larger.
  ([#147](https://github.com/oodi-dev/oodi/pull/147))
- Links in notification toasts open. ([#146](https://github.com/oodi-dev/oodi/pull/146))

### Changed

- `editor` defaults to `native` instead of `neovim`.

### Fixed

- Dictation on iOS. ([#148](https://github.com/oodi-dev/oodi/pull/148))

## [0.0.206] - 2026-11-16

### Added

- **Popups.** `oodi popup` runs a program in a terminal over its pane and
  closes it when the program exits; `[[popup]]` binds one to a key.
  ([#131](https://github.com/oodi-dev/oodi/pull/131))
- **Agent state from OSC 7501.** Programs can report their own state with
  program status records. ([#132](https://github.com/oodi-dev/oodi/pull/132))
- A menu to shut down the editors, and drag and drop in the desktop app.
  ([#129](https://github.com/oodi-dev/oodi/pull/129))

### Changed

- The desktop picker's color scheme matches its window or the system.
  ([#128](https://github.com/oodi-dev/oodi/pull/128))

### Fixed

- VS Code's lifecycle, settings sharing, and the window files open in.
  ([#130](https://github.com/oodi-dev/oodi/pull/130))
- Unrendered tiles no longer break the agent view's layout.
  ([#127](https://github.com/oodi-dev/oodi/pull/127))
- Windows builds no longer include Unix-only upgrade and VS Code items.
  ([#133](https://github.com/oodi-dev/oodi/pull/133))

## [0.0.205] - 2026-11-15

### Added

- Sign up for oodi connect with an invite code.
  ([#124](https://github.com/oodi-dev/oodi/pull/124))

### Changed

- The sign-in page points to enrolling when no passkey exists.
  ([#125](https://github.com/oodi-dev/oodi/pull/125))

## [0.0.204] - 2026-11-15

### Added

- **oodi connect**, in progress: a tunnel to a relay, passkey sign-in, machine
  certificates, and its status and passkeys in Settings.
  ([#115](https://github.com/oodi-dev/oodi/pull/115),
  [#117](https://github.com/oodi-dev/oodi/pull/117),
  [#119](https://github.com/oodi-dev/oodi/pull/119),
  [#122](https://github.com/oodi-dev/oodi/pull/122))
- Starfish, jellyfish, and seahorses in the aquarium wallpaper.
  ([#113](https://github.com/oodi-dev/oodi/pull/113))

### Changed

- Splitting a zoomed pane unzooms it.
  ([#121](https://github.com/oodi-dev/oodi/pull/121))
- Embedded assets are cached and compressed.
  ([#112](https://github.com/oodi-dev/oodi/pull/112))
- The access token is never accepted over a relay.
  ([#116](https://github.com/oodi-dev/oodi/pull/116))

## [0.0.203] - 2026-11-14

### Added

- Color pickers on Settings' color fields.
  ([#107](https://github.com/oodi-dev/oodi/pull/107))
- A pixel-art aquarium wallpaper shader.
  ([#108](https://github.com/oodi-dev/oodi/pull/108))

## [0.0.202] - 2026-11-13

### Added

- Several desktop app windows.
  ([#105](https://github.com/oodi-dev/oodi/pull/105))

## [0.0.201] - 2026-11-13

### Added

- Settings' Save writes to `config.toml`.
  ([#104](https://github.com/oodi-dev/oodi/pull/104))

### Changed

- Toasts with an action stay until dismissed.
  ([#103](https://github.com/oodi-dev/oodi/pull/103))

## [0.0.200] - 2026-11-12

### Changed

- The GitHub badge shows for every branch on GitHub, with or without a pull
  request. ([#102](https://github.com/oodi-dev/oodi/pull/102))

## [0.0.199] - 2026-11-12

### Added

- Pull request and CI status in the pane corner.
  ([#100](https://github.com/oodi-dev/oodi/pull/100))
- Local and remote branches side by side in the branch popup.
  ([#101](https://github.com/oodi-dev/oodi/pull/101))

## [0.0.198] - 2026-11-10

### Added

- **Sandboxed sessions** in a shared Multipass instance.
  ([#98](https://github.com/oodi-dev/oodi/pull/98))
- A kill button and tooltips in the agent view.
  ([#99](https://github.com/oodi-dev/oodi/pull/99))

## [0.0.197] - 2026-11-09

### Added

- Claude Code's background shells and monitors in agent status.
  ([#97](https://github.com/oodi-dev/oodi/pull/97))
