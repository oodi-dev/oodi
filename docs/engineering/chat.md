# Chat

`src/chat/` runs Claude Code, Codex, agy, Grok Build, OpenCode, or GitHub Copilot CLI headless in a pane and shows it
over the pane as a chat (`ChatSurface.tsx`). The pane runs the hidden `oodi
agent-host`, which spawns the agent (`claude -p --input-format stream-json`,
`codex app-server`, `agy acp`, `grok agent stdio`, `opencode acp`, `copilot --acp --stdio`; the last four speak ACP,
`drivers/acp.rs` with a `Flavor` each: Grok's approval mode is `_meta`
`autoMode`/`yoloMode` when a session opens, its model `grok agent -m`, so
the session lists that model's efforts, and its effort the
`reasoning_effort` option, set only when listed, else reported; a model
other than the session's is set as the `model` option, whose reply lists
its efforts; Grok has no accept-edits over ACP, so the driver approves `edit`
permission requests itself) and drives it with a driver per protocol
(`drivers/`: translates agent lines and server commands into `ChatEvent`s,
tested on recorded sessions). A prompt sent during a turn steers it:
Claude's driver writes it at once (Claude takes it in at the next tool
boundary) and counts it unread until Claude replays it
(`--replay-user-messages`); one unread at a `result` keeps the chat running
into the turn Claude starts for it (`owed`, ended after `OWED_WAIT` if none
starts), and `Halt` interrupts with `cancel_queued`. Codex gets `turn/steer`;
ACP drivers queue it until the turn ends. One with `delivery: "now"`
(Ctrl+Enter, **Send now**) stops the turn instead, which ends
`TurnEnd::Superseded` with the next turn started in the same batch: Claude
gets `"priority": "now"` and starts that turn itself (counted as unread);
Codex gets `turn/interrupt`, then `turn/start` once `turn/completed` comes,
steering nothing meanwhile and resending steers whose `clientUserMessageId`
no `userMessage` item echoed (an interrupt drops them); ACP gets `session/cancel`, then the prompt
ahead of the queue. The host owns the chat's events,
numbering them (`SeqEvent`), prints them to the pane (`render.rs`), where
typing a number answers the oldest request, and keeps the server's copy
current over `/ws/panes/{id}/agent-host`, a guest route, which it reopens
after drops and upgrades, replaying from the server's `last_seq` before
forwarding live events. Saved chat IDs are scoped to their pane or interrupted
task step. For a [task provider switch](tasks.md), `Chats::can_switch`
checks for a pending resume or launch even before the host has acknowledged
the turn. Keep `deliver`, `begin_launch`, `resume_now` and prompt delivery
under the manager lock so a switch can retire the pause before any of them.
While automation is paused after a restore (`pause.rs`), `review` returns only
the pauses the user resumed. A pause that comes due by itself also asks
`tasks::may_prompt`, on every pass: not while the chat's task is held or its
repository or worktree is gone. One the user resumed (`Due::manual`) doesn't.
Reading agent lines is cancel safe (`LineBuf`). Host and server bound events
the same way (`Transcript`, 32 MiB). The server (`Chats` on
`SessionManager`, `store.rs`) keeps a copy per pane for browsers
(`/ws/chat/{pane}`), automation, and `<state dir>/chats/<id>.jsonl`,
appended by a saver, compacted past twice the budget, and pruned after 30
days unchanged. [Remote output compression](architecture.md#remote-socket-compression)
applies to browser snapshots, including partial resumes and lag recovery, and
live pushes and replies. The host protocol stays plain. Reconnects use the
last event applied to the chat, so queued frames can be discarded on close. A chat without a host (it ended, crashed, or oodi
restarted) is read-only until `resume` starts a host with `--resume` on the
agent's session id (`PaneChat`, saved with the pane). The host's state is
the pane's agent status, as `Authority::Host`, above hooks and screens.
The server forwards the first browser answer to a request (`Chats::answer`).
"Continue in the TUI" ends the host with `Bye { tui
}` and starts the agent's TUI on the session. `send_prompt` on a chat pane
sends a prompt command and returns the last reply as `screen`; `POST
/api/chats`, `GET /api/panes/{id}/chat`, and MCP's `create_chat`/`read_chat`
are in `api.rs`. `[chat]` holds `default-agent`, `permissions` (`ask`,
`accept-edits`, `auto`, `bypass`; `auto` is each agent's auto mode, for Codex
the `auto_review` approvals reviewer), and `*-args`. `ClientConfig.chat_agents` lists the
agents whose CLI `agents.rs` finds (as plan limits do, the shell's `PATH` asked
once at startup), for the `new-chat` picker and the narrow status bar's Tools menu;
sandboxed sessions use the guest shell's list from `SandboxHealth.chat_agents`,
checked by the heartbeat. Markdown never renders raw HTML,
links open with `noopener`, and remote images aren't loaded. Drivers report
the context window's use as `ChatEvent::Context` when it changes (Claude:
the last main-agent message's input plus cache tokens, the window from
results' per-model `contextWindow`, remembered; Codex: `last.totalTokens`;
ACP: `usage_update`); `ChatState.context` keeps the latest, and control
sockets get `ServerMessage::ChatContexts` (all on connect, then each change,
keyed by pane and chat) for Live agents' tiles. Drivers report the
agent's background work, whole on each change, as `ChatEvent::Background`
(kind and description per task; Claude: `background_tasks_changed`
snapshots, without `ambient` tasks, Monitor tasks known by their tool call
through `task_started`; Codex: unified exec `commandExecution` items, those
with a `processId`, still open at `turn/completed`, whose late
`item/completed` gets a row of its own, plus sub-agents from
`subAgentActivity` `started` (in the older runtime `collabAgentToolCall`
`agentsStates`) and their own threads' turns, since a message sent to one
(`interacted`) may start none; an interrupt or `thread/closed`
clears it, and a resume resyncs terminals from
`thread/backgroundTerminals/list`; Grok: `_x.ai/task_backgrounded`/`task_completed`
and `subagent_spawned`/`subagent_finished` in `_x.ai/session_notification`,
never `_x.ai/sessions/changed`, which calls the session idle; OpenCode: none reported over ACP; agy: none, as
its prompt turn waits for background commands and daemon tasks may never
end); `ChatState.background` keeps it, and `Shown` makes a chat with work
and no turn running `Waiting`, with the set summed up as the status's
`background` ("2 shells, 1 monitor"). Its end may start a turn by itself
(Claude: a `system/init` between turns; Codex: only a sub-agent's, with
`wake_on_agent_messages`, a `turn/started` with no prompt; Grok: a
`runningPromptId` in `_x.ai/queue/changed` other than the chat's prompt's,
until its `turn_completed`; that turn's updates name the work that woke it
in their `promptId`, which drops it, as `subagent_finished` may come only
after the turn), so the host holds an emptied set until a turn starts, at
most `RESUME_GRACE`, rather than show done in between. A new host's agent
runs none of it, so a fresh attach (no events yet) clears it; a resumed
Grok session asks `_x.ai/task/list` and `_x.ai/subagent/list_running`, as
its work runs in Grok's own daemon; a host reconnecting after an upgrade
keeps it and
restates it, and one whose first welcome came late restates its own, even
none. An agent that exits ends it. agy streams its reply to a daemon task's
end after the prompt's answer, with no start or end: content updates with
no turn running start one, which ends after `QUIET` without updates
(`Driver::deadline`/`wake`, timed by the host) or at the next prompt. The
ACP driver ignores notifications naming another session (a Grok subagent's
child session). Prompts sent during a Grok wake turn wait for it. Host lifecycles skip screen scans and `observe_background`, as
the host's agent is outside the pane's foreground group. The fake agents
(`frontend/test-bin/lib/fake-chat.ts`, behind `claude`, `codex`, `agy`, `grok`, `opencode`, `copilot`) run
`chat-browser-test.ts`.

