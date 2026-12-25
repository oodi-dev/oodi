---
title: "Chat"
sidebar:
  order: 2
---

A chat runs Claude Code, Codex, Antigravity CLI, Grok Build, OpenCode, or GitHub Copilot CLI
without its terminal interface. Over the pane, oodi shows formatted replies,
the agent's thinking, its tool calls with their diffs, its plan, and cards
for permission requests and [supported questions](index.md#agent-support).
The agent still runs in the
pane, on the server, with your environment, so it works like the agent's
terminal interface and you can switch to that at any time.

## Starting a chat

| Key or command        | Does                                                         |
| --------------------- | ------------------------------------------------------------ |
| `<prefix> + A`        | Picks an agent for a new chat in a pane beside this one      |
| `oodi chat`          | Runs a chat in this pane                                     |
| `oodi chat codex --split -- 'Fix the build'` | In a new pane beside this one, with a first message |

`<prefix> + A` and the command palette's **New chat** list the installed
agents with your default first when available. Pick one with the arrow
keys and Enter. The location bar's chat button lists them too, and shows or
hides the chat over the active pane when it has one, as **Toggle chat** in
the palette does. On narrow windows, use the Tools menu. On a phone, a window
with a chat opens it, and **Terminal** at the bottom shows the terminal. In a [sandboxed session](../features/sandbox.md),
the menus list the agents installed in the VM for the session's shell.

`oodi chat` takes the agent (`claude`, `codex`, `agy`, `grok`, `opencode`, or `copilot`; the
default agent without one), `--model`, `--effort`, `--resume` with a session
ID to continue, and `--window` for a new window. Chats require Claude Code
2.1.336, Codex 0.173.0, Antigravity CLI 1.5.24, Grok Build 2.0.9, OpenCode 1.19.6, or
GitHub Copilot CLI 1.0.125 or newer, installed where the pane runs. oodi finds an agent on its own `PATH` or the one your shell
sets up, as panes get it.

Run `oodi chat copilot` to start GitHub Copilot CLI. **Resume** loads
its saved session and **Continue in the TUI** runs `copilot --resume`
with the same session ID. Copilot reports context use. With
`/after` or `/every`, the chat can be idle between scheduled runs.
Each run starts a new turn when Copilot announces it or sends content.
Copilot sends no completion signal for these runs, so oodi ends the turn
after eight seconds without updates. The turn stays open while a tool
runs or waits for approval.

### When the agent can't start

If the agent's CLI is too old or missing, exits right after it starts, or
can't open a session, the chat says why above the message box. For an old version it names the version
found, the one needed and the path of the program it ran, as an older copy
can come first on the pane's `PATH`. A task whose agent can't start asks for
attention with the same reason, and **Health** in Settings warns about
agents too old for chats.

Fix the problem, then select **Try again**. The agent starts in the same chat
and gets the message it hasn't received yet. Images sent with that message
aren't kept, so attach them again.

## Using a chat

Type in the message box and press Enter; Shift+Enter starts a new line. Paste
or drop images to send them with the message. While the agent works, a
message can go to it two ways:

| Key          | Does                                                                   |
| ------------ | ---------------------------------------------------------------------- |
| `Enter`      | Steers the turn (Claude Code, Codex), or queues the message (others)   |
| `Ctrl+Enter` | Sends now: stops the turn, and the agent answers the message at once   |
| `Cmd+Enter`  | The same, on macOS                                                     |

- A steering message reaches Claude Code or Codex after the tool call it's
  running, or, if it was too late for the turn, the agent answers it in a
  turn of its own right after. A message sent to Antigravity CLI, Grok
  Build, OpenCode, or Copilot waits for the turn to end. The message box says which (**Steer the
  turn** or **Queue a message**). A Codex model or effort change takes
  effect on the next turn.
- A message sent now ends the turn, which shows **Stopped for the next
  message**, and the agent starts a new turn for it, ahead of queued
  messages. Claude Code lets a running tool call finish first; the
  others are asked to cancel it, as **Stop** does. On touch screens, **Send now** beside the send
  button does the same. With no turn running, `Ctrl+Enter` sends as Enter
  does.
- Type `/` for the agent's commands, or `@` and part of a name for files. Pick
  with the arrows and Enter or Tab. Esc closes the list.
- Up in an empty message box brings back what you sent before, and Down goes
  forward again.
- **Start dictation** types what you say at the caret, in browsers that support
  speech recognition. Stop it before you send, or go on with the next message.
- Esc in the message box, or **Stop**, interrupts the turn.
- Questions and permission requests stay above the message box, oldest
  first. Use the arrows to switch requests, or collapse the panel to one
  line. Select a request in the transcript to reopen it. Your draft stays
  with the question.
- Choose a permission option. For a question, pick an option, type an
  answer or select **Skip**. Sending a message leaves an open Codex
  question marked **Needs you** until you answer or skip it. The first
  answer from any client wins. In the terminal, type an option number
  to answer the oldest request.

Work a Claude Code, Codex, or Grok Build agent leaves running after its
turn, such as a background shell, a monitor, or a background subagent, makes
the chat **waiting** rather than done: the header shows `Waiting on 1 shell`
(its tooltip lists the work), and the pane's badge and Live agents show
it as for agents in terminals. Claude Code and Grok Build start a turn by
themselves when the work ends, or, for a monitor, on each event it reports;
a message you send to Grok Build meanwhile waits for that turn. Interrupting
their turn doesn't stop the work. Codex doesn't, so its chat is done once
the work ends, and a Codex background shell's output shows in a row of its
own when it ends. Codex starts a turn when a sub-agent ends only with its
experimental `wake_on_agent_messages` feature. Interrupting a Codex turn
stops the wait. Antigravity CLI keeps its turn running until background
commands end. Its daemon tasks, such as dev servers, don't make the chat
wait, as they may never end; when one does, agy's reply shows as a turn.
OpenCode reports no background work over ACP, so its chat stops waiting
when the turn ends.

### Usage limits

When the agent stops because your subscription's usage limit is used up
(Claude Code's 5-hour or weekly limit, Codex's), the chat pauses instead of
failing, and continues by itself once the limit resets. A banner says
`Usage limit reached · resumes at 4:51 PM`, and the agent counts as
waiting, not failed, so it doesn't show under Needs you or notify as an
error.

A minute after the reset, oodi sends the agent `Your usage limit has reset;
continue where you left off.` If the limit is still used up, the chat
pauses again. Sending a message yourself, or a turn starting, ends the
pause.

| Button       | Does                                                          |
| ------------ | ------------------------------------------------------------- |
| Resume now   | Sends that message at once                                    |
| Don't resume | Cancels this pause; the chat waits for you                    |

Claude Code says when the limit resets. Codex does through its rate limit
updates. When the agent doesn't say, oodi uses the reset of the used-up
limit in the [Usage tab's plan limits](usage.md#plan-limits), else tries again every
30 minutes. Antigravity CLI, Grok Build, and OpenCode don't mark the error; oodi
pauses only when the error's text names a usage limit. A pause outlasts
restarts and upgrades: after a restart, oodi resumes the chat's agent first.
Set `resume-after-limit = false` and the turn ends on the error, as any
other failure does.

If this chat runs a task step, you can [switch providers](tasks.md#switch-providers)
during the pause. The replacement gets a fresh session and the old pause
won't resume.

### Prompt suggestions

After a turn, Claude Code may guess what you'll ask next. The guess shows as
dimmed text in the empty message box, so a likely follow-up such as "commit
this" is a keystroke away. It isn't sent until you send it:

| Key                     | Does                                                          |
| ----------------------- | ------------------------------------------------------------- |
| `Tab`                   | Puts the suggestion in the message box, to edit or send       |
| `Right`                 | The same (not on touch screens)                               |
| Anything else           | Types as usual; the suggestion shows again if the box empties |

On touch screens, **Use suggestion** beside the send button does the same.
Claude Code doesn't suggest after every turn, and a suggestion goes away once
you send a message, a turn starts, the context is cleared or compacted, or
the agent ends. Every client following the chat sees the same one. Other
agents don't make suggestions yet. Set `prompt-suggestions = false` (or turn
off **Chat prompt suggestions** in Settings) and new chats don't ask the
agent for them, so it spends no tokens on them; Claude Code's own
`promptSuggestionEnabled` setting and `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` also turn them off.

Ctrl+C in the message box does the least drastic thing that applies, as in
the agents' terminal interfaces:

| Key                     | Does                                                                  |
| ----------------------- | --------------------------------------------------------------------- |
| `Esc`                   | Interrupts the turn                                                   |
| `Ctrl+C`                | Interrupts the turn, else clears the message box, else asks to close  |
| `Ctrl+C` twice          | In an idle chat with an empty box, ends the chat and closes its pane  |
| `Ctrl+D` twice          | The same, in an empty box                                             |

The second press must follow within about 1.5 seconds; a line under the
message box says when one will close the pane. Interrupting a turn never
counts toward closing, so pressing Ctrl+C repeatedly only stops the agent.
While text is selected, Ctrl+C copies it instead. A [task's](tasks.md) chat
doesn't close this way, since its task needs it. The keys are the same on
macOS, where copying is Cmd+C.

The status beside the agent's name says whether it is working, needs you,
failed, or has ended. The right of the header shows how full the agent's
context window is, such as `42k / 1M · 4%`: the tokens in context as of the
agent's last request, the window's size, and the percent used, turning to a
warning color past 80%. It updates during a turn, shows only the tokens
until the agent reports the window's size, and goes down after the agent
compacts the conversation. Hover it for exact figures. Beside it are the
tokens and cost of the chat's turns so far. Narrow panes hide both. The
chat's tile in [Live agents](index.md#live-agents) shows the context too. A file an edit changed opens in the editor over the
pane when you click its path. **Show the terminal** hides the chat, which
**Show chat** on the pane brings back; the pane shows the transcript as
text. The chat's menu has:

| Item                            | Does                                                                   |
| ------------------------------- | ---------------------------------------------------------------------- |
| Continue in the TUI             | Ends the chat and starts the agent's terminal interface on its session |
| End the chat                    | Stops the agent; the transcript stays readable                         |
| End the chat and close the pane | Stops the agent and closes its pane                                    |

When the agent's context is cleared or compacted, by Claude Code's `/clear`
or `/compact` or by compaction when the context fills up, a divider marks
it, and the messages above it fade: the agent no longer sees them, or only
as a summary. A cleared Claude Code chat continues in a new session, which
**Resume** and **Continue in the TUI** use.

A chat restored after an agent crash or server restart is read-only until
you choose **Resume**, which continues its session. Chats are saved
under oodi's state directory, so they outlast restarts and upgrades. On
[Live agents](index.md#live-agents), **Open chat** shows a chat agent's conversation.

Replies are shown as Markdown but never as raw HTML, links open in a new tab
without access to oodi, and remote images aren't loaded.

To render `$…$` and `$$…$$` math in replies, press `<prefix> + m`, the `∑`
button in the chat's header. Formulas too wide for the pane scroll sideways. It's off by default, since dollar signs in prose
and shell commands can read as math. Each tab sets it per pane.

On a phone, the message box stays above the keyboard and works with keyboard
dictation. Each tab keeps its own text draft through reloads.

## Permissions

`permissions` sets what the agent may do without asking:

| Value          | Asks before                                        |
| -------------- | -------------------------------------------------- |
| `ask`          | Edits and commands                                 |
| `accept-edits` | Commands                                           |
| `auto`         | As the agent's own automatic approval rules decide. The default |
| `bypass`       | Nothing                                            |

`auto` is each agent's own auto mode, as its terminal interface runs it for
[tasks](tasks.md): Claude Code's `auto` permission mode, Codex's
`--approve-for-me` (approval requests go to its automatic reviewer instead of
you), Antigravity CLI's `auto` mode, and Grok Build's auto permission mode.
Where Claude Code's auto mode isn't available to the account or model, it
falls back to asking, and the chat's mode menu shows the mode in effect. An
Antigravity CLI without an `auto` mode uses `accept-edits`.

OpenCode's `ask` covers **file edits and shell commands only**.
It asks for shell commands in build, general, plan, and explore, and for
edits in build and general. Plan and explore keep their edit restrictions.
With `accept-edits`, oodi asks for shell commands and approves edit requests.
Your explicit OpenCode rules take precedence over these defaults. Custom
agents, web fetches, web searches, MCP tools, and starting subagents follow
OpenCode's own settings and can run without a prompt.

With `auto` and `bypass`, oodi approves every request OpenCode sends.
OpenCode still blocks actions it explicitly denies.

OpenCode's mode menu selects an agent such as **build** or **plan**.
The model menu lists the models available in that session. For example,
start a chat with `oodi chat opencode --model provider/model --effort high`
if your model offers that level. If OpenCode rejects a model or mode
change, oodi discards messages waiting for that change. Check the current
model and mode before resending. Use `oodi chat opencode --resume SESSION_ID`
to reopen a session or **Continue in the TUI** to run
`opencode --session SESSION_ID`.

For GitHub Copilot CLI, `ask` selects manual approval. With `accept-edits`,
oodi approves each edit once and forwards other requests to you. `auto`
uses Copilot's assisted review, which can still ask you. `bypass` enables
Allow All for tools, paths, and URLs. The mode menu selects Agent, Plan,
or Autopilot independently. Copilot supplies the models and the reasoning
levels available for each one.

Grok Build sets its approval mode when the chat opens, so its mode menu
switches only between Agent, Plan, and Ask (questions only). Its chats have
no mode that edits without asking, so with `accept-edits` oodi approves its
edits itself, and it asks before anything else. Only
some Grok models have an effort setting, each with its own levels; a chat
whose model doesn't take the effort asked for says so and uses the model's
default.

Codex has no mode that asks before every command but not before edits. With
`accept-edits` it uses its `on-request` approvals in its `workspace-write`
sandbox: commands run in the sandbox without asking, and it asks before
leaving it. `auto` is the same, but its reviewer approves or denies what
you'd be asked about. `ask` is its `untrusted` approvals, and `bypass` is `never` with full
access.

The mode menu in the chat's header changes the mode of a running chat.
Claude Code and Antigravity CLI change it at once; Codex changes it from the
next message you send, so the menu shows the new mode once that turn starts.
Switching keeps the sandbox settings from your Codex config, such as extra
writable directories and network access, even in a chat that started in
`bypass`. **Resume** continues a Claude Code or Codex chat in the mode it was
last in. A Claude Code chat offers **Bypass
permissions** only if it started with `bypass`; a Codex chat can switch to it
at any time. Codex has no plan mode.

The effort menu beside the model shows the chat's reasoning effort and
changes it, listing the levels its model takes; in narrow panes, the chat's
`⋯` menu has it. Claude Code, Antigravity CLI, Grok Build, OpenCode, and Copilot change it at
once, Codex from the next message. A level the agent doesn't apply is
reported in the chat. Changing the model keeps the effort if the new model
takes it, else the chat uses that model's default.

The Settings dialog's General section sets it and the default agent too.

## Scripts and agents

[`send_prompt`](orchestrating.md) and `oodi prompt` send a message to a chat
and wait for the reply as for any agent. `GET /api/panes/<id>/chat` and the
`read_chat` MCP tool return a chat's conversation, and `POST /api/chats` and
`create_chat` start one. [Tasks](tasks.md#agents-as-chats) can run their
agents as chats.

## Configuration

```toml
[chat]
default-agent = "claude"   # "claude", "codex", "agy", "grok", "opencode", or "copilot"; first in New chat menus
permissions = "auto"       # "ask", "accept-edits", "auto", or "bypass"
claude-args = []           # more arguments for each agent
codex-args = []            # only "-c", "KEY=VALUE" and "--enable", "FEATURE" pairs
agy-args = []
grok-args = []             # for `grok agent`, before `stdio`
opencode-args = []         # for OpenCode chats, tasks and workspaces
copilot-args = []          # for Copilot chats, tasks and workspaces
prompt-suggestions = true  # show the agent's guess at your next prompt (Claude Code)
resume-after-limit = true  # continue a minute after a usage limit resets
```

The values shown are the defaults.

## Internals

The pane runs the hidden `oodi agent-host`, which starts the agent headless:
Claude Code with `-p --input-format stream-json`, Codex with `codex
app-server`, Antigravity CLI with `agy acp`, Grok Build with `grok agent
stdio`, OpenCode with `opencode acp`, and Copilot with `copilot --acp --stdio`. The last four use the
Agent Client Protocol. The host turns the agent's output
into chat events, prints them in the pane, and sends them to the server over
`/ws/panes/<id>/agent-host`, reconnecting after drops and upgrades. Clients
follow a chat over `/ws/chat/<pane>`. Its state counts as the agent's status,
so notifications, Live agents, and waits work as for agents in terminals.

A message sent to Claude Code during a turn is written to it at once, and
Claude Code takes it into the turn at its next tool boundary.
`--replay-user-messages` makes Claude Code echo each message as it takes it
in, so the driver knows whether one is still waiting when the turn's result
arrives; if so, the chat stays running into the turn Claude Code starts for
it. A task that borrowed the agent ends its turn with an interrupt that also
cancels such messages (`cancel_queued`). Codex gets the message as
`turn/steer`; ACP agents get it once the turn ends.

A message sent now is the prompt command's `delivery: "now"` (`steer` is
the default). Claude Code gets it with `"priority": "now"`: it ends the turn
(a result whose `terminal_reason` is `aborted_streaming` or, after the
running tool call, `aborted_tools`) and starts one for the message by
itself, which the driver counts as for a steering message. Codex gets
`turn/interrupt`, then `turn/start` with the message once the turn
completes; nothing steers the stopped turn meanwhile. Codex drops steering
input it accepted but hadn't taken into the turn when it is interrupted, so
steers carry a client message id, and those not yet echoed by a user
message item are sent again after the message. ACP agents get
`session/cancel`, then `session/prompt` once the cancelled prompt returns,
before other queued messages.

The context comes from each agent's own report: for Claude Code, the input,
cache creation, and cache read tokens of the last main-agent message (as its
status line counts them; subagents have their own context), with the window
from its turn results; for Codex, the last request's total tokens and
`modelContextWindow` from `thread/tokenUsage/updated`; and for ACP agents,
the `usage_update` session update. The latest value is part of the chat's
state, so `read_chat` and `GET /api/panes/<id>/chat` include it, and control
sockets get it as `chat_contexts` when it changes, for Live agents.

Suggestions are a `prompt_suggestion` chat event, which any agent's driver
can emit; only Claude Code's does, from the `prompt_suggestion` line that
`--prompt-suggestions true` makes it send after a turn's result. The chat's
state keeps the latest as `suggestion` until a user message, a turn start, a
context reset, or the host disconnecting clears it.

Background work is a `background` chat event listing all of it each time it
changes; Claude Code's driver takes it from the `background_tasks_changed`
lines it sends, Codex's from the commands still running when a turn ends
and its sub-agent activity, and Grok Build's from its
`_x.ai/task_backgrounded`, `_x.ai/task_completed`, `subagent_spawned`, and
`subagent_finished` notifications. The chat's state keeps it as
`background`, and a chat with
work but no turn running reports `waiting`. A new host's agent has none, so
resuming a chat clears it; a resumed Grok Build chat then asks Grok for the
work still running, which Grok's own daemon keeps.

A usage limit ends the turn as `usage_limit` (a turn or token limit is
`limit`), with `resets_at` in Unix seconds when known. Claude Code's driver
takes it from the `rate_limit_event` it sends with `status: "rejected"`,
else from the result's text (`resets 4:50pm (Europe/Zurich)`, also with a
date or weekday: the first such instant still ahead in that zone, dropped
when a 5-hour limit's would be more than 5 hours away). Codex's turn error
must be `codexErrorInfo` `usageLimitExceeded` with text naming a usage
limit (API quota and plans without Codex map to it too, and stay
failures); the reset is the error's `try again at`, else the latest reset
of the used-up windows of the bucket it names, else of `codex`. The server
derives the pause from the chat's last turn, so restarts and upgrades keep
it: the snapshot's `pause` and the `pause` message tell clients `seq` (the
limited turn) and `resumes_at`, and **Resume now** and **Don't resume**
name that `seq`. A plan limits lookup's reset and **Don't resume** are
saved with the pane's chat (`limit`, for that turn). A fallback waits up
to a minute for its first lookup. A prompt sent to the chat (yours, or a
task's follow-up), or one the agent replays after the limited turn, ends
the pause, checked under the same
lock that queues the resume, which goes only to the chat and turn it was
due for. The resume is an automated prompt, which doesn't count as typing;
until the agent takes it, it is sent again after a backoff (1 to 15
minutes), at once to a new host, 5 seconds after the old one went. A
paused chat whose host is gone gets one started the same way, and its
pane stays waiting with the resume time.

agy marks neither the start nor the end of its reply to a daemon task
ending, so the chat starts a turn at the reply's first message or tool call
and ends it after 8 seconds without updates, or at your next message.
