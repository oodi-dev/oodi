---
title: "Configuration"
sidebar:
  order: 1
  label: "Overview"
---

oodi reads one TOML file, created on first launch:

```text
~/.config/oodi/config.toml
```

It follows `$XDG_CONFIG_HOME`; on Windows it is `%APPDATA%\oodi\config.toml`.
Every field is optional. `oodi generate-config` prints them all with their
defaults, as does [All options](reference.md).

```toml
prefix = "C-b"
editor = "pane"

[terminal]
font-family = "JetBrains Mono"
font-size = 16
```

## Changes apply live

Saving updates every connected client. Log levels apply at server startup,
`[vscode] server` when VS Code starts, and most of `[multipass]` when oodi
creates the VM.

If the file can't be parsed, oodi keeps the last valid configuration and
shows a banner until it is fixed. Choose **Show error** for the full
diagnostic and the server file path when available. Fix the file and save
it again. The banner closes when oodi loads the file.

## Settings

Press `<prefix> + :` and choose `config: open settings` for live previews.
**Apply** changes the running server until it restarts or reloads
`config.toml`. **Save** edits the file and preserves comments and other
settings. The **Config file** tab shows the file Save would write, to copy
when the file is read-only; a failed Save opens it. Switch it to **Home
Manager** for the same settings as Nix, to replace your
[`programs.oodi.settings`](../start/installation.mdx#nix).
To find a setting, type its name: the search field above the tabs lists
matches from every tab.

![The Settings dialog on its General tab](../../../assets/screenshots/settings-dark.png)
![The Settings dialog on its General tab](../../../assets/screenshots/settings-light.png)

The command palette's color and font pickers work like Apply.

### Team display preferences

In team mode, **This browser** covers appearance, animations, both color
schemes, and the terminal font family, weight, and size. The sidebar and
command palette remember these choices immediately. In Settings, **Apply to
browser** keeps your preview. Tabs in the same browser profile at the same
address share these choices, even if you change accounts. If browser storage
is unavailable, changes last until you reload the tab.

Each choice overrides just that server default. For example, if you change
only the font size, a new default family still takes effect. A missing scheme
or font falls back to the server setting. **Use server defaults** in General
or Terminal immediately clears all your display choices and display edits.
It keeps any pending shared edits.

**Shared with everyone** changes the server. When you edit both groups,
Apply or Save keeps your display choices in the browser and sends only the
shared edits to the server. The **Config file** preview and Save include
shared overrides. **Reset shared settings** on that tab removes temporary
overrides for everyone. Edit `config.toml` to change shared display defaults.

## Updates

oodi checks GitHub about once a day, and again when About oodi opens. When
an update is available, it shows a toast and a dot on the About oodi button,
and About marks the version with an arrow (a check when it is up to date). See [Upgrading](../start/installation.mdx#upgrading). Set
`check-for-updates = false` to disable checks.

If the check fails, make sure the server can reach GitHub and choose
**Retry update check** in About. This checks the latest version without
installing anything.

## Where things are set

| To change                         | See                                          |
| --------------------------------- | -------------------------------------------- |
| The prefix and key bindings       | [Key bindings](keybindings.md)               |
| Colors, fonts, wallpapers         | [Appearance](../features/appearance.md)      |
| What `<prefix> + e` opens         | [Editors](../features/editors.md)            |
| The sandbox VM                    | [Sandboxed sessions](../features/sandbox.md) |
| Notifications                     | [Coding agents](../agents/index.md#notifications) |
| Separate servers and saved state  | [Profiles](profiles.md)                      |
| Server flags and every command    | [All commands](commands.md)                  |
