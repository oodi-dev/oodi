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
days unchanged. A chat without a host (it ended, crashed, or oodi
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
once at startup), for the `new-chat` picker and the status bar's `ChatMenu`;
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

## Following live replies

Keep `ChatScrollButton` mounted when switching to the terminal. Its wrapper
reserves space in the dock and its observer tracks new messages while away.
Astryx sets `visibility: visible` on the pill and transitions visibility.
The inert chat rule in `index.css` hides it immediately in both button states.

When the transcript drops old rows at the 400-row limit, the browser can
clamp `scrollTop` to a smaller bottom. A line of text can appear before
the queued scroll event runs. Both Astryx and `ChatScrollButton` would
then interpret the lower position above the new bottom as a reader
scrolling up. WebKit can even clamp between removing the old row and
inserting the new one, leaving a gap by the time React finishes.

The earlier entries divider snapshots the position before React updates
the DOM. Only reconcile a visible scroller that Astryx is following.
Background sessions have zero height. Treating that as the bottom clears
“New messages” for a reader in another session.

If eviction moved the viewport up and left a gap, restore the bottom
if it was there before the commit. Otherwise preserve the previous
position, clamped to the final scroll range. A tall row can expire while
the spring is still moving. This lets the spring continue and respects
a reader's move even before its scroll event arrives. At the bottom,
dispatch a scroll event immediately so both listeners record the clamp
before any further growth. Text deltas alone need no correction.

A shorter header does the same. **Waiting on 1 shell** can take a line
that **Working** leaves as a background job resumes the agent, so the
taller transcript's bottom moves up. `HeaderResize` compares the position
before and after a commit that changes anything above the transcript.
Its props list those inputs, such as the state, model menus, pause and ended
rows, plan and pane titles, compared by reference. None changes per token,
so streamed text reads no geometry. Add new header inputs there. `PlanCard`
has its own for its fold state. If the browser clamped the position onto
the bottom, it dispatches a scroll event for both listeners. WebKit can
clamp before the commit's new rows are in. Then it first restores the
earlier position and leaves the rest to the spring. It never moves further
down than the reader was.

A position above the last one `ChatScrollButton` saw (`seenTop`) is a
reader's scroll whose event is still queued, unless a resize clamped it.
`HeaderResize` and the earlier entries divider leave a reader's scroll to
the browser's own event, so even a 3px scroll up stops following. They
record an earlier clamp before the commit. A chat under its terminal is
still laid out and keeps following. One in an inactive session has no
height and is left alone by these guards.

`PaneScroll` tracks whether the pane itself has layout, independently of
terminal cover. Before React hides it, `ChatScrollButton` saves the
position and, for someone reading older messages, each visible row’s
offset from the scroller. Hiding the pane can reset the position even
when the session pool keeps it in the same DOM order. Restore once on
return, before paint. Use the first visible row that survived eviction
or replacement. If none survived, use the saved position within the
remaining scroll range.

Hiding can interrupt the smooth scroll from **New messages** or swallow
both scroll and scrollend when the reader wheels back to the bottom.
Process any queued move before hiding. An upward move can cancel a return,
and a downward move can reach the bottom. The button recognizes the bottom
on scroll, but Astryx waits for scrollend. If a return is underway and
Astryx is still unlocked, complete it and dispatch both events before
hiding. A chat already following resumes from its previous position and
Astryx handles new output.

Ignore hidden scroll and scrollend events in both listeners. A zero-sized
scroller would look like a return to the bottom and clear unread replies.
Keep watching messages, cancel pending measurement frames on hide and
refresh the width measurements after restoring. A zero position in either
`LowestHeight` box after a move gives no evidence of a width clamp.

Resizes outside these commits, such as a window resize, can also clamp the
position before text arrives. A chat that widens and narrows again within
a frame reopens the gap without any text, and no observer reports it.
Two hidden `LowestHeight` boxes, in the transcript and in the dock, keep
what the event needs. The browser clamps their scroll positions during the
same layout, so they remember the lowest bottom since the last scroll
event. When `ChatScrollButton` gets the event before ChatLayout does:

- A position at that lowest bottom, now with a gap, was clamped while
  following. It moves to the current bottom and both listeners stay locked.
- One above it is a reader's scroll and stops following.

`seenTop` can't decide this, as ChatLayout's spring moves on between scroll
events. Boxes that grow are measured again after that layout, as ChatLayout
jumps to new text before any scroll event under reduced motion. No token
forces a layout. Keep
`overflow-anchor: none` on the boxes, as Chromium otherwise undoes their
clamp, and their eightfold scale. Positions are whole pixels, and without
it rounding was up to 2px off, enough to lose follow.

One box can shrink while the other grows. The bottom may then not move, and
the chat gets no scroll event. The boxes' own scroll events reset them by
the next frame, so a later scroll is always the reader's.

Within that frame the estimate is too low by up to the smaller of the two
changes. Examples are a dock that is taller at the wider size, or narrowing
across 416px, where the header folds as a draft wraps. A reader's scroll
smaller than that, queued in the same frame as the resize, then counts as a
clamp if text opens a gap. So does one queued before the width changes, if
the clamp overwrites it.

### Following in a shorter chat

ChatLayout only moves a following chat when the transcript grows. A chat
that loses height, or whose header wraps a layout after the text, would
keep its last lines behind the dock until more output. `keepUp` in
`ChatScrollButton` handles every new scroller size while following, from the
same `ResizeObserver` that keeps a reader's line:

