---
title: "Usage and plan limits"
sidebar:
  order: 6
---

Open **Usage** in the [side nav](index.md#side-nav-and-pages) (or `/usage`) to see plan limits
and per-model totals for tokens, completed requests, tool calls, and reported cost.

## Collecting usage

oodi automatically tracks usage for Claude Code, Codex, Antigravity CLI,
Grok Build, OpenCode, and GitHub Copilot CLI in chats, tasks, and workspaces. To track usage when starting
an agent yourself in a pane, use its oodi wrapper.

```sh
oodi claude --resume
oodi codex
oodi codex exec "Explain this project"
oodi agy
oodi grok
oodi opencode
oodi copilot
```

The wrappers forward arguments and set telemetry options for that run.
Outside an oodi pane they run the agent unchanged.

For OpenCode, oodi enables `experimental.openTelemetry` for that run.
OpenCode sends traces and logs to the oodi server. These can include prompts,
responses, and tool arguments. oodi keeps only usage statistics. A short run
can exit before OpenCode sends its last batch.

## Reading the charts

- Charts show running totals over the last 15 minutes, hour, 8 hours, or 24
  hours, for all panes or one, and all models or one. Pick a pane in the
  **By pane** table and a model in **By model**; **All agents** and **All
  models** go back.
- Usage is broken down by model, including helper models an agent picks
  itself. Usage reported without a model, such as tool calls from Claude Code, Antigravity, or OpenCode, is
  listed as Unattributed.
- Cached input is included in input and also shown on its own. For Codex, Copilot, and Antigravity,
  reasoning tokens are part of output.
- Cost is the agent's own estimate, not a subscription bill. oodi does not
  infer prices, so Codex, Grok Build, OpenCode, and GitHub Copilot CLI show none. Antigravity shows a cost only
  when it reports a USD amount or list price estimate.

History covers 24 hours, including panes that have since closed. It is kept in
memory: `oodi upgrade` keeps it, and restarting the server clears it.

## Keys

The page takes these keys without the prefix, as the footer lists them:

| Key | Action |
| --- | --- |
| `m` | Show the next model, most tokens first, then all models again |
| `a` | Show the next pane's agent, then all agents again |
| `[` / `]` | A shorter or longer time range |
| `t` | The next token type in the Tokens chart |
| `Esc` | Show all agents and models; with none picked, give the keyboard back to the view |
| `Down` | Go to the page's controls |
| `Tab`/`Shift+Tab` | Move between the controls; past the last, go to the next page, and before the first, the previous one |
| `Left`/`Right` on a chart | Move through time |

## Plan limits

The sidebar shows plan limits above the system stats. Hover over an agent
to see when each limit resets, or select it to open **Usage**. The sidebar
shows a limit as soon as you use any of it. If rounding would show 0% or
100% for a partially used limit, the label says `<1%` or `>99%` instead.
Unused limits appear in the tooltip and on **Usage**.

OpenCode uses your providers. `opencode stats` reports past usage and
costs. The CLI has no command to read remaining provider quotas, so
OpenCode has no plan meter.

For Claude Code, Codex, Antigravity, Grok Build, and GitHub Copilot accounts logged in on the
server, Usage shows the percentage used and reset time for each subscription
limit, including use outside oodi. Antigravity's limits are shared by groups
of models, so each is named by its window and group. Grok Build reports one
limit for its plan, through `grok usage --json`. Agents using an API key, or not logged in,
aren't listed. In [team mode](../configuration/access.md#homes), each member
sees the limits of their own logins, read in their home.

Copilot shows the monthly allowance when its CLI reports a finite quota.
Depending on your plan this covers AI credits or premium requests.
An exhausted allowance pauses new task steps until the reported reset unless
Copilot allows continued use. Team members on the same unlocked OS keychain
may share a Copilot login even with separate homes.

oodi reads limits through the CLI without sending a prompt or reading
credentials. For Antigravity it first checks the CLI's version and reads only
from 1.1.11, the first to answer `/usage` without a model turn. In a visible tab,
the sidebar checks for updates every minute. Tabs share readings, so the
server runs each CLI about every five minutes for the sidebar. Opening
**Usage** refreshes both views about once a minute. Reopening Usage after a while shows the last
limits at once, with when they were read if that was a while ago, and the
fresh ones a few seconds later. [Check the same readings from a script](orchestrating.md#checking-plan-limits)
with `oodi agent-limits`, the `agent_limits` MCP tool, or `GET /api/agent-limits`.

:::caution
These CLI interfaces are undocumented or experimental, so a CLI update can make
an agent disappear from this list.
:::

## What is kept

Only numbers, the agent name, and model names. Prompts, tool arguments and
results, raw logs, and traces are discarded. `GET /api/telemetry` returns the
stored summaries.

## Manual setup

To launch an agent yourself, point its OpenTelemetry exporter at the pane's
receiver. Each pane has `OODI_OTEL_ENDPOINT`:

```text
$OODI_API_URL/api/panes/$OODI_PANE_ID/telemetry
```

It accepts OTLP/HTTP posts to `/v1/logs`, `/v1/metrics`, and `/v1/traces`
as `application/x-protobuf` or `application/json`, optionally gzipped.
After decompression, the limit is **32 MiB for traces** and **8 MiB for
logs or metrics**. Larger batches are rejected and their usage is missing
from the charts. Requests need `Authorization: Bearer
$OODI_AUTH_TOKEN`, like other APIs.

### Claude Code

```sh
CLAUDE_CODE_ENABLE_TELEMETRY=1 \
OTEL_METRICS_EXPORTER=otlp \
OTEL_LOGS_EXPORTER=otlp \
OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta \
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
OTEL_EXPORTER_OTLP_ENDPOINT="$OODI_OTEL_ENDPOINT" \
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $OODI_AUTH_TOKEN" \
OTEL_METRIC_EXPORT_INTERVAL=10000 \
OTEL_LOGS_EXPORT_INTERVAL=5000 \
claude
```

Tokens and costs come from the `claude_code.token.usage` and
`claude_code.cost.usage` metrics, which must use delta temporality. Cumulative
points are ignored with a warning in the server log, so requests and tool calls
would still appear with no tokens or cost. Requests and tool calls come from
`api_request` and `tool_result` logs; token counts in those logs are ignored,
so nothing counts twice. See the
[Claude Code monitoring guide](https://code.claude.com/docs/en/monitoring-usage).

### Codex

```sh
OTEL_EXPORTER_OTLP_LOGS_HEADERS="Authorization=Bearer%20$OODI_AUTH_TOKEN" \
codex \
  -c "otel.exporter={otlp-http={endpoint=\"${OODI_OTEL_ENDPOINT}/v1/logs\",protocol=\"binary\"}}"
```

The header stays in the environment because Codex sends a `${VAR}` header from
`-c` literally, which the receiver rejects with a 401. Token counts and
completed requests come from `response.completed` log events; tool calls come
from `codex.tool_result`. Codex's token metrics are ignored. See
[Codex telemetry configuration](https://learn.chatgpt.com/docs/config-file/config-advanced#observability-and-telemetry).

### Antigravity CLI

With `agy` 1.5.30, these settings send logs to the pane for one run.

```sh
ANTIGRAVITY_OTEL_ENABLED=true \
ANTIGRAVITY_OTEL_LOGS_EXPORTER=otlp \
ANTIGRAVITY_OTEL_TRACES_EXPORTER=none \
ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_PROTOCOL=http/protobuf \
ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_ENDPOINT="$OODI_OTEL_ENDPOINT/v1/logs" \
ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_HEADERS="Authorization=Bearer%20$OODI_AUTH_TOKEN" \
agy
```

Each `antigravity.gen_ai.usage` event counts as one model request.
`antigravity.tool.execution` events count tool calls. You can leave
Antigravity's [Enable Telemetry setting](https://antigravity.google/docs/settings)
unchanged. It controls data collection by Google.

### GitHub Copilot CLI

`oodi copilot` sends OTLP/HTTP traces to the pane with message capture off.
The wrapper clears `OTEL_RESOURCE_ATTRIBUTES` so an inherited service name
cannot hide Copilot usage. The receiver counts completed `chat` spans and `execute_tool` spans.
Tools without a model appear under Unattributed. Input includes cache hits.
oodi ignores duplicate counts in metrics and discards the raw traces.

### How the wrappers differ

- They use the agent executable on `PATH`. On Unix the agent replaces the
  wrapper, keeping its PID, signals, and exit status; Windows runs the agent,
  including an npm `.cmd` shim, and returns its exit code. A missing
  executable exits with 127.
- Export intervals are 10 seconds for metrics and 5 for logs, unless you set
  your own.
- Codex's credential comes from a child environment variable, so it never
  enters the command line. Codex arguments that follow can override the
  injected config.
- Inside a pane with missing or invalid telemetry settings, they print an
  error and exit with 1.

### OpenCode

Enable `experimental.openTelemetry` in your OpenCode settings. Then run

```sh
OTEL_EXPORTER_OTLP_ENDPOINT="$OODI_OTEL_ENDPOINT" \
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $OODI_AUTH_TOKEN" \
opencode
```

OpenCode 1.19.6 expects a literal space after `Bearer`. oodi counts the
completed model requests and tool calls in its traces. Failed requests and
outer spans that repeat token totals are ignored.
