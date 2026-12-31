# Agent integrations

## Adding an agent

- **Identity** — In `src/agents.rs`, add the variant to `AgentCli` and keep
  `AgentCli::ALL` in declaration order. Enable `supports_chat`, `supports_tasks`,
  `supports_plan_limits` and `supports_telemetry` as each integration lands. Run `just protocol`
  for the wire type and `AGENT_CLIS` labels and flags.
- **Detection** — Check lineage in `src/session/agent.rs`. Unless the CLI sends OSC
  7501, add a manifest in `src/session/detection/manifests/` and register it
  in `src/session/detection/mod.rs`.
- **Hooks and skill** — Add templates in `extras/`, paths in `src/agent_hooks.rs`,
  and shared readers and context in `src/skill.rs`. Test `/notify` serde aliases
  and event mapping in `src/server.rs` against real payloads.
- **Chat** — Update `src/chat/agents.rs`, `src/chat/api.rs`, `src/chat/cli.rs`
  and `[chat]` arguments. Add a driver in `src/chat/drivers/` or an ACP
  `Flavor` in `acp.rs`. Exercise
  `frontend/test-bin/lib/fake-chat.ts` in `frontend/chat-browser-test.ts`.
- **Tasks** — Check `launch_args` in `src/tasks/api.rs`, `src/tasks/promote.rs`,
  `src/tasks/trust.rs`, `src/workspaces/` and `src/epics/planner.rs`. Enable
  chat before tasks. Workspace and planner defaults use the chat default
  if it supports tasks, otherwise `AgentCli::default()` (`claude`).
- **Usage** — Check `src/{agent_models,agent_limits,agent_launch,telemetry,health}.rs`
  and launcher subcommands in `src/main.rs`.
- **Team and VM** — Check `src/team/homes.rs`, `extras/image/install-agents.sh`
  and `extras/image/firstboot.sh`.
- **Frontend** — Check `EFFORTS` in `frontend/src/lib/tasks.ts`, filtered choices
  in `frontend/src/lib/agents.ts`, and `AgentIcon.tsx`, `PagesView.tsx`,
  `TeamSettings.tsx` and `ConfigPage.tsx` in `frontend/src/components/`.
  Credit the logo in `third-party/lobe-icons/NOTICE`.
