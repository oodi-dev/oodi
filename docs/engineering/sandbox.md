# Sandboxed sessions (Multipass)

A session's `Runtime` (`session/mod.rs`, persisted) is `Local` or `Multipass {
mounts, shell }`. Sandboxed sessions share one instance (`[multipass]`,
`multipass::instance_name`: `oodi-sandbox`, `-<profile>` appended). Mounts are
host directories mounted at the same path (`check_mount` refuses home and its
ancestors), so cwds mean the same on both sides; `mounts` adds the git dir a
worktree root's `.git` file names (a linked worktree's repository), without
which Git in the guest finds no repository. Worktrees made or opened in a
sandboxed session are added to its mounts (`with_mount`); validation reads
the filesystem, so it runs off the lock. A guest pane's PTY runs the
hidden `oodi guest-shell` (`multipass.rs`), which under a file lock creates
(cloud-init generated from `extras/image/provision.sh` and
`install-agents.sh`, shared with `just vm` and the agent image) or starts the instance,
launching, without `[multipass] image` or `cloud-init`, the release's agent
image for the host's architecture (`agent_image`: this version's asset, else
`latest`'s, resolved to its release URL; `OODI_AGENT_IMAGE_RELEASES`
overrides the releases URL, which browser test stacks serve from loopback),
else the stock `26.04`, also after a launch that failed before cloud-init
(`retries_stock`, deleting the instance it left), with the same cloud-init
either way,
mounts, installs this version's Linux binary at `GUEST_BIN` (copied from a Linux
host if the copy runs there, else the matching release, or the latest, recorded
in `INSTALLED_FOR` so it isn't fetched again) with agent hooks, writes the bash/zsh/fish
integration (OSC 7 with the guest hostname, OSC 133), printing progress in the
pane, then execs `multipass exec … <shell> -l`, which reads the guest token
from a guest file (`GUEST_TOKEN`), never arguments, which process lists show.
`hooks_script` adds `~/.local/bin` to the guest's non-login PATH so
`oodi skill setup` finds the user-installed agents alongside the npm CLIs.
The guest binary discovers the agents it supports. After successful setup,
`HOOKS_FOR` records the host oodi version, so opening another pane skips
discovery until that version changes. Run `oodi skill setup` in the guest
after installing another agent there. Older binaries without `skill` use
the Claude Code and Codex hook commands.

Until the first OSC 133 mark the pane counts as running a program. On failure
it waits for Enter. A shell that exits nonzero while the instance no longer
answers (stopped, deleted) gets an offer to start or create it again, so
sessions survive; the wrapper ignores the terminal's job-control signals while
the shell runs. `[multipass] copy` lists home files sent as a ustar archive
(symlinks followed) on each start, skipped when its hash matches the guest's
`COPIED`. `GET /api/multipass` (`InstanceStatus`) and `POST
/api/multipass/{start,stop,restart,delete}` back `SandboxPanel`, which the
`sandbox` action opens in a dialog and the narrow status bar's `MultipassButton` in a popover. `useControlSocket`
shows one notification when the heartbeat starts to fail. Actions refuse while a pane holds the setup lock. Files reach Multipass on stdin (`--cloud-init -`,
`write_in`), never by host path: snap Multipass can't read the host's `/tmp`
or hidden directories.

Guests reach the server through `POST /api/multipass/bridge`, which the wrapper
calls with the host token and the instance's default gateway: the server binds
a second listener there (unless it listens on all addresses), allows that
authority, and returns it with the guest token (`state.guest-token`, kept so
shells survive restarts; `restore_bridge` rebinds at startup). `auth::protect`
lets the guest token reach only `guest_route`s (pane notify, agent status,
telemetry, widgets, `/api/notify`), drops `X-Oodi-Agent-Pid` (guest pids name
no host process), sets no cookie, and `server::guest_scope` checks the pane is a
guest's. Never widen this without considering that the guest is untrusted.
Guest panes use the Posix dialect, OSC 7 under a mount from the guest host is
local (`Guest::mounted`), the `/proc` cwd fallback is off, and the foreground
group comes from OSC 133 marks (unix `Probe`), as for WSL. Host-typed
editor opens pass `--kind pane`, and the CLI takes a 403 as `$EDITOR`. Pasted
images and captures are copied into the guest's `/tmp`.
