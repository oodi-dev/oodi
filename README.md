# oodi

[![Release](https://img.shields.io/github/v/release/oodi-dev/oodi)](https://github.com/oodi-dev/oodi/releases/latest)
[![CI](https://github.com/oodi-dev/oodi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/oodi-dev/oodi/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/oodi-dev/oodi)](LICENSE)

oodi is a self-hosted workspace for terminals and coding agents, for solo
developers and teams. Run shells side by side in tmux-style sessions, windows,
and panes, and orchestrate agents with tasks and epics.

One server keeps your shells and agents running. Connect to it from any number
of browser tabs, your phone, or the desktop app on macOS, Linux, or Windows,
and pick up where you left off.

**[Documentation](https://oodi-dev.github.io/oodi/)** ·
[Installation](https://oodi-dev.github.io/oodi/start/installation/) ·
[First steps](https://oodi-dev.github.io/oodi/start/first-steps/) ·
[Changelog](https://oodi-dev.github.io/oodi/project/changelog/)

<https://github.com/user-attachments/assets/aca255cf-31b5-4b37-b23d-93536983ed82>

## Terminals and tools

Group windows into sessions, split and zoom panes, and switch between them
with [tmux-style key bindings](https://oodi-dev.github.io/oodi/start/tmux/).
Multiple clients can follow the same session or work in different ones.

- Browse [files and Git](https://oodi-dev.github.io/oodi/features/files-and-git/)
  from the active pane's directory. Inspect diffs, stage changes, and commit.
- Edit files together in the [native editor](https://oodi-dev.github.io/oodi/features/native-editor/)
  with language server support and Vim mode, or use
  [Neovim or VS Code](https://oodi-dev.github.io/oodi/features/editors/).
- See the CPU, memory, and [ports of each session and process](https://oodi-dev.github.io/oodi/features/resources/).
  Open a dev server in the [built-in browser](https://oodi-dev.github.io/oodi/features/browser/)
  or forward its port to your computer.

## Agents

[Live agents](https://oodi-dev.github.io/oodi/agents/#live-agents) shows which
agents are working, blocked, or done across all sessions. oodi notifies you
when one needs attention. Switch between the terminal and a
[chat](https://oodi-dev.github.io/oodi/agents/chat/) with inline diffs,
questions, and permission requests, and track
[usage and plan limits](https://oodi-dev.github.io/oodi/agents/usage/).

- Create a [workspace](https://oodi-dev.github.io/oodi/agents/workspaces/)
  to try a change in a new Git worktree and window without disturbing your
  checkout.
- Start a [task](https://oodi-dev.github.io/oodi/agents/tasks/) to have agents
  implement a change in its own workspace. Add a planner and reviewers, then
  merge the pull request yourself or let oodi merge it when checks pass.
- Group related tasks into an [epic](https://oodi-dev.github.io/oodi/agents/epics/).
  Set dependencies so tasks start in order. Agents share the design and
  decisions across pull requests through Markdown files.

You can also [automate oodi](https://oodi-dev.github.io/oodi/automation/)
from scripts and agents with the CLI, REST API, MCP server, and events.

### Supported agents

- Antigravity CLI
- Claude Code
- Codex
- Grok Build
- OpenCode

## Running oodi

- **Remote access.** Use [Tailscale](https://oodi-dev.github.io/oodi/features/remote-access/)
  for private HTTPS access and scan a one-time QR code to sign in on a phone.
- **Team mode.** [Share sessions, epics, and tasks](https://oodi-dev.github.io/oodi/configuration/access/#team-mode)
  with teammates on a shared oodi server.
- **Virtual machines.** Run a [sandboxed session](https://oodi-dev.github.io/oodi/features/sandbox/)
  with Multipass or boot the [agent VM image](https://oodi-dev.github.io/oodi/start/agent-image/)
  with oodi, coding agents, and development tools preinstalled.

## Install

Choose the desktop app or the standalone server, a single self-contained
binary. Both include the `oodi` CLI.

### Desktop app

On Apple Silicon Macs, install with Homebrew.

```sh
brew install --cask oodi-dev/tap/oodi
```

For Linux or Windows, download the desktop `.deb` or setup `.exe` from
[Releases](https://github.com/oodi-dev/oodi/releases/latest). Windows support
is experimental.

Open the app to start its own server or connect to an existing one. The app
stops its own server when you quit unless you select
[**Keep it running after oodi quits**](https://oodi-dev.github.io/oodi/start/desktop/#keeping-shells-running).

### Standalone server

On Apple Silicon Macs or Linux, run the installer.

```sh
curl -fsSL https://raw.githubusercontent.com/oodi-dev/oodi/main/scripts/install.sh | bash
```

Or install with `brew install oodi-dev/tap/oodi`. See
[Installation](https://oodi-dev.github.io/oodi/start/installation/) for
Windows, Nix and Home Manager, running as a service, and upgrades.

Run `oodi`. It opens `http://127.0.0.1:8004` in your browser and prints the
path of its token file. Sign in as `oodi` with the file's contents as your
password.

## Quick start

Press `Ctrl+A` (the default prefix), release it, then press `?` to see all
key bindings or `:` to open the command palette.

To try agent tracking, start a coding agent in a pane and open **Live
agents** in the side nav. Run `oodi skill setup --dry-run` to preview which
[hooks and skills](https://oodi-dev.github.io/oodi/agents/#setup) oodi can
install for your agents. Run `oodi skill setup` to install them.

## Contributing

oodi uses [wterm](https://github.com/vercel-labs/wterm) and
[libghostty](https://github.com/ghostty-org/ghostty) for terminal rendering
and [Tauri](https://github.com/tauri-apps/tauri) for the desktop app.
[Development](https://oodi-dev.github.io/oodi/project/development/) covers
building and running oodi from a checkout.

## License

[MIT](LICENSE)
