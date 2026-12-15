---
title: "Profiles and persistence"
sidebar:
  order: 5
---

## What is saved

oodi saves its sessions, windows, pane layouts, names, and each pane's
directory to a state file:

```text
~/.local/state/oodi/state.json
```

The state file follows `$XDG_STATE_HOME`. After a restart, panes start fresh
shells in their saved directories.
[`oodi upgrade`](../internals/upgrade.md) preserves running programs and
scrollback.

Tasks, workspaces, and epics are saved beside it, in `tasks.json`,
`workspaces.json`, and `oodi.db`. Keep the profile on a local disk. The first
start imports `epics.json` and keeps it as `epics.json.imported`. Epic docs
stay in their Git folders. [`oodi backup`](backup.md) writes a copy of
all saved state to one file.

If oodi can't create the first database, a personal server still starts
with epic changes disabled. Check Health for the cause, fix it, then
restart to retry the import. A team server waits for a successful import
before starting.

### Damaged files

If `oodi.db` is damaged or needs a newer version, oodi refuses to start.
Use a compatible version or [restore a backup](backup.md). A running
database can have recent changes in `oodi.db-wal`, so use `oodi backup`
to take a copy.

For JSON files, including `epics.json` before import, oodi keeps the original:

- A damaged file, or one from an incompatible version, is renamed, for example
  to `tasks.json.damaged-1765800000`. oodi starts without it and shows where it
  is.
- A file oodi can't read, for example because of its permissions, stays where
  it is. Your changes to those records are refused until you fix the file and
  restart oodi. If either the tasks or the workspaces file can't be read,
  neither is saved.
- In [team mode](access.md), the server doesn't start until you repair the file,
  restore a copy, or move it away.

To restore a damaged file, stop oodi and put a repaired copy back under its old
name. This replaces anything added since. Delete the `.damaged-` file once you
don't need it. While it's there, oodi keeps old chats and other records that may
belong to it, and lists it in Health. You can't close or delete epics while a
tasks or workspaces copy is there. Tasks whose workspace didn't load wait until
you restore the file, or delete the copy and restart oodi. If the copy doesn't
show which numbers were used, new ones start from a large number.

### Failed saves

If oodi can't save a change you make to a task, workspace, or epic, for example
because the disk is full, it shows an error and doesn't make the change. Changes
oodi makes itself as tasks go on are kept in memory and saved once that works
again. Stopping oodi before then loses them, and `oodi upgrade` is refused.

Health's Saving row shows the last error and when it happened, and warns when
the disk is almost full.

## Profiles

A profile is a separate server with its own sessions, state file, and
[access token](access.md#token-files):

```sh
oodi --profile work --port 8005
oodi --profile personal --port 8006
```

A profile's files are in `~/.local/state/oodi/<profile>/`. Only one server
can run a profile at a time.