## Failed starts

Once the host has linked, everything that keeps the agent from starting ends
in `Host::start_failed`: the CLI isn't found, is too old or doesn't say its
version, its setup or spawn fails, it exits or refuses before its session is
open, or that takes longer than `STARTUP_TIMEOUT`. An exit within
`EARLY_EXIT` with no turn run or running counts too. It sends one saved
`ChatEvent::StartFailed` and prints it. Add new startup steps to `spawn` in
`host.rs` so their errors take this path. `min_version` is the only source of
the minimums, for Health as well (`needs_newer`). The version check and the
agent use the same absolute path, as `PATH` can be relative to the pane.

The event isn't a turn's end. `ChatState.start_failure` keeps it and
`last_turn` stays, as it drives the usage-limit pause. The task runner, epic
compaction and workspaces read `Chats::start_failure`. Any later event except
`TurnEnded` and `Background`, which a new host can send for the old one's
work, clears it. It doesn't show while a host is `retrying`. A paused chat
whose agent can't start keeps its pause and tries again after `backoff`. Its
task asks for attention meanwhile, until the agent starts.

Each driver's `startup` says when its session takes prompts, or why none
opened: Claude answered `initialize`, Codex opened the thread, or an ACP agent
opened the session and took the model. Until then the host holds commands and
the driver's events, except the agent's own requests and their answers. So a
failed start leaves no user message and no session ID. Held prompts go into
the event as `unsent`, with the model and effort asked for. **Try again** is
`resume`, which puts them in the new `Launch`. So a message is recorded and
sent once, by the start that works. The resume prompt of a paused chat is
left out, as the resumer sends it again. Image data isn't kept.

Meanwhile the host says so (`waiting` in its hello, then
`HostMessage::Waiting`), and the chat shows as working. Otherwise a task
would take an agent that starts slowly for one that stopped.

Before exiting, the host sends `Finish` until the server answers `Accepted`
with the last sequence number it holds, reconnecting and replaying within
`FINISH_TIMEOUT`. A closed socket confirms nothing. The answer goes through
the same queue as commands, and the server refuses prompts once it knows of
the failure. So a prompt sent just before arrives first, and the host sends
the failure again with that prompt added. As a reconnect sets `retrying`,
`Finish` ends it again.

`stderr.rs` keeps the last lines of stderr for these messages, and for a
first turn cut short. Events are saved and sent to browsers, so it strips
control characters and hides secrets of the host's environment and values
that look like credentials. In a line that mentions a credential, only words
in a short list stay. The pane's terminal gets the same text. Never add
OpenCode's `debug config` output.

