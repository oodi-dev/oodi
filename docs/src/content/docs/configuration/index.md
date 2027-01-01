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

If oodi can't parse the file or fetch a remote color scheme, it keeps the
last valid configuration or uses defaults. Choose **Show error** for the
full diagnostic and the server file path when available. Resolve the problem,
then save `config.toml` on the server again. oodi reloads it when it changes
and closes the banner once it loads.

## Settings

Press `<prefix> + :` and choose `config: open settings` for live previews.
The sections are listed beside the settings. On phones and in small windows,
the list comes first. Open a section, then use Back or Escape to
return to the list. Phones leave out what they have no use for, such as key binds. With a keyboard, use the arrow keys to move through the
sections and Right to enter one.

Settings keeps pending changes as you switch sections or search. Press
Escape to clear a search. If you close Settings with pending changes,
**Keep editing** returns to your draft. **Discard changes** ends the
previews and closes Settings. Opening a task from a notification asks
the same question. In team mode, save your name and email separately
on **Account**.

**Apply** changes the running server for all tabs until it restarts or
reloads `config.toml`. **Save to config.toml** writes pending server
changes and all temporary overrides to the file, preserving comments and
other settings. If Save fails, **Config file** opens with a preview you can
copy. Switch to **Home Manager** for the same settings as Nix, to replace your
[`programs.oodi.settings`](../start/installation.mdx#nix).
Type a name in the search field to find settings across sections.

![The Settings dialog showing General](../../../assets/screenshots/settings-dark.png)
![The Settings dialog showing General](../../../assets/screenshots/settings-light.png)

Outside team mode, the sidebar’s appearance and animation controls and the
command palette’s color and font pickers work like Apply. To remove all
temporary overrides, open **Config file** and confirm **Reset temporary
settings**. This keeps pending edits and leaves the file unchanged.

In **Notifications**, the OS notification preference and minimum level
apply to the server. Each browser also needs permission. If delivery is
blocked, allow notifications in the browser’s site settings.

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
shared overrides. **Reset shared settings** in that section removes temporary
overrides for everyone. Edit `config.toml` to change shared display defaults.

## Updates

oodi checks GitHub about once a day, and again when About oodi opens. When
an update is available, it shows a toast and a dot on both the sidebar’s
**More** button and its **About oodi** menu item,
and About marks the version with an arrow (a check when it is up to date). See [Upgrading](../start/installation.mdx#upgrading). Set
`check-for-updates = false` to disable checks.

If About can't get a result, check your connection to the oodi server.
If the server reports a failed GitHub check, try again later or check the
server log. **Retry update check** checks the latest version without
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
