---
title: "Access tokens"
sidebar:
  order: 6
---

oodi requires an access token even on localhost. Enter it as the browser
password. The desktop app and CLI handle it automatically.

## Token files

Unless `OODI_AUTH_TOKEN` is set, oodi creates an owner-only `state.token`
beside the profile's `state.json` and prints its path at startup.

| Server                 | Default token file                      |
| ---------------------- | --------------------------------------- |
| `oodi`                | `~/.local/state/oodi/state.token`      |
| `oodi --profile NAME` | `~/.local/state/oodi/NAME/state.token` |

On Windows, `%LOCALAPPDATA%` replaces `~/.local/state`. If `XDG_STATE_HOME` is
set, it replaces either. A background service uses the same files, so you can
read its token without reading service logs.

## Rotating the token

To rotate a generated token, stop the server, delete its token file, and start
it again. Alternatively, start the server with `OODI_AUTH_TOKEN` set to at least
4 ASCII letters, digits, `-`, or `_`; this overrides the token file.

:::caution
The token gives full control of your shells and access to your files. Never
put it in a URL.
:::

The browser session uses an HttpOnly, SameSite=Strict cookie; HTTPS public URLs
use Secure cookies. See [Automation authentication](../automation/index.md#authentication)
for API, MCP, and agent-hook clients.

## Reverse proxies

Terminate HTTPS at the reverse proxy and give oodi the public address.

```sh
oodi --public-url https://terminal.example.com
```

Preserve the public `Host` header and forward WebSocket upgrades. oodi
trusts the configured addresses and ignores `X-Forwarded-*` headers for
that check. Use HTTPS to encrypt the token and terminal traffic.

To reach oodi from your other devices without a proxy, see
[Remote access](../features/remote-access.mdx).

## Team mode

Team mode lets a team share one oodi server, usually on a dedicated VM. Each
person signs in as themselves with a passkey, so the server knows who did
what.

### Trust model

Read this before you turn team mode on. Every member's shells and agents run
as the same Unix account. Members can read each other's files and processes,
type into each other's panes, and see each other's sessions. Identities keep
outsiders out and record who did what; they are not a wall between members.
Roles guard against mistakes, not malice. Invite only people you would give
your own login on that machine.

### Turning it on

Set the address members open, which passkeys are bound to, and restart oodi:

```toml
[team]
url = "https://oodi.example.com"
```

It must be an `https://` origin (`http://localhost` works for testing). oodi
allows it as an origin, as `--public-url` does; put a reverse proxy with
HTTPS in front of oodi at that address. Changing the URL later means every
member enrolls a passkey again.

Once a member has signed in, oodi refuses to start if it can't read
`config.toml` or tell whether `[team]` is still set, rather than start with
team mode off. Removing `[team]`, or the file, turns it off.

### The first admin

Until an admin can sign in, opening the team URL shows a setup page. Enter
the access token from the token file, your name, and optionally your email,
then create a passkey. You are now the first admin. After that, the token no
longer signs browsers in.

With [single sign-on](sso.md), the team URL shows the sign-in page instead,
even without an admin, and the token isn't accepted there. Run `oodi
team-setup` to set up an admin with a passkey.

When the team URL is reached through oodi connect, the token isn't accepted
there. Run `oodi team-setup` on the server instead: it prints a setup link,
good once and for 15 minutes, that takes the token's place on the setup page.

### Signing in with your company's accounts

Members can sign in through Microsoft Entra ID or Google Workspace instead.
Invites are off then, and only admins keep passkeys. See
[Single sign-on](sso.md).

### Inviting members

Without single sign-on, admins invite people from **Settings → Members**: pick
a role (member or admin) and select **Create invite link**. The CLI does the
same:

```sh
oodi invite          # a member
oodi invite --admin  # an admin
```

It prints `<team URL>/team/join#<code>`. `oodi invite` needs the access
token, as on the server, or a pane of an admin's. Send the link to the new
member. It works once, for 72 hours, and isn't shown again. Opening it asks
for a name and an email, then creates a passkey and signs them in. Pending
invites are listed under **Members**, where an admin can revoke one. At most
100 can be pending; revoke one to make another.

### Managing members

**Settings → Members** lists everyone with their role, last sign-in, and how
they sign in: their passkeys, and with single sign-on, whether they are linked
to the provider. Its menu on each member:

| Action | What it does |
| --- | --- |
| Make admin, Make member | Changes the role. Not for members linked to a provider, which sets theirs |
| Disable | Signs them out and closes every tab and connection they opened, within seconds. They can't sign in until enabled again. With single sign-on, someone not linked yet could still [come back as a new member](sso.md#removing-access) |
| Enable | Lets them sign in again; their old sessions stay ended |
| Remove | Deletes them and their passkeys, and closes their connections. Their work passes to you, their panes close, and their home is archived (see [Removing a member](#removing-a-member)). Invite them again to bring them back, with a new home. With [single sign-on](sso.md#removing-access), they can come back as a new member while the provider lets them in |

With single sign-on, a member marked **Suspended** has no access until they
[sign in through the provider again](sso.md#losing-access): it refused them, or
oodi can't check with it and their last session ended.

At least one enabled admin with a passkey must remain, so the last one can't
be demoted, disabled, or removed here. A single sign-on provider can still
[demote](sso.md#keep-an-admin-with-a-passkey) or suspend them.
Invites an admin sent are revoked when they are demoted, disabled, or
removed; those `oodi invite` printed with the access token stay.

### Audit log

Admins can see who started a task, changed a member’s access, or resumed
automation after a restore. Run `oodi audit` for the latest 50 entries as JSON.

```sh
oodi audit --subject task:42
oodi audit --kind pane --actor ada
oodi audit --actor ada --since 1767225600 --until 1767312000
oodi audit --subject member:bob --limit 20
oodi audit --subject member:bob --limit 20 --before 431
```

For the next page, repeat the filters and pass the previous page’s `next`
number to `--before`. A null `next` ends the list. The limit is 1 to 200.
The same filters work as query parameters on `GET /api/server/audit`.
Times are Unix seconds, including `since` and excluding `until`.

- Use `--actor` for a member’s handle or UUID and `--kind` for how they acted.
  For example, `--actor admin` finds the member named `admin`, while
  `--kind admin` finds requests using the server access token.
  Use `member` for a browser, `pane` for a pane token, `token` for a personal
  access token, `admin` for the server access token, or `local` for a stopped
  backup or restore. When `server` acts for an owner, the entry names that owner.
  Names and handles stay in old entries after removal.
- Subjects include `task:42`, `epic:7`, `member:bob`, `invite:<UUID>`, and `server`.
  Each new invite gets a separate log ID so you can follow it without its code.
  The log covers sign-ins, roles, disabling and removing members, invites,
  personal token creation and revocation, task and epic activity, backups,
  restores, and resuming automation. A backup entry records capture, before
  delivery. If the database is busy, oodi sends the archive and retries
  the log entry later. Check Health to confirm the client reported saving it.
- A failed sign-in names the account someone tried to use. It does not prove
  who tried. Only known accounts appear, at most once per minute per member,
  with room for the latest 10,000 failures across the team. Provider outages
  and failed attempts to link accounts from Settings don’t count.

Set `audit-days = 90` under `[team]` and restart to keep 90 days instead of
365. Use at least one day. Older entries are deleted hourly. Backups keep
their own copies. Restoring a backup brings back its history and adds the
restore, so later events from the replaced server won’t appear.

**The log isn’t tamper-proof.** Members share a Unix account and can change
the database. Keep copies outside that account’s reach if you need an
independent record.

### Removing a member

Removing a member hands over their work and puts their files away. The
confirmation says how many panes, tasks, epics, and workspaces it affects.

- Their tasks, epics, and standalone workspaces pass to the admin who
  removes them. Removed with the access token, they pass to the first
  enabled admin. What runs next for them, such as a task's next step or
  its pull request, runs as the new owner.
- Their panes close, with the popups over them. A task step running in
  one stops and asks for attention; restarting it starts the agent as
  the new owner.
- Their home moves to `<homes>/.archived/<handle>-<date>`, for example
  `~/members/.archived/bob-2026-12-13`. It's never deleted; delete it
  yourself once nothing in it is needed.

Disabling a member keeps everything: their tasks and epics stay theirs and
stop until they are enabled again, and their home stays where it is.

### Your account

Your avatar is in the top-left corner, atop the side nav, with your name
beside it when the nav is expanded or opened on a phone. It shows your
photo from your [company account](sso.md#profile-photos), or your initials.
Its menu has your name, email, and role, and opens **Account settings** or,
for admins, **Members**, and signs you out.

**Settings → Account** shows your name, email, and passkeys:

- Change your name and email.
- **Home** shows your home and, for each agent, whether oodi's hooks and
  skill are set up in it. **Set up agents** sets them up again, for agents
  installed since (see [Homes](#homes)).
- **Add a passkey**, for another device or a security key, and rename or
  remove passkeys. Your last passkey can't be removed. Removing one signs
  out the browsers that signed in with it. With single sign-on, only admins
  have passkeys, and one linked to the provider can remove their last while
  another admin has one.
- **Access tokens** let your own machines use oodi as you (see
  [Personal access tokens](#personal-access-tokens)).
- **Company account**, with single sign-on, shows whether you sign in through
  the provider. Admins link their account there
  (see [Members who joined before](sso.md#members-who-joined-before)).
- **Sign out** ends this browser's session. **Sign out everywhere** ends
  every session of yours, this one too, and closes their tabs. Neither
  revokes your access tokens. With single sign-on, ending your last session can
  suspend you, which stops them until you sign in again, if the provider gave
  oodi [no refresh token](sso.md#losing-access).

### Personal access tokens

With a personal access token you can use the [CLI](../automation/cli.md), the
[REST API](../automation/rest-api.md), and the [MCP server](../automation/mcp.md)
as yourself from your own laptop or a script. Inside a pane you don't need one.

In **Settings → Account**, under **Access tokens**, name the token, choose when
it expires (90 days by default, a year at most), and select **Create token**.
Copy it then: oodi keeps only a hash and can't show it again. Keep it in a
password manager or a file only you can read:

```sh
mkdir -p ~/.config/oodi
(umask 077 && cat > ~/.config/oodi/team-token)   # paste it, Enter, Ctrl+D
```

The CLI takes the server's address from `OODI_API_URL` and the token from
`OODI_AUTH_TOKEN`. Use the team URL, starting with `https://`. Set both for one
command, for example with a function in your shell's startup file. Don't export
them there: that would replace the ones the panes of an oodi on your own machine
need.

```sh
team() {
  OODI_API_URL=https://oodi.example.com \
  OODI_AUTH_TOKEN="$(cat ~/.config/oodi/team-token)" oodi "$@"
}

team list-panes -a
team send-keys -t work:1 'npm test' Enter
team task create --repo https://github.com/example/app 'Fix the login timeout'
```

From another machine, a few things differ:

- There is no current pane, so name one with `-t`.
- Paths are the server's: give absolute ones to `-c` and `--repo`, or a URL to
  `--repo`.
- Commands you start with `new-window` and `split-window` run in your
  environment on the server, and a `popup` in that of its pane's owner. Nothing
  from this machine's environment is sent, and `-e` isn't available.
- Run `oodi upgrade` on the server itself.

For scripts and MCP clients, send it as `Authorization: Bearer <token>`. See
[connecting MCP clients to a team server](../automation/mcp.md#a-team-server).

:::caution
Whoever has the token can type into every pane on the server. Never put it in a
URL, where logs and browser history would keep it, or in a repository. Revoking
one that leaked doesn't undo what was done with it: programs started in panes
keep running, and could have read the server's own credentials.
:::

A token does what you can do, including what your role as an admin allows, such
as [backups](backup.md). It can't manage members, invites, passkeys, or access
tokens, and it doesn't work over oodi connect.

The list shows when each token expires and when it was last used. A token
stops working at once, and the connections it opened close, when:

- you revoke it, or it expires
- the server is [restored from a backup](backup.md#restore)
- you are removed from the team
- single sign-on is turned on and you aren't an admin. It works again once you
  [link your company account](sso.md#members-who-joined-before).
- you are disabled or [suspended](sso.md#losing-access). It works again once you
  have access again, unless it has expired or you revoked it.

You can have 20 at most, including expired ones you haven't removed.

### Signing in and out

Members sign in at the team URL with their passkey; the browser or password
manager offers the right one. The session lasts 7 days. With
[single sign-on](sso.md#signing-in), they use their company account instead,
for 12 hours unless `session-hours` says otherwise; only admins still sign in
with a passkey, for 7 days. To sign out, use your avatar's menu or
**Settings → Account**, or run **Sign out** from the command palette
(`<prefix> + :`). This ends the session on the server, so a copy of its
cookie no longer works; your other browsers stay signed in. On a phone, use
a synced passkey, or the QR code the browser offers to use one from another
device.

When a session ends (signing out, a removed passkey, a disabled, suspended, or
removed member, or expiry), oodi closes the connections it opened, so its terminals
stop at once rather than when the tab reloads.

Sign-in and enrollment attempts are limited per client address (20 a
minute; an IPv6 client by its /64), with a ceiling of 600 a minute for
everyone, so one client can't keep others from signing in. Clients oodi
can't tell apart share a limit of 60: those through oodi connect's relay,
which hides their addresses, and those from the server's own machine, which
are usually a proxy. Behind a reverse proxy on the server's machine, list
its address in `trusted-proxies`, and the last entry of the last
`X-Forwarded-For` header counts instead, so the proxy must append the
client's address to that header or replace it (Caddy and nginx's
`$proxy_add_x_forwarded_for` append). An entry that isn't an address counts
as the proxy. Other clients' `X-Forwarded-For` is ignored. Through the
relay, one client can still keep others on the relay from signing in for a
minute. oodi connect's own passkey sign-in has the same limits.

```toml
[team]
url = "https://oodi.example.com"
trusted-proxies = ["127.0.0.1", "::1"]
```

### What changes

| | Outside team mode | Team mode |
| --- | --- | --- |
| Browsers | Access token (password prompt, token form, pairing links) | A member's passkey, or their [company account](sso.md) |
| CLI, REST, MCP | Access token as `Authorization: Bearer` | The token works as before, acting as an admin. Shells in a member's pane get a pane token instead (see below), and members make [personal access tokens](#personal-access-tokens) for their own machines |
| Pairing links (`/pair`) | Sign a device in | Refused |
| Upgrade and shut down over the API | Anyone signed in | Admins, and the token |
| Resume automation after a [restore](backup.md#restore) | Anyone signed in | Admins, and the token |
| [Backups](backup.md) (`oodi backup`) | Anyone signed in, but not over oodi connect | Admins, and the token, but not over oodi connect |
| Invites and members | None | Admins, and the token (`oodi invite`, the REST API's Team routes) |
| Browser, Neovim GUI, VS Code | Available | Off: they would run as the server's one account, with one shared profile and logins. Their buttons and palette entries are gone, their keys say so, `editor` falls back to oodi's own, and `oodi open-editor --kind neovim` or `--kind vscode` runs `$EDITOR` |
| oodi connect | Your passkeys for the machine | Members sign in there only when its address is the team URL; otherwise relayed requests are refused. The machine's own passkeys can't be enrolled, listed, or removed |

### Panes and their owners

A pane belongs to the member who creates it, from the browser, the CLI, REST,
or MCP. Its shell, and popups over it, get a pane token in
`OODI_AUTH_TOKEN` in place of the access token, so `oodi` and the agents in
it act as that member: they can do what the member can, but not what only
admins can. A pane token works only while its pane exists and its owner
isn't disabled or [suspended](sso.md#losing-access); connections it opened, such as `oodi events`, end then too. It is sent only as `Authorization: Bearer`, from the server's
machine, never through oodi connect.

The pane's title bar (or its corner, with `show-pane-titles` off) names its
owner, and the session switcher names the owners of each window's panes.

Panes nobody created as a member, such as the session oodi starts with,
those created with the access token, and those of tasks and epics without an
owner, have no owner. Their shells get the access token, as outside team
mode. Shells in a sandboxed session's VM get the guest token, as always.
Panes a task's or epic's work opens belong to its owner (see
[Tasks and epics](#tasks-and-epics)).

### Homes

Member homes separate settings, not access. They are directories of the same Unix
account, so every member can read and change every home (see
[Trust model](#trust-model)). A member's agent logins are safe from mistakes,
not from other members.

Each member gets a home of their own, so their agent logins, Git identity,
forge logins, and dotfiles are theirs. Git, `gh`, Claude Code, Codex, and
most other tools keep these under `HOME`.

GitHub Copilot CLI keeps its account list in each home. By default it
[stores OAuth tokens](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)
in the system keychain. Members who share an unlocked keychain can access
the same entries. If you set `"storeTokenPlaintext": true` in
`~/.copilot/settings.json` before signing in, Copilot saves the token in
plaintext in that home's `~/.copilot/config.json`. Other members can read
that file too. Use separate Unix accounts and servers if you need private
credentials.

A member's home is `~/members/<handle>`, where the handle comes from their
email or name (`ada`, `ada-2`) and never changes, even when they rename
themselves. A removed member's handle is never given to anyone else, so a
new member never gets an old one's home. oodi makes the home, readable only
by the account, when they first sign in:

- It copies the skeleton, `/etc/skel` by default, keeping symbolic links as
  links rather than following them.
- It writes their name and email as `user.name` and `user.email` to
  `~/.gitconfig`, unless the skeleton has one. Later changes to their name
  or email don't change it.
- It runs `oodi skill setup` there for the agents found, so their agents
  report their state to oodi. Setup never writes through a link that leads
  out of the home; **Settings → Account** says what it refused or what
  failed.

If the home can't be made (its parent isn't writable, or something other
than a directory is in its place), the member's panes don't start and say
why, as does **Settings → Account**. They start once an admin fixes it.

```toml
[team]
url = "https://oodi.example.com"
homes = "/srv/oodi/members"   # default ~/members
skeleton = "/srv/oodi/skel"   # default /etc/skel
```

Both are read when oodi starts, and must be absolute or start with `~/`.
Member homes need Linux or macOS; on Windows, members' panes keep the
server's environment.

A member's panes and their popups start with these variables:

| Variable | Value |
| --- | --- |
| `HOME` | Their home |
| `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` | `.config`, `.local/share`, `.local/state`, `.cache` in their home |
| `PATH` | Their `~/.local/bin`, then the account's `~/.local/bin` and `~/.cargo/bin`, then the server's `PATH` |
| `CARGO_HOME`, `RUSTUP_HOME` | The account's, when they exist, so toolchains are shared rather than installed per member |
| `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` | `true` so Antigravity CLI saves each member's sign-in in their home |
| `USER`, `LOGNAME` | The account's, unchanged |
| `GIT_SSH_COMMAND` | `ssh` with their `~/.ssh/config` (if any, else the system's), `known_hosts`, and default keys (`id_ed25519` and the like) in their home |

Variables that point at the account's own config (`CLAUDE_CONFIG_DIR`,
`CODEX_HOME`, `GROK_HOME`, `COPILOT_HOME`, `GH_CONFIG_DIR`,
`GIT_CONFIG_GLOBAL`, `ZDOTDIR`, and a few others), its SSH agent
(`SSH_AUTH_SOCK`), and credentials a service may export (`GH_TOKEN`,
`GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITLAB_TOKEN`, `GITEA_TOKEN`,
`COPILOT_GITHUB_TOKEN`, `GIT_ASKPASS`, and the like) are removed, so a
member's Git and forge CLIs use their own logins. oodi also clears
Antigravity's plugin and sidecar paths
(`ANTIGRAVITY_GEMINI_DIR`, `ANTIGRAVITY_CONFIG_REL_DIR`,
`JETSKI_APP_DATA_DIR`, `ANTIGRAVITY_SIDECAR_APP_DATA_DIR`, and
`ANTIGRAVITY_EXECUTABLE_DATA_DIR`). It removes `GOOGLE_APPLICATION_CREDENTIALS`
so Antigravity and other Google Cloud tools don't inherit the account's
credential file path.

The same environment rules apply to commands and popups even when the
caller (`oodi popup`, `oodi new-window`) has another `HOME`. oodi keeps the
caller's other variables and appends its `PATH` after the member's directories.
Panes without an owner keep the server's environment, as outside team mode.

**Logging in to agents.** Each member logs in to each agent CLI once, in
one of their own panes. Run `/login` in Claude Code, `codex login` for Codex,
`agy login` for Antigravity CLI, `grok login` for Grok Build,
`opencode auth login` for OpenCode, `copilot login` for GitHub Copilot CLI,
or `gh auth login` for GitHub CLI. Team mode now stores Antigravity's
OAuth token in each member's home, so you may need to run `agy login`
again after upgrading. Copilot uses the shared system keychain
by default, as described above. Agents installed for the account,
in its `~/.local/bin`, are found by everyone; a member can install their
own in theirs.

**SSH keys.** OpenSSH reads `~/.ssh` from the account's home whatever `HOME`
says, so Git gets an `ssh` command naming the member's files instead. Keep
keys under their default names in `~/.ssh` in your home, and write absolute
paths in your `~/.ssh/config`: its `~` still means the account's home.
Without one, the system's `/etc/ssh/ssh_config` applies. Hosts the account
already knows count as known; new host keys are saved to your own
`~/.ssh/known_hosts`. Plain `ssh` typed in a pane still reads the account's
files, and `GIT_SSH_COMMAND` takes precedence over a `core.sshCommand` in
your Git config: set `GIT_SSH_COMMAND` in your shell's startup file instead.

**Work outside panes.** What oodi runs for a member outside their panes runs
in their home, with the same variables:

- Plan limits in the Agents view's Usage tab, the new task form's model
  menus, and the Health tab start the agent CLIs as the member viewing them,
  so each member sees the limits and models of their own logins. Each
  member's are read and kept apart; the access token gets the server's own.
- The file browser's Git mode (fetch, pull, push, branches, stashes, and
  worktrees) runs `git` as the member who asked, so a push uses their
  credentials, Git config, and hooks.

Work for a member who has since been removed, disabled, or suspended fails rather than
run as the server.

The native editor's language servers stay shared and run as the server.

**Forge status uses a service account.** The pull request and CI badges on
panes are polled once for everyone, in the server's own environment, so they
use the account's `gh`, `glab`, or `gt` login, not any member's. Log one in
for the account as a service account, outside members' panes (in a shell of
the account itself, such as over SSH, or a pane without an owner):

```sh
gh auth login --hostname github.com     # GitHub
glab auth login --hostname gitlab.com   # GitLab
gt auth login                           # Gitea
```

A read-only token is enough: status only reads pull requests and checks.
Health's forge CLI rows say they run as the server.

**`~` means two things.** In a member's shell, `~` is their home. Server
settings, such as `[tasks] clone-dir` and repositories given as `~/…`, keep
meaning the account's home, so everyone's tasks share checkouts.

### Tasks and epics

A task or epic belongs to the member who creates it. A draft that a task's
agent or an epic's planner creates belongs to the owner of the pane it came
from, so to that task's or epic's owner. Tasks and epics created with the
access token, or before team mode was on, have no owner and run as the
server, as outside team mode. A duplicate belongs to whoever duplicates it;
a task made from a standalone workspace, to whoever created the workspace.
Editing or starting someone else's draft doesn't change its owner. Tasks
and epics carry their owner's ID as `owner`.

Their work runs as their owner:

- The panes a task's steps, an epic's planner, and a compaction run in
  belong to the owner, so their agents start in the owner's home, on the
  owner's logins, with a pane token acting as them.
- A task's commits use the owner's Git identity. Its pushes and the forge
  CLI (`gh`, `glab`, `gt`) use the owner's credentials, so its pull request
  is opened, marked ready, and merged on the owner's account. Each member
  logs in to the forge CLI in their own pane once.
- Actions on a task, such as **Merge** or **Cancel**, run as its owner too,
  whoever chooses them.
- Git commands for a standalone workspace run as the member who created it.
- An agent already running in a workspace becomes a task's agent or an
  epic's planner only if its pane belongs to the owner. Otherwise a new one
  starts in a pane of the owner's.
- Epic docs are still committed as `oodi`.

If the owner is disabled or suspended, their tasks and epics stop with an error rather
than running as the server. Canceling or cleaning up such a task runs as
whoever does it. Removing a member passes their tasks and epics to whoever
removes them (see [Removing a member](#removing-a-member)).

A new home trusts no repositories, so agents would ask again in every
member's home. A member's task agent trusts a task's worktree when the
account's agent trusts the repository: Codex and
Antigravity CLI for that session, Claude Code and Grok Build by recording
the worktree in the member's own config (`~/.claude.json`,
`~/.grok/trusted_folders.toml`), since they have no way to trust a folder
for one session. A repository neither trusts still asks, as it would
anywhere. `[tasks] trust-worktrees = false` turns this off.

Members, their passkeys and provider accounts, hashes of their access tokens, and
pending invites are kept in `oodi.db` beside `state.json`, readable only by
the server's account.