A failure before the host links prints in the terminal, which a new chat
doesn't cover yet. A resumed chat does, so the server keeps its launch until
the host links. `expire_launch` records the failure itself if the host doesn't
fetch the launch, or doesn't link after that, within `LAUNCH_TIMEOUT` each.

## Pane identity

In a window, the chat header ends with the terminal’s layout number.
In compact headers, truncate the state label before wrapping the actions.
With pane titles enabled, the title bar above the header carries the number
instead. `TerminalPane` supplies the live grid dimensions and title details
to both surfaces. The chat header already shows the agent state, so its
title bar omits that badge. Keep the covered terminal mounted but inert so
its controls and duplicate pull request link cannot take focus. Show chat
keeps one button across the icon breakpoint. A chat embedded in task
details has no window layout and omits the number.

The header uses `Menu` for the model, effort, mode and chat actions. On
phones each opens a sheet. Keep the same triggers across resizes. The
model, effort and mode use radio items so the selected value is announced.
When the chat hides or its settings fold away, close the portaled menu.
The state is a `Token` with a `StateDot` or a truncating `LoadingText` while
reconnecting. Mark the header with `data-loading-header` so the transcript
has the only spinner during initial load.
A change in header height can move a reader, so keep its inputs on
`CommitGuard`.
Size the header with `100cqw` from the same container as its breakpoints.
In WebKit, stretching it to the available width can drop a line before
the split layout takes effect. The browser then moves the transcript
up by more than the lowest-height probe records and following stops.

## Transcript rows

`ChatRows` renders the mutable rows in `lib/chat/model.ts`. Pass the revision
separately to memoized rows so that a delta updates its own message. A user
or assistant message, thought or run of tools is a named `article` in
`MessageList`, a polite `log` marked busy during a turn. Notices such as a
context reset have no sender. Keep them out of the article count used for
**New messages**. Keep `data-chat-row` and `data-chat-marker` for the reader’s
place. Messages before the latest context reset are dimmed.

`AgentMarkdown` also renders task reports. It uses React Markdown with
GitHub Flavored Markdown. Leave raw HTML as text and keep the URL filter.
Images become links to open deliberately. All links open separately with
`noopener noreferrer`. Footnotes stay plain text so repeated references
in different messages create no links or duplicate IDs. Each task checkbox
takes its label from its own paragraph. Tables scroll within the message.
Fenced code wraps,
shows its language and has **Copy code**. A titled fence folds from ten
lines. A `diff` or `diff-<language>` fence gets diff colors.

While a reply streams, `streamingMarkdown` holds back bare list markers,
partial links and table headers, and closes unfinished emphasis for display.
The final reply always uses the original Markdown.

Only a chat with **Render LaTeX** on parses dollar math. `chatMarkdown`
uses the block tokenizer of `remark-math` only for paired, standalone
`$$` fences. Otherwise a line like `+ 2` in a display could become a list.
The text tokenizer also accepts a display ending on the last line of TeX
and rejects prices before consuming the text between them. An unmatched
display leaves later paragraphs to Markdown. Keep the lazy KaTeX load, source on
parse failure, and retry after load failure. A wide formula scrolls inside
its own line.

A single call has one button. Consecutive calls share an initially expanded
group. Folding it shows the last call and the count. Its rows stay mounted,
so their disclosures survive. Each call starts closed and names its status
in hidden text. Edits show line counts and open to diffs. Up to three file
links open the native editor at the reported line. Keep them beside the
button so Enter on a file opens only that file.

### Live agents

`ChatTile` subscribes with `useChat` only while its tile is shown on Live
agents. The last subscriber closes the pane socket immediately.
`ChatConnection` keeps the view privately for five seconds so a quick
return can request events since the last sequence. Only a partial snapshot
for the same chat can reuse it. A lost socket shows Reconnecting even
when the first snapshot has yet to arrive.

Render the last 24 rows with `ChatRows` inside an inert box anchored at the
bottom. Omit `reveal` to skip interactive request markers. Show the oldest
pending request below the rows, even when its marker is outside that slice.
Clamp the title and permission detail or option labels separately, with
padding outside the clamps. Show the start failure message for a failed launch.
Keep the composer, scrolling and keyboard handlers in the full chat.

## Following live replies

`ChatScroll` (`lib/chat/scroll.ts`) is the only code that writes the
transcript's `scrollTop`. It owns the position, the spring and one mode:

| Mode | The chat is |
| --- | --- |
| `following` | At the newest line, or on a spring to it |
| `arriving` | At the bottom by the reader's scroll, which may not have ended |
| `returning` | On a smooth scroll to the bottom, after **New messages** |
| `away` | At the reader's own place |

`ChatScroller` renders the scroller, the dock and the button (`JumpToLatest`)
and creates the class. The scroller has `data-chat-following` while it
follows, which tests read. Keep the content its first child and the dock its
last, as `readingPlace.ts` and `index.css` go by that. A message is an
`article` in the list: the newest one's identity decides **New messages**.

`ChatScroll` sees seven things:

- **Scroll events.** `seen` is the position and the sizes dealt with. While
  following, a position above it is a reader's scroll, so even 3px up stops
  following, unless the browser clamped it (below). While away, the reader
  follows again within 10px of the bottom.
- **Layouts**, by a `ResizeObserver` on the scroller, its content and the dock.
  It runs after layout and before paint.
