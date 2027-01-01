# Epics

`src/epics/` groups tasks (`Task::epic`) that share a docs folder,
`<state dir>/epics/<id>/`: `index.md` from the epic's body, `log.md`, and
any other Markdown, in a Git repository `folder.rs` commits as `oodi`
(no user or system config, no hooks; `.prompts/` ignored). `Epics` (on
`SessionManager`) keeps the records in memory. Each change commits to
[`oodi.db`](sessions.md#sqlite) under the epic lock. The `epics` table has
one JSON record per integer primary key, and `counters` keeps the next
number even after deletions. Saves compare against the last commit and
write only changed rows. The Git folders stay on disk. The server
broadcasts `ServerMessage::Epics` on connect and every change, with each
doc's token estimate (bytes / 4, `docs.rs`) and the folder's head, computed
by `refresh`, never saved. Take locks in order, tasks, epics,
workspaces, then the shared database. Planner setup and adoption commit
the epic and its workspace together. After trashing an epic's folder,
`Tasks::forget_epic` detaches its tasks, removes cleaned planner workspaces
and deletes the epic in one transaction. It keeps the deleted epic's ID in
`epic_logged` for tasks detached by deletion, even if logging hadn't run,
so dependents can name the source. Git runs off every lock, serialized
by `Epics::git`. `watch.rs` commits edits after 10 s of quiet (and at
startup) and recounts.

Log entries start with `## T17 Title: outcome date`. Compaction writes
`## Summary of T17, T18`. At startup the watcher commits pending edits,
then converts legacy headings in a separate commit under the Git lock.
The scanner skips fenced examples and reads both formats because prompts
can quote older commits. Repeating the conversion leaves Git history alone.

Prompts quote the epic after the task's body
(`context.rs`): included docs in full, in link order from `index.md`, others
by path and first line (`log.md` by its entry count and any compaction
summary, `docs::describe`, also the Epics page's `first_line`; `log::scan`
finds entry headings as `entry` writes them, outside fenced code), the log
entries of direct pull request dependencies in user order, and the other
tasks. Including `log.md` in full suppresses only this epic's separate
entries. Read only `log.md` from each other epic. For a missing entry,
find the summary that names the task in its heading. Quote each matching
summary once inline because agents only have their own folder. If the
other epic or log is unavailable, name the dependency.
`Step::quoted` records the epic, commit, docs by reference, dependencies
with their source epics and foreign commits, and token estimate including
the entries. Restart preserves it and `restart-step` clears it. Never
substitute HEAD. An unreadable local commit is an error. A follow-up
carries only what changed in what its agent was shown
(`changes`: diffs of docs it has in full, docs newly included, and others by
path and first line), toggles included; dependencies' entries aren't resent. Agents get the folder through
`--add-dir` (Codex chats: the sandbox's `writableRoots`; agy chats: ACP
`additionalDirectories`, only when advertised; Grok 2.0.9 chats advertise
none, so their approval mode governs the folder). A follow-up to an agent
started without its task's current epic (`agent_epic`, from the step that
started it, `Step::new_agent`) goes to a new agent instead, closing the old
pane unless the agent was borrowed (`replace_unrooted`). A
terminal prompt too long for one argument (`fits_argument`, smaller on
Windows) goes through a file in `.prompts/`. Each
runner pass first appends finished tasks to `log.md` (`log.rs`,
`Task::epic_logged`, set on commit). The runner retries failed writes each
pass. Before launching steps, it checks the latest task list for unlogged direct
dependencies, including those that finished after logging ran.
`waits_for_log` holds dependents in any epic until the entry is committed.
If a write failed this pass, only dependents in the same epic wait for it.
Report tasks get a separate log entry. The heading says
`accepted` or `canceled`, including cleanup without acceptance as cancellation.
Accepted entries give the `oodi task show ID --report` command. They quote
up to 320 bytes plus an ellipsis when the opening block is a paragraph.
Skip introductory headings, rules and HTML comments. If another block
comes first, omit the preview to avoid quoting a later section. The
[task prompt](tasks.md#report-tasks) lists these reports separately, even
after log compaction.
A resumed chat keeps its epic's folder (`agent_dirs`), and a
quote commits edits the watcher hasn't yet (`commit_pending`).
`control.rs` serves the control commands (`create_epic`, `epic_action`),
REST (`/api/epics`), MCP, and `oodi epic`; group actions (start, cancel,
close with `cancel_tasks`, delete) are refused from task panes, as creating
tasks is, and delete trashes the folder and detaches the tasks. Deleting
claims the epic under the tasks lock and then checks for a planner workspace.
Until deletion finishes or fails, `check_joinable` and `stage_planner` refuse
new tasks and planner workspaces under the epics lock. A new epic is listed only after
its folder's first commit (`reserve`, then `add`). Both run detached from
the request, as task actions do.

The epic CLI shares [task output handling](tasks.md). Only `epic context`
uses `print_raw` to preserve the exact context. Print the token count and
any warning on stderr only after stdout flushes successfully.

The Tasks page folds each epic's tasks under one row and
`/epics/<id>` (`EpicPage.tsx`, under the Epics page) shows its page;
progress and status are derived in `lib/epics.ts` as `Progress::of` does.
Accepted reports have their own success count. Report tasks cleaned up
without acceptance count as canceled.
Docs open on the page in the native editor of the epic's docs pane
(`open_doc`, which takes a listed path as it is, unlike `new_doc`, and
`docs_pane`): a pane in a `docs` window of its system session, in its
folder. Both carry a tag (`SystemTag::Docs` on `Window::tag` and
`Pane::tag`, saved and handed off) and are found by it, never by name; a
closed docs pane is made again beside what's left of its window, else in a
new one (`ensure_owned_pane`), and its editor's workspace is pinned to the
folder (`PaneEditor::root`, which `editor_folder` and `workspaceFolder`
prefer to the cwd). `EpicPage.tsx` shows that pane's `NativeEditor` without
a `rect`, filling its panel, until the editor is hidden or the Epics tab is
left; `pageEditorPaneId` in the store keeps `SessionPane` from mounting
another for the pane, and `runAction` sends editor commands to it rather
than leaving the pages. `[data-page-editor]` keeps the pages'
keys off it, as `[data-task-agent]` does, while `<prefix> <prefix>` goes to
the editor. History and diffs
come from `GET /api/epics/{id}/history[/{commit}]` (`file_git`'s log of
HEAD and commit diff, only of HEAD's ancestors, which `revert` takes);
`new_doc` and `revert` are epic actions that, holding `Epics::git`, refuse
while a Git operation is in progress (`folder::busy`), then commit pending
edits first. `new_doc` creates folders one at a time, never through a
symlink, refuses ignored paths, and checks the commit holds the doc. `Quoted::tokens` records the included
tokens a step launched with.
Each epic has a system session (`Session::owner`, `SessionOwner::Epic`,
named `E17` or a unique variant), local, made on first need
(`open_owned_window`) and found by owner, never by name. After a successful
close, including planner cleanup, `drop_closed_session` removes it and
broadcasts the new state unless any window has a running program, chat,
popup (even one still starting), or output retained with `--keep-open`.
The session lists a popup's foreground program even when it is the initial
process. Popup PTYs set `runs_command` so it can't be mistaken for an idle shell.
Unsaved native editor buffers under the epic's folder also keep the session.
Opening docs can recreate the session even while closed.

The page links the session by owner from live session snapshots. For a
closed epic it refreshes `GET /api/epics/{id}/session` every three seconds.
That and automatic cleanup share `session::inspect`, including shell jobs
and dirty paths relative to the docs folder. **More actions** → **Kill
session** reads it afresh, asks only for a nonempty list and sends the
snapshot with the `kill_session` epic action. Under the manager write lock,
the server checks the session ID and matches each remaining job by pane
and program. Command panes count once, regardless of their children.
A live chat accounts for its host in the foreground. Check other shell
jobs too, including programs started after a chat host exits.
New jobs or dirty paths trigger another confirmation. Jobs that ended,
saved docs and window renames need no further consent. As with
Delete, task agents and planners cannot do this. Dirty buffers remain in
the native editor hub. Reopening the same doc retrieves the edits.

Startup repeats the check after restoring shells and editor buffers on upgrade.
Deleting the epic always removes its session. For all three actions
`kill_owned_session` makes a default session first if it's the last.
Startup also drops sessions whose epic is gone (`drop_orphaned_sessions`,
where the last session just loses its owner). Startup skips both checks if
epics may be missing (see [Persistence](sessions.md)). Users
may change it freely and kill it, but never rename it (`check_renamable`,
for the control socket, REST, and so the CLI). The location bar omits Rename
for system sessions. Go to lists them last and labels them system, and
`next-session`/`prev-session` skip them.
`compact.rs` runs compactions (`Epic::compaction`, one at a time, numbered
by `Epic::compactions`): `compact` commits pending edits and records the
base; its own loop (`compact::spawn`, a 3 s tick, woken by epic changes and
agent statuses) reconciles each from saved state: `Starting` makes a
worktree at `<epics root>/.compactions/<id>-<N>` on `compact-N` and a window
in the epic's system session running `agent-host` with the prompt (`[epics]
compact-agent`, `[tasks] permissions`); `Running` waits for the chat's turn
to end after it was asked (`Launched::seq`), then squashes what it left into
one commit on the base (`folder::squash_worktree`) and counts tokens before
and after (`Review`); a host gone after a restart is resumed once on its
session, and a closed window or stopped agent goes to `Review` with `error`.
After a restore, planners and compactions can't start and running ones wait until
automation is resumed (`pause.rs`).
In `Review`, the epic's list row and its header show a warning badge.
A turn started from its chat during review goes back to `Running`.
Accept and Kill session check `Chats::live_turn` even before the runner
records the change. Review
records the files changed outside its docs (`unexpected`), which refuse
Accept. `accept` (only in `Review`, not mid-turn) names the number and the
`head` shown; a worktree changed since is squashed again and refused. It
merges in Git's object store under `in_folder` (`folder::merge_compaction`:
`merge-tree`, conflicts resolved in a scratch index, `commit-tree` on the
folder's head), so the checkout never holds a merge: only `log.md` with
task entries appended merges by itself; others both changed need a
`Resolution`, given for `current`, the head they were shown at
(`conflicts_at`), else it records `conflicts` and refuses. `folder::apply`
then runs `read-tree -m -u` (refused if an edit touches a changed file) and
a compare-and-swap `update-ref`; `applying` remembers the commit, so a
retry after a crash between the two finds it (`folder::holds`). Accept and
discard move it to `Closing`, which closes the pane (stopping its chat
first), then removes the worktree and branch, and drops the compaction
only once all succeed; failures stay as `error`, retried each pass. Both
are refused from task panes and the compaction's, and `Epics::compacting`
serializes them with the loop (taken before `git`). `GET
/api/epics/{id}/compaction` gives the diff, and for conflicts the folder's
changes from the base to `conflicts_at` (`folder::range_commit`).

An epic's planner (`planner.rs`) is an agent in a workspace whose `owner` is
`Owner::Epic` (`Workspace::owner` is `Option<Owner>`, a bare number loading
as a task). Starting and adopting check for an existing planner under both
store locks. The partial unique index `planner_workspace` allows one workspace
per epic until cleanup, after which it stays in history. The epic keeps `Planner { briefed, unheard }` (the latter the
committed log entries, `Heard`) while it has a planner. Its separate
`planner_agent: Option<AgentSpec>` survives closing. Creation with a planner
and `start_planner` accept `agent`, `model`, and `effort` through REST and MCP.
Any selection replaces the whole spec after validation by `tasks::check_agent`.
Without a selection, starts and setup retries reuse the saved spec.
The epic page opens `tasks/PlannerDialog.tsx` for starts, replacements and retries.
It shares the repository and agent fields with New epic. Both forms send
**Planner may start tasks** only on submit, so both use a checkbox.
It uses the saved spec or the New epic default and always sends the CLI
so clearing a model or effort replaces the saved value. A change of epic,
workspace or planner state invalidates the dialog. Opening the docs editor
keeps the dialog mounted. Refusals go to the submitting form while mounted,
then show in a toast naming the epic.
`new_agent` takes the interface from `[epics]` and defaults the CLI to
`[epics] agent`, then `ChatConfig::workspace_agent` (the chat default
if it supports tasks, otherwise Claude). Model and effort default to the CLI's.
`NewEpicForm` follows changes to the configured default until the user picks
an agent, model, or effort.
Adopting a standalone workspace (`adopt`) rejects overrides and
saves the spec of the agent oodi finds. That agent keeps its conversation and
gets the job from `tend` on a runner pass. Otherwise a new agent starts in
the idle shell, with nothing typed (`run_in_shell`, refused after a draft
in the PTY writer), or a pane split beside it.

For both the job and `unheard` entries queued by `log.rs` through `heard_of`,
`tend` checks identity, readiness, 10 seconds of quiet and terminal drafts.
A chat can receive a prompt between turns while background work continues.
Check the transcript too (`Chats::between_turns`). A usage limit can coincide
with background work, and a new turn or request can precede its pane status.
With `[chat] resume-after-limit = false`, a limit ends the turn like any
other failure. With resuming enabled, even **Don't resume** keeps planner
updates on hold until a new turn.
`chat_prompt` repeats the checks under the manager write lock before queuing
the prompt. A refusal leaves the entries for the next pass. Once queued,
delivery succeeds even if a shell resumes the agent immediately. Terminal
planners still need Idle or Done before both the paste and Enter.

The planner is the
agent oodi started or found, reporting as that CLI, or any program just
after launch (`agent_pane`, `WorkspaceAgent::launched_at`). A refused start
changes nothing. `tasks::control::role_of` tells a task's agent from a
planner (`Role`; a planner's until its workspace is cleaned up);
`tasks/control.rs` and `epics/control.rs` (`check_role`) limit a planner to
drafts and their edits in its epic, deleting unstarted drafts it created that
no user edited ([Tasks](tasks.md)), docs, and closing it unforced.
`planner_starts` also allows starts, appending reviews, switching providers
during usage holds and requesting one resolution when a task in that open
epic needs help with conflicts.
`tasks::Within` carries the epic and the planner's pane to the write,
including each `start_all` start. Deletions and
[actions on started tasks](tasks.md) recheck the pane's role and team
ownership. Task agents can't switch providers or request conflict resolution.
Closing claims the workspace and runs the cleanup's checks first
(`clean_up_owned_then`), so a refusal changes nothing; closing a closed
epic whose cleanup failed retries it.
