---
title: "Coding agents"
sidebar:
  order: 1
  label: "Overview"
---

oodi tracks coding agents in your panes so you can see which ones need
attention. You can also run any supported agent in a [chat](chat.md) to
review permission requests alongside the conversation, or give it a
[task](tasks.md) to take a change from planning through review and merge.

<oodi-demo name="agents" label="Demo: three agents in split panes, approving a permission request from Live agents, and jumping to a finished agent"></oodi-demo>

## Agent support

oodi [detects](detection.md) all six agents by process. The **Detection**
column shows how it also tracks activity without hooks. For **Screen**, oodi
reads the terminal display. With **OSC 7501**, the agent reports its own state.

| Agent | Detection | Status hooks | Skill | Context hook | Chat | Task agent | Models | Telemetry | Plan limits |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | Screen | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Codex | Screen | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Antigravity CLI | Screen | Yes[^agy] | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Grok Build | OSC 7501 | Yes | Yes | No[^grok] | Yes | Yes | Yes | Yes | Yes |
| OpenCode | Screen | Plugin | Yes | Plugin | Yes[^questions] | Yes[^effort] | Yes | Yes | No[^quota] |
| GitHub Copilot CLI | OSC 7501 | Yes | Yes | Yes | Yes[^questions] | Yes[^auto] | Yes | Yes | Yes |

**Models** means you can choose a model when creating a task.
[Usage](usage.md) shows **telemetry** (tokens and tool calls) for chats,
tasks, and workspaces automatically. In a terminal, start the agent with
`oodi` before its name, for example `oodi codex`. **Plan limits** depend on
the account you signed in with.

[^agy]: Antigravity CLI has no permission request hook. oodi detects permission prompts on the screen.
[^grok]: Grok Build's session start hooks can't add text to the agent's context. You can still load the skill with `/oodi`.
[^questions]: OpenCode and Copilot omit their question tools from the Agent Client Protocol (ACP) used for chat. Reply to questions in text. Permission requests still have cards.
[^effort]: OpenCode's terminal interface has no reasoning effort flag. Choose effort in chat when the model offers it.
[^quota]: `opencode stats` shows past usage. The CLI has no command to check remaining provider quotas.
[^auto]: Copilot's interactive CLI has no flag to start assisted approval. **Auto** uses your configured default in a terminal. Choose chat for assisted review.

## Setup

Run this once to set up every supported agent oodi finds.

```sh
oodi skill setup
```

It installs, for each agent:

- **Status hooks**, which report the agent's state to oodi for more reliable
  status, notifications, and completion messages than detection by process
  and screen alone.
- **A skill** that teaches the agent to open windows and panes, run commands
  there and read their output, ask you with [widgets](../automation/widgets.md), and
  coordinate other agents. It goes in `~/.claude/skills/oodi` for Claude
  Code (under `CLAUDE_CONFIG_DIR` if set), `~/.gemini/config/skills/oodi`
  for Antigravity CLI, and `~/.agents/skills/oodi` for Codex, Grok Build,
  OpenCode, GitHub Copilot CLI, and other agents, and tells the agent to read the guide `oodi skill show`
  prints.
- **A context hook** for all except Grok Build that tells the agent
  at the start of each session which oodi session, window, and pane it runs
  in.

The skill and the context hook get their text from the installed `oodi` when
the agent uses them, so upgrading oodi updates what agents are told. Hooks
are merged into the agent's settings, leaving your own hooks alone. Running
setup again is safe and updates what an older oodi installed.

| Command               | Does                                         |
| --------------------- | -------------------------------------------- |
| `oodi skill setup`   | Install or update everything above           |
| `oodi skill status`  | Show what is installed for each agent        |
| `oodi skill remove`  | Remove it, leaving your other hooks alone    |
| `oodi skill show`    | Print the guide                              |

`setup`, `status`, and `remove` take `--agent claude`, `codex`, `agy`, `grok`,
`opencode`, or `copilot` (repeatable), and `--json`. Use `--dry-run` with `setup` or
`remove` to see what would change. With no
agent found, setup puts the skill alone in `~/.agents/skills`. Removing one
agent keeps a skill in `~/.agents/skills` while another agent set up for
oodi reads it. An `oodi` skill
that oodi didn't install is left alone and reported as a conflict, and the
context hook isn't added; `--force` moves the skill to the trash and replaces
it.

