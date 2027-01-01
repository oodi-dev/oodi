---
title: "Epics"
sidebar:
  order: 4
---

An epic groups [tasks](tasks.md) that work toward one outcome, such as a
feature split into several pull requests. Its tasks share a folder of
Markdown docs: the goal, the design, decisions made along the way, and a log
of what each finished task did. Every prompt oodi gives the tasks' agents
quotes those docs, so an agent starting the third task knows what the first
two decided without you repeating it.

## Creating an epic

```sh
epic=$(oodi epic create 'Search' --repo ~/src/app <<'EOF'
Add full-text search to the app: an index, an API, and a search page.
EOF
)
oodi task create 'Build the search index' --epic "$epic" --draft
oodi task create 'Add the search API' --epic "$epic" --after T12 --draft
oodi epic start-all "$epic"
```

`oodi epic create` prints the epic's number, such as `E3`. Commands take it
with or without its letter. The description, from stdin or a second
argument, becomes the folder's `index.md`.

A task joins an epic with `--epic` when it's created, or at any time with
`oodi task set-epic TASK E3` (`none` takes it out). Its next step's prompt
follows. A draft created in a task's pane, as an agent may do, joins that
task's epic, and one created by an epic's [planner](#the-planner) joins its
epic. A closed epic takes no tasks.

## The Epics page

The Epics page (**Epics** in the [side nav](index.md#side-nav-and-pages), `/epics`) lists
epics, one row each: where it stands, its tasks counted by phase ("2
merged, 1 running, 1 draft"), its planner, and the estimated tokens of its
included docs. A task with a pull request counts as ready only once it can
be merged (checks passed, no conflicts, not a draft) or is merging; until
then it counts as running. A report counts as ready until you accept it.
Progress lists accepted reports separately from merged pull requests.
Cleaning up a report without accepting it counts as cancellation.

The list has two sections, **Open** and **Closed**; click
**Closed** to collapse it, which the browser tab remembers. The filter
matches titles and numbers (`E3`), and shows matching closed epics even
when collapsed, as does a closed epic you open from a link. Up and Down (or `j` and `k`) move through the shown
epics. The page remembers the epic you last selected.

**New epic** in the page's header, `n`, or the unbound `new-epic` action opens the
[New dialog](index.md#creating-tasks-epics-and-workspaces) on its **Epic**
form, which asks for a title, the goal, which becomes `index.md`, and an optional primary repository. Once a repository is given, **Start a planner** starts the
epic's [planner](#the-planner) there, and **Planner may start tasks** lets
it start tasks, add reviews, switch providers during usage holds and request
another conflict resolution. The **Task** form's **Epic** menu puts a
task in any open epic; it starts with the epic whose page you opened it
from.

The Tasks page lists tasks with an `E3` badge for their epic, which opens the
epic on the Epics page, and its filter matches `E3` too. When an epic in the
list needs you, its count opens **Needs you** with just its tasks and its
planner's request. Use Back and Forward to revisit a filtered list.
Each time you return, the browser tab restores your filter and puts focus
back on the link or, if the link disappeared, its row. Reloading clears
these saved positions.

Select an epic to show its page (`/epics/3`):

- **Header**: its state, progress, and the included docs' tokens, with a
  warning badge past `[epics] context-warn-tokens` and a red one past twice
  it, since every agent of every task pays for them. **Start
  all**, **Cancel all**, **Close**, **Reopen**, and **Delete** act on the
  group. If a started task is unfinished, **Close** requires you to agree
  to cancel all unfinished tasks, including drafts. With only drafts left,
  you can keep them. If the affected tasks change, open **Close** again
  to review the new counts. The action group explains what still needs
  to happen before you can delete the epic. Moving its docs to the trash can
  take a while: the epic and its row show **Deleting…** until the server
  answers. If it refuses, the epic stays and you can try again.
- On an open epic, **New task** opens the form with this epic chosen from
  any tab.
- **Planner**: where the planner works, with links to its workspace and
  pane, whether its agent is running, and whether it may start tasks.
  Without one, **Start planner** starts it in the epic's primary
  repository, asking for one if the epic has none. **Go to pane** shows the
  planner in its window, or **Go to window** its workspace's window once its
  pane is gone. When its agent is gone, **Start new agent** starts another
  in its workspace. A refused start shows why. A closed epic starts none.
  While the planner runs, its chat or terminal shows under this section, to
  answer or steer it there, as a
  [task's agent](tasks.md#when-a-task-needs-you) does: beside the details,
  at the view's full height, when they are at least 50rem wide. While it
  has focus, keys go to the planner; `<prefix> + <prefix>` sends the prefix
  to it.
- **Tasks**: the epic's tasks, in the Tasks page's [groups](tasks.md)
  (Needs you, Ready to merge, …, Drafts, Finished), oldest first within each, the
  order a planner creates them in. Click a task to open it on the Tasks page.
  Click or tap a group heading to hide its rows and keep the live count.
  Groups start expanded. This browser tab remembers your choices separately
  for each epic and the Tasks page. Start all, Cancel all and Close still
  include hidden tasks.
- **Docs**: the docs in the order prompts quote them, those included in full
  apart from those by reference, each with its tokens and an **Included**
  switch. **New doc** creates one and commits it, refused for a path Git
  ignores. **Compact** on a doc, or **Compact all** for the included ones,
  starts a [compaction](#compacting-docs). Click a doc's name to edit it right
  there, in the [native editor](../features/native-editor.md). Quick open
  (`Cmd+P`, `Ctrl+P` elsewhere, or from the command palette) finds the
  epic's other docs. **Close**, `:q`
  in Vim mode, or `Esc` twice closes the editor; **Go to window** shows it
  over the epic's [docs window](#the-epics-session).
  Several people and agents can edit a doc at once.
- **History**: the commits of the folder's current branch, newest first.
  Click one for its diff; **Revert** undoes it with a new commit, refused
  when later edits changed the same lines. New doc and Revert wait for you
  to finish or abort a Git operation you started in the folder, such as a
  merge.
- **Compaction**: while a [compaction](#compacting-docs) is under way, its
  progress and then its diff, to accept or discard.

A task's details link its epic and show the tokens its current step's
prompt quoted when it launched; a finished task shows its last step's.

Phones have [a page of their own](../features/remote-access.mdx#on-a-phone-or-tablet) for an epic.

### Keys

The Epics page works from the keyboard, as the
[other pages](index.md#keys) do: keys
without the prefix, while the page has focus rather than a text field, the
planner's terminal or chat, or the docs editor. The footer lists the keys
that apply right now, and deleting or canceling asks first, answered with
`y` or `n`.

In the list:

| Key | Action |
| --- | --- |
| `Up`/`Down`, `j`/`k` | Select an epic |
| `Enter` | Open the selected epic |
| `Left`/`Right` | Move between the epic and its **needs you** count; `Enter` follows it |
| `n` | New epic |
| `/` | Filter the list |
| `Down`, `Enter`, `Tab` in the filter | Go to the matching epics, keeping the filter |
| `Esc` | Clear the filter (in the empty filter, go to the list); on narrow screens, go back to the list |
| `v` | Show or hide closed epics |
| `Tab`/`Shift+Tab` | Move between the list, the epic, and its sections |

On the selected epic, from the list or its page:

| Key | Action |
| --- | --- |
| `s` | Start all of the epic's drafts |
| `c` | Cancel all of its unfinished tasks (asks first) |
| `x` | Close the epic (asks first), or reopen it |
| `d` | Delete the epic (asks first) |
| `p` | Open the dialog to start a planner or a new agent |
| `r` | Open the dialog to retry a failed planner setup |
| `g` | Go to the planner's pane, or its workspace's window without one |
| `o` | Open the planner's agent in its window, while the page shows it |
| `h` | Show the planner's chat, when its terminal shows instead |
| `=` | Fit the planner's terminal to this screen, when another viewer set its size |

On the epic's page:

| Key | Action |
| --- | --- |
| `1`–`4` | Go to its Tasks, Docs, History, or Compaction section (Compaction while one is under way) |
| `Tab`/`Shift+Tab` | Go to the next or previous section; from the epic's controls, Tab enters the section shown. Tab after the last goes on to the next page |
| `Esc` | Go back to the list; on narrow screens, to the list of epics |

In its Tasks section, whose keys win over the page's:

| Key | Action |
| --- | --- |
| `Up`/`Down`, `j`/`k` | Select a visible task |
| `Shift+Up`/`Shift+Down` | Focus the current group heading, then move between headings |
| `Enter` or `Space` on a heading | Collapse or expand that group |
| `Enter` | Open the selected task on the Tasks page |
| `n` | New task in this epic |

In its Docs section:

| Key | Action |
| --- | --- |
| `Up`/`Down`, `j`/`k` | Select a doc |
| `Enter` | Open the selected doc in the editor on the page; hiding the editor brings you back to it |
| `n` | New doc |
| `i` | Include the selected doc, or list it by reference |
| `z` | Compact the selected doc |
| `Z` | Compact every included doc (asks first) |

In its History section:

| Key | Action |
| --- | --- |
| `Up`/`Down`, `j`/`k` | Select a commit |
| `Enter` | Show or hide the selected commit's diff |
| `R` | Revert the selected commit (asks first) |

In its Compaction section, each while its button is offered:

| Key | Action |
| --- | --- |
| `a` | Accept the compaction |
| `d` | Discard it (asks first) |
| `Up`/`Down`, `j`/`k` | Select a conflicting doc |
| `Left`/`Right` | Keep the current doc, or use the compacted one, for the selected conflict |
| `o` | Open the compaction's agent in its window |

While a doc is open in the editor on the page, the editor takes the keys.
With focus on its **Go to window** or **Close** button, these take the
place of the epic's `Esc` and `g`:

| Key | Action |
| --- | --- |
| `g` | Go to the docs window, with the editor over it |
| `Esc` | Close the editor |

## The docs folder

`oodi epic docs E3` prints the folder's path, in oodi's state directory
(`~/.local/state/oodi/epics/3`). It starts with:

| File       | Holds                                                         |
| ---------- | ------------------------------------------------------------- |
| `index.md` | The epic's title and description: its goal                    |
| `log.md`   | An entry for each finished task, which oodi adds              |

Add any other Markdown files, in subfolders too. You and the tasks' agents
edit them freely, and agents are told to record their decisions there.
Claude Code, Codex, Antigravity, Copilot CLI, and terminal sessions of Grok Build get
the folder as an added directory. For OpenCode chats and terminals, oodi
allows access to the folder and its subfolders while respecting explicit
permission rules. Edits still follow the edit policy. Grok Build chats
access the folder according to their [approval mode](tasks.md#approval-mode).
If a task joins or changes epics while an agent works on it, the next step
that would go to that agent starts a new one with access instead.

The folder is a Git repository. oodi commits edits after 10 seconds without
changes, and when a step starts, as `oodi`, so each step's agent sees a
fixed version and its history shows who changed what. The epic's page shows
that history, or run `git log` in the folder.

When a task finishes, oodi adds its number, title, and outcome to `log.md`.
Entries start with `## T17` and summaries list the tasks they cover, as in
`## Summary of T17, T18`. oodi updates older headings in a separate Git commit.
For a pull request, the entry includes the link and the implementer's
reports. For an accepted report, it gives a short preview and the command
`oodi task show ID --report` to read the full Markdown. oodi writes the entry
before a dependent task in this or another epic starts its next step.
If writing fails, oodi retries. Tasks in the same epic wait for the entry.
Tasks in other epics can start without it.

## What agents get

Each agent's first prompt quotes the epic after the task's description:

- the folder's path;
- every included doc in full, starting with `index.md`, then the docs it
  links to, depth first, then the rest by name;
- the docs listed by reference, by path and first line, for the agent to
  read when it needs them (`log.md` by its number of entries, and whether
  it holds a compaction's summary, as its first line is just the oldest
  entry's heading);
- log entries for direct pull request dependencies in any epic, in the
  order you listed them. Entries from other epics name the source epic.
  Including this epic's `log.md` in full skips only entries already in it;
- commands to read accepted reports from direct dependencies, even
  those outside the epic;
- the epic's other tasks, with their state and pull request. A task in
  progress names its current step ("implementing", "fixing failed
  checks"), a task whose pull request is out names what it waits on
  ("checks running", "resolving merge conflicts", "ready to merge"), and
  one that needs you says why ("implementing, needs you: waiting for an
  answer").

If another epic compacted its log, the prompt includes its summary for
tasks that lost their individual entries. If the epic was deleted or its
log is unreadable, the prompt names the task without quoting its entry.

After a restart, a step quotes the same commits of the docs and log
entries it started with. A follow-up to an agent (a fix, a review's
findings) carries only what changed in the docs since that agent's last
prompt, as a diff, or the changed files' names when the diff is long.
If a `log.md` listed by reference grew, the follow-up gives its new count
without its new entries. Follow-ups skip other epics' logs.

Docs are included in full by default. New epics list `log.md` by reference,
though: it only grows, what merged is in the code, and decisions belong in
the design docs, so a task gets only its dependencies' entries, and the
[planner](#hearing-about-tasks) each entry as it's logged. Epics created
before oodi did this keep their setting. Include the log in full with its
**Included** switch or `oodi epic include E3 log.md`; it then holds those
entries, which aren't quoted twice, and follow-ups get its new entries as a
diff. List a long doc by reference to keep prompts short:

```sh
oodi epic reference E3 specs/api.md
oodi epic include E3 specs/api.md
oodi epic context E3   # the context a new agent gets now, and its size
```

oodi estimates each doc's tokens (about four bytes each). Past `[epics]
context-warn-tokens` for the included docs, `oodi epic context` and the
task's details warn, and the details turn red past twice it; 0 turns this
off. A prompt too long for a command line is written to the
folder's `.prompts/`, which Git ignores, and the agent is told to read it.

## Compacting docs

Docs grow as tasks finish and decisions pile up, and every agent pays for
every included token. Compacting has an agent rewrite them shorter, and you
review the result before anything changes.

**Compact** on a doc in the Docs tab compacts that doc; **Compact all**
compacts every included doc, including ones people wrote, since you review
each change. oodi commits pending edits, makes a Git worktree of the folder
on a branch `compact-N`, and runs the agent there as a chat, in a window of
the [epic's session](#the-epics-session) (**Open window** shows it). The agent keeps decisions
and their reasons, interfaces, open questions, and anything a later task
needs, and drops narration and what later decisions superseded. It replaces
`log.md`'s entries with one summary entry naming the tasks it covers, so a
dependent of one of those tasks is told to read the summary instead of
getting its entry. **Compact all**
covers `log.md` only while it's included in full.

Once its turn ends, oodi commits what it left, and the Compaction section shows
the diff with each doc's tokens before and after. Until you accept or discard it,
a badge marks the epic in the list and in its header:

- **Accept** merges the diff shown into the folder as one commit, keeping
  edits made meanwhile, and task entries added to `log.md` meanwhile follow
  the summary. If the agent changed anything since the diff was shown,
  Accept refuses and shows the new diff. If someone changed the same lines
  of a doc, Accept lists the conflicting docs with those edits; choose
  **Keep current** (the edits, without that doc's compaction) or **Use
  compacted** (dropping the edits) for each, then accept again, or discard
  and compact again. Choices count only for the edits shown: if the doc
  changes again, Accept shows the conflicts again.
- **Discard** deletes it.

If the agent changed a file it wasn't asked to compact, the review lists it
and Accept is refused: ask the agent to undo it, or discard.

Either way oodi stops the agent and closes its window, then removes its
worktree and branch. If that fails (its window is the server's last, say),
the Compaction section shows why and oodi keeps trying. Nothing reaches a prompt
before you accept, and **Revert** on the accepted commit brings every
original back. Ask the agent for more in its
chat before accepting; the diff follows once it's done. One compaction runs
at a time per epic. If oodi restarts while the agent works, the agent
resumes its session; if it stops, the Compaction section shows what it did, with
why.

```sh
oodi epic compact E3 log.md   # or every included doc without a doc
oodi epic accept E3           # --head COMMIT to pin what you reviewed; --current DOC or --compacted DOC for conflicts
oodi epic discard E3
```

The agent is `[epics] compact-agent`, else `[chat] default-agent`, in
`[tasks] permissions`'s approval mode, as it runs unattended. Accept and
Discard are refused from task and planner panes and from the compaction's
own pane, so only you apply what it did; agents may start one.

## The epic's session

Each epic gets a session of its own, **E3** for epic 3, where its
compactions open their windows. Its **docs** window, in the epic's folder,
holds the editor its page shows, so the files you open there show over that
window too, and the other browser tabs see the same ones. oodi creates
this system session when you first need it.

Closing the epic removes the session unless a program is running in any
window, a popup is open, a pane holds output saved by `--keep-open`,
or the native editor has unsaved changes in the epic's folder.
Opening a closed epic's doc creates the session again.
At the next start or upgrade, oodi removes closed epics' sessions if the
same checks pass. Deleting an epic always removes its session and every
window in it.

**Go to** lists system sessions last, marked **system**.
`<prefix> + (` and `<prefix> + )` skip them. Open one from **Go to** or
with **Open window**. Its session menu leaves out **Rename**.

Use it like any session: add, split, close, and rearrange windows and panes,
or kill it, and oodi makes it again next time; the same goes for the docs
window, which oodi knows by a tag rather than its name, so you may rename it.
Close its docs pane and keep a split, and oodi adds a new docs pane beside
the split; the editor always works in the epic's folder, wherever the docs
pane's shell goes.
Only renaming the session is refused,
since oodi finds the session by its owner and names it. If a session of
yours already has its name, oodi picks another, such as `E3-2`, and
leaves yours alone.

## The planner

Splitting the goal into tasks can be an agent's job too. An epic's planner
is an agent in a [workspace](workspaces.md) of the epic's repository that
writes the design into the docs, creates the tasks, and keeps both current
as tasks finish. You talk to it like any agent, in its pane.

```sh
oodi epic create 'Search' --repo ~/src/app --planner --agent codex --effort high <<'EOF'
Add full-text search to the app: an index, an API, and a search page.
EOF
oodi epic planner E3 start            # for an epic created without one
oodi epic create 'Search' --from-workspace W12
```

In the app, the New epic form's **Start a planner** and the epic
page's **Start planner** do the same as `--planner` and `oodi epic planner
E3 start`. Check **Start a planner** to choose its agent, model, and effort.
On the epic page, **Start planner**, **Start new agent**, and **Retry setup**
open a dialog with the saved agent, model, effort, and **Planner may start
tasks** setting. If the epic needs a primary repository, enter it here.
A new agent or a setup retry uses the workspace shown in the dialog.

Choose **Default** for model or effort to use the CLI's default again.
Submit with the action button or `Cmd+Enter` (`Ctrl+Enter` on Windows and
Linux). If oodi refuses the start, you can correct the form and try again.

On the command line, use `--agent`, `--model`, and `--effort` with
`epic create --planner` or `epic planner E3 start`. For example, once the
previous planner has stopped, run
`oodi epic planner E3 start --agent claude --model opus --effort high`.
Giving any of these flags replaces the whole selection. Omit all three to
reuse it. The default agent comes from `[epics] agent`, then
`[chat] default-agent`. The CLI supplies its own defaults for model and effort.

`--planner` sets up a workspace in the epic's repository, owned by the epic,
and starts the planner there with the epic's context and its job as its
prompt. Its branch is named after the epic, `epic-3-planner` for E3 (`-2`
and so on if that exists), so its worktree is `<repo>-epic-3-planner` by
default. Cleaning up the workspace deletes it. [Configuration](#configuration)
sets whether the planner runs as a chat or in a terminal.

`--from-workspace` makes a [standalone workspace](workspaces.md) the
planner's and its repository the epic's. It keeps its branch. The epic
saves the existing agent's settings, so omit all three flags. Its
agent keeps its conversation, so the research or design you did there
carries over, and gets the planner's job once it's idle. If no agent oodi can prompt runs there, a
new planner starts: in the workspace's shell if it's idle with nothing typed
there, else in a new pane beside it, so nothing running or typed gets run.

### What a planner may do

A planner works only in its own epic, and leaves anything that can lose work
to you:

| A planner may                                  | It can't                                     |
| ---------------------------------------------- | -------------------------------------------- |
| Create drafts in its epic                      | Create tasks in another epic, or outside one |
| Edit its epic's drafts and their dependencies  | Cancel or move tasks                         |
| [Delete unstarted drafts it created](#deleting-its-drafts) | Delete any other task            |
| Turn its epic's unstarted tasks back into drafts | Change another epic, or start a planner      |
| Include and reference docs, and close its epic | Cancel the epic's tasks, force its close, or delete it |
| Start tasks, only with `--planner-starts`      | Promote a workspace to a task                |
| Add reviews after launch, only with `--planner-starts` | Remove reviews or merge tasks          |
| [Switch providers](tasks.md#switch-providers) on a usage hold with `--planner-starts` | Restart a healthy step |
| [Request another conflict resolution](tasks.md#resolve-conflicts) with `--planner-starts` | Change merge settings, accept reports, or change how they're accepted |
| Start [compacting](#compacting-docs) its docs  | Accept or discard a compaction               |

Without `--planner-starts`, its tasks wait as drafts for you to review and
start (`oodi epic start-all E3`). The planner can still choose reviewers in
a draft. With the permission, it can also run `oodi task add-review T12 codex`
to [append a review](tasks.md#changing-review-stages) once task T12 is underway.
It can also [switch providers](tasks.md#switch-providers) when a usage
limit holds a launch or pauses a task chat. When a task needs help with
conflicts, `oodi task resolve-conflicts T12` asks the implementer of task T12
to try once more. These actions work only in the planner's own open epic.
In team mode the planner, epic and task must have the same owner.

oodi checks again when it applies the action. Moving the task out of the epic,
closing the epic, revoking the permission or finishing the task prevents
the change. [Task agents](tasks.md#tasks-cant-create-tasks) have their own
rules.

#### Deleting its drafts

When a planner consolidates its plan, it can delete the drafts it no longer
needs with `oodi task delete T12`. This doesn't need `--planner-starts`. oodi
allows it only if:

- That planner created the draft. A new planner can't delete its
  predecessor's drafts.
- The task never ran. A blocked or queued task turned back into a draft is fine.
- No user has edited the draft or its dependencies, or moved it to or from an
  epic. Once you have, only you can delete it, even if the planner edits it later.
- No other task depends on it, since deleting it could cancel that task. The
  planner can change those dependencies first.

Otherwise oodi tells the planner why and suggests asking you. Drafts created
before this feature count as yours.

### Hearing about tasks

When a task in the epic finishes, oodi sends the planner its `log.md`
entry, as committed, and the epic's tasks, asking it to update the docs and
the plan. Tasks that finish while oodi waits arrive together.

A chat planner can hear the news between turns even while a background
command watches CI. A running turn, an open question or permission request,
or a usage limit pause holds the news back. A terminal planner must be idle.

oodi waits for 10 seconds without input and checks again before sending.
It won't paste over an unsent terminal draft. Set
`[epics] notify-planner = false` to turn off these updates.

### Its workspace

The Workspaces page lists planners' workspaces in a group of their own, with
the epic's number. Closing the epic cleans the workspace up, after the same
checks as `oodi workspace rm`: uncommitted changes, unpushed commits, or
programs running there (but the planner) refuse the close, and `oodi epic
close E3 --force` cleans up anyway. A refused close changes nothing, not
even with `--cancel-tasks`. If removing the workspace fails after the epic
closed, retry with `oodi epic close E3`. On the Epics page, choose **Reopen**
and then **Close** to retry cleanup. Until then the planner keeps its limits.
A reopened epic can start a new planner.
Its workspace can't be cleaned up on its own while the epic is open, nor
promoted to a task, nor retried once the epic closed.

## Lifecycle

An epic is **open** while a task in it is unfinished (a draft, blocked,
queued, running, or ready), **idle** once all its tasks are finished, and **closed**
once you close it.

An epic can close with drafts left: work you parked for later doesn't have
to be canceled. They stay drafts in the closed epic, and you can still edit
them, but starting one is refused until you reopen the epic. Deleting an
epic is still refused while it has drafts, since its tasks would leave it.

| Shell                       | Does                                                              |
| --------------------------- | ----------------------------------------------------------------- |
| `oodi epic start-all E3`   | Starts every draft; dependencies still hold                       |
| `oodi epic cancel-all E3`  | Cancels every unfinished task, drafts too                         |
| `oodi epic close E3`       | Closes it, keeping its docs and drafts. Refused while a started task is unfinished |
| `oodi epic close E3 --cancel-tasks` | Cancels its unfinished tasks, drafts too, then closes it |
| `oodi epic close E3 --force` | Closes it, cleaning up its planner's workspace even if that would lose work |
| `oodi epic reopen E3`      | Opens it again, so its drafts can start                           |
| `oodi epic delete E3`      | Moves its folder to the trash and kills [its session](#the-epics-session); its tasks stay and leave it. Refused while a task, even a draft, is unfinished |

Starting, canceling, closing, and deleting are refused from the panes of an
unfinished task, as [creating tasks](tasks.md#tasks-cant-create-tasks) is.
Planners may close only their own epic ([above](#what-a-planner-may-do)).

## Automation

| Shell                   | MCP tool       | REST                          | Does                                     |
| ----------------------- | -------------- | ----------------------------- | ---------------------------------------- |
| `oodi epic create`     | `create_epic`  | `POST /api/epics`             | Creates an epic and its folder           |
| `oodi epic list`       | `list_epics`   | `GET /api/epics`              | Lists epics with progress and docs       |
| `oodi epic show`       | `show_epic`    | `GET /api/epics/<id>`         | Returns one with its tasks               |
| `oodi epic context`    | `epic_context` | `GET /api/epics/<id>/context` | Returns the context prompts quote        |
| `oodi epic close`, …   | `close_epic`   | `POST /api/epics/<id>/action` | Closes, reopens, deletes, starts, cancels |
| `oodi epic compact`    | `compact_epic` | `POST /api/epics/<id>/action` | Starts a compaction                      |
| `oodi epic accept`, `discard` |         | `POST /api/epics/<id>/action` | Accepts or discards it                   |
|                         |                | `GET /api/epics/<id>/compaction` | Returns it with its diff              |
|                         |                | `GET /api/epics/<id>/history` | Lists the folder's commits               |
|                         |                | `GET /api/epics/<id>/history/<commit>` | Returns a commit's diff         |
| `oodi epic planner E3 start` | `start_epic_planner` | `POST /api/epics/<id>/action` | Starts its planner           |
| `oodi task list --epic E3` |          | `GET /api/tasks?epic=3`       | Lists one epic's tasks                   |

`oodi epic context` writes the context without adding a newline, then
prints the token estimate and any warning on stderr. Like
[`oodi task`](tasks.md#automation), `oodi epic` exits 141 quietly on a
broken pipe and 1 with a message on other stdout errors. If printing the
reply to `create` or `compact` fails, check `oodi epic list` or
`oodi epic show` before retrying. The change may already have taken effect.

Actions over REST are `{"type": "close", "cancel_tasks": false, "force":
false}`, `reopen`, `delete`, `start_all`, `cancel_all`, `include`,
`reference`, and `new_doc` with a `doc`, `revert` with a `commit`,
`start_planner` with an optional `repo` and `planner_starts`, `compact` with
an optional `doc`, `accept` with the compaction's `number`, the `head`
reviewed, and for conflicts `resolutions` (`{"design.md": "current"}` or
`"compacted"`) with `current`, the compaction's `conflicts_at`, and
`discard` with its `number`. `POST /api/epics` and `create_epic` take
`planner`, `planner_starts`, and `from_workspace`; if the epic is created
but its planner doesn't start, the error's `X-Oodi-Epic` header gives the
epic's number. Epics, as tabs and `GET /api/epics` get them, carry
`planner_pane`, the pane their planner's agent runs in while it runs, and
`planner_agent`, the saved selection. Both creation with `planner: true`
and `start_planner` (MCP `start_epic_planner`) accept three optional strings.
Set `agent` to `claude`, `codex`, `agy`, `grok`, `opencode`, or `copilot` and pass `model` and
`effort` as separate fields. On start, giving any of the three replaces
the saved selection. Omit all three to reuse it. Blank model and effort
values count as omitted.
`POST /api/tasks` and `create_task` take `epic`, and the task action
`set_epic` takes `epic` (`null` leaves), as do `update_draft` and `start`,
which change it only if the rest succeeds.

## Configuration

```toml
[epics]
context-warn-tokens = 40000   # included docs' estimated tokens past which oodi warns; 0 is off
interface = "chat"            # the planner: "chat" or "terminal"; unset, as [tasks] interface says
agent = "claude"              # the planner's agent; unset, [chat] default-agent
notify-planner = true         # tell the planner when one of its epic's tasks finishes
compact-agent = "claude"      # the chat agent that compacts docs; unset, [chat] default-agent
```
