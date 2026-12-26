# Working on oodi

oodi is a browser-based tmux. The Rust/axum backend owns real PTYs and the
session, window, and pane tree. React and TypeScript render terminals with
`@wterm/dom` and libghostty compiled to WASM (`@wterm/ghostty`). The same
authenticated server provides the file and Git browser, REST API, and MCP server.

## Development

The `justfile` is the source of truth. Run `just` to list recipes.

- Run `just setup` to install dependencies and `just dev` to start both servers.
  Develop against **http://localhost:5173**. Vite proxies to the backend on
  port 8044. Keep the dev profile separate from production on port 8004.
- Before claiming a change compiles, pushing or reporting a step with changes,
  run `just verify main` for a task targeting `main`. Substitute the actual
  base branch on `origin`. Check the current PR target on review fixes and
  after retargeting. A retargeted PR needs fresh CI against its new base.
  After resolving conflicts, verify the committed merge.
  Use `just verify` (full) if the target or its fetched ref is uncertain.
- Verification checks the whole branch and local edits. Only ordinary UI or
  test changes with optional guides and changelog skip Rust checks and tests.
  Mixed, build, generated and Rust-consumed inputs get full checks. Keep
  warnings as errors. See [Testing](docs/engineering/testing.md).
- Also run `just test-browser-files <files...>` for the affected flows on
  either path. Browser tests wait on conditions and use isolated stacks.
  Batch fixes into one push. On tasks, let oodi push after your report.
- `just check`, `just lint` and `just test` always run their full checks.
  Use `just check-frontend` and `just test-frontend` for quick iteration.
- **Always run `just fmt` before committing.**

## Shared rules

- Keep session structure and window and pane selection in `SessionManager`.
  Broadcast structural changes with `broadcast_state` across all clients.
  Each tab chooses its session through its URL.
- Route all backend requests, WebSocket upgrades, and MCP calls through
  `auth.rs`. Preserve Host, Origin, and filesystem path checks. Never print
  credentials or put them in URLs.
- Before 0.1.0, rename or remove config fields, key actions, saved state,
  and wire or API types freely, without aliases or migrations.
- Use American English. Keep code comments and commit messages extremely concise.
  This repo is public. Never include agent session links in commits or PRs.
- For user-visible changes, add an entry with its PR link under Unreleased in
  `CHANGELOG.md`. Use Added, Changed, or Fixed.

## Generated files

- After changing Rust wire types or the REST API, run `just protocol` to
  regenerate frontend types and `docs/public/openapi.json`.
- After changing `frontend/bun.lock`, run `just nix-frontend-deps`.
- Regenerate config and CLI references with `just docs-config` and
  `just docs-cli`. See the documentation guide for screenshots and demos.

## Engineering guides

Read the relevant guides before editing. For frontend work, also follow
[frontend/AGENTS.md](frontend/AGENTS.md). Paths in the guides are relative
to the repository root unless indicated otherwise.

| Task | Read first |
| --- | --- |
| Dev servers, Tailscale, VM images, builds, asset embedding | [Development](docs/engineering/development.md) |
| Test suites, browser stacks, tracing, waits | [Testing](docs/engineering/testing.md) |
| Starlight, writing conventions, generated pages and media | [Documentation](docs/engineering/documentation.md) |
| State, layout, WebSockets, file and Git browser, REST, MCP | [Architecture](docs/engineering/architecture.md) |
| Authentication, pairing, oodi connect, team access | [Security](docs/engineering/security.md) |
| Saved sessions, profiles, upgrades | [Persistence](docs/engineering/sessions.md) |
| PTY lifecycle, replay, terminal emulator, agent detection | [Terminal](docs/engineering/terminal.md) |
| Widgets, fzf, fish, popups | [Shell integrations](docs/engineering/shell.md) |
| Events, agent hooks and skills, telemetry, plan limits | [Agent integrations](docs/engineering/agents.md) |
| Tasks and worktrees | [Tasks](docs/engineering/tasks.md) |
| Epics and orchestration | [Epics](docs/engineering/epics.md) |
| Chat hosts and clients | [Chat](docs/engineering/chat.md) |
| Design tokens, `src/ui/` components, styling rules | [Design system](docs/engineering/design-system.md) |
| App frame, themes, mobile UI, process viewer, routing | [Frontend](docs/engineering/frontend.md) |
| Config, key bindings, shaders, overlays, live reload | [Configuration](docs/engineering/configuration.md) |
| Editor buffers, collaboration, language servers | [Native editor](docs/engineering/editor.md) |
| Neovim RPC and rendering | [Built-in Neovim](docs/engineering/neovim.md) |
| VS Code integration | [VS Code](docs/engineering/vscode.md) |
| Multipass guest sessions | [Sandbox](docs/engineering/sandbox.md) |
| Server-side Chromium | [Browser surface](docs/engineering/browser.md) |

Keep this file for repository-wide instructions. Update the relevant guide
in `docs/engineering/` when subsystem behavior changes. CI limits this file
to 12,000 bytes.