- **Docs** — Update `skills/oodi/SKILL.md`, engineering guides, the
  [support matrix](../src/content/docs/agents/index.md#agent-support),
  and changelog. Run `just docs-cli` and `just docs-config`.

## Agent telemetry

`telemetry.rs` receives OTLP/HTTP at `/api/panes/{id}/telemetry/v1/{logs,metrics,traces}` (JSON or protobuf, optional gzip), behind `auth.rs`, and keeps per-minute numeric usage per agent and model (agents run helpers on other models; `model` is `None` for usage reported without one, like Claude's tool calls) for 24 hours in `SessionManager`. Raw log content is discarded. Closed panes keep their usage, so totals don't shrink, and the last 1024 closed can still take an agent's last export, even its first. The store is in the handoff file, so upgrades keep it; restarts clear it. Tabs get all of it as `ServerMessage::AgentTelemetry` with `replace` on connect or lag, then only changed minutes, whole values they merge by timestamp (`mergeTelemetry`), since resending a day of history on every export is too much traffic. `GET /api/telemetry` returns it too; `AgentUsageView.tsx` graphs running totals per model on the Usage page, in 5-minute points at the 8- and 24-hour ranges. Models keep a color by first use (`modelSlots`), so filtering never repaints one; past the five slots they fold into "Other" in charts, never in the By model table. `chartColor` in `ui/color.ts` sets those colors' lightness and chroma from the terminal palette's hues, in an order and at shades checked for colorblind separation. Claude tokens and cost come from metrics, and its requests and tool calls from logs, so nothing counts twice; Codex, Antigravity CLI and Grok Build use only logs. OpenCode and Copilot send usage in traces. Metrics must be delta, which `oodi claude` requests; cumulative points are ignored with a warning, since they would need per-series state. Delta points and log records are deduplicated individually through `seen`, so late retries count once. `agent_launch.rs` implements `oodi claude`/`codex`/`agy`/`grok`/`opencode`/`copilot`, which set exporter settings for one invocation from the pane's `OODI_OTEL_ENDPOINT` and exec the agent, with Codex's credential in `OTEL_EXPORTER_OTLP_LOGS_HEADERS` because it doesn't expand `${VAR}` in a `-c` header, and Grok's (`GROK_EXTERNAL_OTEL=1`, logs only) in `OTEL_EXPORTER_OTLP_HEADERS`, the only header variable it reads (on Windows, they spawn it, looking for `.exe`, `.cmd`, and `.bat` on `PATH`).

`oodi agy` sets `ANTIGRAVITY_OTEL_ENABLED=true`, exports logs only, and keeps
the encoded bearer header in `ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_HEADERS`.
Verified with agy 1.5.30. Each `antigravity.gen_ai.usage` reports one request.
Prefer `gen_ai.response.model` over `gen_ai.request.model`. Ignore blank
names and internal `MODEL_PLACEHOLDER_*` IDs.
Add cache reads and writes to input. Output already includes thinking.
Use the first valid amount from `antigravity.cost.usd` and
`antigravity.cost.estimated_list_usd`.
The captured run in `tests/fixtures/agy-logs.json` had neither. Count only
`antigravity.tool.execution` for tools. These records can omit the model.

OpenCode 1.19.6 sends JSON to `OTEL_EXPORTER_OTLP_ENDPOINT` with
`OTEL_EXPORTER_OTLP_HEADERS` split literally (keep the space after Bearer).
`oodi opencode` enables `experimental.openTelemetry` in the child's
`OPENCODE_CONFIG_CONTENT`. Preserve JSONC permission rule order when merging.
Count request spans (`ai.streamText.doStream`, `ai.generateText.doGenerate`)
and `ai.toolCall` for service `opencode`. Ignore failed request spans and
OpenCode logs. Parent spans repeat token totals. Long prompts can push
a trace batch past 8 MiB, so traces alone allow 32 MiB after decompression.
Deduplicate by trace and span IDs. Discard raw content, which can include
prompts and tool data. The CLI can exit before its last export. The fixture
in `tests/fixtures/opencode-traces.json` retains usage fields from a local mock session.
Health probes OpenCode even though it has no plan meter. `opencode stats`
reports historical use, and no command reads remaining provider limits.

`oodi copilot` enables OTLP/HTTP JSON with message capture off. Copilot CLI
1.0.125 sends traces and metrics. Count only successful `chat` requests and
`execute_tool` calls under `github-copilot`. Ignore the parent `invoke_agent`
and metrics. Input includes cache reads. A local model run supplied
`tests/fixtures/copilot-traces.json`. Keep the literal space after Bearer
and clear inherited per-signal destinations before setting the pane header.
Clear `OTEL_RESOURCE_ATTRIBUTES` too. Its `service.name` overrides
`OTEL_SERVICE_NAME` in Copilot, which would hide these traces from oodi.

## Events and the agent skill

`events.rs` serves `GET /api/events` (`oodi events`): newline-delimited
JSON. One `Feed` per server (`SessionManager::events_feed`, started on first
use) translates the control broadcast once: `State` snapshots are diffed
against the last (`diff`: creations, then changes, then closings), widget and
popup lists too (each keeps where it opened, and a widget over a popup is
placed at the popup's pane with `popup_id`), and notifications, config, and
toasts pass through; UI directives and telemetry are dropped. Streams
subscribe to its batches and filter by `?session=`, ending after it closes.
`ready` carries the sessions a stream starts from, taken with its
subscription; a feed or stream that lags diffs its last state against the
current one and sends `resync` first. Empty lines every 30 s keep proxies
open, and `events::shutdown` ends streams so they don't hold up shutdown.
The CLI escapes control characters in its human lines, reconnects after a
drop (by the session ID `ready` named), fails at once if the first connection
does, and exits once stdout's reader goes away (`poll` for `POLLOUT`, which
macOS needs to report it).

`skill.rs` implements `oodi skill setup|status|remove|show`: Claude Code,
Codex, Antigravity CLI, Grok Build, OpenCode, and GitHub Copilot CLI each get status hooks
(`extras/*/hooks.json` or OpenCode plugins) and a skill. All except Grok Build get a context
hook because Grok Build's SessionStart hooks can't add context. The guide is `skills/oodi/SKILL.md` (also what `npx
skills add` copies), which `show` prints without its frontmatter; the skill
is a marked stub telling the agent to run `oodi skill show`, in
`$CLAUDE_CONFIG_DIR/skills/oodi` (`~/.claude`), `~/.agents/skills/oodi`
(Codex, Grok Build, OpenCode, Copilot), and `~/.gemini/config/skills/oodi` (Antigravity). Removing one agent keeps the shared skill while another agent reading it has oodi's status hooks (`other_readers`). A foreign skill is a conflict without `--force` (which trashes it),
and its agent's context hook is skipped. The context hook runs the hidden
`oodi skill context --agent NAME`, which prints
`hookSpecificOutput.additionalContext` naming the pane. Hooks merge and remove
through `agent_hooks.rs` (`merged`, `without`, scoped to the generated
events), owned by a trailing marker comment (`# oodi-notify`,
`# oodi-context`); status hooks from before the marker match exactly.
Antigravity's `~/.gemini/config/hooks.json` names whole hooks at its top
level, so oodi owns `oodi` and `oodi-context` there (`Hooks::Named`,
`with_named`/`without_named`) while every handler in one is marked as oodi's;
otherwise it is the user's (a conflict on setup, kept on remove). Refreshing
one keeps its `enabled`. Its context hook prints `injectSteps`. Its
camelCase payloads (`hookEventName`, `conversationId`, `toolCall`) reach
`/notify` through serde aliases; `PreInvocation` starts a turn, `Stop`'s
`terminationReason` (any case) tells a cancel, an error, or a `MAX_*` limit
from a finished turn, and a `Stop` with `fullyIdle: false` is ignored, as
background tasks resume the turn. Grok Build's hooks are a file oodi owns,
`~/.grok/hooks/oodi.json` (Grok reads hooks there even with `GROK_HOME`), with Claude Code's exact commands: Grok also
runs Claude Code's hooks, and runs a command named twice once. It sends
`hookEventName` in snake case beside `hook_event_name`, so the two are
separate fields; `StopCancelled` is an interrupt. It runs hooks from its node
daemon (`grok` → supervisor `sh` → `node`), so `process_lineage` starts at the
nearest agent process within a few ancestors. Grok also reports its state over
OSC 7501, so it has no screen manifest.

OpenCode 1.19.6 accepts global flags before subcommands. In
`session/agent.rs`, skip option values before checking the command so
`--pure acp` stays out of Live agents and `--prompt stats` stays in.
OpenCode loads the two marked JavaScript files in `extras/opencode/` from
its global `plugins/` directory. Separate files let setup skip context on a
skill conflict. Team homes clear `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG`,
`OPENCODE_CONFIG_CONTENT` and `OPENCODE_TUI_CONFIG`. They also clear
`OPENCODE_AUTH_CONTENT` (inline credentials) and `OPENCODE_TEST_HOME`
(which redirects skill discovery). OpenCode 1.19.6 loads global plugins without
project trust. Its TUI runs the plugins in process, so the PID header is
`process.pid`. The event plugin serializes authenticated posts of selected
fields to the pane's `/notify`. It suppresses repeated busy events and idle
after errors. Only root sessions report turn state through `session.created`,
busy `session.status`, `session.error` and `session.idle`. OpenCode shows child
prompts in the parent TUI, so the plugin follows `info.parentID` from
`session.created` and `session.updated` to report `permission.asked`,
`question.asked` and terminal tool parts in `message.part.updated` under the
root session ID. `normalize_opencode` links each prompt to its completion
by `callID`. OpenCode can ask for several tools at once. `AgentLifecycle`
keeps the pane blocked and shows the newest pending prompt until the
last tool finishes. Without a tool, it matches the prompt's `id` to `requestID` in
`permission.replied`, `question.replied` or `question.rejected`. Permission alerts include the requested patterns. Question
text and tool output stay out of reports. The context plugin skips known
children, caches the `oodi skill context` promise per root session until
`session.deleted` and adds the text whenever
`experimental.chat.system.transform` rebuilds the prompt.

Copilot CLI 1.0.125 reports OSC 7501 with `app=copilot`. It also runs
hooks in prompt and ACP modes. The [chat host](chat.md) sets
`OODI_CHAT_HOST=1` on its ACP child so status hooks skip posts, even
in guests. Other runs send `X-Oodi-Agent: copilot` alongside
`X-Oodi-Agent-Pid`. For local hooks that can start an agent,
`process_lineage` requires the reporter's command line to identify a
Copilot TUI. A missing process, unreadable command line or unrelated PID
cannot establish that. The process scan also skips Copilot when it has
only a process name. Guest requests have no host PID. A tool completion
carries no lineage and cannot start an agent on its own. Copilot's
[user hooks](https://docs.github.com/en/copilot/reference/hooks-reference)
in `~/.copilot/hooks/oodi.json` are flat arrays of Bash commands.
Only marked commands belong to oodi here. The historical unmarked
commands predate Copilot support.
Use Claude-compatible event names for status so stdin includes
`hook_event_name`. `Stop` corresponds to `agentStop`. The native
`notification` event includes that field and uses `sessionId`. Match
`permission_prompt` and `elicitation_dialog` for visible prompts.
Both `preToolUse` and `permissionRequest` can run for automatically
approved calls. Native `sessionStart` reads top-level `additionalContext`.
A custom `COPILOT_HOME` moves the hooks and switches skill discovery
to `$COPILOT_HOME/skills`. Team homes clear this override. Folder trust
is in `trustedFolders` in the JSONC file `config.json`. Preserve Copilot's
leading comments when updating it. Team homes share the Unix account's
keychain. See [Security](security.md) for Copilot login storage.

### Antigravity directories

Use `~/.gemini/config` for [hooks](https://antigravity.google/docs/hooks/)
and [skills](https://antigravity.google/docs/skills/), and
`~/.gemini/antigravity-cli` for detection. In agy 1.5.30, none of
`ANTIGRAVITY_GEMINI_DIR`, `ANTIGRAVITY_CONFIG_REL_DIR`, or
`ANTIGRAVITY_APP_DATA_DIR` moves those paths or the CLI's file-based
credentials, alone or together. `agy plugin install` also uses
`~/.gemini/config/plugins`. The plugin CLI shims in
`~/.gemini/antigravity-cli/plugin_cli_shims` read `ANTIGRAVITY_GEMINI_DIR`
as their root and `ANTIGRAVITY_CONFIG_REL_DIR` relative to it. The CLI
exports `ANTIGRAVITY_APP_DATA_DIR` to children such as context providers.
See [Team mode](security.md#team-mode) for sign-in.

## Notification presentation

`PaneAlert` and the control socket's notification messages carry `neutral`
for a finished or waiting turn, an idle prompt or a task ready to merge. These keep
the `attention` level for toast eligibility, unread priority and OS filtering.
Toasts use accent for neutral news. Unread dots use success for finished
and idle agents. A blocked agent takes precedence over neutral alerts in its
pane and window. The message carries its own flag because a pane can retain an
earlier, more severe alert.

Window tabs show errors and non-neutral attention alerts first, then
blocked agents, then other alerts or the agent's state. All these marks
stay still. See [Navigation and status](frontend.md#navigation-and-status).

`SessionManager` holds a Stop with background work for up to 2 seconds.
The reaper uses the shown status from the terminal or chat host to title
it as soon as waiting is confirmed. Upgrades use the same status to title
pending alerts and deliver them before handoff, skipping the remaining grace.
Working alone can't distinguish a resumption from stale records.
A turn start, permission request or acknowledgement drops the hold.
A later Stop replaces it. After a completed turn, a Stop or permission
request with a fresh turn ID can identify a resumption even without a
start hook. Without an ID, the screen must show a running turn after
the wait ends. A menu hiding the prompt while OSC still says working
preserves the previous turn. Visible, attended chats acknowledge
neutral unread alerts even after the agent resumes. The chat keeps keyboard
focus and leaves permission requests marked.

`frontend/src/lib/notificationText.ts` converts Markdown to plain text for
toasts and OS notifications. Toasts also use the HTTP(S) destinations.
A truncated Markdown destination leaves the label as plain text. The server sets
`literal_body` on permission requests and blocked task alerts, which can
contain shell commands. Both paths keep their text intact.

## Plan limits

`oodi agent-limits` makes one authenticated GET through `api_client`.
The read-only MCP tool `agent_limits` calls the same `agent_limits::limits`
handler under `call_tool`'s per-request `team::acting` scope. Keep the reader
keyed by `RunAs::actor()` and accept no member override. Both return the
unchanged array, including `updated_at` after a failed refresh. Missing
windows leave capacity unknown. Neither client polls or chooses a provider.
`team-member-work-browser-test.ts` compares REST, a member's pane CLI, and
MCP across callers with fake logins.

`agent_limits.rs` serves `GET /api/agent-limits`: the session, weekly, and per-model subscription limits on the Usage page (`AgentLimitsPanel.tsx`). With telemetry, keep the panel below the token and time controls so a reply cannot move them during a press. Without telemetry, it precedes the empty state. It starts each CLI and asks without a prompt, so the CLI does its own auth and oodi never reads a credential: Claude's undocumented `get_usage` control request (`claude -p --safe-mode`; `--safe-mode` skips hooks, MCP, and plugins, while `--bare` skips OAuth too), Codex's experimental `account/rateLimits/read` (`codex app-server`), and Antigravity's `/usage` (`agy -p /usage --output-format json`, answered without a model turn or hooks from 1.1.11, so the same executable's `--version` is checked first; exit status 2 means no account quota; its process group is killed on timeout), and Grok's `grok usage --json` (one limit for the plan; no JSON and a failed exit means no login).

Each parser sets the limit's `type` from the scope or duration. Model scopes
take precedence over time windows. Antigravity groups use the window.
Grok's weekly period uses `weekly`. Its other periods and Copilot's monthly
allowance use `other`. The `cli` field identifies the agent. The app shows
neither. They are for scripts and MCP clients.

`useAgentLimits` shares one poller and the latest reply between its readers.
It checks once a minute while Usage shows in a visible tab, and nothing else
polls. Requests reuse each agent's read for 50 seconds across tabs. The reader
checks again under its lock so concurrent requests share the CLI run.

The task runner holds launches on the cached limits (`last_exhausted`), so it
keeps them recent itself. Before an unlaunched step starts,
`read_before_launch` reads its agent's limits as the task's owner if they are
older than 290 seconds (`LAUNCH_CACHE_FOR`). The read runs in the background
and wakes the runner, which leaves the step for that pass. A failed read ends
the wait too. A held step rereads at the same interval, so it notices an early
reset.

Requests wait for the first read. Later reads, including finding the CLIs,
get 3 seconds (`REFRESH_WAIT`) and then continue in the background. When
the reply marks an agent as `refreshing`, the tab polls again after 4 and
12 seconds (`nextLimitsPoll`) before resuming the usual interval. It drops
replies from before it was last hidden. A stalled HTTP request times out
after one minute and the tab retries immediately. Failed CLI reads keep the last limits
for 10 minutes, with their age shown. A missing `agy` or `grok` alone asks
the shell for its `PATH` only once (`AskShell::Once`).

A service's `PATH` lacks what shell startup adds, like `~/.local/bin`, so a CLI missing from it runs with the `PATH` of the pane shell, asked for without a terminal (again every 10 minutes while a CLI stays missing). The Health tab finds and runs them the same way. In team mode, reads, readers, and the shell `PATH` are per member (`team::RunAs`, see the Security guide): the CLIs run in the asking member's home. API keys and no login mean no limits, so that agent isn't shown; so does a CLI too old or changed to answer, with a warning logged once per distinct error. Claude's `limits[]` rows are shown in the server's order and severity, so a new meter needs no change; Codex's windows are named by duration, since the weekly one can be `primary` or `secondary`. Antigravity's buckets are named by window and model group, since groups of models share them.

Copilot CLI 1.0.125 accepts the SDK's `models.list` and `account.getQuota`
over `--headless --stdio --no-auto-update`. Frame JSON-RPC with Content-Length
in bytes. Neither needs a session. Skip disabled models and use each model's
`supportedReasoningEfforts`. The monthly meter uses
`quotaSnapshots.premium_interactions.remainingPercentage` and `resetDate`
(UTC for a date alone). Skip unlimited and empty entitlements. A cached
100% reading holds tasks only when usage and overage are both disallowed.