- **Commits** that expire rows, change the height above the transcript or hide
  the pane, by `CommitGuard`. Its props list those inputs, such as the state,
  model menus, pause and ended rows, plan and pane titles, compared by
  reference. Add new header inputs there. `PlanCard` has its own for its fold
  state. None may change per token, so streamed text reads no geometry.
- **Wheels** up stop following on the spring, while output waits for layout,
  or until 50ms after the browser reports a jump. A busy layout can take
  longer than that to deliver the jump's scroll event. Use the wheel's
  timestamp, as its delivery can take time too. WebKit scrolls on another thread.
  It can lose the step and undo the last jump, either before or after the
  wheel event. Remember both positions. After 50ms, finish a missing pixel
  step from the last position reached while following. If the chat has only
  undone the jump, count that distance toward the step. Leave a full step
  alone even if it lands exactly where the jump started. Only jumps have
  shown this reversal in WebKit. A spring's small advances can match real
  trackpad movements, so the spring only replaces a step with no movement.
  Until the check the last write's `scrollend`
  doesn't follow again. Wheels with Ctrl and those that
  something inside the transcript takes don't count. A box with
  `overscroll-behavior: contain`, such as a request, takes them even if all of
  it fits. WebKit on a Mac still scrolls the transcript over one that fits.
- **Touch.** Wait for 4px of travel before deciding the direction. A single
  finger moving down stops a spring or a jump before it can take back part
  of the swipe. If nothing scrolls, resume after 50ms. Further downward
  movement of the same finger can stop it again. The listeners are passive.
  The browser handles distance and momentum.
- **Keys** that scroll up (Page Up, Home, Up, Shift+Space) in the transcript, also
  while the chat moves by itself. WebKit animates them, and any write ends that.
  During a reply, if nothing has scrolled after 50ms, the chat follows on, except for plain
  Page Up in the log. Restarting the spring can cancel that key before it
  moves, so in that case scroll up by the height visible above the dock.
  Any native movement cancels this fallback.
  WebKit can leave the caret in Message when Shift+Tab focuses the log or
  a link inside it. Then Home and End still act on the draft. In that case
  the log handles plain Home and End, leaving the selection alone. End
  keeps an active spring following the growing reply. Fields
  and nested boxes that can scroll in that direction keep their keys.
- **New messages**, by a `MutationObserver`. One can come between a reader's
  scroll up and its event, so `changed` looks for that scroll first. It does so
  once per message, not per token.

At rest, a swipe, wheel or key that scrolls up holds back new output until
the native scroll or the same 50ms check. A reply starting between input
and scroll can otherwise move the reader down or cancel Page Up entirely.
If the reader moved partway down instead, catch up with the held output.

Record a new size only once it is dealt with, and while away only in
`resized`. Elsewhere it loses the reader's line, or output that came with it.

### Output and resizes

A resize is corrected before paint, as the text itself doesn't move. Output
springs. When both come in one layout, the chat goes at once to where the
bottom would be without the output, and the spring covers the rest. The
growth of the list at the same width is the output. After a width change
new text can't be told from rewrapped text, so the chat goes to the bottom.
It also does with reduced motion, and until a chat first fills its viewport.

The spring follows a moving bottom by itself, such as a growing dock. Nothing
else moves the chat meanwhile, as it would jump back. It keeps its position in
fractions of a pixel, since its first and last steps can round to nothing. Less
than a pixel more text can round the list's height up by one, so that much
isn't output.

A chat under its terminal is still laid out and keeps following.

### Moves by the browser

The browser clamps `scrollTop` as the bottom moves up. That happens when the
transcript drops old rows at the 400-row limit, when a header gets shorter
(**Waiting on 1 shell** can take a line that **Working** leaves) and in a
window resize. More text can open a gap before the queued scroll event runs.
The lower position then looks like a reader's scroll up.

`CommitGuard` compares the position before and after its commits. A move up
before the commit is the reader's, one during it the browser's. WebKit can
clamp between removing the old row and inserting the new one. The guard then
puts the chat back where it was and leaves the rest to the spring. It never
moves further down than the reader was.

Other resizes can clamp too, even in a chat that widens and narrows again
within a frame, which no observer reports. Two hidden `LowestHeight` boxes, in
the transcript and in the dock, keep the evidence. The browser clamps their
scroll positions during the same layout, so they remember the lowest bottom
since it was last recorded. A position at that bottom was clamped. One above it
is a reader's scroll.

Keep `overflow-anchor: none` on the boxes, as Chromium otherwise undoes their
clamp, and their eightfold scale. Positions are whole pixels, and without it
rounding was up to 2px off, enough to lose follow. A zero position gives no
evidence, as moving or hiding the chat resets them.

One box can shrink while the other grows. The bottom may then not move, and
the chat gets no scroll event. The boxes' own events reset them by the next
frame, and only them: recording the sizes there would hide output from the
next layout, which would then jump.

Within that frame the estimate is too low by up to the smaller of the two
changes. A reader's scroll smaller than that, queued in the same frame as the
resize, then counts as a clamp if text opens a gap. So does one queued before
the width changes, if the clamp overwrites it. Scrolling again works.

As a pane gets taller, WebKit clamps before the header and dock grow, which
leaves the chat above the final bottom. `clamped` recognizes that position, as
it is exactly the pane's growth above the old bottom.