Restart running agents to load new hooks. Codex also skips new and changed
hooks until you trust them: run `/hooks` in Codex and trust oodi's after
setup, and again after an upgrade changes them.

Antigravity CLI's hooks go in `~/.gemini/config/hooks.json`, as hooks named
`oodi` and `oodi-context` beside your own. A hook of yours with one of those
names is left alone and reported as a conflict, and turning oodi's off with
`"enabled": false` survives setup. Antigravity has no hook for permission
requests, so oodi sees those on the screen.

Grok Build's hooks go in `~/.grok/hooks/oodi.json`. Grok Build also runs Claude Code's hooks, and runs a command named in
both only once, so its hooks are the same commands as Claude Code's. Grok
Build also reports its state itself, through the
[program status](detection.md) protocol.

For GitHub Copilot CLI, run `oodi skill setup --agent copilot` and
restart Copilot. This adds hooks in `~/.copilot/hooks/oodi.json`.
Copilot reports when it needs permission or an answer and when a turn
finishes. Use `/oodi` to load the skill. If you set `COPILOT_HOME` to
another directory, setup puts both `hooks/oodi.json` and `skills/oodi`
there because Copilot stops reading shared skills.

For OpenCode alone, run `oodi skill setup --agent opencode`. It installs two
[plugins](https://opencode.ai/docs/plugins/) in `~/.config/opencode/plugins/`.
`oodi.js` reports status and `oodi-context.js` adds pane context to the
system prompt. Setup uses `$XDG_CONFIG_HOME/opencode/plugins/` if you set
`XDG_CONFIG_HOME`. If you set `OPENCODE_CONFIG_DIR`, setup writes to
`$OPENCODE_CONFIG_DIR/plugins/`. OpenCode loads both directories, so
remove the old setup before changing this variable. Setup leaves files
of yours with the same names alone and reports a conflict. Run `oodi skill status --agent opencode`
to check the paths. Restart OpenCode without `--pure` to load the plugins.

For the other agents, you can print the status hooks to paste yourself with
`oodi generate-claude-code-hooks`, `generate-codex-hooks`,
`generate-antigravity-hooks`, `generate-grok-hooks`, or `generate-copilot-hooks`.

:::note
Codex runs hooks in a shared background daemon, which reports every turn to the
pane that started it. Run `codex --no-daemon` to report to the right pane.
:::

## Skills

The repository has a skill for agents running in oodi:
[`oodi`](../../../../../skills/oodi/SKILL.md), for using oodi from the
shell: panes, windows, other agents, tasks, and the user.

`oodi skill setup` installs it (see [Setup](#setup)), and it follows
upgrades. To install it as a copy instead, run:

```sh
npx skills add oodi-dev/oodi
```

It asks which agents to add it for. A copy doesn't change when oodi does; run
the command again to update it.

## States

| State       | Meaning                                                       |
| ----------- | ------------------------------------------------------------- |
| **working** | A turn is running                                             |
| **waiting** | The turn ended, but background work will resume it            |
| **blocked** | Waiting for you: a permission request or a question           |
| **done**    | The turn finished and you haven't looked yet                  |
| **idle**    | Waiting for a prompt                                          |
| **unknown** | An agent is running, but oodi can't tell what it is doing    |

The state appears as a badge on the pane, and the window tabs mark windows
with a working agent. `done` becomes `idle` once you view the pane. Work an
agent leaves running between turns, such as Claude Code's background shells,
is shown beside the state. An agent at its prompt with such work is
**waiting**, since it starts again by itself once the work ends: `waiting on
2 shells, 1 monitor`. `oodi wait` and `wait_for_agent` keep waiting through
it.

## Side nav and pages

The side nav on the left is the same wherever you are, in a window or on a
page. It lists:

- **Go to**, to find any epic, task, workspace, session, window, or pane
  (`<prefix> + s`).
- The pages below, each but Usage with a count. **Needs you**'s is amber.
- **Commands**, your [commands](../configuration/commands.md).
- **Recent**: the seven places you were last, at every level, with the
  one you're at selected.

Sessions aren't listed in the nav: they're on the [Sessions](#sessions)
page, in **Go to**, and in **Recent**. A window keeps its address,
`/s/<session>/w/<window>`, and selects no page in the nav. `<prefix> + a` goes from a window to the page
you showed last and back, to the same session and window. Terminals keep
running while a page is shown.

A page takes the whole height, but for the location bar on top and a bar at
its bottom listing the page's keys; clicking or tapping one presses it. On a
phone or narrow screen, the **Menu** button at the top left of a page opens
the nav, and the keys bar is one row you can scroll sideways. Collapsed, the
nav shows the same items as icons. **Needs you** keeps its badge and
**Tasks** keeps its count. Hover over an icon to see its page name and count.
Open **Recent** under **Commands**
to see the same list of places. Use the arrow keys and Enter to go to a
place, or Escape to return to the button.

The count beside **Tasks** shows started tasks first and all unfinished
tasks second. On the collapsed sidebar, look under the Tasks icon.
For example, `3/12` means three tasks have started and nine are drafts.
Tasks waiting for dependencies count as started. The tooltip and screen
reader label break down the started tasks by stage and list blocked tasks
separately. **Needs you** has its own count.

On the Tasks page, shapes show the state of each task. Epics and agents
use the same shapes.

| Shape       | State                                                              |
| ----------- | ------------------------------------------------------------------ |
| Amber dot   | Needs you, such as to answer a question, or a blocked agent        |
| Filled      | Working                                                            |
| Half filled | Ready to merge or accept                                           |
| Ring        | Done: merged, finished, an idle or closed epic, a finished agent   |
| Dashed ring | Draft, or waiting on something else, such as a task it runs after  |

Shapes are gray, so amber stands out for what needs you, and errors are red.
Only what needs you pulses; the rest holds still, also when a task is ready to
merge.

Each page but Usage has a count of what it holds that's still open:

| Page                       | Shows                                                    | Count                       |
| -------------------------- | -------------------------------------------------------- | --------------------------- |
| **Needs you**              | Tasks awaiting a decision and blocked agents outside tasks | One per task or separate agent |
| [Epics](epics.md)          | Groups of tasks with shared docs                         | Open epics                  |
| [Tasks](tasks.md)          | Every task, with its steps and agents                    | Started / unfinished        |
| [Workspaces](workspaces.md) | Worktrees oodi set up for tasks, planners, and you     | Active workspaces           |
| [Sessions](#sessions)      | Every session, with live thumbnails of its windows       | Sessions                    |
| [Live agents](#live-agents) | Every agent, with live tiles of the ones you pick       | Agents                      |
| [Usage](usage.md)          | Tokens, cost, and plan limits                            |                             |

### Location bar

The location bar, on top of every window and page, shows where you are on
the ladder Epic › Task › Workspace › Window › Pane, and holds the window's
tools or the page's actions on its right:

- In a task's window: `E38 Revamp UI navigation › T264 Unified navigation
  frame › W281 Navigation prototype › .0 claude`, down to the pane.
  The workspace menu also shows `oodi:task-264`. In **Go to**, search by
  workspace title, W number or `session:window`.
- In a plain session's window: the session, its window tabs (only its own
  windows, not task windows), then the pane.
- On a page: the page, then the item it shows, such as `Tasks › E38 › T264`.
  On Epics, **New epic** stays on the right even when you open an epic.
  Select **Tasks** to return to the list with your filter intact. At the
  list or on a page such as Usage, the page name is a heading. Use the
  sidebar to switch pages.

As the bar narrows, long titles shorten. A step can show just its number
to leave room for the task title and your current location.

Open a step's menu to see the other tasks in the epic, panes in the window,
or sessions, along with their states. Pick one to go there. **Up a level**
goes to that step's parent or list.

`<prefix> + Backspace` goes up from the last step. At a page root it does
nothing. `<prefix> + >` opens the last step's menu or shows “No location
menu here” at a page root or when the bar is hidden. Narrow screens keep
window tabs and tools in the status bar below the panes. On a phone, the
dock shows the session above the active window. Tap either name to open
the navigation drawer.

### Creating tasks, epics, and workspaces

Tasks, epics, and workspaces are created in one **New** dialog, with
**Task**, **Epic**, and **Workspace** tabs above the form for each. While
something is being created, the dialog stays on its form and open.

Close the dialog whenever you need to look something up: press `Esc`, choose
**Close**, click outside it, or go to another page or window. Each form keeps
what you entered, and opening **New** again brings it back. A form starts over
once you create its task, epic, or workspace, or save the task as a draft. To
start over yourself, choose **Discard**, which asks first and leaves the other
two forms alone.

If something can't be created or saved after you've left its form, a
notification names the form. Open **New** and choose its tab to see the error
and try again. What you entered is still there.

If you open **New** from a different epic, report, or repository than your
unfinished form has, oodi asks which to use before you can create anything.
Either answer keeps the rest of what you entered.

Unfinished forms belong to this browser tab and to you. Other tabs have their
own, nothing is saved on the server, and reloading the page or signing out
clears them. To keep a task for later, choose **Save as draft**.

The **New task**, **New epic**, and **New workspace** buttons in the page
headers, `n` on those pages, and `<prefix> + T`, `E`, and `W` (`new-task`,
`new-epic`, `new-workspace`) on a page open it on their kind. In a window,
`<prefix> + T` and the unbound `new-epic` and `new-workspace` actions first
show that kind's page.

The dialog works without the mouse, as do **Add review** and a draft's
dependency picker:

| Key                           | What it does                                                         |
| ----------------------------- | -------------------------------------------------------------------- |
| `Cmd+Enter` (`Ctrl+Enter`)    | Submit: create, start a draft, or add the stage. The footer shows it |
| `Tab`, `Shift+Tab`            | Next or previous field, button, or menu                              |
| `Left`, `Right`, then `Enter` | On the Task, Epic, and Workspace tabs: switch forms                  |
| `Down`, `Up`                  | On a menu: open it, then move                                        |
| `Enter`, `Space`              | On a menu: pick. In a menu with a search field, `Space` types        |
| `Esc`                         | Close a menu, else the dialog                                        |

Each form starts in its first field. Typing on the **Wait for** menu
searches the tasks it lists. On a blocked task's details, where **Wait for**
isn't in a form, `Cmd+Enter` in its open menu adds the highlighted task, as
`Enter` does.

Below, **Recent** lists the places you were last in this browser: epics,
tasks, workspaces, sessions, windows, and panes. Epics, tasks, and workspaces
start with their numbers (`E3`, `T12`, `W7`). Windows and panes show the
window name first (`:dev` or `:dev.1`), followed by the session name.
A whole session is marked **session**. A task's window counts as the task, and a workspace's
as the workspace, so a place isn't listed twice; a pane counts once you move
to it from the pane its window opened on. A session counts when you open it
as a whole: its card on the Sessions page, or its row in **Go to** or
Recent. Places that are gone drop out.

Each page has its own address, so back, forward, and reload work, and you
can bookmark one:

| Address              | Shows                                   |
| -------------------- | --------------------------------------- |
| `/needs-you`         | The tasks that need you                 |
| `/needs-you/<id>`    | One of them                             |
| `/epics`             | The epic list                           |
| `/epics/<id>`        | One epic                                |
| `/tasks`             | The task list                           |
| `/tasks/<id>`        | One task                                |
| `/workspaces`        | The workspace list                      |
| `/workspaces/<id>`   | One workspace                           |
| `/sessions`          | Sessions                                |
| `/sessions/<name>`   | Sessions, with that session selected    |
| `/live`              | Live agents                             |
| `/usage`             | Usage and plan limits                   |

`start-view = "page"` opens the page you showed last (Tasks at first) when
the address names no session or page, such as when you open oodi at `/`.

### Keys

Every page works from the keyboard: keys without the prefix, while the page
has focus rather than a text field, a task's terminal or chat, or an editor.
The footer lists the keys that work right now, for the selected item in its
state, and tapping one presses it. Actions that can't be undone, like
deleting, ask first: `y` confirms, and `n`, `Esc`, or `Enter` goes back.

`Tab` moves to the next page from the page itself, and between a page's
sections (its list and the selected item's details) once one has focus.
Past the last section, it goes on to the next page.

These keys mean the same on every page that has them, but for Live agents,
whose `o`, `h`, and `r` are older and stay its own (see [below](#live-agents)):

| Key | Action |
| --- | --- |
| `Up`/`Down`, `j`/`k` | Move in the focused list |
| `Enter` | Open |
| `Esc` | Clear the filter, else go back |
| `/` | Filter |
| `n` | New item of the page's kind |
| `d` | Delete (asks first) |
| `c` | Cancel (asks first) |
| `g` | Go to the item's pane or window |
| `o` | Open its window |
| `h` | Show an agent's chat |
| `=` | Fit an agent's terminal to this screen |
| `r` | Retry, such as a failed setup |
| `Tab`/`Shift+Tab` | Next or previous section |

Each page lists its own:

| Page | Keys |
| --- | --- |
| Needs you and Tasks | [Tasks](tasks.md#keys), and [a task's details](tasks.md#task-details) |
| Epics | [Epics](epics.md#keys), with an epic's page |
| Workspaces | [Workspaces](workspaces.md#keys) |
| Sessions | [Below](#sessions) |
| Live agents | [Below](#live-agents) |
| Usage | [Usage](usage.md#keys) |
| The New dialog | [Creating tasks, epics, and workspaces](#creating-tasks-epics-and-workspaces) |

The prefix keys that go to a page or create something are in
[Key bindings](../configuration/keybindings.md#pages).

### Sessions

Each card on the Sessions page shows the session name, window count and
when you last used it in this browser. Up to four windows have live
previews, including the active window.

The button row highlights the active window. With more than four windows,
click **+N** or press `+` to choose from the rest. The arrow keys move
through every window in `window-sort` order, bringing the selection into
the row.

| Group                    | Sessions                                                   |
| ------------------------ | ---------------------------------------------------------- |
| **Yours**                | Sessions you made                                          |
| **Tasks and workspaces** | Sessions holding a task's or workspace's window, with their numbers, such as `W12` |
| **System**               | Sessions oodi keeps for an epic                            |

Within a group, cards follow `session-sort`. Click a window or its
thumbnail to open it, or anywhere else on the card to open the session's
active window. **New session** in the header opens the same prompt as
`<prefix> + C`, and each card's **⋯** menu renames or kills its session.
oodi names a system session, so it can't be renamed, and the last session
can't be killed.

| Key | Action |
| --- | --- |
| `Left`/`Right`, `h`/`l` | Previous or next window, on into the next card |
| `Up`/`Down`, `k`/`j` | The card above or below |
| `+` | Show the windows outside the button row |
| `Enter` | Open the selected window |
| `n` | New session |
| `m` | Rename the session |
| `x` | Kill the session (asks first) |

The page opens on the window you showed last. `page-sessions` in `[keys]`
binds a key to it.

### Live agents

The Live agents page lists every agent on the server, grouped by state with the most urgent first: **blocked**, then
**done**, **working**, **waiting**, and **idle**. Within a group, the agent
that has waited longest comes first. Tiles follow the same order as the
list. The selection stays with the pane when its state changes.

A task agent shows its task number, an epic planner its epic number, and
other agents in a workspace its workspace number. In a team, the pane
owner's name appears when available.

Each row shows the pane title, agent message, time in state, session, window,
and Git branch. Click a row to go to its pane. The eye button opens a live
tile with GitHub status and reported cost. Each client remembers its tiles.

To focus on one project, pick a session in the menu above the list, or press
`s` to step through the sessions and back to **All sessions**. The list,
tiles, **Show all**, and broadcasts then cover only that session's agents.
Each client remembers its choice, and a session that closes returns it to
all sessions. The menu counts each session's agents by state, such as
"(1 done, 2 working)". The other pages always show every session.

![Live agents with three agents: working, blocked, and done](../../../assets/screenshots/agent-view-dark.png)
![Live agents with three agents: working, blocked, and done](../../../assets/screenshots/agent-view-light.png)

| Key                  | Action                                          |
| -------------------- | ----------------------------------------------- |
| `Up` `Down`, `j` `k` | Move through the list                           |
| `Left` `Right`, `h` `l` | Move between tiles                           |
| `1`-`9`              | Select an agent                                 |
| `Enter`, `g`         | Go to that pane                                 |
| `i`                  | Open its chat over its pane, if it runs as one  |
| `Space`              | Show or hide its tile                           |
| `o`                  | Show only this agent's tile, and back to all    |
| `s`                  | Show the next session's agents, then all again  |
| `r`                  | Reset the agent's state                         |
| `x`                  | End the agent's session (asks first)            |
| `b`                  | Send one prompt to several agents               |
| `Tab`                | Switch to the next page                         |

### Broadcasting a prompt

`b` opens a dialog for sending one prompt to several agents at once. Type
the prompt, tick the agents to send it to, and press `Enter` or **Send**
(`Shift+Enter` starts a new line). Every agent starts ticked.

- A **blocked** agent can't be ticked: it is waiting for you to answer a
  question or permission request, and typed text would answer it. Answer it
  in its pane first; sending a prompt never answers it for you.
- A busy agent gets the prompt while it works. Whether it reads it in the
  current turn or after depends on the agent.
- A ticked agent replaced by another in the same pane doesn't get the
  prompt, and the new agent isn't ticked.

Closing the dialog keeps the draft and its ticks for next time; sending
clears both. If some agents can't take the prompt, a toast says why, and
only those agents stay ticked, to try again. An agent whose reply was lost
or took over 15 seconds might have received it, so it is left unticked and
marked, to tick again only if it didn't.

## Notifications

oodi notifies you when an agent gets blocked, fails, or finishes.
If the turn ends with work still running, oodi tells you as soon as it
confirms the agent is **waiting**. For example, “Claude is waiting on 1 shell”
comes with Claude's message, so you can read it while the shell runs.
If oodi can't confirm that within 2 seconds, you get the usual finished
notification.

A [task](tasks.md#when-a-task-needs-you) handles notifications for the
agent on its current step. It notifies you when it needs you and once per
turn when the agent waits on background work without reporting.
That wait alone doesn't put the task on **Needs you**.

A task you merge yourself also notifies
when its pull request is ready to merge (once per commit), and every task
notifies when its pull request merged. Clicking a task's notification opens
the task.

- **A dot** on the pane and its window, in every connected client. Viewing the
  pane clears it everywhere.
- **A toast**, unless you are already looking at that pane. A pane has one
  toast at a time, and it goes away in every client once the pane is viewed
  in any of them or its agent is working again. Up to five toasts show at
  once. When newer toasts push an alert out of view, its unread dot or
  **Needs you** entry remains. Errors, persistent messages, and notifications
  with no other record wait for space. **+N more** shows how many are
  waiting and how many are errors. Select it to cycle through them.
  When space is tight in a chat, select the bell to review notifications.
  Press F6 to focus the bell or a notification, then Tab to reach **+N more** or
  **Dismiss all**. **Dismiss all** and the `dismiss-notifications` command
  clear the whole queue.
- **An OS notification** while the oodi window is hidden or unfocused. The
  first one offers to enable them, because browsers only grant the permission
  from a click. With several tabs or the desktop app connected, only the one
  you focused most recently notifies.

A **blue** toast brings news, such as an agent finishing a turn, waiting
for your next prompt, or a task becoming ready to merge. **Yellow** means
something needs your attention, such as a permission request. **Green**
means success, and **red** means failure. On panes and windows, an unread
notification's dot keeps these colors, and a finished or idle agent's is
green. Without one, an agent shows its gray state shape instead: filled while
working, a dashed ring while it waits on background work, and a ring once its
turn is done.

Toasts show Markdown links by name and open HTTP and HTTPS links. OS
notifications show just the link text. The notification level controls
which messages reach the OS. Finished turns and idle prompts still reach
you at the default `attention` setting.

```toml
[notifications]
os = true
os-level = "attention"   # lowest level shown: info, success, attention, error
```

Your own scripts can notify too, with
[`oodi send-notification`](../automation/notifications.md).

## More

- [Chat with an agent](chat.md)
- [Hand a change to agents as a task](tasks.md)
- [Track tokens, cost, and plan limits](usage.md)
- [Prompt agents from scripts](orchestrating.md)
- [Run agents in a sandbox](../features/sandbox.md)
- [Inspect or report agent state](detection.md)