- ChatLayout's spring starts when the message list changes size. If the list
  is the size last measured and the chat was at the bottom then, no spring is
  running, so the chat goes to the new bottom before paint (`pin`). It jumps
  with or without reduced motion, as the text itself doesn't move. A scroll
  event tells both listeners. `resting` covers a chat that follows again from
  a few pixels above the bottom, where ChatLayout leaves it.
- Otherwise the spring is under way or about to start, and it follows the new
  bottom by itself. Moving the chat too would make it jump back. Don't infer a
  spring from movement: its first and last steps can round to the same pixel for
  several frames. With reduced motion there is no spring, so the chat is
  always pinned.
- The spring's last steps can be too small to show when `pin` runs. For those
  frames `pin` puts the chat back before paint. It only restores the pinned
  position, so text that arrives meanwhile still scrolls in.
- Less than a pixel more text can round the list's height up by one, with no
  scroll to measure it. A list within a pixel therefore counts as unchanged.
- A width change that wraps nothing starts a spring with nowhere to go, and no
  scroll event follows. `keepUp` measures again after the next frame.
- A position above the last one seen is a reader's queued scroll and is left
  to its event, unless `clamped` says the browser moved it.

As a pane gets taller at the same width, the browser moves the chat up onto
the bottom, then the header can wrap and take some of the height back.
`keepUp` records the first step so the second counts as a chat at the bottom.
WebKit clamps before the header and dock grow, which leaves the chat above the
final bottom. `clamped` recognizes that position, as it is exactly the
pane's growth above the old bottom.

None of this runs for an away or held reader, a hidden session or a token,
and nothing here turns follow on. A chat under its terminal keeps up as well.

A reader's scroll up of less than the dock's change, in the same frame as the
height crosses 420px, still counts as a clamp. Scrolling again works.

### Reading older messages through a resize

A smaller scroll range moves a reader up onto the bottom, and WebKit can
misplace them as a planner crosses the split breakpoint. Neither is a
return to live replies. `ChatScrollButton` treats an away reader apart from
a following chat:

- After each of the reader's scrolls it saves a character of the first fully
  visible line and the line's offset (`lib/chat/readingPlace.ts`). A row is
  no use here, as one reply can be many screens tall and rewraps inside.
- A `ResizeObserver` on the scroller and the transcript runs after layout
  and before paint. A new scroller size moves the saved line back to its
  offset. If that is past the bottom, the browser stops there. The saved
  offset stays, so the next layout, such as the header wrapping a layout
  later, can still reach it.
- `held` marks a position that the browser or a resize chose. Its scroll and
  scrollend events don't lock either listener, even at the bottom. Any move
  down by the reader clears it, so reaching the bottom or **New messages**
  follows again. Moving up from there stays away.
- A streamed reply that ends shorter also moves the reader up onto the
  bottom, with its text replaced. That sets `held` too.
- Chromium keeps its scroll anchor from before the browser moved the reader
  and would scroll back towards it with more output. `stay` clears the anchor
  by scrolling a pixel and back, here and after a resize.
- Chromium also scrolls down with the text when something above it grows. The
  text then keeps its offset (`anchored`), so that isn't a reader's scroll
  and `held` stays.
- Output at an unchanged size leaves the reader where they are and makes that
  their place. Later layouts don't move them back to the earlier offset.
- A return that Astryx hasn't seen end yet, by **New messages** or a scroll
  still short of its scrollend, is finished at the new bottom. So is one
  whose scrollend comes after more output opened a gap.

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

Keep the composer mounted so drafts and images survive. Wait for the
card to resolve before moving focus. A user can move to a different
control while the answer is in flight, or another client can answer.

## Questions during a turn

`RequestPanel` shows the oldest open question or permission above Message.
Navigate with the arrows or activate a one-line transcript marker to expand
and focus its card. New requests leave focus alone. Cards stay mounted by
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
actions. Multi-question forms scroll together above Answer and Skip.

Long drafts scroll inside Message. Short panes put the send controls
beside it and shrink attachments during a request to keep Remove in view.
Draft images share one horizontally scrollable filename beside the previews.
Hover a thumbnail or focus its Remove button to show its name. Keep that
selection when the pointer leaves so the name can be scrolled. The previews
shrink to 28px before the row scrolls. Use Thumbnail's `alt` for the Remove
name. Its `label` also opens a tooltip that can cover permission buttons.
Keep the action group right-aligned and the placeholder to one line,
including suggestions. Below 180px of pane height the panel folds
to one line unless a card has focus. It can still be expanded.

While the panel is mounted, `Transcript` sets `data-chat-has-requests` on
the scroller so the scroll button floats above the dock. Keep this tied to
the panel's render condition. Testing for the panel with `:has()` on the
dock made Chromium recalculate styles throughout long streams.
`ChatScrollButton` follows dock growth at a settled bottom. When new
messages or markers also move the bottom, ChatLayout's spring follows
the changing target on its own.

A tool call whose permission is open shows as pending, with a still clock, as
only the user can continue it. Astryx's `ChatToolCalls` spins for `pending` too,
so `index.css` swaps the spinner by `data-chat-calls-wait` on the group and
`data-chat-call-waits` in the call's row. Requests without a `toolCallId` mark no call.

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