### Reading older messages through a resize

A smaller scroll range moves a reader up onto the bottom, and WebKit can
misplace them as a planner crosses the split breakpoint. Neither is a
return to live replies:

- After each of the reader's scrolls, `place` saves a character of the first
  fully visible line and the line's offset (`lib/chat/readingPlace.ts`). A row
  is no use here, as one reply can be many screens tall and rewraps inside.
- A new scroller size moves the saved line back to its offset. If that is past
  the bottom, the browser stops there. The saved offset stays, so the next
  layout, such as the header wrapping a layout later, can still reach it.
- `held` marks a position that the browser or a resize chose. Its events don't
  follow, even at the bottom. Any move down by the reader clears it, so
  reaching the bottom or **New messages** follows again. Moving up from there
  stays away.
- A streamed reply that ends shorter also moves the reader up onto the
  bottom, with its text replaced. That sets `held` too.
- Chromium keeps its scroll anchor from before the browser moved the reader
  and would scroll back towards it with more output. `stay` clears the anchor
  by scrolling a pixel and back, here and after a resize.
- Chromium also scrolls down with the text when something above it grows. The
  text then keeps its offset (`anchored`), so that isn't a reader's scroll
  and `held` stays.
- Output at an unchanged size leaves the reader where they are and makes that
  their place. Later layouts don't move them back to the earlier offset. Don't
  write `scrollTop` then: before Safari 27 that stops the momentum of a scroll.
- A return that hasn't ended is finished at the new bottom. So is one whose
  `scrollend` comes after more output opened a gap.
- A resize can move the bottom away from a reader whose position stays the same,
  as at the top. No scroll event follows, so `layout` updates the button.

At an unchanged width the browser only moves up, onto a smaller bottom, so
any other move is a reader's queued scroll and is left to its event, which
also cancels a return that has yet to end. WebKit is an exception as the chat
gets taller: it can clamp to a layout whose header and dock are still
shorter, which leaves the reader above the final bottom. A move up by a
reader that close to the bottom (`UNSETTLED`) counts as WebKit's. A width
change moves text as well. A reader's scroll queued in the same frame as
either is lost, and scrolling again works. Lines are read only after a scroll
or a layout, and only for an away reader. No token forces a layout.
WebKit gives most of a run of collapsed spaces no client rect, so the search
for the line's first character skips to the next one that has a rect.

### Hiding the chat

Hiding the pane can reset its position, even when the session pool keeps it in
the same DOM order. `CommitGuard` knows whether the pane itself has layout,
independently of terminal cover. Before React hides it, `hide` deals with a
queued scroll, finishes a return whose `scrollend` won't come, and saves the
position and, for someone reading older messages, each visible row's offset.
`restore` runs once on return, before paint. It goes back to the saved line
(`place`), or if that is gone to the first visible row that survived eviction or
replacement. If none did, it uses the saved position within the remaining
scroll range. A chat that followed is at the bottom.

A pane that got taller meanwhile can clamp that position to the bottom. The
position is `held`, so its events don't follow, and the line keeps its offset
for when the pane shrinks again.

A hidden chat has zero height, which would look like the bottom and clear
**New messages**. Everything but the watch for new messages ignores it.

The button stays mounted, as its place in the dock is reserved, and it is one
element in both states so that it keeps the focus. It must disappear at once
with the chat, so its `visibility` never fades.

## Permission alerts

Codex runs its `PermissionRequest` hook before deciding, so the hook also
fires for calls that automatic review (`auto_review`) or the sandbox then
allows. In a pane showing a Codex chat, `api_pane_notify` drops permission
hooks (`PermissionRequest` and permission `Notification`s) without alerting.
`Chats::host_events` instead reports `Changes::permissions`: the request
IDs of `ChatEvent::Permission`s that a batch's accepted events (seq past
the transcript's) left pending, and that weren't pending before. Resent,
repeated, and same-batch-answered requests don't count, and saved chats
loaded on restart never do. `sockets::alert_permissions` sends one generic
`PermissionRequest` alert per request (titles quote commands), unless the
task runner owns the pane's alerts, where the blocked status already
reaches it. Other agents, completion, and terminal-only hooks alert as
before. Approval policy is unchanged; `chat-permission-alerts-browser-test.ts`
covers hook-only review against a real request in Auto mode.

## Task reports

A driver approves the running task step's own `oodi task report` before it
shows a card, in every permission mode. `report_command::reports` accepts one
simple command of literal words that `ReportCommand` parses, with at most one
heredoc whose quoted delimiter makes its body data. Anything a shell could
read differently stays with the user. Drivers must match on the request's full
command (Claude Code `input.command`, agy `rawInput.CommandLine`, the other
ACP agents `rawInput.command`), never its title, and pick only a one-time
approval. `*-task-report.jsonl` are captured requests. Codex joins its shell's
arguments with quoting, which `shell_script` parses exactly, for `sh`, `bash`,
and `zsh` in `/bin`, `/usr/bin`, or `$SHELL`. `unwrap_shell` is only for
display. A Codex command that also asks for network or other permissions, and
`item/permissions/requestApproval`, stay with the user. ACP agents on Windows
keep asking, as cmd.exe quotes differently. So does a turn being interrupted,
as its report would end the step the user stopped.

