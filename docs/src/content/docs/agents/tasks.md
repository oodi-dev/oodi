---
title: "Tasks"
sidebar:
  order: 3
---

A task hands a change to agents from start to finish. A planner can plan it
first, an implementer agent writes it in a worktree of its own, review stages
check it one after another, and it ends in a pull request that oodi merges,
or you do. For an investigation, agents can deliver a [Markdown report](#report-tasks) instead. The **Tasks** page
in the [side nav](index.md#side-nav-and-pages) (`<prefix> + t`) shows where each task stands,
and puts the ones waiting for you at the top. **Needs you**, above it in the
side nav, lists those tasks, reports ready to accept, pull requests ready
to merge, and blocked agents working outside tasks.

<oodi-demo name="tasks" label="Demo: creating a task with a planner, an implementer, and a review stage, answering the implementer's question in its pane, and the pull request merging once its checks pass"></oodi-demo>

The list groups tasks by what they wait for, in this order:

| Group             | Tasks                                                                            |
| ----------------- | -------------------------------------------------------------------------------- |
| Needs you         | Waiting for [your answer or decision](#when-a-task-needs-you)                    |
| Ready to merge    | Checks passed or none ran, and the pull request waits for you to merge it        |
| Ready to accept   | A [report](#report-tasks) is ready for you to accept                             |
| Merging           | Ready to merge automatically, awaiting the forge, or cleaning up after the merge |
| Accepting         | A finished report oodi [accepts automatically](#accepting-automatically)         |
| Running checks    | Waiting for the pull request's checks                                            |
| Running           | Setting up or working on a step                                                  |
| Blocked           | Started, waiting for [tasks they depend on](#dependencies) to deliver            |
| Ready to clean up | Done without a pull request and waiting for you to clean up                      |
| Drafts            | [Saved, not started](#drafts)                                                    |
| Finished          | Accepted, merged, cleaned up, or canceled                                        |

A task in an [epic](epics.md) shows a badge with the epic's number, such as
`E3`, which opens the epic on the Epics page. The filter above the list or
timeline matches titles, task numbers (`T12` or `12`), epics (`E3`), repositories, and
branches.

On **Needs you**, **Blocked agents outside tasks** appears below the list
or timeline. It includes agents in ordinary panes and workspaces, including
epic planners. Click a row or press `Enter` to open its pane. Search for part
of a question, a session or window name, a workspace like `W6`, or a planner's
epic like `E3`. Use a `T` number like `T12` to limit results to tasks.
Bare numbers also match agent details, such as a port in a question.
Filtering leaves the sidebar count unchanged. If nothing matches, choose
**Clear filter** or press `Esc` to show everything again.

Each task has its own address, `/tasks/<id>`, which notifications
about it open. Click a group's header to fold it to its count; the page
remembers folded groups for each browser tab. Everything on the page also
works from the [keyboard](#keys).

oodi runs tasks itself, so they keep going while no browser is open, and
after `oodi upgrade`, which keeps agents running. A restart stops them: each
step that was underway starts again with a new agent, told to check the
worktree for the earlier agent's work.

## Creating a task

Choose **New task** on the Tasks page, or press `<prefix> + T` from anywhere, to open the
[New dialog](index.md#creating-tasks-epics-and-workspaces) on its **Task**
form, and fill in what to do, then the agents for each stage.
The form shows the stages in order, each in its own color, which the task's
steps use too:

| Field         | What it is                                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Outcome       | Pull request (default) or [Report](#report-tasks)                                                                                            |
| Title         | A short name, used in notifications                                                                                                          |
| Description   | Optional. What should be accomplished; agents read it as written, or else only the title                                                     |
| Repository    | A directory in a Git repository, or a URL to clone; the menu lists repositories open in panes                                                |
| Base branch   | Where the work starts and the pull request goes; by default the remote's default branch                                                      |
| Agents run as | [Chats](#agents-as-chats), or terminals; by default `interface`                                                                              |
| Approval mode | When every agent of the task asks before acting; by default `permissions`. See [Approval mode](#approval-mode)                               |
| Plan          | Optional. A planner, and optionally a plan reviewer and who revises the plan                                                                 |
| Implementer   | Claude Code, Codex, Antigravity CLI, Grok Build, OpenCode, or GitHub Copilot CLI, with a model and effort, or their defaults; or the planner |
| Review stages | Up to 8 reviews, each by an agent or the implementer itself, and who fixes what it finds                                                     |
| Questions     | Whether the planner, the implementer, and the reviewers ask you or decide themselves                                                         |
| Merging       | Pull requests only. By you (the default), automatically once checks pass, or [without waiting for them](#merging-without-waiting-for-checks) |
| Acceptance    | Reports only. By you (the default) or [automatically once the work is done](#accepting-automatically) |

The model menu lists the models the agent's CLI offers, and the effort menu
the efforts the chosen model takes. A repository given as a URL is cloned
into `clone-dir` (`~/src` by default), or reused if it is already there.
Tasks are numbered 1, 2, 3, and so on.

To start from saved settings, pick a [profile](#profiles). To look it over
before it starts, choose **Save as draft**. You can also create one from a
shell or an agent; see [Automation](#automation).

## Drafts

A draft is a task that is saved and listed but doesn't run until you start
it, and you can change it until then. It's for work you want to look over
first: ask an agent to "create a draft task for this", then read it, amend
it, and start it.

Drafts are listed under **Drafts** with a **Draft** badge. Choose one to
see its details, with these buttons:

| Button     | Does                                                 |
| ---------- | ---------------------------------------------------- |
| Start      | Starts the task, which keeps its number              |
| Edit draft | Opens the draft in the new task form                 |
| Delete     | Removes the draft                                    |

The form has these buttons:

| Button     | Does                                                       |
| ---------- | ---------------------------------------------------------- |
| Start      | Saves the form and starts the task, which keeps its number |
| Save draft | Saves the form, still as a draft                           |
| Delete     | Removes the draft                                          |

A draft runs nothing: it has no worktree, branch, window, or pull request
until it starts. It is checked when saved, as a new task is, and again when
it starts. A draft made from a [profile](#profiles) keeps the profile's
name and takes the profile's settings when it starts, so changes to the
profile meanwhile apply. In the form, the profile stays linked while you
leave its settings as they are. Once you change them, the draft keeps yours.
If the profile is deleted, choose another profile or **Use current settings**
to keep the settings from when the draft was last saved.

## Dependencies

A task can wait for other tasks, so it starts only once their changes are
merged: for a change that builds on another, or work that would conflict
with it. In the new task form, or a draft's, pick tasks under **Wait for**.
A task can wait for drafts and for tasks in other repositories: a
dependency only orders tasks.

A task with unmet dependencies starts in
**Blocked**. Its worktree and branch are made when it
unblocks, from the base branch as it is then, so they include the merged
work. A dependency counts once its pull request is merged or its report
is accepted. Canceling a task or cleaning it up before delivery counts as
cancellation. Each row in **Wait for** says what that does:

| If canceled     | Then this task                                                             |
| --------------- | -------------------------------------------------------------------------- |
| Cancel this too | Is canceled as well, saying why; the default. Its own dependents follow suit |
| Start anyway    | Counts the dependency as met                                               |

A draft isn't canceled this way: it shows the canceled dependency and can't
start until you remove it or switch it to **Start anyway**. Deleting a draft
that others wait for counts as canceling it, and the confirmation lists the
tasks it affects.

The list shows what each task waits for ("Blocked by T3, T5", noting ones
that haven't started) and the tasks it blocks. A task's details list its
dependencies as rows, with how many it still waits for: each names the
task, linked, its status (Running, Ready to merge, Merged, Canceled, …),
and its rule. A blocked task's details let you change them; removing the
last one that isn't merged starts it. **Back to draft** makes it a draft again, and **Cancel task** cancels it.
oodi refuses a dependency on the task itself, one that would form a cycle
("T3 → T5 → T3"), and a new **Cancel this too** dependency on a task that was
already canceled.

**Duplicate**, on a finished task, saves a new draft with its title,
description, and settings as it ran, including review stages added along
the way. It waits for the same tasks, except those whose cancellation would
cancel it.

## Limiting active tasks

`max-active` under [`[tasks]`](#configuration) limits how many tasks set up or
run their steps at once, on the whole server and across epics. The default,
0, is no limit.

```toml
[tasks]
max-active = 2
```

A task past the limit is **Queued** until it has a slot. It says what it
waits for and its place in line ("Waiting for a task slot to fix checks · 1st
in line"), and the Queued heading on the Tasks page and an epic's page says
how many tasks are active ("2 of 2 active"). A queued task doesn't need you,
so it raises no notification.

- A task takes a slot when it starts and keeps it until its steps are done,
  also while it waits for your answer, an error, or a [usage
  limit](#usage-limits).
- Drafts, tasks waiting for [dependencies](#dependencies), and tasks waiting
  for checks, a merge, or acceptance take no slot. Checks aren't limited.
- A task that goes back to work goes ahead of new ones: to fix failed checks,
  to resolve conflicts, or for a [review you added](#changing-review-stages).
  Within each group, the longest waiting goes first.
- oodi keeps following the pull request of a task queued to fix checks or
  resolve conflicts. If the checks pass on a rerun or the conflicts go away,
  the task leaves the queue without using a slot. For an added review, oodi
  makes the pull request a draft and withdraws its merge right away.
- One that hits a problem while queued, such as a closed pull request, needs
  you and lets others pass until you retry.

Changes to the limit apply at once. Lowering it stops no one: active tasks
finish their steps, and queued ones wait until fewer are active. The queue
survives restarts. While [automation is paused](../configuration/backup.md#automation-is-paused), no queued
task gets a slot.

You can cancel a queued task. To change the settings of one that hasn't been
set up yet, put it **Back to draft** first.

## Profiles

A profile saves the outcome, plan, agents, reviews, and question settings
for new tasks. It also saves the merge mode for pull requests. You can
include the repository and base branch. In the new task form, pick one
under **Profile** to fill in its settings, then change anything you like. A
saved repository uses the saved base branch or the remote's default.
**Save as profile** saves the form's settings, and
saving under an existing name replaces that profile. The trash button beside
**Profile** deletes the one picked. Tasks created from a profile keep their
settings when it changes or is deleted.

Scripts and agents use profiles by name:

```sh
oodi task profile save thorough --plan claude --review codex,fixer=implementer --review self
oodi task create 'Fix the login timeout' --profile thorough
oodi task profile list
oodi task profile delete thorough
```

`profile save` takes the same settings flags as `create`. Give `--repo`
and `--base` to include them in the profile. With `create --profile`, you
can supply a title, description, repository, and base branch. Use
`--base ''` to choose the remote's default branch. If the task and profile
both omit the repository, the CLI uses the current directory. Over MCP and
REST, `create_task` and `POST /api/tasks` take `profile` the same way, with
an optional `fallback_repo` for tasks whose profile has no repository.
Profiles are kept in `task-profiles.json` beside the state file.

## Changing review stages

A task's review stages can change while the task is unfinished. Choose **Add
review** in its details to add a stage after the others, with the same fields
as in the new task form. A pending stage shows a remove button in the task's
steps.

An [epic planner](epics.md#what-a-planner-may-do) with permission to start
tasks can append reviews in its own open epic using `oodi task add-review ID
codex` or `add_stages` over REST or MCP. It can't remove stages. Edit a draft
to choose its reviewers. A blocked task must start or go back to a draft first.

A task ready to merge goes back to review. oodi turns off auto-merge it
enabled or takes the pull request out of the merge queue it added it to. If
oodi marked the pull request ready, it converts it to a draft until the
added reviews finish. A stage added while the implementer fixes checks or
resolves conflicts runs once that's done.

## Changing how it merges

A started task can switch between merging by you, merging once checks pass and
merging [without waiting for checks](#merging-without-waiting-for-checks)
until it is merged, finished, or canceled: choose in the **Merging** row of
its details, or run `oodi task set-merge ID auto|auto-unchecked|manual`.
Switched to `auto`, a task whose checks passed merges at the next poll, and
switched to `auto-unchecked`, any ready task does. A merge already asked for
stays as it is, and a fix that's already running finishes first. Switched to
manual after oodi asked the forge to merge, oodi turns off the auto-merge
it enabled or takes the pull request out of the merge queue, and other merge
actions wait until it has. If the forge can't be reached, or the pull request
has already merged, the task keeps its mode and you get the error. To change
a draft's mode, edit the draft.

## Merging once checks pass

On GitHub, oodi also waits for workflows on the pull request's latest
commit to finish, even if they haven't listed any jobs yet. If a workflow
needs approval or stays queued for 30 minutes, oodi asks you to review
the run on GitHub. It also asks when a workflow fails or is canceled
and the listed checks don't show it. oodi keeps polling and can merge
once the problem clears.

If your GitHub login lacks read access to Actions, oodi logs a warning
and relies on the listed checks. A temporary error delays the merge until
oodi can check again.

If you merge by hand, oodi uses the listed checks alone. You may get a
ready-to-merge notification before all jobs appear.

## Merging without waiting for checks

With **Merge without waiting for checks**, oodi merges the pull request as
soon as the last step is done and the forge shows the commit oodi pushed. CI
still runs, but pending, missing or failed checks neither delay the merge nor
start a fix. Reviews and conflict resolution work as usual.

Choose it only if you can live with the risk. Checks may fail after the
merge, when the task is already cleaned up and nobody is assigned to fix it.
Tasks that depend on this one start as soon as it merges.

oodi never bypasses the forge's rules. If something still holds the merge,
such as a required check, what happens depends on the forge:

| Forge  | What holds the merge                                 | What happens                                                      |
| ------ | ---------------------------------------------------- | ----------------------------------------------------------------- |
| GitHub | A merge queue                                        | The queue merges it                                               |
| GitHub | Other branch rules, such as required checks          | GitHub refuses, and the task needs you                            |
| GitLab | Required pipelines or status checks, or merge trains | oodi asks GitLab to merge it automatically once they allow it     |
| GitLab | Other rules, such as required approvals              | GitLab refuses, and the task needs you                            |
| Gitea  | Branch protection                                    | Gitea refuses, and the task needs you                             |

oodi doesn't repeat a refused merge. Choose **Retry** once the rules are met,
or switch the task to merging once checks pass and then retry. If checks fail
while the forge holds a merge it accepted, the task needs you too. Rerun them,
choose **Fix checks**, or switch to merging once checks pass, which has the
implementer fix them. The task also asks you if the pull request's newest
commit isn't the one oodi pushed.

## How a task runs

1. **Setup.** oodi finds or creates a session named after the repository
   (never a sandboxed one), then a worktree on branch `task-<number>` from the base branch, with a
   window of its own: the task's [workspace](workspaces.md). A task
   [made from a workspace](workspaces.md#making-it-a-task) skips this and
   works there, its first step going to the workspace's idle agent.
2. **Plan**, if you checked **Plan first**. The planner starts in a pane
   beside the window's shell, explores the code without changing files, and
   reports its plan, which the task's steps show. With **Review the plan**, a
   plan reviewer starts under it and checks the plan:
   - **Reviewer revises**: the reviewer reports the whole plan, revised.
   - **Planner revises**: the reviewer reports findings, and oodi sends them
     to the planner, which revises its plan. A review that finds nothing goes
     straight on.

   Planning commits nothing. The plan reviewer's pane closes when its review
   ends, and the planner's when the implementation starts, unless it
   implements.
3. **Implement.** The implementer starts in a pane beside the window's shell.
   It's told the task number and renames the branch to a descriptive name
   starting with it, such as `12-fix-login-timeout`; the window takes that
   name. It commits its work, and oodi pushes the branch and opens a draft
   pull request, so CI runs during the reviews. The implementer's summary
   becomes the pull request's description. After planning, the implementer
   gets the plan to follow. Choose **Planner** as the implementer to have the
   planner implement its plan in its own session, with the model and effort
   it already runs.
4. **Review stages**, one at a time. Each reviewer starts in a pane under the
   implementer and reviews everything since the base. Per stage, choose who
   fixes what it finds:
   - **Reviewer fixes**: the reviewer fixes and commits its findings itself.
   - **Implementer fixes**: the reviewer only reports its findings, and oodi
     sends them to the implementer, which fixes the ones it agrees with. If
     the implementer has stopped, a new one takes over; if it can't take a
     prompt, such as while it shows a dialog or may hold a draft you haven't
     sent, oodi waits and asks you.

   Choose **Implementer** as the reviewer to have the implementer review its
   own work: oodi asks for it in the implementer's session, with the model
   and effort it already runs, and it fixes what it finds.

   A reviewer's pane closes when its stage ends. oodi commits anything an
   agent left uncommitted and pushes after every step. The implementer names
   the branch; if an agent switches to another, or renames it once the pull
   request is open, oodi commits and pushes nothing and asks you.
5. **Checks.** After the last stage, the pull request is marked ready for
   review, and oodi waits for its checks to pass on the commit it pushed,
   and a minute more in case others start (with no checks at all, 5 minutes
   after the push). On GitHub, [merging once checks pass](#merging-once-checks-pass)
   also waits for workflows that haven't listed their jobs. The task's steps show how many have finished and which
   failed. A task that merges
   [without waiting for checks](#merging-without-waiting-for-checks) skips
   the wait and the fixes.
6. **Merge.** Automatic merging starts once checks pass; otherwise the task
   is ready for you to choose **Merge**, and notifies you (again after a
   new commit, such as a fix, is ready). Either asks the forge to merge that
   commit, and the task shows **Merging** until it has: a branch with a merge
   queue only queues it, and GitLab merges once a running pipeline passes. If
   the queue drops it, the task asks you. A pull request merged on the forge
   counts too. Once merged, the task sends a notification, however it was
   merged.
7. **Fix checks**, if any fail once all have finished. The implementer is
   told which checks failed, reads their logs with the forge's CLI, fixes and commits,
   and oodi pushes, so the checks run again. This repeats up to `fix-checks` times (3 by
   default). A failure the change didn't cause, such as a flaky test, gets
   no fix: the implementer says so, and the task waits for you.
8. **Resolve conflicts**, if the pull request conflicts with its base, such
   as after the base moved on. This comes before checks, which may not run
   on a conflicting pull request, and also when the forge refuses a merge for
   it. The implementer merges the base into its branch, resolves the
   conflicts, and commits; oodi pushes. Rebasing would need a force push,
   so it doesn't. After 3 rounds in a row, or one that changed nothing, the
   task waits for you or an [explicit request from the epic's planner](#resolve-conflicts).
9. **Clean up.** After the merge, oodi removes the worktree, its window, and
   the branch, local and remote. It also closes the session if the task
   created it and nothing else runs there. If you changed files in the
   worktree, or a program such as a dev server still runs there, it waits for
   you and says what's in the way: **Retry** once that's resolved, or
   **Clean up** to discard the changes and stop the programs it lists. If
   another program starts before you confirm, it asks again. The same goes
   for commits the merge didn't include, whose branch **Clean up** keeps.

Pull requests need an `origin` on GitHub, GitLab, or Gitea and the forge's
CLI, logged in (see [Pull request status](../features/files-and-git.md#pull-request-status)):
`gh`, `glab` (which opens merge requests), or `gt`. Without one, a task stops
after its last step with its work on the branch, and **Clean up** removes the
worktree and window but keeps the branch. oodi names the repository from
`origin`'s URL in every command, so a CLI's default repository and variables
like `GH_REPO` don't change which pull request a task acts on.

## Review branch changes

Choose **View changes** or press `B` in a pull request task's details to
open [Branch changes](../features/files-and-git.md#branch-changes) in Git mode.
You can follow edits from the moment the worktree exists, even before the
pull request opens. The action disappears after cleanup and while the
repository or worktree is missing. Report tasks omit it.

oodi takes you to the task's shell or another pane in the same window if
the shell closed. If the whole window closed, oodi tells you why it can't
open the view.

To check a fix after a review, choose **View changes** on the fix step.
The heading shows the step and its start and end commits. The first step
with a commit starts at the workspace's original base. Later steps start
where the previous step with a commit ended. Steps with no changes have
no button.

Press `S` to see the latest step with changes, or Tab to a step's **View
changes** button and press `S` to see that step. Choose **Branch changes**
or press `B` in the diff to see the whole branch.

If the step merged the base, oodi excludes upstream changes when Git can
reconstruct the merge cleanly. Otherwise a warning tells you the diff
includes the merged base. If a commit disappeared or the history was
rewritten, you can still switch to **Branch changes**.

## Questions

Three settings say what agents do when something is unclear:

| Setting                 | Choices                                                                     |
| ----------------------- | --------------------------------------------------------------------------- |
| Planner's questions     | **Ask me** (default), or **Decide itself**, for planning and its revision   |
| Implementer's questions | **Ask me** (default), or **Decide itself**                                  |
| Reviewers' questions    | **Ask me**, or **Don't ask me** (default), for the plan review and all review stages |

An implementer that decides itself lists its decisions in its summaries. The
implementation's becomes the pull request's description; those of its fixes
and reviews of its own work, which the setting also covers, are in the task's
steps. Reviewers told not to ask put questions in their
findings when the implementer (or, for the plan, the planner) fixes them, for
it to settle, and otherwise decide themselves and say so in their report. Reviewers also get the
implementer's summary.

An agent told not to ask that stops without reporting is reminded once to
decide and report. If it stops again, the task waits for you. An agent that
stops on an error, such as a rate limit, isn't reminded, as it would likely
fail again. Claude Code, Antigravity CLI, and Grok Build report such errors; Codex's hooks
don't, so a Codex error looks like any other stop. The task also waits,
without a reminder, if anyone typed in the agent's pane during the step, since
the reminder would submit an unsent draft, or if oodi restarted or was
upgraded during it. Permission prompts and other dialogs always come to you.

## Approval mode

A task's approval mode decides when its agents ask you before acting. It
applies to every agent of the task, in terminals or chats:

| Mode         | The agents ask before                              |
| ------------ | -------------------------------------------------- |
| Ask          | Edits and commands                                 |
| Accept edits | Commands                                           |
| Auto         | As the agent's own auto mode decides. The default  |
| Bypass       | Nothing                                            |

With **Ask**, every request is a [notice](#when-a-task-needs-you) that holds
up the step until you answer, so a task needs you often. **Bypass** never
asks: tasks don't run in [sandboxed sessions](../features/sandbox.md), so its
agents run directly on this machine, with your access to every file and
command. Use it only where that is acceptable.

Set it with the **Approval mode** menu, `--permissions`, or
`permissions` in `[tasks]` for tasks that don't choose. The task's details
show it. Each CLI gets its own flags for the mode:

| Mode         | Claude Code                            | Codex                                         | Antigravity CLI                  |
| ------------ | -------------------------------------- | --------------------------------------------- | -------------------------------- |
| Ask          | `--permission-mode default`            | `-a on-request -s read-only`                  | `"agentMode": ""` in `--settings` |
| Accept edits | `--permission-mode acceptEdits`        | `-a on-request -s workspace-write`            | `--mode accept-edits`            |
| Auto         | `--permission-mode auto`               | `--approve-for-me`                            | `--mode auto`                    |
| Bypass       | `--permission-mode bypassPermissions`  | `--dangerously-bypass-approvals-and-sandbox`  | `--dangerously-skip-permissions` |

Grok Build takes Claude Code's `--permission-mode` values.

OpenCode uses `--auto` for both Auto and Bypass. It approves every request
except explicit denials. Ask requests approval for edits in build and general
and for shell commands in build, general, plan, and explore. Accept edits
keeps the shell prompts and leaves edits to OpenCode. Your permission rules
take precedence. Other tools and custom agents follow your OpenCode settings.
For epic tasks, oodi allows access to the shared folder and its subfolders
unless your OpenCode settings restrict it. Edits still follow the edit policy.

Choose a `provider/model` ID from `opencode models`. For example, use
`--implementer opencode,model=opencode/big-pickle`. Terminal tasks, workspaces,
and epic planners reject `effort`. In a chat, you can change effort if the
model supports it.
Set shared arguments in `[chat] opencode-args` for chats, tasks, and workspaces.
Only the ACP server accepts `--cwd`. Terminal agents start in their worktree.
When promoting a workspace, oodi starts a fresh OpenCode agent because an
existing chat can't confirm its approval mode.

For GitHub Copilot CLI, choose `copilot` and a model to see its reasoning
efforts. oodi asks the signed-in CLI for the list without using a prompt.
The form offers effort only for models that list supported levels. Copilot
can forward an unsupported effort to the provider, which may reject the request.

Set extra arguments for chats, terminal tasks, and workspaces with
`copilot-args` under `[chat]`. You can include specific rules such as
`--allow-tool=shell(git:*)`, `--deny-tool=write(.env)`, and
`--allow-url=github.com`. Blanket grants for tools, paths, or URLs conflict
with the approval mode.

In a terminal, **Ask** and **Auto** keep Copilot's configured interactive
default, usually manual approval. **Accept edits**
adds `--allow-tool=write` and **Bypass** passes `--allow-all`. Copilot
1.0.125 accepts `--assisted-approval` only outside the TUI. Use the chat
interface for assisted review. Check Copilot's `defaultPermissionMode`
and saved grants before relying on manual approval. Terminal tasks and
workspaces ignore `COPILOT_ASSISTED_APPROVAL`. They also ignore
`COPILOT_ALLOW_ALL` unless you choose **Bypass**.

Codex's terminal interface no longer takes `untrusted` approvals, so its Ask
is its read-only sandbox, which asks before edits and before commands that
need more. Antigravity CLI starts in Auto where it can, and no `--mode`
selects its default mode, so Ask sets `agentMode` in the session's
`--settings`. Your own `--settings` in `agy-args` gets it too when it is a
JSON object; a settings file can't, so an Ask task with one fails to start.
Chats use the same modes as [chat permissions](chat.md#permissions).

Approval flags in the agent arguments, such as `--approve-for-me` or
`--dangerously-skip-permissions`, would clash with the mode's, so they are a
configuration error that points to `permissions`.

## Agents as chats

By default, each agent runs as a [chat](chat.md) over its pane instead of
in its terminal interface. Set **Agents run as** to **Terminals**
(`--interface tui`, or `interface = "tui"` for every new task) to run the
agents' own terminal interfaces instead. The task runs as it would
otherwise: follow-ups, such as a fix or the implementer's own review, are
sent to the chat as messages, and a permission request or question in the
chat makes the task wait for you, as does a turn that fails or an agent that
ends. Answer in the chat, which the task's details show; **Open window**
shows it over its pane.

Chat agents take the task's [approval mode](#approval-mode), as chat
permissions (see [chat permissions](chat.md#permissions)), and `[chat]`'s
`*-args` rather than the agent arguments in `[tasks]`. A step interrupted by a restart continues
its chat's session; **Restart step** starts a new chat. **Continue in the TUI**
is off for a task's agents until the task ends, as oodi prompts them as chats.

## Usage limits

A task whose agent runs out of its subscription's usage limit, such as
Claude Code's 5-hour limit, waits for the limit to reset instead of waiting
for you. It stays under **Running**, doesn't notify, and its status says
when it goes on, such as `Usage limit reached · resumes at 4:51 PM`.

- **An agent that hit the limit** in a chat [pauses](chat.md#usage-limits)
  and continues by itself a minute after the reset; the step goes on from
  there.
- **New agents** of that CLI wait too, for every step: planners,
  implementers, reviewers, and fixes. So do follow-ups to an agent that is
  paused. A CLI counts as out of its limit while one of its chats is paused
  on it, or while one of its [plan limits](usage.md#plan-limits) was last read
  at 100%. The server refreshes old readings before it starts an agent, also
  with **Usage** closed. Copilot can still run if its plan permits further usage after
  the monthly allowance runs out. The task shows when it will continue.

The time spent waiting shows on the [timeline](#timeline) as **Waiting on a
usage limit**. With `[chat] resume-after-limit = false`, or when you choose
**Don't resume** in the chat, the limit is an agent error that needs you, as
for any other. Agents in terminals (`--interface tui`) can't tell oodi about
the limit, so their steps stop on it as before.

### Switch providers

To keep working before the reset, choose another provider. Check capacity
with `oodi agent-limits`. In `oodi task list`, find the task and copy
`step.number` and `limit_wait.id` from the same entry. For example, to
switch step 2 of task T12 to Codex, replace the example hold ID with yours.

```sh
oodi task switch-provider T12 codex,effort=high --step 2 --hold 9379857e-fa36-4973-a35e-08a0ef44797e
```

This works for a launch waiting on a limit and for a task chat paused
mid-step. The new agent starts a fresh session in the same worktree. It
keeps the existing changes and can read earlier reports. It takes the
role's follow-ups too. Switching a reviewer leaves the implementer,
the other stages and their order alone. The task keeps its interface
and permissions.

If the hold has changed, the step has reported or a resume is underway,
oodi refuses the switch. Check the task again before deciding what to do.
oodi leaves borrowed chats and chats with user input or background work
alone. Without a switch the normal automatic resume still applies.

For REST, send this body to `POST /api/tasks/12/action` with the values
from `GET /api/tasks`. Use the one-based `step.number` even when
`limit_wait.step` is null because the step hasn't launched.

```json
{
  "type": "switch_provider",
  "step": 2,
  "hold": "9379857e-fa36-4973-a35e-08a0ef44797e",
  "agent": { "cli": "codex", "effort": "high" }
}
```

For MCP, read `list_tasks` and call `task_action` with `task_id`, `action`
set to `switch_provider`, and the same `step`, `hold` and `agent`. Both
`model` and `effort` are optional. An [epic planner](epics.md#the-planner)
needs permission to start tasks in its own open epic.

## Reporting

Each agent ends its step by running `oodi task report`, which is how oodi
knows the step is done; agents are told how in their prompt. Only a step's
first report counts, and none once you mark the step done.

In chats, oodi approves this command for the agent in every approval mode, so
a finished step doesn't wait for you. On Windows, this only works for
Claude Code when it uses Bash. In terminals, it does so for Antigravity
CLI, unless `agy-args` in `[tasks]` gives `--settings` a file. In that case,
add `command(oodi task report)` to `permissions.allow` in the file. Your own
deny rules still apply, and any other command asks as usual.

## Steps

A task's details list its steps, grouped by stage, in the stage's color, with
those still to come dimmed. Each step shows its agent, effort, and the models
named by its requests in [telemetry](usage.md), the most used first. Without that information,
it shows the requested model or says **model unknown**.

Steps and rounds of checks show their elapsed time and count up while they
run. When oodi requests a merge, the timer runs from when the forge accepts
the request until oodi sees that it merged. A step's report shows its
summary's first line until you select **Show more** to see the whole summary
and any findings.

Each step also shows its time, split into active and waiting for you, and
what its agents used, from their [telemetry](usage.md): tokens in and out,
cost when the agent reports it (Claude Code), and tool calls. A restarted
step counts its earlier attempts too. The task's **Usage** sums its steps.
Antigravity CLI reports no telemetry, so its steps show "—". Unlike the Usage
page, which keeps a day, the task keeps these numbers.

Once the task has a pull request, the **Pull request** stage ends with
**Checks** and **Merge**. Each round of checks follows the step whose commit
it checks, so a task whose checks failed shows that round, with links to the
failed checks, then **Fix checks**, then the next round. A round that ended
because the pull request conflicts with its base shows as stopped, before
**Resolve conflicts**. **Merge** says whether you merge or oodi does, and
when the forge is merging it.

The marks beside each step stay still. A filled dot means work is underway.
An exclamation mark means the step needs your input. A cross marks a failure,
including an earlier round of checks that you can still inspect after a retry.

## Timeline

The timeline shows where a task's time went: waiting for the tasks it runs
after, agents working, reviews, checks, waiting for you, and the merge queue.
Switch the Tasks page from **List** to **Timeline** to see every task as a row
on one time axis, newest first, so you also see how tasks overlap. The filter
applies to both. Select a row to open its task. The page remembers your
choice for each browser tab. A task's details show its own row above its
steps; select a step's bar there to go to that step.

Read the rows of dots from top to bottom. The legend shows the patterns
used on the current timeline.

| Dot pattern | Meaning |
| --- | --- |
| Two rows with one empty row between them | Waiting on tasks that must merge first, or for a [task slot](#limiting-active-tasks) |
| One row | Setup before the first step |
| Three rows together at the top | Planning |
| All five rows | Implementing or research |
| Three evenly spaced rows | Reviewing |
| Two pairs of rows with a gap in the middle | Fixing or revising |
| Top and bottom rows only | CI checks for the pull request |
| Two rows together above the work | Waiting on you or for a [usage limit](#usage-limits) to reset |
| Two rows at the top and one at the bottom | Merge queue, from the merge request until the merge |

A dimmer pattern marks an attempt stopped by restarting the step. An arrow
at either end of a bar means it continues into the previous or next day.

Hover over or focus a bar to see its step, agent and model, start and end,
duration, tokens, cost when known, tool calls, and the first line of its
report. A Waiting on tasks bar names the tasks it waited for, or says that it
waited for a [task slot](#limiting-active-tasks); while the task still waits,
its bar grows.

Idle time can hide the work: a task that waited overnight for its merge would
squash its steps into a sliver. **Active time**, the default for all tasks,
collapses the longest idle spans, such as a long wait on other tasks, into
break marks, as many as the width has room for, and keeps every run of work
wide enough to see. A task's row shows
a break only if the task ran across it. **Wall clock** shows real time, with
day boundaries.

The timeline shows one day at a time, in your local time, and opens on the
latest day with tasks. The arrows beside the day's name, or Left and Right,
go to the previous or next day that has tasks, and **Latest** (`.`) goes back. A task
that ran through midnight shows on both days, with a mark where its bar goes
on into the other. Drafts are listed with the latest day, and those canceled before they started
only in the list. In a narrow window, each task's name sits above its bar. Phones don't have it.

## Keys

The Tasks and Needs you pages take these keys while the page has focus, not
the filter, a task's terminal or chat, or a dialog. The footer lists the keys
that work right now: a draft offers start and edit, a running task cancel.
Tapping one presses it. Canceling, deleting, merging, and cleaning up ask
first: `y` confirms, and `n`, `Esc`, or `Enter` goes back.

| Key | Action |
| --- | --- |
| `Up`/`Down`, `j`/`k` | Select a task (on a narrow screen, move through the list without opening one); in the timeline, move between its rows. `Down` past the last finished task shown shows more |
| `Enter` | Open the focused or selected task, moving to its details |
| `Left`/`Right` | In the list, move between the task and its epic; `Enter` follows it |
| `Esc` | Clear the visible filter or go back from a timeline or, in a narrow window, from a task |
| `/` | Filter the list |
| `Down`, `Enter`, `Tab` in the filter | Go to the results, keeping the filter |
| `n` | New task |
| `t` | Switch between the list and the timeline |
| `Space` | Fold or unfold the selected task's group |
| `F`/`U` | Fold or unfold every group |
| `Tab`/`Shift+Tab` | Move between the list, blocked agents, and the task |

On the selected task, as its state allows:

| Key | Action |
| --- | --- |
| `s` | Start a draft |
| `e` | Edit a draft |
| `y` | Duplicate a finished task as a new draft |
| `b` | Put a blocked task, or one queued before its setup, back to draft |
| `c` | Cancel the task (asks first) |
| `d` | Delete a draft or a finished task (asks first) |
| `r` | Retry after an error or a closed pull request |
| `N` | Create a task from a ready or accepted report |
| `m` | Merge its pull request (asks first) or accept its report (asks before discarding work or stopping programs) |
| `x` | Clean up its worktree (asks first) |
| `z` | Dismiss a question or an agent's error until the agent works again |

In the timeline:

| Key | Action |
| --- | --- |
| `Left`/`Right` | Previous or next day with tasks |
| `.` | Latest day |
| `+`/`-` | Wall clock or active time |

### Task details

With a task's details focused (`Tab` from the list, or `Enter` on a task),
these keys work too, besides the selected task's above, as the task's state
allows:

| Key | Action |
| --- | --- |
| `i` | Focus the agent's terminal or chat, to type to it |
| `Esc` `Esc` | Back from the agent to the details, when pressed quickly; the first `Esc` still reaches the agent |
| `Esc` | Clear the visible filter or return to the list or timeline |
| `R` | Restart the step (asks first) |
| `f` | Mark the step done |
| `p` | Remind the agent to report |
| `C` | Fix the failed checks |
| `M` | Resolve conflicts with the base branch |
| `a` | Add a review stage |
| `D` | Remove the last review stage that hasn't started |
| `g` | Go to the step's pane, when the details don't show its agent |
| `S` | [View changes for a step](#review-branch-changes) |
| `B` | [View changes](#review-branch-changes) in Git mode |
| `o` | Open the agent's pane in its window |
| `h` | Show the chat, or the terminal instead |
| `=` | Fit the agent's terminal to this screen |
| `v` | Show the whole description, or only its first three lines |
| `u` | Collapse or expand the task's report |
| `Z` | Maximize the task's report |
| `V` | Show every step's report whole, or only their first lines |
| `+`/`-` | Wall clock or active time on the task's timeline |

Clicking a bar on the task's timeline scrolls to its step; from the
keyboard, scroll the details instead. A blocked task's dependencies are a
field, as in a form: `Tab` reaches **Wait for** and each dependency's
**Don't wait for** button, which `Enter` presses.

While the agent has focus, keys go to it: `<prefix> <prefix>` sends it the
prefix, and the footer hides the page's keys.

When the selected task leaves the list, such as a task on Needs you that no
longer needs you, the next task in the list (else the previous one) is
selected instead, in the list and the timeline. If you were
typing in its agent's terminal or chat, the page opens it on Tasks rather
than move on.

## When a task needs you

A task that pauses for you moves to the **Needs you** group and sends a
notification. On a phone you can answer on [the task's page](../features/remote-access.mdx#on-a-phone-or-tablet).
The **Needs you** page also lists [pull requests ready to merge](#how-a-task-runs),
[reports ready to accept](#report-tasks), and tasks with a pending agent request.
If an agent asks a follow-up
while review, checks, or cleanup continue, the task stays in its current group
with a **Pending request** badge. The side nav counts each task once, even
with several questions, and each blocked agent outside tasks once.

The task handles notifications for the agent on the current step, including
permission prompts. A notification marks the agent's pane unread. You
won't see a toast while you're looking at that pane. Click the notification
to open the task.

If the agent ends a turn without reporting while background work runs,
you get one notification for that turn. It tells you what the agent is
waiting on and includes its last message, so you can see a question even
while a dev server runs. This wait alone doesn't put the task on **Needs you**.
oodi doesn't remind the agent. It may resume on its own. If it stays idle
after the work ends, the usual rules for questions apply.

If a chat turn fails while background work runs, the notification shows
the failure first. You won't get a waiting notification for a chat turn
you interrupted or replaced with a new prompt.

Agents kept for later steps stay quiet while the task runs. Shells and
agents you start yourself in the task's window notify as usual. So do
the task's agents once it's ready to merge or paused until you retry.

The task needs you in these cases:

| Reason                | What happened                                                     |
| --------------------- | ----------------------------------------------------------------- |
| Waiting for an answer | The agent stopped without reporting; it's likely asking something |
| Agent error           | The agent stopped on an error, such as a rate limit or an overloaded API; the message says which |
| Waiting for a decision | The agent asked for a permission or a choice                     |
| Agent stopped         | The agent exited, or never started                                |
| Pane closed           | The step's pane was closed                                        |
| Checks held up        | A GitHub workflow needs approval, has been queued for 30 minutes, or ended unsuccessfully despite the listed checks. Review the run on GitHub. |
| Checks failed         | Checks still fail after the implementer's fixes, or it found none; or they failed while the forge holds a merge [that doesn't wait for them](#merging-without-waiting-for-checks) |
| Conflicts             | The pull request still conflicts with its base after resolutions  |
| Pull request closed   | The pull request was closed without merging                       |
| Forge unreachable     | The forge's CLI keeps failing to reach the pull request, or finds none at its address (deleted, moved, or hidden from its login); oodi keeps checking and clears this once it finds it |
| Repository or worktree gone | The task needs one that isn't at its path any more; the message says how to put it back. Then **Retry** |
| Error                 | Setup, a push, or the forge's CLI failed, or the forge refused a merge; the message says what |

Under a task's actions is the agent it most wants you to see, the current
step's or the one waiting for you, in a terminal you can use: click it and
type to answer or steer the agent there. Above it are the agent and its role
(planner, implementer, reviewer), where it runs (session › window › pane),
and **Open window**, which shows that pane in its window. The task carries
on by itself once the agent works again. When the step changes, the terminal
follows the next step's agent; a finished task shows none. When the details
are at least 50rem wide (a 13" laptop with the sidebar and task list shown),
the agent moves beside them instead, each taking half the width, at the view's
full height, and only the details scroll. The terminal uses a smaller font
than panes, 80% of `[terminal] font-size` (at least 10px, unless panes use
less), so more columns fit.

While the terminal has focus, keys and the mouse wheel go to the agent as
in a pane, so the task list's keys don't apply; the prefix still works, and
`<prefix> + <prefix>` sends it to the agent. A click elsewhere in the view
gives the keys back. Under the actions, before you click in, the wheel over
the terminal or chat scrolls the task's details; beside them, it scrolls the
agent.

The terminal is one more client of the pane: it takes the pane's size if
it's the first, or once you type, paste, or click in it. While another
client has the size, **Fit to this screen** takes it. A task whose agents
run as chats shows the chat instead.

A report can be ready while an agent still needs your input. The task row
shows **Pending request**. Choose **Go to agent** to answer. **Accept** (`m`)
asks for confirmation while a request is open because accepting stops the agents.

Other actions:

| Action             | Does                                                                      |
| ------------------ | ------------------------------------------------------------------------- |
| Remind to report   | Asks the agent to report if it's done, as after an error has passed       |
| Dismiss            | Hides a wait for an answer or an agent error you know is nothing, until the agent works again; if it then stops again without reporting, the task asks again |
| Mark step done     | Ends the step without the agent's report                                  |
| Restart step       | Closes the step's pane and starts a new agent for it; a fix, the implementer's own review, a plan revision, or the planner's implementation is sent to it again |
| Retry              | Tries again after an error, or after you reopen a closed pull request or put back a missing repository or worktree |
| Create task from report | Opens [New task](#report-tasks) with the report as a dependency |
| Accept             | Delivers the report and cleans up the worktree. Asks before discarding work or stopping programs |
| Merge              | Asks the forge to merge at the commit last checked                       |
| Add review         | Adds a review stage after the others; see [Changing review stages](#changing-review-stages) |
| Fix checks         | Has the implementer fix the failed checks once more, or before the rest end |
| Resolve conflicts  | Has the implementer merge the base and resolve conflicts once more        |
| Cancel task        | Stops its agents and any auto-merge oodi turned on, keeping the rest; **Keep the workspace** hands its worktree, window, and branch back as a standalone [workspace](workspaces.md) |
| Back to draft      | Makes a blocked task, or one [queued](#limiting-active-tasks) before its setup, a draft again |
| Clean up           | Removes the worktree, discarding changes in it and stopping programs that run there, and its window. Asks first, listing the programs. After a merge, it also deletes the local and remote branch if the merged pull request includes all its commits. Otherwise it keeps the branch |
| Duplicate          | Saves a new draft like a finished task; see [Dependencies](#dependencies) |
| Delete             | Deletes a finished task and its report, including earlier versions         |

### Resolve conflicts

If the base branch moves again, `oodi task resolve-conflicts T12` asks the
implementer of task T12 to merge the base into the task branch once more.
The command leaves the task's merge mode alone. It doesn't ask the forge to
merge the pull request.

An [epic planner](epics.md#what-a-planner-may-do) with `--planner-starts`
can make this request when `oodi task list --epic E3` shows
`attention.reason` of `conflicts` for a task in its own open epic.
Check the last resolution before asking again. The pull request must
still be open, out of draft and conflicting. A pending merge, including
forge auto-merge or a queue entry, stays in your hands.

Over REST, send `{"type":"resolve_conflicts"}` to
`POST /api/tasks/12/action`. With MCP, call `task_action` with
`{"task_id":12,"action":"resolve_conflicts"}`. Each accepted request
starts one step and leaves the automatic limit in place.

### Trusting a repository

Agents ask before working in a folder they don't trust, since a repository's
settings can run commands. Claude Code, Codex, and Copilot CLI ask once per repository and
then trust its worktrees, so only a repository's first task stops to ask.
Antigravity CLI trusts single folders, and would ask in every task's new
worktree; oodi trusts the worktree for that session when Antigravity trusts
the repository or another of its worktrees, without saving it. Grok Build
trusts a repository's worktrees itself. oodi never
answers for you: a repository no agent has been told to trust, such as a new
clone, still asks once. In [team mode](../configuration/access.md#tasks-and-epics),
a member's task agents also trust a worktree whose repository the server's
account trusts.

## Report tasks

Use a report for an investigation, audit or comparison. Agents can run
experiments in a worktree. oodi keeps the Markdown report with the task
and skips commits, pushes, pull requests and checks.

In **New task**, choose **Report** under **Outcome**. Choose a researcher
and any reviews. With **Reviewer revises**, the reviewer updates the full
report. With **Researcher revises**, findings go back to the researcher
for a **Revise** step.

Open the task to read the latest version. On a computer, click **Report**
or press `u` to collapse or expand it. Accepted reports start collapsed.
Your choice holds while you stay on the task, even through revisions or
acceptance. **Maximize report** (`Z`) works even when collapsed. Press
`Esc` or choose **Close** to return. **Copy Markdown** copies the source
in either view.

Expand earlier steps to compare versions. Choose **Add review**
to request another pass, or **Accept** (`m`) to finish and remove the
worktree. If cleanup would discard work or stop programs, review the
warning and choose **Back** to save your work or **Discard and accept**
to proceed. The accepted report stays available until you delete the task.
oodi can also [accept it for you](#accepting-automatically).

To act on the findings, choose **Create task from report** (`N`) on a
ready or accepted report. The new task starts with **Pull request** as
its outcome, the same repository and base branch, and the same epic if
it's still open. Write a title and description. The report is already a
dependency, so each agent gets the command to read it. If you start the
task before accepting the report, it waits for acceptance.

If you already have an [unfinished task](index.md#creating-tasks-epics-and-workspaces),
choose whether to use the report for it, or **Discard** it to start from the
report.

```sh
id=$(oodi task create 'Compare startup times' 'Measure cold and warm starts.' --report --review codex)
oodi task wait "$id" --timeout 3600
oodi task show "$id" --report
```

The command prints only the latest complete Markdown. It fails if the
task has no report yet or delivers a pull request. Each new agent of a
dependent task gets the command and title for each accepted report it
directly depends on, whether or not the tasks belong to an epic. A review
that passes findings back to the researcher leaves the previous text in
place. Each revision includes the whole report, up to 65,536 bytes.
Use `oodi task add-review "$id" self` to send a ready report back for
another review. If you marked research done without a report, add a
review to write one or cancel the task. Acceptance requires report text.

When you're satisfied, run `oodi task accept "$id"`. This ends the task,
unblocks dependents and removes the workspace. Save changes and unique
commits elsewhere and stop other programs in the worktree first.
`oodi task accept "$id" --force` discards that work and stops those programs.
Cleaning up without accepting
counts as cancellation for dependencies. Deleting the task deletes its report.

`--report` also works with `task edit` and `task profile save`. It conflicts
with `--auto-merge` and `--auto-merge-unchecked`. REST and MCP take `"outcome": {"type":"report"}` or
`"outcome": {"type":"pull_request","merge":"manual"}` (the default).
For automatic merging use `"merge":"auto"` inside the pull request outcome, or
`"merge":"auto_unchecked"` to merge without waiting for checks.
Accept with `{"type":"accept"}` on the task action endpoint or
`{"action":"accept","task_id":12}` on the `task_action` tool. Both take
an optional `force` boolean. Task agents and epic planners cannot accept
reports or change how a started task's report is accepted.

### Accepting automatically

With **Accept once the work is done** under **Acceptance** in the form, oodi
accepts the report itself after the last step and review. Dependents start,
and an [epic's planner](epics.md) hears of the task, without waiting for you,
for example overnight. You get one notification, which opens the task with its
report. By default you accept reports yourself.

oodi waits while one of the task's agents has a request for you, and accepts
once you've answered. It doesn't accept a task without a report, or while
automation is [paused after a restore](../configuration/backup.md#restore).

oodi never discards work to accept a report, so the agents are told to leave
the worktree clean. If it still has uncommitted changes, unique commits or
running programs, or is locked, the report stays ready and the task needs you,
with the reasons. oodi doesn't try again by itself. Resolve them and choose
**Accept** or **Retry**, choose **Accept** and discard the work, or
cancel the task. You can also add a review, after which oodi tries again.

To switch a started task, use the **Acceptance** row of its details or run
`oodi task set-accept ID auto|manual`. Edit a draft to change its setting.

On the command line, add `--auto-accept` to `--report` with `task create`,
`task edit` or `task profile save`. REST and MCP take
`"outcome": {"type":"report","accept":"auto"}`, and the `set_accept` action
with `accept` (`auto` or `manual`) for a started task.

## Automation

Refer to tasks as `T17` in commits and pull requests. Forges interpret `#17`
as an issue or pull request. The CLI accepts `T17`, `t17`, or `17` for any
task number, including dependencies. Commands that print a new task number
print just `17` for scripts. JSON IDs stay numeric.

Scripts and agents can create tasks and follow them:

```sh
id=$(oodi task create 'Fix the login timeout' --review codex <<'EOF'
Sessions expire after 5 minutes instead of 30. Find out why and fix it.
EOF
)
oodi task wait "$id" --timeout 3600   # until it needs you, is ready, or is finished
oodi task show "$id"
```

`oodi task create` prints the task's number. The description comes from
stdin or a second argument. `--repo` is the current directory by default, and
`--base`, `--auto-merge`, `--auto-merge-unchecked`, `--auto-accept`, `--planner-questions`,
`--implementer-questions`,
`--reviewer-questions`, `--interface`, and `--permissions` are the form's
other fields. `--permissions` also works with `--profile`, overriding the
profile's mode.

| Flag                                            | Sets                                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `--plan AGENT[,model=M][,effort=E]`             | Plan first, with this planner                                                                                  |
| `--plan-review AGENT[,model=M][,effort=E][,reviser=R]` | A review of the plan. `reviser` is `reviewer` (the default) or `planner`                               |
| `--implementer AGENT[,model=M][,effort=E]`      | The implementer: `claude` (the default), `codex`, `agy`, `grok`, `opencode`, or `copilot`; or `planner`, for the planner to implement its plan |
| `--review AGENT[,model=M][,effort=E][,fixer=F]` | A review stage; repeat it for more. `fixer` is `reviewer` (the default) or `implementer`. No stages by default |
| `--review self`                                 | A stage where the implementer reviews its own work                                                             |

`--draft` saves a [draft](#drafts) instead, which `oodi task start` starts:

```sh
id=$(oodi task create 'Fix the login timeout' --profile thorough --draft <<'EOF'
Sessions expire after 5 minutes instead of 30.
EOF
)
oodi task edit "$id" 'Fix the session timeout' 'Sessions expire too soon.' --profile thorough
oodi task start "$id"
```

`oodi task edit` replaces a draft's title, description, and settings with
the same arguments `create` takes; without `--repo`, the draft keeps its
repository.

`--after TASK` makes a task wait for another until it is merged or its report accepted, and is
repeatable; `--after TASK:unblock` lets it start anyway if that task is
canceled. `oodi task deps ID TASK…` replaces a draft's or blocked task's
[dependencies](#dependencies) (none clears them), `oodi task back-to-draft`
turns a blocked task, or one queued before its setup, back into a draft, and `oodi task duplicate ID` saves a
new draft like a finished task and prints its number:

```sh
first=$(oodi task create 'Add the settings API' --draft)
oodi task create 'Use the settings API in the UI' --after "$first" --after T12:unblock
oodi task deps T14 "$first"
```

`--epic E3` makes the task part of an [epic](epics.md), whose docs its
agents' prompts quote; `oodi task set-epic ID E3` moves a task into an epic
at any time, and `none` takes it out. `oodi task list --epic E3` lists one
epic's tasks.

| Shell                                    | MCP tool        | REST                          | Does                                          |
| ---------------------------------------- | --------------- | ----------------------------- | --------------------------------------------- |
| `oodi task create`                      | `create_task`   | `POST /api/tasks`             | Creates a task, or a draft with `draft`       |
| `oodi task edit`                        | `task_action`   | `POST /api/tasks/<id>/action` | Replaces a draft's request (`update_draft`)   |
| `oodi task start`                       | `task_action`   | `POST /api/tasks/<id>/action` | Starts a draft (`start`)                      |
| `oodi task deps`                        | `task_action`   | `POST /api/tasks/<id>/action` | Replaces dependencies (`set_dependencies`)    |
| `oodi task set-epic`                    | `task_action`   | `POST /api/tasks/<id>/action` | Joins or leaves an epic (`set_epic`)          |
| `oodi task duplicate`                   | `task_action`   | `POST /api/tasks/<id>/action` | Saves a draft like a finished task (`duplicate`) |
| `oodi task list`                        | `list_tasks`    | `GET /api/tasks`              | Lists tasks, without descriptions and reports |
| `oodi task show`                        | `get_task`      | `GET /api/tasks/<id>`         | Returns one with everything                   |
| `oodi task wait`                        | `wait_for_task` | `GET /api/tasks/<id>/wait`    | Waits until the task is in one of some states |
| `oodi task cancel`, `retry`, `merge`, … | `task_action`   | `POST /api/tasks/<id>/action` | Does what the task's buttons do               |
| `oodi task add-review`, `remove-review` | `task_action`   | `POST /api/tasks/<id>/action` | Changes review stages that haven't started    |
| `oodi task switch-provider`             | `task_action`   | `POST /api/tasks/<id>/action` | [Switches providers](#switch-providers) during a usage hold |
| `oodi task profile list`                | `list_task_profiles`  | `GET /api/task-profiles`        | Lists [profiles](#profiles)         |
| `oodi task profile show`                |                      | `GET /api/task-profiles/<name>` | Returns one                         |
| `oodi task profile save`                | `save_task_profile`   | `POST /api/task-profiles`       | Saves one, replacing its namesake   |
| `oodi task profile delete`              | `delete_task_profile` | `DELETE /api/task-profiles/<name>` | Deletes one                      |

When a pipe's reader closes early, as in `oodi task list | head -c 1`,
`oodi task` (including `task profile`) and `oodi epic` exit 141 quietly
if they hit a broken pipe. Other errors writing or flushing stdout exit 1
with a message on stderr.

The server may already have applied a change when printing its reply
fails. Check `oodi task list` or `oodi task show` before repeating a
command such as `create`, `duplicate`, or `report`.

A listed task has a `state`:

| State       | The task                                                                          |
| ----------- | --------------------------------------------------------------------------------- |
| `draft`     | Is a draft, waiting for someone to start it                                       |
| `blocked`   | Is started and waits for its dependencies to be met                            |
| `queued`    | Waits for a [task slot](#limiting-active-tasks)                                 |
| `running`   | Is setting up, being worked on, merging, or having its report accepted automatically |
| `attention` | Waits for you. Its `attention` says [why](#when-a-task-needs-you) and names the pane |
| `ready`     | Agent steps are done and the task waits for acceptance, manual merge or cleanup             |
| `finished`  | Has been cleaned up or canceled                                             |

A `queued` task's `queued` says since when it waits and, if it goes back to
work, its `recovery` (`failed_checks`, `conflicts`, or `review`), and
`queue_position` its place in line. With a limit, `slots` has the number of
`active` tasks and the `limit`; otherwise it is null.

Waiting ends on `attention`, `ready`, or `finished` unless you name others
(`--state`, `states`), and after 10 minutes by default, an hour at most. The
command exits 2 only after printing a timeout result successfully.
Waiting on a draft returns at once, in state
`draft`. A nudged task keeps its `attention` until the
agent works again.

Actions are `cancel`, `retry`, `restart-step`, `mark-done`, `nudge` (remind to
report), `dismiss` (a wait for an answer or an agent error), `fix-checks`, `resolve-conflicts`, `accept`, `set-accept`, `merge`, `set-merge`, `clean-up`,
`delete` (of a finished task or a draft; an epic's planner may delete only
[unstarted drafts it created](epics.md#deleting-its-drafts)), `duplicate` (of a finished task),
`back_to_draft` (of a blocked task, or one queued before its setup), `set_dependencies` (of a draft or
blocked task), and, for drafts, `start` and `update_draft`. Over REST the body is `{"type": "cancel"}`, with underscores
(`restart_step`); `mark_done` takes a `summary`, `set_merge` a `merge`
(`auto` or `manual`), `set_dependencies` a `dependencies` list as
`POST /api/tasks` takes it (`[{"task": 3, "on_cancel": "unblock"}]`;
`on_cancel` defaults to `cancel`), `update_draft` a `request` with the
fields `POST /api/tasks` takes, without `draft` and `dependencies`, and an
optional `epic` to move the draft into (`null` takes it out; without it, the
draft stays in its epic), and `set_epic` an `epic` (MCP: `epic_id`).
`cancel` takes `keep_workspace` (`oodi task cancel --keep-workspace`),
which leaves its workspace as a standalone one, its shell and first agent
open. `duplicate` replies with the new draft. REST and MCP also accept an optional
`request` with `start` to apply edits and start the draft together. For
`clean_up`, oodi deletes the local and remote branch after a merge only
when it can verify that the merged pull request includes the branch’s commits.
For unmerged and canceled tasks, REST takes `keep_branch`. The CLI and MCP
keep the local branch unless you pass `--delete-branch` or `delete_branch`.
They stop any
program in the worktree without asking. Over REST, pass the list from
`GET /api/tasks/12/programs` as `programs` to have the cleanup refused, with the
current list, if it would stop any other. That list shows whole commands,
which may hold secrets.

`oodi task add-review ID AGENT…` adds a stage per argument, in `--review`'s
syntax, and `oodi task remove-review ID STAGE` removes a stage by its number,
from 1. Over REST and MCP, `add_stages` takes `stages` as in a new task, and
`remove_stage` takes the stage's index from 0 (`index`, or the tool's
`stage_index`), as steps' `stage` gives it. Pass the stage list as
`expected_stages` to reject the removal if the list changed after you read it.

### Tasks can't create tasks

A task's agents can't create more tasks, so one can't multiply. oodi refuses
to create or start a task, or change a blocked task's dependencies, from a
pane of an unfinished task: those its agents
run in, any other in its window, and any in its worktree. They can create
drafts, which run nothing until you start them, and which join their task's
epic if it has one. They can't switch providers, request conflict resolution,
edit, delete, cancel or move tasks, or promote a workspace. The CLI names its pane, and
for other local connections, such as from an MCP client or `curl`, oodi
looks up the connecting process when the operating system can identify it.
Agents in panes share your access token, so a request forwarded through
another process may have no pane to identify. To create a task yourself
while in a task's window, use the **Tasks** page or another window.

## Configuration

```toml
[tasks]
clone-dir = "~/src"                           # where URLs are cloned
merge-method = "squash"                       # "squash", "merge", or "rebase"
permissions = "auto"                          # "ask", "accept-edits", "auto", or "bypass"
claude-args = []                              # each agent's extra arguments
codex-args = []
agy-args = []
grok-args = []
trust-worktrees = true                        # see Trusting a repository
fix-checks = 3                                # rounds of fixing failed checks; 0 is off
max-active = 0                                # tasks at work at once; 0 is no limit
interface = "chat"                            # "chat" or "tui" (terminals) for new tasks
```

The values shown are the defaults. `permissions` is the [approval
mode](#approval-mode) of tasks that don't choose one. The agent arguments
come before the approval mode's flags, the model, effort, and prompt, and
can't set the approval mode themselves.

oodi automatically tracks [usage](usage.md) for tasks that run Claude Code,
Codex, Antigravity CLI, Grok Build, OpenCode, or GitHub Copilot CLI. It launches each agent with the same
telemetry settings as its `oodi <agent>` wrapper.

For GitLab, `merge-method = "rebase"` requires a project that allows
fast-forward merges without squashing. GitLab can fast-forward the checked
commit when the branch is up to date, or rebase on the server if that project
option is enabled.
