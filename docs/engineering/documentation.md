# Docs

The site in `docs/` is Starlight; pages are in `docs/src/content/docs`, one
directory per sidebar group, ordered by `sidebar.order`. `just docs-dev` serves
it and `just docs-build` also checks links. Five parts are generated, so
regenerate rather than edit them: `just protocol` (the API reference, from
`docs/public/openapi.json`), `just docs-config` (All options, from
`generate-config`), `just docs-cli` (All commands, from `--help`; a new command
needs a group in `docs/scripts/cli-reference.mjs`), and `just docs-screenshots`
(`frontend/docs-screenshots.ts`, demo sessions on a browser-test stack; it
must show nothing of the host, so the process viewer shot is scoped to the
demo session with the user's name and the host's load masked; its editor and Neovim shots use rust-analyzer,
which needs `RUST_SRC_PATH` set to the standard library's sources, and a Rust
tree-sitter parser with queries, taken from your Neovim or `NVIM_TS_RUNTIME`;
`DOCS_SHOTS=settings,phone-task` retakes only those, and the phone shots come
last, as their tasks would show in the others: the fake `claude` and `gh` carry
the tasks out, and the page's times and model name are changed to believable
ones),
and `just docs-demos` (`frontend/docs-demos.ts`, one rrweb recording per demo
and theme, each from a fresh stack with the same playground,
`frontend/demo-playground.ts`, and scripted agents, `frontend/demo-agent.sh`,
which also carry out the tasks demo's steps). Waits a script marks as gaps
(`skip`, such as for a pull request's checks) are cut to a second, so nothing
in the runner needs to be faster for a demo.
A recording holds the whole DOM, not just what shows, so it rewrites text
naming the home directory and fails if the home, the user's name, or the token
remain; it keeps the fonts and images the page loaded beside it, under content
hashes, and points other stack URLs nowhere. rrweb leaves canvases blank. For
those of dots, such as the top bar, `frontend/demo-dots.ts` shows an SVG of the
same dots while it records. Dots can't be searched for names, so it checks their
text first, and the recording fails if that names a private path or the user.
At the end the top bar of a replay must look like the page's, so the recipe
installs the docs' packages for their player. Pages embed one as
`<oodi-demo name="…" label="…">` (`docs/src/scripts/demo-player.ts`), which
hides itself without a recording. Recordings live in the `media` prerelease, not
Git: `just docs-demos-upload` publishes `docs/public/demos`, and the docs
workflow downloads it.

Run `just readme-video` to combine the local demos into
`target/readme-video.mp4` with ffmpeg. Review it, then run
`just readme-video-upload` with `gh` signed in to GitHub. This uploads the
existing MP4 as a GitHub attachment and updates the link in `README.md`.
Commit the README change to publish the new video there. Each upload creates
a new attachment.

`CHANGELOG.md` at the repo root is the changelog's only source: the docs'
Changelog page is generated from it when the site loads its config. A change a
user would notice adds a line under `## [Unreleased]` (Added, Changed, Fixed),
with its PR link; a release renames that heading to `## [x.y.z] - date` and
starts a new one.

Write for a user who hasn't seen the code: say what a feature is for before
how it works, short sentences, key tables for keys, and implementation detail
only under Internals. Use these terms: a **client** is a desktop window or
browser tab; things open **over a pane** (editors, browser) or as a
**dialog**. Keys are `<prefix> + x` after the prefix and `Ctrl+A`, `Cmd+C`
otherwise, with tmux notation (`C-a`) only for config values; "key bindings"
is two words, and it is "Git", not "git", outside commands.