A new chat's launch prompt can reach the agent before the host hears its task
step from the server. `Driver::set_task_step` therefore also approves a report
that already waits, by the same rules, but only one asked for before the step
was named (`TaskStep` in `drivers/mod.rs`): after a launch, or after a
reconnect that names the step from before. Any other stays with the user, as
the next step in the same chat may take its number. A Codex turn counts as
interrupted from `turn/interrupt` until `turn/completed`, unless Codex refuses.

The server tells the host its pane's step (`ServerToHost::TaskStep`) after the
welcome, whenever it changes, and before a command, so a follow-up's prompt
comes after its step's number. `chat_prompt` holds the manager write lock
from queuing the command through recording a successful launch. Otherwise
the socket's `tell_step` can read the previous step before the runner
assigns the pane to the new one. The number is `None` in ordinary chats and once the
step has reported. The host forgets it when the link drops, as the step may
end meanwhile, and asks until the server names it again.

## Keyboard focus after a reply

`ChatSurface` tracks the focused request card or panel header button and
forgets it on blur. React can remove a focused element without sending
blur. After a pending request changes, a layout effect returns focus to
**Message** only if the tracked element disappeared and focus fell to the
document body. This includes the arrows when only one request remains.
The chat must be visible, active and ready for input in the focused
window. Skip touch devices to avoid opening the software keyboard.
Activating a split pane leaves focus on a marker or its revealed card.

On touch devices, Done on the on-screen keyboard leaves focus on the document
body. `keepFocus` in `ChatScroller` then puts it on the dock, without
scrolling. The dock is a group and focusable only until focus moves on.
Tab starts at its first control. In a phone window Back and Go to come before
the text field. With WebKit's default keyboard settings Tab skips buttons.

Keep the composer mounted so drafts and images survive. Wait for the
card to resolve before moving focus. A user can move to a different
control while the answer is in flight, or another client can answer.

## The message box

`ChatComposer` keeps the draft, the images, and what was sent, and draws
`Composer` (`src/ui/`): one `<textarea>` on desktops and phones. It stays
mounted and focusable after the chat ends (`readOnly` and `aria-disabled`, not
`disabled`), as Ctrl+C and Ctrl+D close the pane from it.

