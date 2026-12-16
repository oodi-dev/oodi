---
title: "Backups"
sidebar:
  order: 8
---

`oodi backup` writes one archive of everything oodi saves about a server, as
of one moment, and [`oodi restore`](#restore) rebuilds the server from it. Make
one daily if losing your tasks, epics, or team accounts would hurt.

```sh
oodi backup                    # a file named by the time, in this directory
oodi backup /backups           # the same, in /backups
oodi backup today.tar.gz       # this file, which mustn't exist yet
```

It works while the server runs and while it's stopped, and you can keep
working. Use `--profile NAME` for another [profile](profiles.md). The file gets
its name only once it's complete, and only your account can read it. With `-`
it goes to stdout, for another program to
[encrypt](#encrypted-where-members-cant-delete-it).

:::caution
A backup holds access tokens, keys, and in team mode everyone's sign-in
sessions. oodi doesn't encrypt it. Anyone who can read it can get into your
server.
:::

In [team mode](access.md#team-mode), only admins and the access token can make
one. It's never available over oodi connect.

Health, in the About dialog, shows when the last backup was made. In team mode
it warns when there is none, or the last one is more than two days old. A backup
written to stdout counts once the next program has taken all of it. oodi can't
tell whether that program stored it.

## What's in it

- Sessions, windows, and pane layouts.
- Tasks, task profiles, workspaces, and epics, with the epics' docs and their
  Git history.
- Chats.
- Access tokens, passkeys, the oodi connect registration, and in team mode the
  members, their sessions, hashes of their personal access tokens, invites,
  photos, [audit log](access.md#audit-log), and with
  [single sign-on](sso.md#losing-access), the provider's refresh tokens.

It doesn't cover:

- **Repositories and worktrees.** Work that isn't pushed is only on the
  server's disk.
- **Members' homes**, with their agents' logins and history.
- **`config.toml`**, and files it names, such as the `[sso]` secret. Keep a copy:
  a team server needs its `[team]` section.
- Running programs, scrollback, and unsaved text in the editor.
- The built-in browser's and VS Code's data, and logs.
- A token set with `OODI_AUTH_TOKEN`.
- The `.imported` files left from [upgrading from
  0.0.252](../start/installation.mdx#from-00252-or-earlier). 0.0.252 can't
  restore a backup, so keep them, and the copy you made before upgrading, while
  you may want to [go back](../start/installation.mdx#going-back).

For repositories, worktrees, and homes, take snapshots of the disk, such as your
cloud provider's scheduled ones or ZFS or Btrfs snapshots, and push often. A
snapshot isn't a replacement for `oodi backup`: it's harder to restore one
server's state from, and it's often kept in the same account as the disk.

## A daily backup

On Linux, a systemd timer can run it. Create
`~/.config/systemd/user/oodi-backup.service`, with the path `command -v oodi`
prints:

```ini
[Unit]
Description=Back up oodi

[Service]
Type=oneshot
UMask=0077
ExecStartPre=/usr/bin/mkdir -p %h/oodi-backups
ExecStart=%h/.local/bin/oodi backup %h/oodi-backups
# Keep 14 days.
ExecStartPost=/usr/bin/find %h/oodi-backups -name "oodi-backup-*.tar.gz" -mtime +14 -delete
```

And `~/.config/systemd/user/oodi-backup.timer`:

```ini
[Unit]
Description=Back up oodi daily

[Timer]
OnCalendar=daily
Persistent=true

[Install]
WantedBy=timers.target
```

Then turn it on, let it run while you're signed out, and try it once:

```sh
systemctl --user daemon-reload
systemctl --user enable --now oodi-backup.timer
loginctl enable-linger
systemctl --user start oodi-backup.service
```

These files are on the same disk as the server, so also copy them to another
machine.

## Encrypted, where members can't delete it

Members of a team share the server's Unix account, so they, and their agents,
can read and delete any file that account can. Keep backups somewhere it has no
access to. Here root makes them, encrypted with
[age](https://age-encryption.org) for a key that isn't on the server. Create the
key on another machine with `age-keygen -o oodi-backup.key`, keep that file
safe, and use the public key it prints.

Save this as `/usr/local/sbin/oodi-backup`, owned by root with mode 0755. Change
the account (`oodi`), its home, the path to oodi, and the key:

```bash
#!/bin/bash
set -euo pipefail
umask 077
dir=/var/backups/oodi
mkdir -p "$dir"
file="$dir/oodi-$(date +%Y%m%d-%H%M%S).tar.gz.age"
trap 'rm -f "$file.partial"' EXIT
runuser -u oodi -- env HOME=/home/oodi /home/oodi/.local/bin/oodi backup - |
  age -r age1yourpublickey -o "$file.partial"
mv "$file.partial" "$file"
find "$dir" -name 'oodi-*.tar.gz.age' -mtime +14 -delete
```

`pipefail` matters: without it, a backup that fails partway would look complete.
Run the script from a timer as above, but in `/etc/systemd/system`, with
`ExecStart=/usr/local/sbin/oodi-backup` as the service's only command and
`systemctl` without `--user`.

This protects backups from members, not from losing the machine. Copy them
elsewhere too, so that the server can't delete those copies:

- Have another machine fetch them, with a login the server doesn't have.
- Or upload them to object storage with versioning or object lock, using
  credentials that can add files but not delete them, and that only root can
  read.

## Looking inside

The archive is a plain `tar.gz`. `state/` holds the files of the state
directory, and `manifest.json` lists them with their SHA-256 checksums, the
time, and the oodi version:

```sh
tar -tzf oodi-backup-20261215-030000.tar.gz
tar -xzOf oodi-backup-20261215-030000.tar.gz manifest.json
```

## Restore

`oodi restore` rebuilds a server from an archive, on the same machine or
another one:

```sh
oodi restore oodi-backup-20261215-030000.tar.gz
age -d -i oodi-backup.key oodi-20261215-030000.tar.gz.age | oodi restore -
```

1. Stop the old server for good, also if it's on another machine. Two servers
   with one backup's state would both push and merge, and both would answer
   for the same oodi connect address.
2. Install the oodi version that made the backup, or a later one.
3. Put back what isn't in the archive: `config.toml`, the repositories and
   worktrees at their old paths, and members' homes.
4. In a terminal outside oodi, run `oodi restore`, with `--profile NAME` for
   another [profile](profiles.md).
5. Start oodi, and [check it](#automation-is-paused) before you resume
   automation.

The whole archive is checked before anything changes. A damaged one, or one from
a later oodi version, is refused. What the restore replaces moves to
`state.before-restore-<time>` in the [state directory](profiles.md), and comes
back if the restore fails. That directory holds credentials: delete it once you
don't need it. If the restore is cut short, for example by a power failure, oodi
doesn't start until you run `oodi restore` again, which first puts the old state
back.

Sign-ins from before the restore end: everyone in a team signs in again, invites
have to be sent again, and open shells' tokens no longer work. Members make new
[personal access tokens](access.md#personal-access-tokens), and keep their
passkeys.

:::caution
Anyone you removed or demoted after the backup is back as they were. In team
mode, look through Settings → Members right after a restore. The server's access
token is the backup's too.
:::

On macOS and Linux, symbolic links in epics' docs are backed up if they stay
inside the state directory. Those that lead outside it can't be restored, so
`oodi backup` fails and names them. Remove the link, or copy the file it leads
to.

On Windows, `oodi backup` leaves out every symbolic link in epics' folders and
still succeeds, so replace links with the files they lead to, or copy those
separately. `oodi restore` there refuses an archive with any such link, for
example one made on macOS or Linux.

`chats`, `epics`, and `state.avatars` in the state directory must
be directories, not links to some elsewhere: `oodi restore` refuses to replace
what's behind a link.

### Automation is paused

A backup doesn't know what happened after it was made: a task may be merged
already, or its branch may be gone. So after a restore, nothing acts by itself.
Tasks, pushes, merges, conflict fixes, epic planners, and compactions wait, as
do chats due to continue after a usage limit. That lasts until someone resumes
it, also when you restart or upgrade oodi. Your own terminals and chats work, and
you can create drafts and edit or cancel tasks. Starting a task is refused.

A banner says so in every tab. First look through the tasks and epics:

- Cancel tasks that were finished, canceled, or redone since the backup, and any
  others you don't want. Do it before you resume: they can run, push, and merge
  right after.
- Tasks whose repository or worktree isn't on this machine are marked
  **Repository or worktree gone**. Put it back at the path shown, or cancel the
  task. If it's back when you resume, the task goes on by itself, unless it was
  also waiting for you for another reason. If you put it back later, choose
  **Retry** then. oodi doesn't make the worktree again, as it may have held
  work that wasn't pushed.

Then choose **Resume** in the banner or run `oodi automation resume`. In team
mode only admins can. Unfinished tasks go on at once. `oodi automation` says
whether it's paused.

### Try it: a restore drill

A backup you've never restored may not be one. Every few months, restore the
latest into a new directory, beside the running server. Open a terminal outside
oodi, with bash or zsh, and use it for the whole drill:

```sh
drill=$(mktemp -d) && export XDG_STATE_HOME="$drill/state" XDG_CONFIG_HOME="$drill/config"
oodi restore oodi-backup-20261215-030000.tar.gz
rm -f "$drill/state/oodi/state.connect"
oodi --port 8099
```

The first command keeps everything the drill writes, and its settings, apart from
the real server's. The third keeps the copy off oodi connect, where it would
compete with the real server. The last starts it with default settings and without
team mode, on a port of its own, and you sign in with the access token in
`$drill/state/oodi/state.token`. **Don't resume automation in it**: its tasks are
your real ones.

Check that the latest tasks, epics, and chats are there, and open an epic's docs.
Note how long it took, and whether you found the archive, its key, and
`config.toml` without the server's disk. Then stop it with Ctrl-C, delete the
copy, which holds credentials, and close the terminal:

```sh
rm -rf "${drill:?}"
```
