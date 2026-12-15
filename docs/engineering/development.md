# Development and builds

## Commands

The `justfile` is the source of truth (`just` lists all recipes). Common ones:

- `just dev` — run backend (port 8044) and frontend (Vite, port 5173) together. **Develop against http://localhost:5173**; Vite proxies `/ws`, `/api`, and `/wallpaper` to 8044. Development uses `--profile dev` to isolate saved sessions and access credentials. The dev backend uses 8044 (not the production default 8004) so it doesn't collide with a running production/service instance; the port lives in the `dev_port` justfile var and is mirrored in `vite.config.ts`.
- `just dev-tailscale` — `just dev`, also served at `https://<machine>.<tailnet>.ts.net:5173` through Tailscale Serve, for testing on phones (`frontend/dev-tailscale.ts`). It uses a random token and prints a one-time pairing link and its QR code (Enter prints another). It reuses only a tailnet-only route to Vite, refuses any other use of the port or Funnel, and removes only the route it made, if unchanged.
- `just dev-backend` / `just dev-frontend` — run one side only.
- `just setup` — install frontend dependencies and fetch Rust dependencies.
- `just check` — `cargo check` + `tsc --noEmit` (fast, run this before claiming a change compiles).
- `just lint` — `cargo clippy --all-targets -- -D warnings` (warnings are errors, tests included).
- `just build` — production build: frontend → `frontend/dist`, then `cargo build --release`.
- `just run` — release binary serving the built frontend.
- `just install` — production build + `cargo install --path .`
- `just vm <cmd>` — Ubuntu VM via Multipass (`scripts/vm.sh`, whose cloud-init runs `extras/image`'s scripts) for Linux testing and clean demos. `up` creates it; `deploy` builds this working tree in the VM, `release [TAG]` installs a release binary, and both (re)start oodi as a systemd user service on `0.0.0.0:8004` (in-place `oodi upgrade` when running); `info` prints the host-reachable URL and token; `shell`, `stop`, `delete`.
- `just image ARCH [OODI]` — the agent VM image (`extras/image/build.sh`): Packer's QEMU builder boots the Ubuntu cloud image, runs `provision.sh` (without Rust, its last step), `provision-image.sh` (Chromium deb, openvscode-server, Tailscale, oodi from a binary or release tag, `oodi-firstboot.service`, no kernel headers), and `clean-image.sh`, and writes a compressed qcow2 to `target/image`. `release.yml`'s `image` job builds both after `release` and uploads them to the release (a manual run keeps artifacts). KVM or HVF when ARCH is the host's, else emulated. `firstboot.sh` installs oodi's user service, then Rust (rerunning `provision.sh`) and the agents (Codex too, which `install-agents.sh` installs everywhere), keeping the image under GitHub's 2 GiB release limit, on `0.0.0.0:8004` and prints the URL and token; `/etc/oodi/firstboot.disabled`, which the sandbox's and `vm.sh`'s cloud-inits write, turns it off.
- `just fmt` (alias `just format`) — format the whole codebase (`cargo fmt` + prettier). **Always run this before committing.**
- `just nix-frontend-deps` — regenerate `nix/frontend-deps.nix` (bun2nix) after `frontend/bun.lock` changes; CI fails when it is stale. The flake's `source` package (`nix/source-package.nix`) builds oodi from the checkout with it: the frontend in its own derivation, then Cargo with `OODI_PREBUILT_FRONTEND` set, which makes `build.rs` use that `frontend/dist` instead of running Bun. CI's Nix job checks `frontend-deps.nix` on every run but builds and smoke-tests `.#source` only on pushes to main and manual runs, not on pull requests.

The CLI also accepts `--host`, `--port`, `--profile`, `--shell`, `--public-url`,
`--tailscale`, and `--no-browser`; `install`, `uninstall`, and `restart` manage a per-user
launchd/systemd service.

## GitHub Actions runners

Set the image and machine size in [Namespace runner profiles](https://cloud.namespace.so/workspace/actions/profiles).
Create profiles with the names below. The workflows add the `namespace-profile-` prefix.

| Profile | Image | Jobs |
| --- | --- | --- |
| `default` | Ubuntu 24.04 AMD64 | Frontend, Docs, publishing, package updates |
| `oodi-linux-amd64` | Ubuntu 22.04 AMD64 | Rust, browser tests, Nix checks, Linux releases and VM images |
| `oodi-linux-arm64` | Ubuntu 22.04 ARM64 | Linux releases and VM images |
| `oodi-macos` | macOS Tahoe ARM64 | Rust and signed releases |
| `oodi-windows` | Windows Server 2022 x64 | Rust and Windows x64 releases |

Keep both `oodi-linux-*` profiles on Ubuntu 22.04 for release binary compatibility.
Pull requests use `default` and `oodi-linux-amd64`. Keep their Namespace access
restricted for untrusted code. Windows ARM64 releases use GitHub's `windows-11-arm`.

## SQLite

`rusqlite` builds its bundled SQLite with the target C compiler, including
for the server packaged with the desktop app. No system SQLite package is
required. The Nix source package uses the same Cargo lock and vendored C
sources. Keep the development profile on a local filesystem for WAL.
See [persistence](sessions.md#sqlite) for imports and schema changes.

## Asset embedding

`server.rs` uses `rust_embed` to compile `frontend/dist` into the binary at
build time. The binary serves the frontend from memory, so it works from any
working directory — no runtime dependency on the `frontend/dist` folder.
Vite's content-hashed `assets/` are served `immutable`; other files `no-cache`
with an ETag. Only these routes are compressed (gzip, Brotli; not woff2), since
compressing streamed responses would hold them back.
`ws/nvim.rs` embeds the Neovim plugin (`extras/nvim`) the same way and unpacks
it beside the Neovim socket each time it starts the built-in Neovim.