In a [phone window](frontend.md#phones), Back and Go to sit beside the box
until the keyboard opens. Then Send takes their place. The placeholder
uses the short agent name. With less than 20rem of chat width beside
the place column, show just Message or Answer next to Go to. Keep the
agent name in the accessible prompt and the full display name in the
header. Leave out prompt suggestions. For a question, the
same box takes a written answer. Each request occurrence has its own draft
keyed by chat and sequence number. Images stay with the message. Permissions
keep their own decisions.

With a request open and less than 250px of chat height, the phone's
`short-composer` layout puts the thumbnail strip beside the box.
Stacking the two can put the answer and Send below the keyboard.

Keep the destination of a nonempty, focused draft until it is sent,
cleared or blurred. A question can arrive halfway through a message.
If another client resolves a question halfway through an answer, leave
the text available to copy and block submission. Blurring the box then
returns to the selected request or message.

On sending an answer, switch the box back to Message immediately. Keep
the card mounted but disabled until the reply. `ChatConnection` tracks
the submitted request row, since an agent can reuse a request ID. If
the socket drops, the host exits or the server refuses the answer,
restore pending answers. The server sends answer errors without an ID.

For a single question the box replaces the card's write-in field.
For a group, fill in the card. Send and Answer both include the checked
options and use the text for the last empty field. If all fields are full
and the box has text, Answer stays disabled and the card explains why.
Send explains whether to clear the box or answer more questions on the card.
See `phone-chat-browser-test.ts` for the keyboard and navigation checks.

**Keys.** Several places take them, in this order:

1. Escape stops the turn (`ChatSurface`, in the capture phase), unless the
   text box is `aria-expanded`: then its list closes, or first a tooltip that
   opened over it (`hasEscape`).
2. Ctrl+Enter sends, during a turn at once, and with a list open too. So does
   Cmd+Enter on a Mac, which `useKeybindings` lets through. Ctrl+C and Ctrl+D
   (`useCloseKeys`) wait for a list to close.
3. The open list: Escape, and with something to pick, arrows, Enter, and Tab
   without modifiers. The text gets all the others.
4. Tab and Right take the agent's suggested prompt.
5. Enter without modifiers sends. Up at the start of the text, and Down at
   its end, go through the messages sent since the page loaded. Sending,
   clearing, or typing ends that.

Keys that belong to an input method (`isComposing` in `ui/keys.ts`) skip all
of them.

**Suggestions.** `/` lists the agent's commands at once. `@` searches the
pane's directory after a pause in typing, with `searchPaths`. The word before
the caret decides. Once Escape closed a list, it stays closed while that word
grows. The list is a manual popover, as panes and the row beside a question
would clip it. It checks each frame where the box is, as that can move without
changing its size. Focus stays in the text.

**Edits by code**, such as a pick, a recalled message, or dictated words, go
through `insertText`, which uses `execCommand('insertText')`. Setting the
value would clear the undo history. React's `onChange` sees them like typing.

**Height.** A hidden copy of the text (`data-composer-size`) gives the box its
height, as Firefox and older Safaris have no `field-sizing`. `index.css` caps
the copy at ten lines, half of a short chat, or what a question leaves. Always
whole lines. The text scrolls inside. Text and padding of both must match.

**Dictation** (`useDictation`) uses the browser's speech recognition in the
page's language. Each composer has its own, and only one of its recognitions
counts, so late results are dropped. Words the browser is sure of are typed at
the caret, and all the others show below the text until then. Leaving the chat
ends it. A second press on **Stop dictation** doesn't wait for the last words.
A result is typed once, as browsers can repeat or revise a final one. The
words take the focus from the dictation button, but not from anything else,
such as **Stop** or an answer. Phones have no button, as their keyboards
dictate.

**Buttons.** **Stop** and **Send** each have their own place in the tree, so
that focus never goes from one to the other. When a focused button goes away,
`Composer` focuses the text, except on touchscreens. The row keeps a button's
height without one. WebKit can lay out the page between React's removal of
**Send** and its insertion of **Stop**, and a lower dock then moves a reader
near the bottom.

## Questions during a turn

`RequestPanel` shows the oldest open question or permission above Message.
Its `RequestCard` in `src/ui/` owns the choices, write-ins and optional
denial reason. `onAnswer` gets the answer fields and the panel supplies the
request ID. Enter in a single question submits a write-in, except during
input method conversion, including Safari's key code 229.
Navigate with the arrows or activate a one-line transcript marker to expand
and focus its card. Keep both arrows and the count together when the
header wraps in a narrow pane. New requests leave focus alone. Cards stay mounted by
event sequence until resolved so navigating, collapsing and streaming
preserve drafts and selections. Agents can reuse request IDs. Match pending
events by sequence on reconnect to avoid reopening an old card.
Finished markers show the outcome. Long request text scrolls separately
from permission and single-question actions. **Inspect request** opens
the full text, including reasons and option descriptions. Close the modal
when the pane hides so it releases focus. Keep the underlying card mounted.

Claude and Codex keep a short title for markers and include the full command
in the detail when the title shortens it. Codex access requests include
the permission object even when a reason is supplied. Let titles wrap
even with a reason.
Short panes give wrapped actions priority over the transcript. Below
200px of scroller height, the panel header previews the request and describes
the focused card. Long option lists scroll above the write-in field and
actions. At normal heights on touchscreens, reserve two lines for the
question and its header before the choices take the rest. In a short pane
at least 360px wide, one or two choices for a single question sit beside
the write-in to leave more transcript visible.
Multi-question forms scroll together above Answer and Skip.
Keep at least one line of request text and one row of choices when shown.
If even those and the write-in cannot fit together, the card itself
scrolls. On touchscreens a swipe over the choices can continue to the
write-in within the card. With a fine pointer, contain the wheel at
each scrollable part too. WebKit can pass it through a card that fits
and stop following the reply.

Short panes put the send controls beside Message and shrink attachments during
a request to keep Remove in view.
Draft images share one horizontally scrollable filename beside the previews.
Hover a thumbnail or focus its Remove button to show its name. Keep that
selection when the pointer leaves so the name can be scrolled. The previews
shrink to 28px with a mouse or 44px on touchscreens before the row scrolls.
`Thumbnail` uses `name` for the image and **Remove** button. Its selection
outline preserves the image size. Keep tooltips off the previews so they
can't cover permission buttons.
Keep the action group right-aligned and the placeholder to one line,
including suggestions. Below 182px of pane height the panel folds
to one line unless a card or its answer box has focus. It can still be expanded.

While the panel is mounted, `ChatScroller` has `data-chat-has-requests` so the scroll button floats above the dock. Keep this tied to
the panel's render condition. Testing for the panel with `:has()` on the
dock made Chromium recalculate styles throughout long streams.

A call pending on the protocol or waiting for permission shows a still
clock (`StatusIcon`), also in a folded group if it is the last call.
The clock, check, cross and spinner share a 14px slot. The summary
names the state once. Only a visible running call takes over from the
reconnecting header. The agent's own Working mark stays still.
Match a permission to a running call by `toolCallId`. Requests without
one mark no call. A completed or failed call keeps its result.

Skip sends an empty `Answer`. Claude denies the tool without interrupting,
Codex returns an empty answer map for a tool request, declines an MCP form
or silently dismisses an async question. All three show “dismissed”.
Grok and Antigravity cancel the question. Permission cards keep their own
actions. A question without options labels its field “Your answer”.

Emit `ChatEvent::Question` for a structured request. While a request is
pending, `Shown` reports the pane as blocked even if the agent keeps working.
The task runner uses that status for attention and notifications. Answer
once, then emit `RequestDone`. Drivers explicitly cancel turn-scoped
questions at turn end. The transcript and browser keep unanswered questions
on normal completion and clear them on interruption or failure.

- Codex 0.177.4 can send `item/tool/requestUserInput` (reply by JSON-RPC
  request ID) or call `request_user_input_async`. The latter returns
  immediately. Its completed `agentMessage` has `delivery: "async"` and
  `questions` with titles and optional string choices. Use that array.
  A `call_` ID also occurs on `send_message_to_user_async` updates with
  null questions. In default mode the model from task T70 advertised only
  the async question tool even with `default_mode_request_user_input`
  enabled. Message and automated prompts leave async questions open. The
  pane stays “Needs you” until each is answered or skipped. Typing in the
  underlying terminal still answers the oldest request. The panel ignores
  `isBlocking`. A card answer resolves just that card. Replies
  steer a running turn, waking `clock.sleep` (its `sleep` items carry
  `durationMs`), or start a new turn if Codex already finished.
- Claude Code 2.1.347 sends `AskUserQuestion` through `can_use_tool`. Its
  installed tool guidance says to stop and wait for the answer. Grok Build
  2.0.21 sends `_x.ai/ask_user_question`. Both key answers by question
  text. Grok accepts an answer map keyed by ID but treats it as a decline.
- Antigravity 1.5.30 needs `clientCapabilities.elicitation.form` for
  `elicitation/create`. Without it the agent prints the choices and ends
  the prompt. Map titles back to schema constants for single and multiple
  choices and send free text in the matching `qN_other` field. The browser
  sends multi-select labels separately in `Answer.selections` so commas
  in labels and write-ins survive. Other drivers get joined text. Decline
  unrecognized forms without submitting partial answers. The installed
  binary has `AskQuestionTool.requestAnswers` and handles an unanswered
  elicitation. This is a blocking form. Inspection of both installed CLIs
  and the recorded exchanges found no async question variant for Claude
  or Antigravity.
- OpenCode 1.19.6 and Copilot 1.0.125 omit `question` and `ask_user`
  respectively from their ACP model tools. Forced calls failed in local
  provider tests. Ordinary text stays in the conversation.

## OpenCode

OpenCode 1.19.6 sends `configOptions` on `session/new` and `session/resume`.
Its `model` option supplies provider/model IDs for `SessionInfo.models` and
the chat menu, including in guests. Use `session/set_config_option` for
`model`, `effort`, and `mode` (the OpenCode agent, typically build or plan).
Wait for a model switch before checking its efforts. The session reports
context in `usage_update`. Continue in the TUI runs `opencode --session ID`.

For `ask` and `accept-edits`, `chat/opencode.rs` reads the effective rules
with `opencode debug config` in the launch directory. Never log that output.
It adds defaults to `OPENCODE_CONFIG_CONTENT` for the ACP child. Set
`bash` to ask for build, general, plan and explore. In `ask`, set `edit`
only for build and general. A global edit rule would override the built-in
plan and explore restrictions. In `accept-edits`, approve edit requests in
the driver. Leave explicit policies, including wildcard tool names such as `b*`,
and custom agents alone. OpenCode
1.19.6 uses the last matching rule. Where a global tool has only specific
patterns, put the fallback first in the agent's rules, then copy the
patterns in their original order. Merging a wildcard into the global
object would append it after the patterns, masking even denials.

The TUI's `--auto` flag is absent from
ACP. For `auto` and `bypass` the driver approves each request once, leaving
OpenCode's own denials in force. Global plugins load in ACP. The host sets
`OODI_CHAT_HOST` on the child so the status plugin skips notifications.
The context plugin remains the sole source of pane context.

OpenCode sends pending calls with empty arguments and locations. Wait for
the first tool update to emit those calls with their inputs and file links.
Completed `apply_patch` calls carry per-file diffs in `rawOutput.metadata.files`.

OpenCode also sends `fs/write_text_file` with client filesystem support
disabled. Acknowledge it without touching the filesystem. OpenCode writes
the file and prints a stack trace if the client rejects the request.

## GitHub Copilot CLI

Copilot 1.0.125 supports `session/load` with history replay. Ignore replayed
content because oodi retains the transcript. Copilot restarts its request
counter at zero. Give each permission card a unique ID and keep the
original for the ACP reply so stale answers cannot cross a resume.
The TUI takes `--resume ID`. Copilot runs hooks over ACP, so the host
sets `OODI_CHAT_HOST=1` on the child. The status commands skip
`/notify` even in guests. The session context hook still runs.

Set `allow_all` through `session/set_config_option` on new and loaded
sessions before sending prompts. Ask and accept-edits use `off`, with
the driver selecting `allow_once` for edits in accept-edits. Auto uses
`auto` (assisted) and bypass uses `on`. A refusal stops the chat from
sending prompts. The reply's `configOptions` supply `mode`, `model`, and,
for models that support it, `reasoning_effort`. Wait for the model's
reply before setting effort. The model menu uses `AgentModel` entries from
the session options, skipping models explicitly marked unavailable.
Queued prompts wait for configuration replies. A rejected model or mode
change discards them to avoid using the previous setting.

Copilot reports `usage_update`. Scheduled prompts (`/after`, `/every`)
return immediately. A later `session_info_update` titled `[Scheduled prompt…`
or content outside a prompt starts a turn. As with agy's daemon replies,
there is no end marker. End it after `QUIET` without updates or at the
next prompt. Suspend the timer while an approval is pending or a scheduled
Copilot tool is still running. The recorded tests use a local model provider.

Copilot 1.0.125 ignores `--add-dir` over ACP. Keep passing it and approve
its specific path-access request once when every path resolves inside a
directory the host added. For a new file, resolve the closest existing
ancestor. The edit itself remains subject to the chat's permissions.
Copilot shortens paths in tool titles. Show the full paths on approval
cards and use `rawOutput.message` for failures without content blocks.
