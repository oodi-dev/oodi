# Tasks

Use Rust's `tasks::task_ref` and TypeScript's `taskRef` for task numbers
shown to people and agents (`T17`). Reserve `#17` for issues and pull requests.
The CLI accepts `T17`, `t17`, and `17` through `parse_task`. Keep numeric IDs
in script output, URLs, JSON, REST and MCP, and keep `task-17` branch names.

`src/tasks/` runs the tasks the Tasks page shows: a task (`TaskSpec`: title, body,
repo path or clone URL, optional plan stage, implementer, review stages,
outcome) is carried out by agents in panes of a worktree window, in a session
named after the repo. That place is the task's workspace (`src/workspaces/`,
`Task::workspace`, `Workspace::owner`): its repository root and name, base and
base commit, branch, worktree, session, window, and shell pane, in a
`Workspaces` store saved to [`oodi.db`](sessions.md#sqlite) and broadcast as
`ServerMessage::Workspaces` on the control socket. Its lock is taken
after the tasks' (`Tasks` holds the store too), so a task and its workspace
change together (the epics lock comes after the tasks' and before the
workspaces'); readers take both as one snapshot (`Placed`, from
`Tasks::placed`/`list_placed`). `workspaces::setup` (resolve, clone, branch,
session, `worktree::add_for_workspace`), `reopen_window`, and `clean_up` (worktree,
window, branch, session, `owns_branch`) do the work, given what the owner
still wants (`Wanted`), checked under the state lock before anything is
recorded; a cleaned-up workspace stays listed for the task's history until the
task is deleted. A closed window leaves it active: `broadcast_state` clears
references to windows and shell panes that are gone (`forget_closed`), and the
runner reopens one when a step needs it.

Take the shared database lock last. Setup attaches the workspace and later
commits its activation with the task's first step. Cleanup commits the final
task and workspace phases together. Promotion, release and deletion also
commit both records before publishing. Git, windows and agent processes
still have their own restart checks. Only the one-time JSON import interprets
interrupted writes by older servers (`tasks/migrate.rs`). A cleaned workspace
finishes a Ready or Merged task at the recorded cleanup time. Import validates
embedded workspace fields before giving pre-workspace tasks their places.
Numbering accounts for deleted tasks still named in wait histories and
pending planner reports.

Tasks reach tabs as `TaskView`, with the name of the
repository they ask for (`Tasks::label`, kept in memory) until their workspace
resolves it, and REST and MCP details as `TaskDetail`, with their workspace's
place.

Standalone, planner and task setup share one async mutex per canonical Git
common directory in `Workspaces`. Resolve it with `git rev-parse` from the
requested checkout or saved root before listing worktrees. A concurrent
`git worktree add` can leave a sibling's `commondir` briefly empty. Keep
root discovery, branch creation, path planning and registration under the
same guard. Wait without the manager lock and recheck `Wanted` before
creating a branch. The blocking actor holds the guard through Git's exit
even if the caller is canceled. Pass the reserved path to Git, including on
restart. A changed `worktree-path` applies only to new reservations. Opening
the window and launching an agent happen after release. Other repositories
proceed independently.

After Git finishes, setup rechecks the owner and shutdown under the manager
write lock. Keep that lock from opening the window through recording its
shell, activating the workspace and broadcasting the tree. This applies both
to a new checkout and to a reserved worktree validated on retry or startup.
If the [final snapshot](sessions.md#shutdown) came first, leave setup for
the next server. An active standalone workspace whose window was closed
stays windowless until **Open**.

`Tasks` (on `SessionManager`) keeps tasks and steps in separate tables.
`Tasks::subscribe` supplies full `tasks` and `workspaces` lists with
`replace: true` [on connect and after lag](architecture.md#command-results-and-connection-recovery).
Both `publish` and the usage `flush` compare the current
`TaskView`s by ID with the last broadcast. Compare the whole view so a
change in readiness, repository label or queue position reaches tabs too.
`tasks/view.rs` builds the views directly from borrowed tasks. Both full
lists and updates omit descriptions (including the draft request's copy),
reports, quoted epic context and per-attempt usage. Keep total step usage
and the timeline's preview of up to 120 characters from the first line.
`report_id` fingerprints each report including findings. `detail_version`
covers the descriptions, report IDs and quoted context. Changes to these
fields reach an open task even when its preview and status stay the same.
Usage alone leaves the version unchanged.

The browser reads the full task through the existing authenticated
`GET /api/tasks/{id}`, with the same access checks in team mode. Keep
`Task` and `Step` intact for persistence and automation.

`Workspaces::publish` compares complete workspace records, including owner,
Git state and window and pane IDs cleared by `forget_closed`. Both stores
use `ws::control::list_changes`. With `replace: false`, the list holds only
new and changed records. When IDs or their order change, `order` lists every
current ID in server order. Drop missing IDs, even when the new order is
empty. A null `order` keeps the previous order and membership. Every `tasks`
message replaces `slots`, even if only the limit changed or was lifted.

`create_task` and `task_action` are control commands. The WebSocket, REST (`tasks/api.rs`), and
MCP use `tasks/control.rs` to create tasks. Its `TaskState` sums a task up for
waiting. Its `refuse_agents` keeps tasks' agents from creating tasks: it
takes the caller's pane from the CLI's `X-Oodi-Pane` header, else from the
process at the other end of a local connection (`ConnectInfo`,
`Snapshot::client_pane`), and refuses the panes of an unfinished task's agents,
its window, and its worktree. If sockets can't be sampled, only the header
counts.

Task and epic CLI replies use `tasks::cli::print_line` or `print_raw`.
Both flush stdout and return the exit status. A broken pipe exits 141
quietly. Other output errors exit 1 with a diagnostic. Return that error
before applying `task wait`'s timeout status (2). Never retry or undo an
action on an output error. `tests/task_epic_output.rs` checks the command
output and request count against an isolated server.

CLI, REST and MCP share `control::act`. For an epic planner, `AddStages`,
`SwitchProvider` and `ResolveConflicts` require `planner_starts`
(`TaskAction::planner_work`). Under the tasks lock, `Within::as_planner`
rechecks the pane's role against the locked tasks and current workspace,
then checks task membership, the caller and the pane and task owners.
`Epics::with_open` holds the epic lock while checking permission and
the epic owner and changing the task. The usual `changing_stages` and `review_again`
apply, including the runner's handling of ready pull requests. Planners
can't use `RemoveStage`.

A planner's `Delete` needs no `planner_starts`. `Tasks::remove_as_planner`
makes the same checks but that one, then `planner_deletable`, and removes the
draft before releasing the tasks and epic locks. `Task::planner_draft` holds
the workspace of the planner that created the draft, so a replaced planner's
drafts aren't its successor's, and `user_edited`. A user's `UpdateDraft`,
`SetDependencies`, move between epics, or `Start` with new settings sets that
(`note_user_edit`) and nothing clears it. Any new path that lets a user change
a draft must set it too. Without `planner_draft`, as in older records, a draft
counts as the user's. `File::prepare` keeps new workspaces off the IDs it names.

`resolution::request` requires a ready task waiting on `Conflicts`.
It rechecks the planner before each forge read and again at the write.
GitHub has a separate merge queue. All forges must still show the same
open conflicting pull request, head and base without auto-merge,
read with `pr_view_mergeable` because a moved base can leave mergeability
unknown briefly. Refuse
drafts because finishing a step would mark one ready. The planner path
never withdraws a merge. The runner handles its own auto-merge before
asking for help, and task managers retain their usual `disarm` path.
The final `try_update_all` checks the attention, step count, pull request
and merge state before calling `runner::resolve_conflicts` once. This
keeps the history that `judge_conflicts` counts.

`deps.rs` holds dependencies between tasks (`Task::dependencies`,
each with `OnCancel`): a started task with unmerged ones is `Blocked`, keeping
its request for `BackToDraft`; `settle` unblocks or cancels blocked tasks
(transitively, never drafts) under one lock over all tasks (`update_all`),
run on every task change and each pass, and cycle checks share that lock.
A merge or an accepted report satisfies a dependency. Cleanup without
delivery counts as cancellation. Before deletion, `forget` drops satisfied
links so they stay met.

`queue.rs` applies `[tasks] max-active`. The phase stays `Setup` or `Running`;
`Task::queued` marks one that waits for a slot, since when, and for which
`Recovery`, if any. Those phases without `queued` hold a slot, whatever they
wait for, so records saved before the field do too. What starts work calls
`enqueue` (`begin`, `deps::settle`, `promote::first`, `fix_checks`,
`resolve_conflicts`, `review_again`), and every change to the tasks calls
`Tasks::admit` before it saves, under the same lock. So a freed slot is taken
in the change that freed it, no two changes take the same slot, and without a
limit `queued` never leaves the lock; `restore` admits those saved in line. A
new method that changes tasks must call `sync_waits`, then `admit`, and
`Inner::undo` if the save fails. The line is recovery,
then starts, each by `since`, then by number. One held for the user
(`AttentionReason::holds`) is out of line but keeps its age.

`open_queue` lets tasks in once the runner starts, so none are admitted while
automation is paused. `set_file_config` calls `set_max_active`. The runner
skips queued setups. `Runner::queued` drafts the pull request before an added
review, finishes a step marked done, and polls the pull request of a
recovery: once the checks no longer fail or the forge knows the conflicts are
gone, it drops the step and the task is `Ready` again. A slot wait is never
attention; `leave_line` records it as a `TaskLimit` wait for the timeline once
the task has a slot or is canceled. A review added to a queued recovery that's
marked done takes over its place in line.
The runner doesn't watch a queued task's agents, so their alerts go to the
user (`handles_agent_alerts`).
`Task::request` lasts until the slot is taken, for `BackToDraft`
(`Task::unstarted`).

In `runner.rs`, each pass runs alongside an observer for launched steps
without reports. The observer checks agents at the start and on the 5 s
tick, status broadcasts and explicit wakeups. Both futures keep running
because either may be queued for the manager lock. The observer finishes
any reminder in progress before the next pass. Wakeups during a pass
schedule one follow-up pass.

Only the serial pass logs epic entries, launches and finishes steps, and
polls pull requests. Both paths claim a task before advancing it. A launch
hands its `Watch` to the observer so typing and idle detection carry over.
An obsolete poll is due again immediately and leaves the head's first
observation time and consecutive failure count unchanged.

The runner reconciles each task from saved state, so restarts and upgrades
need no handoff: setup (clone,
`worktree::add_for_workspace`, branch `task-N`), then steps (an optional `Plan`, its
`PlanReview`, and a `Revise` pasted to the planner when the plan reviewer's
findings go to it; plan steps commit nothing, and the plan is the summary
last reported by the planner or a reviser (`Task::plan_text`), quoted in
later prompts; with `implementer: None` the planner implements, its
`Implement` a follow-up in its pane (`Task::follows_up`); then implement, then per
stage a review and, when the implementer fixes, a fix pasted to it with
`send_prompt`, else a new implementer, never one beside an implementer still
running; a stage without a `reviewer` is one `SelfReview` step, where the
implementer reviews and fixes, sent as a fix is). Sessions are local ones, as
oodi runs Git on the host in the worktree. A step's pane runs the hidden `oodi
task run-agent`, typed into its shell so the agent gets the user's
environment; it fetches its argv (`[tasks] *-args`, model, effort, the prompt
from `prompts.rs`) from `GET /api/panes/{id}/task-agent` and execs through
`agent_launch`; agy gets session-only trust in a worktree of a repository it
trusts (`trust.rs`), as Claude Code, Codex, and Copilot CLI carry trust to worktrees
themselves. For task steps, `agy_session` also adds a session rule that allows
`command(oodi task report)`. A list in agy's `--settings` replaces the saved
one, so it repeats the user's saved `allow` rules and leaves `deny` and `ask`
unset, which keeps the saved ones in force. It merges into the user's own
inline `--settings` JSON, while a settings file stays as it is, without the
rule. agy asks for a non-literal command name (`"$OODI_BIN"`) whatever the
rules. Chats approve the report [in the driver](chat.md#task-reports). In a
member's home, a worktree is trusted when the member's agent
doesn't trust it (itself, a folder holding it, or for Claude Code, Codex, and Copilot CLI
the main worktree) and the account's trusts any worktree of its repository
(`trust::for_member`): Codex by one `-c projects={...}` inline table (Codex
splits `-c` keys on every dot), agy by `--settings`, and Claude Code, Copilot CLI, and
Grok Build recorded in the member's file (`trust::update`: refused through a
link or out of the home, one at a time, and redone if the file changed
meanwhile). Agents end a step with `oodi task report` (`POST
.../task-report`, a guest route); `planner_questions`, `implementer_questions`, and
`reviewer_questions` pick what prompts say about questions (`prompts::questions`),
and with `Decide` an agent that stops without a report is reminded once
(`remind`), unless someone typed in its pane since the step launched
(`InputSender::typed`). Follow-ups wait while the pane may hold a draft
(`InputSender::draft`). A step takes one report, and `--step` keeps a late one
from ending a later step in the same pane. Questions, blocked agents and exits
without a report raise attention and notify.

For a confirmed `Waiting` with background text, `Runner::observe` keeps
attention and reminders off. `notify_waiting` sends one neutral `TaskWaiting`
pane alert per turn, with the task ID for navigation. It checks the live
step for a report, dismissal or limit hold. The toast follows the pane's
unread state even on task updates. A Stop on an already waiting pane
wakes the runner directly. Chat broadcasts the end of a turn that
started and ended in one batch even if the same background work remains.

`Step::notified_turn` survives runner passes and upgrades. Follow-ups
capture the old turn before queueing their prompt. Question and error
alerts count too, so acknowledging a completed turn can't announce it
again as waiting. Terminal turns compare hashes of hook prompt IDs when
both are known. This distinguishes a quick new Stop after an upgrade
even without a start hook. Otherwise the runner compares process-local
serials. A restored terminal and its saved marker start at zero. A turn
start, fresh turn ID or confirmed working screen identifies a new turn.
A menu hiding the prompt while OSC still says working preserves the
serial and the Stop message.

Chat uses the ended turn's sequence and its last assistant reply.
Errors and turn limits lead with the failure. Interrupted, superseded
and usage-limit turns stay quiet. Both interfaces keep line breaks and
cap the waiting message at 2,000 characters with an ellipsis.
Once idle, normal question handling applies.

A step whose chat is paused on a usage limit gets `Task::limit_wait` and a `UsageLimit`
wait (a wait reason only, never attention), and so does a launch (new agent
or follow-up) held while its CLI is out of its limit (`limit_held`: a paused
local chat of the same owner, or `agent_limits::last_exhausted`, the cached plan limits, which
`agent_limits::read_before_launch` first rereads if they are old),
until the resume time; `resume_interrupted` leaves paused chats to
`chat::resume`. `announce` also
notifies when a poll finds a manual-merge task `mergeable`, once per PR
head (`Task::ready_notified` keeps every head announced), and once a task
is merged (`merged_notified`), before its cleanup; tabs keep a ready toast
while the task is in the `ready` group.

`SwitchProvider` takes the one-based `step.number`, `limit_wait.id` and
a different provider's `AgentSpec`. The UUID changes for a new hold, a
different paused turn or a changed resume time. `switch::reassign` checks
the saved hold against `runner::limit_wait` under the manager write lock.
The runner checks its snapshot and clears the hold before launching.
The switch clears the old role's pane and chat, closes the wait and keeps
any launched attempt with its provider for late usage. An unlaunched
follow-up also gets a fresh agent. Only the current reviewer changes when
switching a review. The normal launch path supplies the worktree, trust,
permissions and epic context.

For a paused task chat, `switch::retire` cancels the exact turn and
asks the host to stop after releasing the task and epic locks, still
under the manager write lock. This excludes resume delivery and host
events. A queued resume, user input, background work or borrowed chat
prevents the switch. `Step::retired_pauses` restores the cancellation
before chat startup if the pane snapshot predates the task write.
The takeover prompt applies only while the step's latest attempt is the
retired one (`Step::switched`). Later restarts get the ordinary wording.
`epic-planner-browser-test.ts` runs all three interfaces from a planner.

## Report tasks

`Outcome` defaults to `pull_request` with manual merging. A report has no
merge setting, but an `accept` mode, `manual` unless set, which a stored
`{"type":"report"}` gets too. Old tasks and profiles ignore the old
top-level merge mode.
`saved_request` also drops it from stored explicit draft and blocked
requests, while new requests still reject unknown fields.

A report uses the same setup, optional planning and review stages.
`Implement` researches, `Fix` revises. `Task::report_text` walks backwards
to the latest complete Markdown summary from either of these, a reviewer
doing its own revisions, or a self-review. A reviewer passing on findings
never supplies it. Marking a step done without text leaves the previous
report in place. Preserve the Markdown verbatim, including indentation
and line endings. Reject deliveries over 65,536 bytes before recording
the step so the same agent can retry. Other summaries still use `trimmed`.

`oodi task show ID --report` reads the authenticated task detail and writes
`Task::report_text` with `print_raw`. It works before acceptance, too.
Task agents run in local panes, including team members' panes, so they
use the same GET as `task show`. Guest tokens cannot read arbitrary tasks.

`prompts::report_references` reads direct dependencies under one task lock
without copying their histories. It runs when each new agent starts,
including replacement agents and tasks outside epics. It lists only accepted
reports still available, with their task numbers, titles and read commands.
Follow-ups skip the list. Deleting a task removes its report even if its
delivery already unblocked a dependent.

`finish` goes straight to `advance_step` for research and reviews, skipping
Git publication and forge operations. `Readiness::Report` waits for the
user. The notification key includes the step count so a restart stays
quiet and an added review can notify again. A task whose steps yielded no
report stays ready for another review. It cannot be accepted and sends no
ready notification. Agents can't accept a report or change its `accept`
mode (`SetAccept`), including their own task's.

With `accept = auto`, `runner::accept_automatically` takes a ready report
through the same `cleanup` as the user's `accept`, never forced. It waits
while `Task::accepts_itself` is false (no report text, or attention), an agent
of the task has a pending request, or the state can't be saved. The runner
itself waits while automation is paused. `SessionManager::agent_awaits_answer`
judges requests, counting one an upgrade handed off until the agent's state
is known. It's checked again right before the agents stop.
`NotCleaned::Later` (a busy workspace, or a task that moved on) is retried on
the next pass without telling the user. `NotCleaned::Refused` becomes `Error`
attention with the reasons, which holds the task. That keeps the runner from
trying again, also after a restart, until **Retry** or an added review clears
it. Switching to `manual` clears it too. `SetAccept` is refused while the
workspace is claimed, so the mode can't change under an acceptance. The
prompts ask for a clean worktree (`prompts::leftovers`), where manual tasks'
say that changes are discarded.

An automatic acceptance sends one notification, `Accepted`, instead of the
ready one. It needs no saved key, since a report is accepted only once.
`TaskState` is `running` and the Tasks page shows **Accepting** meanwhile. The
runner has no request principal, so the audit log records the server as the
actor, working for the task's owner.

The workspace claim excludes cancellation and new reviews while acceptance
checks for changes, unique commits and programs in other worktree panes
before stopping agents. It checks again after stopping them. Explicit force
permits discarding changes and commits and stopping those programs.
The cleanup transaction saves `accepted`, `Done` and the cleaned workspace
together and records `task.accepted` in team mode. Plain cleanup leaves
`accepted` false.
The text stays in the step history until deletion. `Task::report_step`
selects the delivery for both `Task::report_text` and the list's zero-based
`report_step`. The frontend uses its ID for readiness and acceptance and
reads its Markdown from the loaded task with `reportText`.
The desktop detail renders it with `AgentMarkdown` inline and in a size L
`Dialog`. The report starts open until accepted. A manual toggle (`u` or
the Report button) overrides that default across revisions and acceptance
until the keyed `TaskDetail` unmounts. Maximize (`Z`) leaves the inline
state alone. Both views copy the original Markdown.

Tasks and Needs you keep report readiness independent of live requests.
`pendingTaskAgents` checks the task's agent panes in the session snapshot.
Only `blocked` means a pending request. Background `waiting` resumes on its
own, and `attention.reason = question` can mean a stop without a report.
The detail shows the first blocked agent, counts others and keeps attention
from a different pane visible. For a stopped agent, keep the reason and
step in the title and the agent's own words in the description.

Accept (`m`) asks before losing a pending request, then requests safe cleanup.
The confirmation and any subsequent discard prompt expire when the target
report or pending requests change. The client rechecks the store before
sending either request. The task action endpoint returns
HTTP 409 with `WorkspaceError` for forceable refusals when the client requests
JSON. The browser lists each reason with its own samples and omitted count.
If the user left the task or the requests changed before the response,
a toast explains the refusal instead of offering to discard work.

**Create task from report** (`N`) opens the shared New dialog for a ready
or accepted report with text. `NewRequest.fromReport` carries the task ID
and the workspace's resolved repository root and base branch. Each falls
back to the submitted value if unavailable. Only an open epic carries over.
The form adds a normal dependency, keeps the pull request defaults and
leaves the title and body blank.

## Pull request tasks

Prompts for steps that edit code ask agents to batch fixes and run the
project's local checks and relevant browser tests before reporting.
After each step oodi
commits leftovers and pushes; after the implementation it opens a draft PR
through the forge of `origin` (`git.rs` dispatches to `forge/{github,gitlab,
gitea}.rs`: `gh`, `glab` merge requests, `gt`; `TaskPr::forge` says which),
marks it ready after the last stage, polls it every 30 s, merges
(`merge-method`), and cleans up. Commands name the repository (`--repo`, from
origin's configured URL through `forge::parse_remote_url`) or the PR's URL
(GitLab's IID with its project URL), never a bare number. Failed checks
become a `fix_checks` step for the implementer (`judge_checks`), up to
`fix-checks` times or until one changes nothing; checks count only for the
head oodi pushed (`headRefOid`, for 2 minutes), and none yet means pending
for 5 minutes after a push or after the runner first saw that head, as others
push too; a pass counts a minute after (`SETTLE`). A failure counts once no
check is pending; `STALE` is a failure, as the check never finished, unless a
newer run superseded it (`current_checks`).

Before requesting a checked automatic merge on GitHub, a would-be pass
(including no checks after the grace period) also needs the
[workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository)
for that head SHA and PR number. When the PR list is empty, require a PR
event on the task branch. GitHub
[creates suites automatically](https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-checks)
even when an app adds no jobs. A newer run of the same workflow and event
supersedes only completed runs. Every unfinished run keeps the PR pending
and the round running, even at zero jobs or with a null status.
Approval, a failed or canceled current run missing from the rollup, or 30
minutes in the queue raises `ChecksBlocked` while polling continues.
Measure queue time from `run_started_at` for the current attempt, falling
back to `created_at`. After observing an approval wait, the runner counts
from the first subsequent queued poll if that's later. This observation
lives in `Poll` and resets on restart. Missing Actions access logs a warning
and leaves the rollup in charge. Rate limits, incomplete or overlapping
pages and other temporary failures count toward `POLL_FAILURES`. Check the
distinct run count against `total_count` before filtering by PR. GitLab
already uses the head pipeline's status independently of its job count.

A pull request that conflicts
with its base, polled or when a merge is refused (`pr_view_mergeable` waits
out GitHub's `UNKNOWN` and GitLab's `CHECKING`), becomes a `resolve_conflicts` step before checks
count: the implementer merges the PR's current base (`baseRefName`), up to 3
times in a row. Failed polls are retried. `finish` refuses a worktree on a branch that isn't
the task's (`owns_branch`: its own, or, before its PR, that renamed by its
reflog), and cleanup deletes no other. `finish` also refuses a worktree mid-rebase
(`not_rebasing`) or with unresolved conflicts (`commit_leftovers`). The runner
works on snapshots, so what
it writes back checks the task is still where it was (`finishing`, `attend`,
`mark_launched`). A merge passes `--match-head-commit` and only
sets `merge_requested_at`, as GitHub may queue it; the task is merged once a
poll says so. Its cleanup doesn't force, keeps commits the merge lacks
(`holds_branch`), and refuses while programs run in the worktree
(`worktree::blocking_program`), so all three wait for the user.

Manual `CleanUp` also checks the owned branch against the merged PR head,
even with `keep_branch`. It keeps the branch if the head or ancestry is
unknown. The base may have a squash commit. The remote deletion uses a lease
on the PR head. For unmerged and canceled tasks, `keep_branch` still applies.

If Git reports a nonempty directory, removal retries three times at 100 ms
intervals. `Workspaces::removals` retains open handles to the checkout and
Git’s admin directory for later attempts in this server. A retry refuses a
replacement registration even if it reuses the same checkout directory.
Once Git drops the registration, only the original directory can be removed. A remaining
`.git` must be the original regular file pointing to a missing admin directory.
Report acceptance still checks programs and commits on the recorded branch
when the original checkout is unregistered. After a restart,
an unregistered directory is left alone.

Only a confirmed `CleanUp` forces, which closes those panes in
`worktree::remove_at` after its checks, so a locked or shared worktree keeps
them. Its confirmation lists them first (`runner::programs`,
`GET /api/tasks/{id}/programs`) and sends the list back
(`Running::Confirmed`): any other program refuses it, checked before the
task's agents and chats stop and again under the lock that closes the panes.
Without a list, as from the CLI and MCP, all stop. Only the CLI that asks is
exempt (`TaskCaller::runs_in`), never by name, so the runner exempts nothing.
`RunningProgram::program` has a command pane's whole command, only to show
live. Errors, which are logged, saved and sent, use `safe`
(`PopupCommand::summary`: the program or script, no arguments). An upgrade
doesn't hand commands over: the process's name stands in.

Pushes (`git::push`) send the exact commit `finish` recorded, not HEAD,
which may have moved, and set the branch's upstream in its config. The
first push is a plain fast-forward. Later ones use
`--force-with-lease=refs/heads/<branch>:<commit>` against what oodi last
pushed to that branch (`Task::pushed`, branch and commit, saved with the task
and set on every successful push), so an agent's rebase, amend, or reset of
pushed commits goes through. The lease is never the PR's head, which may be
someone else's push. If the lease fails, oodi reads the remote's tip: if the
worktree has merged it (and it isn't an ancestor of oodi's last push), oodi
pushes a fast-forward leased on that tip. Otherwise it refuses, without git's
hints: new commits ask the user to run `git pull --no-rebase origin
'refs/heads/<branch>'` (shell-quoted) and retry; a branch moved back to an
older commit asks for `git reset --keep <tip>`; a deleted branch asks the
user to push it. oodi never brings back commits someone dropped.

Every prompt for a step that commits (implement, fix, a reviewer's fixes,
self-review, fix checks, resolve conflicts) still tells agents not to
rebase, amend, or reset pushed commits and to merge the base instead
(`PUSHED`), as rewrites lose review history.

`MergeMode::AutoUnchecked` merges without waiting for checks.
`Outcome::waits_for_checks` is the only place that decides whether a task
waits, and `Outcome::merges_itself` whether oodi merges it unasked. Use them
instead of comparing with `Outcome::AUTO`. `judge_checks` returns `Unwaited`
once the forge shows the pushed head, whatever the checks say, and the rounds
still record what they were. Past the head's grace period, any other head
needs the user (`shows_pushed`), since nothing would have checked it. `merge`
first waits out unknown mergeability, as forges refuse a merge right after a
push, and resolves conflicts it finds.

This mode never passes `--admin` or `force_merge`. On GitHub, `gh pr merge`
adds the pull request to a merge queue if the base has one and otherwise
refuses while rules block it. Gitea refuses too. `glab mr merge` would wait
for any pipeline, so this mode calls GitLab's API, with `auto_merge` only if
the project requires pipelines or status checks or uses merge trains
(`holds_merges`), as a direct merge could skip the train. A refusal
(`refused`) is a held `Error`, so it isn't retried in a loop. If checks fail
while the forge's auto-merge waits, the task gets `ChecksFailed` attention.
Auto-merge stays on and polling goes on, so a rerun that passes merges it.

A request the queue dropped (`pr_queued`) is cleared. The auto-merge it may
turn on (`merge_armed`) is turned off before a fix and on cancel (`disarm`).
`merge` claims the task (`merge_in_flight`, not saved) under the task lock,
and cancel refuses while it's set, so no merge follows a cancel.

Keep a new step's pane split and `mark_launched` under one manager write
lock. If [shutdown](sessions.md#shutdown) wins, leave the step unlaunched.
Recheck shutdown for a follow-up after waiting to submit its prompt so
the next runner can pick it up without a blocked alert.

At startup (`resume_interrupted`), a step whose pane runs no program (a
restart, not an upgrade) gets a new agent, told the step was interrupted.
After a restore the runner waits until automation is resumed (Paused automation in
[sessions](sessions.md)); actions that start work (`TaskAction::runs`) are refused
meanwhile. A task whose repository is gone, or whose worktree a step needs,
gets `AttentionReason::Missing` and holds until the user retries it
(`missing_place`), as making a worktree again would redo work that may be lost. A
restore also marks `Ready` tasks without their worktree (`check_places`), but never
replaces another hold. Retry looks again before it clears any hold
(`check_place`), as a `Ready` task would merge.
The fake `gh` serves one pull request for `tasks-checks-browser-test.ts`.
The new task form's model menus come from `GET /api/agent-models/{cli}`
(`agent_models.rs`), which, like plan limits, asks each CLI without a prompt:
Claude Code's `initialize` control request, Codex's `model/list`, `agy
models` (only if `agy --help` lists it, as older ones would take it as a
prompt), `grok models` (text with a default and an indented list),
`opencode models` (one provider/model ID per line), and Copilot SDK `models.list`. Lists are kept 10 minutes.

OpenCode tasks and workspaces take `[chat] opencode-args`, `--model` and
`--prompt`. The TUI has no effort or extra directory flag. Auto and bypass
use `--auto`. For ask and accept-edits the pane launcher applies the same
defaults as [chat](chat.md#opencode) in the member's environment.
Pass `--prompt=TEXT` as one argument because yargs parses a leading dash
as a flag. Drop ACP's `--cwd` from terminal arguments. Probe permissions in
the pane directory, which ACP uses for the session even with `--cwd`.
Reject terminal efforts before workspace setup, planner launch, or adding
reviews. Check profiles with a fixed interface on save and inherited ones
when applied. Pass `add_dirs` in `AgentLaunch` for
terminals and in the chat launch for ACP. OpenCode 1.19.6 lacks ACP
`additionalDirectories`. Add `external_directory` defaults for the epic
folder before specific user rules. Promotion starts fresh because the ACP
mode selects an agent and cannot confirm the approval policy.

A task's detail shows the first blocked agent or falls back to `focusPane`, unless the task is finished
(`TaskAgent.tsx`): its chat if it has one, else a terminal through
`usePaneTerminal`, an ordinary viewer of the pane (no automatic claim), which
takes the wheel only while focused, as alternate-screen agents take it as
arrow keys. The pages' keys skip `[data-task-agent]`, and `<prefix> <prefix>` there
goes to its pane without leaving the view (a chat's composer, never its host's
PTY). **Go to agent** and `i` use `TaskAgent`'s `focusRef`. For a blocked chat,
restore it if hidden and wait for the snapshot to render. Open and focus
the oldest pending request, matching the one in the task banner. A second Esc
within 300 ms (`onDoubleEscape`) gives the keyboard back to the detail, the
first still reaching the agent. The pool may hold another terminal of the same pane: the store's
`terminals` gives a pane's entry back to the earlier one as the later goes,
`terminalAt` finds a terminal by its element (the key overlay, `MobileKeyBar`),
and `terminalInput` keys sockets by terminal (`inputKey`), not pane.
`frontend/test-bin/claude` (also `codex`) is a fake agent that carries out
steps for `tasks-browser-test.ts` and lists fake models.
A task's `interface` (`[tasks] interface`) set to `chat`, the default, runs
its agents as chats: `task-agent` returns a `chat` launch and `run-agent`
runs `agent-host` in place of the CLI, with `[tasks] chat-permissions`
(default auto) and `[chat]`'s args. The host records its chat on the
step (`Tasks::record_chat`, also for follow-ups), so a step interrupted by a
restart resumes the agent's session while `restart-step` starts afresh.
Follow-ups and reminders are prompt commands; a chat message counts as typing
(`Chats::typed_at`) unless automated (oodi's prompts, the launch prompt). A
host that ended is an exited agent, and cancel and cleanup send `stop` before
closing panes (`close_agent_pane`).

Copilot CLI uses `[chat] copilot-args` in both interfaces and workspaces.
The TUI takes `--interactive=TEXT` (omit for a workspace without a prompt),
`--add-dir`, `--model`, and `--reasoning-effort`. Version 1.0.125 inherits
trust from the main checkout. Promotion starts fresh because the ACP mode
selects Agent, Plan or Autopilot independently of tool permissions.
Ask and Auto leave the TUI's interactive permission default in effect.
Copilot rejects `--assisted-approval` in interactive sessions. For terminal
tasks and workspaces, clear `COPILOT_ASSISTED_APPROVAL` in the pane and
clear `COPILOT_ALLOW_ALL` outside Bypass. Keep specific tool and URL rules.
The form offers only efforts listed by the chosen model. Copilot forwards
unsupported effort values to the provider, even with the default model.
See [agent integrations](agents.md) for model and quota probes.

### Step changes

`advance_step` records a finished step's head even when its pull request
already merged. Start at the last earlier step head, skipping planning steps
without one, or the workspace's saved base commit. Before taking the state
lock, `file_git::step_changes` finds the merge base of the step head and
the current pull request target, falling back to the workspace base when
the forge has no target name. Save the unique merge base as
`Step::changes_base` along with `Step::changes_from` for ranges with changes.
If the target is unavailable or there are multiple best common ancestors,
leave `changes_base` empty and warn that the full diff may include upstream
changes. Keep unreadable ranges so the preview can explain the error.
Broadcasts only read these fields.

`git_compare` with `step: true` takes both endpoints and the saved
`step_base`. Using the saved commit keeps the comparison stable when the
task lands upstream. Both completion and preview use `step_trees`. Check
ancestry across all parents and report missing commits separately from
rewritten history. If the start contains the shared base, compare the
endpoints directly. If the base contains the start, compare from that base
to exclude upstream commits after a fast-forward or rebase. Otherwise merge
the shared base into the start with libgit2. This writes Git objects without
changing refs, the worktree or its index. If the merge fails or conflicts,
compare the original endpoints and set `includes_base` for the warning.
