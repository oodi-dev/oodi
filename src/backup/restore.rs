//! `oodi restore ARCHIVE`. Unpacks and checks the whole archive in a
//! directory beside the state, settles what mustn't come back as it was, and
//! only then moves the old state aside and the new one in place. A journal
//! says how far that got, so one cut short is undone.

use std::collections::{HashMap, HashSet};
use std::io::{ErrorKind, IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use aws_lc_rs::digest::{Context, SHA256};
use flate2::read::MultiGzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tar::EntryType;

use super::archive::{Content, Entry, Manifest, FORMAT, MANIFEST, STATE};
use super::capture::{self, Staging, UNPACKING};
use super::{cli, private_dir, CANCELED, CHUNK};
use crate::pause::{self, AutomationPause};
use crate::persistence::ProfileLock;
use crate::{connect, epics, saved_state, team};

/// While the old state is swapped for the new one: a `Journal`.
const JOURNAL: &str = "state.restoring";
/// What the old state is moved to, with the time.
const ASIDE: &str = "state.before-restore-";
/// More than the manifest of any real backup.
const MAX_MANIFEST: u64 = 512 * 1024 * 1024;

/// The error of a canceled restore.
const INTERRUPTED: &str = "interrupted";

/// Writes a file or directory to the disk; tests have it fail.
type Flush<'a> = &'a dyn Fn(&std::fs::File) -> std::io::Result<()>;

/// Set once files are being swapped, which Ctrl-C doesn't stop.
static SWAPPING: AtomicBool = AtomicBool::new(false);

#[derive(clap::Args, Clone, Debug)]
pub struct RestoreArgs {
    /// The archive `oodi backup` wrote, or - for stdin.
    pub archive: PathBuf,
}

pub async fn run(profile: Option<&str>, args: &RestoreArgs) -> i32 {
    match restore(profile, args).await {
        Ok(restored) => {
            print!("{}", restored.text());
            0
        }
        Err(error) if error == INTERRUPTED => {
            eprintln!("oodi: restore canceled, so nothing changed");
            cli::INTERRUPTED
        }
        Err(error) => {
            eprintln!("oodi: {error}");
            1
        }
    }
}

/// What a restore did, to tell the user.
#[derive(Debug)]
pub(super) struct Restored {
    created_at: u64,
    state_dir: PathBuf,
    /// Where the old state is, if there was any.
    aside: Option<PathBuf>,
    /// How many members the backup has.
    members: usize,
}

impl Restored {
    fn text(&self) -> String {
        let mut text = format!(
            "Restored the backup of {} to {}.\n",
            super::local_time(self.created_at),
            self.state_dir.display()
        );
        if let Some(aside) = &self.aside {
            text.push_str(&format!(
                "What was there is in {}. It holds credentials: delete it once you don't need \
                 it.\n",
                aside.display()
            ));
        }
        if self.members > 0 {
            text.push_str(
                "Every member must sign in again and make new personal access tokens. Check Settings → Members: anyone removed \
                 since the backup is back.\n",
            );
        }
        text.push_str(
            "Automation is paused. Start oodi, check the tasks, then choose Resume in the \
             banner or run `oodi automation resume`.\n",
        );
        text
    }
}

async fn restore(profile: Option<&str>, args: &RestoreArgs) -> Result<Restored, String> {
    let env = |name| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    if profile.is_none() && env("OODI_API_URL") {
        return Err(
            "this pane's server is running, and a restore needs it stopped: run this in a \
             terminal outside oodi, or name another profile with --profile"
                .into(),
        );
    }
    let state_file = crate::persistence::state_path(profile)?
        .ok_or("cannot resolve the oodi state directory")?;
    let archive = args.archive.clone();
    let work = tokio::task::spawn_blocking(move || {
        let from: Box<dyn Read> = if archive == Path::new("-") {
            let stdin = std::io::stdin();
            if stdin.is_terminal() {
                return Err("name an archive, or pipe one in".into());
            }
            Box::new(stdin)
        } else {
            let file = std::fs::File::open(&archive)
                .map_err(|e| format!("can't read {}: {e}", archive.display()))?;
            Box::new(file)
        };
        restore_from(from, &state_file)
    });
    let mut work = std::pin::pin!(work);
    let done = tokio::select! {
        done = &mut work => done,
        () = cli::interrupted() => loop {
            // It stops at the next read, and cleans up.
            match tokio::time::timeout(Duration::from_secs(5), &mut work).await {
                Ok(done) => break done,
                Err(_) if SWAPPING.load(Ordering::SeqCst) => {}
                Err(_) => return Err(INTERRUPTED.into()),
            }
        },
    };
    done.map_err(|e| e.to_string())?
}

/// Restores the archive `from` as the profile of `state_file`.
pub(super) fn restore_from(from: impl Read, state_file: &Path) -> Result<Restored, String> {
    let dir = state_file.parent().unwrap_or(Path::new("."));
    if !dir.is_dir() {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder
            .create(dir)
            .map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    // Its file stays, also in a directory made here: see `ProfileLock`.
    let _lock = ProfileLock::acquire(state_file).map_err(|_| {
        format!(
            "oodi is running with the state in {}: stop it first",
            dir.display()
        )
    })?;
    restore_locked(from, dir, &flush)
}

/// `restore_from`, holding the lock of the profile in `dir`.
fn restore_locked(from: impl Read, dir: &Path, flush: Flush) -> Result<Restored, String> {
    undo_cut_short(dir, flush)?;
    // Others' would hold the lock.
    capture::remove_left(dir, &[UNPACKING], Duration::ZERO);
    let staging = Staging::named(dir, UNPACKING).map_err(capture::Error::text)?;
    let manifest = unpack(from, staging.path(), flush)?;
    let members = settle(staging.path(), dir, &manifest, flush)?;
    let aside = swap(dir, &staging, flush, || {})?;
    Ok(Restored {
        created_at: manifest.created_at,
        state_dir: dir.to_owned(),
        aside,
        members,
    })
}

/// Has a file's contents, or a directory's entries, survive a crash, with any
/// error writing them.
fn flush(file: &std::fs::File) -> std::io::Result<()> {
    // Without the disk's own cache on macOS, which takes far longer. The
    // last one, of the journal's removal, includes it.
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        match unsafe { libc::fsync(file.as_raw_fd()) } {
            0 => Ok(()),
            _ => Err(std::io::Error::last_os_error()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    file.sync_all()
}

fn flush_dir(dir: &Path, flush: Flush) -> Result<(), String> {
    // Windows opens none this way, and orders renames itself.
    if cfg!(not(unix)) {
        return Ok(());
    }
    let flushed = std::fs::File::open(dir).and_then(|file| flush(&file));
    match flushed {
        // Some filesystems can't.
        Err(error)
            if matches!(
                error.kind(),
                ErrorKind::InvalidInput | ErrorKind::Unsupported
            ) =>
        {
            Ok(())
        }
        flushed => flushed.map_err(|e| failed(dir, e)),
    }
}

/// `flush_dir` for `dir` and every directory below it.
fn flush_dirs(dir: &Path, flush: Flush) -> Result<(), String> {
    for entry in std::fs::read_dir(dir).map_err(|e| failed(dir, e))? {
        let entry = entry.map_err(|e| failed(dir, e))?;
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            flush_dirs(&entry.path(), flush)?;
        }
    }
    flush_dir(dir, flush)
}

fn failed(path: &Path, error: std::io::Error) -> String {
    format!("{}: {error}", path.display())
}

/// Where an archive's entry goes, below the state directory.
#[derive(Debug, PartialEq)]
enum Place {
    /// `state/` itself.
    Root,
    /// One of its directories a backup has files in.
    Dir(PathBuf),
    /// A file there, or a chat or photo.
    File(PathBuf),
    /// Somewhere in the epics' folders, where anything may be.
    Epics(PathBuf),
}

/// Places `path` from an archive, which must be one `oodi backup` writes, so
/// it can't name anything outside the state directory or not a backup's.
fn place(path: &str) -> Result<Place, String> {
    let refused = || format!("it has {path:?}, which isn't a backup's");
    let mut parts = path.strip_suffix('/').unwrap_or(path).split('/');
    if parts.next() != Some(STATE) {
        return Err(refused());
    }
    let parts: Vec<&str> = parts.collect();
    let plain = |part: &&str| {
        !matches!(*part, "" | "." | "..")
            && !part.contains('\0')
            && !(cfg!(windows) && part.contains(['\\', ':']))
    };
    if !parts.iter().all(plain) {
        return Err(refused());
    }
    let to: PathBuf = parts.iter().collect();
    Ok(match parts[..] {
        [] => Place::Root,
        [name] if capture::held_in(name).is_some() => Place::Dir(to),
        [name] if capture::holds(name) => Place::File(to),
        [dir, name, ..] if capture::held_in(dir).is_some_and(|held| held(name)) => {
            if dir == epics::DIR_NAME {
                Place::Epics(to)
            } else if parts.len() == 2 {
                Place::File(to)
            } else {
                return Err(refused());
            }
        }
        _ => return Err(refused()),
    })
}

/// Unpacks the archive into `to`, an empty directory, and checks it against
/// its manifest. Never writes through a link: every directory written to was
/// made here, and nothing replaces anything.
fn unpack(from: impl Read, to: &Path, flush: Flush) -> Result<Manifest, String> {
    let bad = |error: String| format!("can't restore this archive: {error}");
    let broken = |e: std::io::Error| match CANCELED.load(Ordering::Relaxed) {
        true => INTERRUPTED.to_owned(),
        false => bad(format!("it's cut short, damaged, or not a backup ({e})")),
    };
    let gz = MultiGzDecoder::new(std::io::BufReader::with_capacity(CHUNK, from));
    let mut tar = tar::Archive::new(gz);
    let mut found: HashMap<String, Content> = HashMap::new();
    let mut dirs = HashSet::from([PathBuf::new()]);
    let mut manifest: Option<Vec<u8>> = None;
    for entry in tar.entries().map_err(broken)? {
        let mut entry = entry.map_err(broken)?;
        if CANCELED.load(Ordering::Relaxed) {
            return Err(INTERRUPTED.into());
        }
        let path = std::str::from_utf8(&entry.path_bytes())
            .map_err(|_| bad("it has a name that isn't UTF-8".into()))?
            .to_owned();
        if manifest.is_some() {
            return Err(bad(format!("{path:?} comes after its manifest")));
        }
        let kind = entry.header().entry_type();
        if path == MANIFEST && kind == EntryType::Regular {
            let mut json = Vec::new();
            let read = entry.by_ref().take(MAX_MANIFEST + 1).read_to_end(&mut json);
            if read.map_err(broken)? as u64 > MAX_MANIFEST {
                return Err(bad("its manifest is too large".into()));
            }
            manifest = Some(json);
            continue;
        }
        if path.ends_with('/') && kind != EntryType::Directory {
            return Err(bad(format!("{path:?} isn't a directory")));
        }
        let placed = place(&path).map_err(bad)?;
        let below = match &placed {
            Place::Root => continue,
            Place::Dir(below) | Place::File(below) | Place::Epics(below) => below.clone(),
        };
        let parent = below.parent().unwrap_or(Path::new(""));
        if !dirs.contains(parent) {
            return Err(bad(format!("{path:?} isn't in a directory of it")));
        }
        let at = to.join(&below);
        let modified = entry.header().mtime().unwrap_or(0);
        let content = match (kind, &placed) {
            (EntryType::Directory, Place::Dir(_) | Place::Epics(_)) => {
                private_dir(&at).map_err(|e| failed(&at, e))?;
                dirs.insert(below);
                continue;
            }
            // An epic's folder is one, not a file, as is a compaction's
            // worktree.
            (EntryType::Regular | EntryType::Symlink, Place::Epics(_))
                if below.components().count() == 2
                    || parent == Path::new(epics::DIR_NAME).join(epics::folder::COMPACTIONS) =>
            {
                return Err(bad(format!("{path:?} isn't a directory")));
            }
            (EntryType::Regular, Place::File(_) | Place::Epics(_)) => {
                let owner = match &placed {
                    Place::Epics(_) => entry.header().mode().unwrap_or(0) & 0o700 | 0o400,
                    _ => 0o600,
                };
                write_file(&mut entry, &at, owner, modified, flush).map_err(|e| match e {
                    Failure::Read(e) => broken(e),
                    Failure::Write(e) => failed(&at, e),
                })?
            }
            (EntryType::Symlink, Place::Epics(_)) => {
                let link = entry.link_name_bytes().unwrap_or_default().into_owned();
                let link = String::from_utf8(link)
                    .map_err(|_| bad(format!("{path:?} links to a name that isn't UTF-8")))?;
                if capture::leaves(&path, &link) {
                    return Err(bad(format!(
                        "{path:?} links to {link:?}, outside the state directory"
                    )));
                }
                symlink(&link, &at).map_err(|e| failed(&at, e))?;
                Content::Link { link }
            }
            _ => return Err(bad(format!("{path:?} isn't of a kind a backup has"))),
        };
        found.insert(path, content);
    }
    // To its end, so a checksum there counts too.
    std::io::copy(&mut tar.into_inner(), &mut std::io::sink()).map_err(broken)?;
    let manifest = manifest
        .ok_or_else(|| bad("it has no manifest, so it's cut short or not a backup".into()))?;
    check(&manifest, found).map_err(bad)
}

/// Checks what was `found` in the archive against its manifest.
fn check(json: &[u8], mut found: HashMap<String, Content>) -> Result<Manifest, String> {
    #[derive(Deserialize)]
    struct Version {
        format: u32,
        oodi: String,
    }
    let damaged = |e| format!("its manifest is damaged ({e})");
    // First, as the rest of a later format may differ.
    let version: Version = serde_json::from_slice(json).map_err(damaged)?;
    let ours = crate::config::VERSION;
    let numbers = crate::upgrade_status::parse_version(&version.oodi);
    if version.format == 0 || numbers.is_none_or(|numbers| numbers.len() != 3) {
        return Err(format!(
            "its manifest is damaged (format {}, oodi {:?})",
            version.format, version.oodi
        ));
    }
    if version.format > FORMAT || crate::upgrade_status::is_newer(&version.oodi, ours) {
        return Err(format!(
            "oodi {} made it, and this is {ours}: install that version or a later one",
            version.oodi
        ));
    }
    let manifest: Manifest = serde_json::from_slice(json).map_err(damaged)?;
    for Entry { path, content } in &manifest.files {
        match found.remove(path) {
            None => return Err(format!("{path:?} is missing")),
            Some(got) if got != *content => {
                return Err(format!("{path:?} doesn't match its checksum"));
            }
            Some(_) => {}
        }
    }
    match found.keys().next() {
        Some(path) => Err(format!("{path:?} isn't in its manifest")),
        None => Ok(manifest),
    }
}

#[cfg(unix)]
fn symlink(target: &str, at: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, at)
}

#[cfg(not(unix))]
fn symlink(_: &str, _: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other("links can't be restored here"))
}

enum Failure {
    Read(std::io::Error),
    Write(std::io::Error),
}

/// Writes a new file, owner-only with mode `mode`, changed at `modified`,
/// which old chats are pruned by.
fn write_file(
    from: &mut impl Read,
    to: &Path,
    mode: u32,
    modified: u64,
    flush: Flush,
) -> Result<Content, Failure> {
    let mut file = crate::discovery::create_private_file(to).map_err(Failure::Write)?;
    let mut hash = Context::new(&SHA256);
    let mut size = 0;
    let mut buffer = vec![0; CHUNK];
    loop {
        if CANCELED.load(Ordering::Relaxed) {
            return Err(Failure::Read(ErrorKind::Interrupted.into()));
        }
        let n = match from.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => n,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(Failure::Read(error)),
        };
        hash.update(&buffer[..n]);
        size += n as u64;
        file.write_all(&buffer[..n]).map_err(Failure::Write)?;
    }
    let _ = file.set_modified(std::time::UNIX_EPOCH + Duration::from_secs(modified));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(mode))
            .map_err(Failure::Write)?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    flush(&file).map_err(Failure::Write)?;
    let sha256 = hash.finish();
    let sha256 = sha256.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    Ok(Content::File { size, sha256 })
}

/// Checks that this oodi loads the state unpacked in `staged`, and changes
/// what mustn't come back as it was: sessions, invites, and the key they and
/// pane tokens are signed with end, automation is paused, and paths in the
/// old state directory name `dir`. Returns how many members there are.
fn settle(staged: &Path, dir: &Path, manifest: &Manifest, flush: Flush) -> Result<usize, String> {
    let unfit = |error: String| {
        let error = error.replace(&format!("{}/", staged.display()), "");
        format!(
            "can't restore this archive: {error}. oodi {} made it: try restoring it with that \
             version, then upgrade",
            manifest.oodi
        )
    };
    saved_state::check(staged).map_err(unfit)?;
    let state_file = staged.join("state.json");
    if let Some(json) = read(&state_file)? {
        serde_json::from_slice::<Vec<crate::session::manager::SessionSnapshot>>(&json)
            .map_err(|e| unfit(format!("state.json: {e}")))?;
    }
    let users = team::users::path(&state_file);
    let restored_at = crate::tasks::now();
    let mut members = 0;
    if crate::database::members_imported(staged).map_err(|e| unfit(e.to_string()))? {
        members = crate::database::end_access(staged, restored_at)
            .map_err(|e| unfit(format!("oodi.db: {e}")))?;
        if users.try_exists().map_err(|e| failed(&users, e))? {
            std::fs::remove_file(&users).map_err(|e| failed(&users, e))?;
        }
    } else if let Some(json) = read(&users)? {
        let mut store: team::users::Store = serde_json::from_slice(&json)
            .map_err(|_| unfit("state.users: invalid member store".into()))?;
        members = store.members.len();
        store.end_access();
        store.save(&users)?;
    }
    // Signs team sessions, pane tokens, and sign-ins over oodi connect.
    connect::session::write_secret(&connect::session::key_path(&state_file))?;
    move_panes(staged, &manifest.state_dir, dir)?;
    move_epics(staged, &manifest.state_dir, dir)?;
    move_compactions(staged, dir, flush)?;
    pause::write(
        &state_file,
        &AutomationPause {
            restored_at: Some(restored_at),
            backup_at: Some(manifest.created_at),
        },
    )?;
    // Before the old state moves; files are already.
    flush_dirs(staged, flush)?;
    Ok(members)
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(failed(path, error)),
    }
}

/// Renames the state directory `old` to `new` in `path`, if it's one in it.
fn move_path(path: &mut Value, old: &str, new: &Path) {
    let below = path.as_str().and_then(|path| path.strip_prefix(old));
    if let Some(below) =
        below.filter(|below| below.is_empty() || below.starts_with(std::path::is_separator))
    {
        *path = format!("{}{below}", new.display()).into();
    }
}

/// Edits the JSON file `name`, if it's there.
fn edit(
    staged: &Path,
    name: &str,
    change: impl FnOnce(&mut Value) -> Result<(), String>,
) -> Result<(), String> {
    let path = staged.join(name);
    let Some(json) = read(&path)? else {
        return Ok(());
    };
    let mut value = serde_json::from_slice(&json).map_err(|e| format!("{name}: {e}"))?;
    change(&mut value)?;
    let json = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
    crate::persistence::write_private(&path, &json)
}

/// An array's items, none if it isn't one.
fn items(value: &mut Value) -> std::slice::IterMut<'_, Value> {
    value
        .as_array_mut()
        .map(Vec::as_mut_slice)
        .unwrap_or_default()
        .iter_mut()
}

/// Moves the directories and open files of panes in epics' folders.
fn move_panes(staged: &Path, old: &str, new: &Path) -> Result<(), String> {
    edit(staged, "state.json", |sessions| {
        let windows = items(sessions).flat_map(|session| items(&mut session["windows"]));
        for pane in windows.flat_map(|window| items(&mut window["panes"])) {
            if pane["cwd_remote"] == true {
                continue;
            }
            move_path(&mut pane["cwd"], old, new);
            let editor = &mut pane["editor"];
            if editor.is_object() {
                items(&mut editor["files"]).for_each(|file| move_path(file, old, new));
                move_path(&mut editor["active"], old, new);
                move_path(&mut editor["root"], old, new);
            }
        }
        Ok(())
    })
}

/// Moves epics' repositories in the state directory, and has each compaction
/// name its own worktree below it, as closing one deletes what it names. A
/// path that ends otherwise isn't one oodi saved.
fn move_epics(staged: &Path, old: &str, new: &Path) -> Result<(), String> {
    let change = |saved: &mut Value| {
        for epic in items(&mut saved["epics"]) {
            move_path(&mut epic["repo"], old, new);
            let id = epic["id"].as_u64();
            let compaction = &mut epic["compaction"];
            if compaction.is_null() {
                continue;
            }
            let (Some(id), Some(number)) = (id, compaction["number"].as_u64()) else {
                return Err(format!("{}: a compaction has no number", epics::FILE_NAME));
            };
            let root = Path::new(epics::DIR_NAME);
            let tree = epics::compact::worktree_path(root, id, number);
            let named = compaction["worktree"].as_str().unwrap_or_default();
            // Old state may have moved by hand, so only where it ends counts.
            if !Path::new(named).ends_with(&tree) {
                return Err(format!(
                    "can't restore this archive: the compaction of epic E{id} names {named:?}, \
                     which isn't its worktree"
                ));
            }
            compaction["worktree"] = new.join(&tree).to_string_lossy().into();
        }
        Ok(())
    };
    if staged
        .join(crate::database::NAME)
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        let error = |e: Box<dyn std::error::Error>| format!("oodi.db: {e}");
        let (saved, _) = crate::database::inspect(staged)
            .map_err(error)?
            .ok_or("missing database")?;
        let mut value = serde_json::to_value(saved).map_err(|e| e.to_string())?;
        change(&mut value)?;
        crate::database::restore_epics(
            staged,
            &serde_json::from_value(value).map_err(|e| e.to_string())?,
        )
        .map_err(error)
    } else {
        edit(staged, epics::FILE_NAME, change)
    }
}

/// Has compactions' worktrees and their epics' repositories name each other
/// where they'll be, as Git records absolute paths.
fn move_compactions(staged: &Path, dir: &Path, flush: Flush) -> Result<(), String> {
    let root = Path::new(epics::DIR_NAME);
    let trees = root.join(epics::folder::COMPACTIONS);
    let entries = match std::fs::read_dir(staged.join(&trees)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(failed(&staged.join(&trees), error)),
    };
    for entry in entries {
        let entry = entry.map_err(|e| failed(&staged.join(&trees), e))?;
        let name = entry.file_name();
        // `<epic>-<number>`, and Git's name for it in the repository.
        let Some(epic) = name.to_str().and_then(|name| name.split('-').next()) else {
            continue;
        };
        let tree = trees.join(&name);
        let link = tree.join(".git");
        // Only files, never what a link names.
        let plain = |path: &Path| {
            std::fs::symlink_metadata(staged.join(path)).is_ok_and(|meta| meta.is_file())
        };
        if !plain(&link) {
            continue;
        }
        let text = std::fs::read_to_string(staged.join(&link))
            .map_err(|e| failed(&staged.join(&link), e))?;
        let Some(admin) = text.trim().rsplit(['/', '\\']).next() else {
            continue;
        };
        let admin = root.join(epic).join(".git/worktrees").join(admin);
        let back = admin.join("gitdir");
        if !plain(&back) {
            continue;
        }
        // As Git writes them: on Windows, it misreads a worktree's path that
        // ends in `\.git`.
        let spelled = |path: &Path| {
            let path = dir.join(path).display().to_string();
            if cfg!(windows) {
                path.replace('\\', "/")
            } else {
                path
            }
        };
        for (file, text) in [
            (&link, format!("gitdir: {}\n", spelled(&admin))),
            (&back, format!("{}\n", spelled(&link))),
        ] {
            let path = staged.join(file);
            std::fs::File::create(&path)
                .and_then(|mut file| {
                    file.write_all(text.as_bytes())?;
                    flush(&file)
                })
                .map_err(|e| failed(&path, e))?;
        }
    }
    Ok(())
}

/// How far a swap got can be told from where things are: what's in `aside`
/// was moved there, and what isn't in `staged` was moved in.
#[derive(Serialize, Deserialize)]
struct Journal {
    /// In the state directory.
    aside: PathBuf,
    staged: PathBuf,
    /// What the backup brings, relative to the state directory.
    brings: Vec<PathBuf>,
}

/// Directories of the state directory that other profiles may share.
const SHARED: [&str; 3] = ["chats", "state.avatars", epics::DIR_NAME];

/// Checks that moves below `dir` stay there: a shared directory that is a link
/// would lead them elsewhere.
fn check_shared(dir: &Path) -> Result<(), String> {
    for name in SHARED {
        let path = dir.join(name);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Ok(_) => {
                return Err(format!(
                    "{} is a link or a file, and a restore needs a directory there: move its \
                     files there, or remove it",
                    path.display()
                ))
            }
            Err(error) => return Err(failed(&path, error)),
        }
    }
    Ok(())
}

/// What in `dir` a restore replaces, relative to it: all a backup has, and
/// what only held for the old state. Entries of shared directories, such as
/// `chats/`, are named one by one, as a profile of that name keeps its state
/// there too. A directory where a file goes is a profile of such a name.
fn replaced(dir: &Path) -> Result<Vec<PathBuf>, String> {
    check_shared(dir)?;
    let mut all = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|e| failed(dir, e))? {
        let entry = entry.map_err(|e| failed(dir, e))?;
        let name = entry.file_name();
        let Some(text) = name.to_str() else { continue };
        let is_dir = |entry: &std::fs::DirEntry| {
            entry
                .file_type()
                .map(|kind| kind.is_dir())
                .map_err(|e| failed(&entry.path(), e))
        };
        if let Some(held) = capture::held_in(text) {
            let inner = std::fs::read_dir(entry.path()).map_err(|e| failed(&entry.path(), e))?;
            for inner in inner {
                let inner = inner.map_err(|e| failed(&entry.path(), e))?;
                let ours = inner.file_name().to_str().is_some_and(held);
                if ours && (text == epics::DIR_NAME || !is_dir(&inner)?) {
                    all.push(Path::new(&name).join(inner.file_name()));
                }
            }
        } else if (capture::holds(text)
            || crate::database::SIDECARS.contains(&text)
            || text == crate::database::BACKUP_QUEUE
            || text == "state.last-backup"
            || text == "state.paused")
            && !is_dir(&entry)?
        {
            all.push(name.into());
        }
    }
    all.sort();
    Ok(all)
}

fn exists(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

/// Moves `what` from one directory to the other, where nothing has its name.
fn shift(what: &Path, from: &Path, to: &Path) -> Result<(), String> {
    let (from, to) = (from.join(what), to.join(what));
    if let Some(parent) = to.parent().filter(|parent| !parent.is_dir()) {
        private_dir(parent).map_err(|e| failed(parent, e))?;
    }
    if exists(&to) {
        return Err(failed(&to, ErrorKind::AlreadyExists.into()));
    }
    std::fs::rename(&from, &to).map_err(|e| failed(&from, e))
}

/// Moves the state in `dir` aside and the one in `staging` in its place, or
/// neither. Returns where the old state is, if there was any. `between`, for
/// tests, runs after each move.
pub(super) fn swap(
    dir: &Path,
    staging: &Staging,
    flush: Flush,
    mut between: impl FnMut(),
) -> Result<Option<PathBuf>, String> {
    let old = replaced(dir)?;
    let brings = replaced(staging.path())?;
    for what in brings
        .iter()
        .map(PathBuf::as_path)
        // Even a JSON-only restore needs these paths on first startup.
        .chain([Path::new(JOURNAL), Path::new(crate::database::NAME)])
        .chain(crate::database::SIDECARS.map(Path::new))
    {
        let path = dir.join(what);
        if !old.iter().any(|old| old == what) && exists(&path) {
            return Err(format!(
                "{} is in the way, perhaps another profile's: move it, or restore to another \
                 profile with --profile",
                path.display()
            ));
        }
    }
    let mut aside = format!(
        "{ASIDE}{}",
        jiff::ZonedDateTime::now().strftime("%Y%m%d-%H%M%S")
    );
    if exists(&dir.join(&aside)) {
        aside.push_str(&format!("-{}", uuid::Uuid::new_v4().simple()));
    }
    let staged = staging.path().strip_prefix(dir).unwrap_or(staging.path());
    let journal = Journal {
        aside: aside.into(),
        staged: staged.to_owned(),
        brings,
    };
    let aside = dir.join(&journal.aside);
    let json = serde_json::to_vec(&journal).map_err(|e| e.to_string())?;
    if CANCELED.load(Ordering::Relaxed) {
        return Err(INTERRUPTED.into());
    }
    SWAPPING.store(true, Ordering::SeqCst);
    let moved = (|| {
        private_dir(&aside).map_err(|e| failed(&aside, e))?;
        crate::persistence::write_private(&dir.join(JOURNAL), &json)?;
        for what in &old {
            shift(what, dir, &aside)?;
            between();
        }
        for what in &journal.brings {
            shift(what, staging.path(), dir)?;
            between();
        }
        // All before the journal goes, as without it nothing undoes them.
        for dir in [&aside, dir, staging.path()] {
            flush_moves(dir, flush)?;
        }
        end_journal(dir)
    })();
    let result = match moved {
        Ok(()) => {
            if old.is_empty() {
                let _ = std::fs::remove_dir(&aside);
            }
            Ok((!old.is_empty()).then_some(aside))
        }
        Err(error) => Err(
            match undo(dir, &journal, flush).and_then(|()| end_journal(dir)) {
                Ok(()) => format!("the restore failed, so nothing changed: {error}"),
                Err(undoing) => {
                    // Both are needed to undo it later.
                    staging.keep();
                    format!(
                        "the restore failed: {error}. Then putting the old state back failed: \
                     {undoing}. Once that's resolved, run `oodi restore` again, which puts it \
                     back first. It's in {}",
                        aside.display()
                    )
                }
            },
        ),
    };
    SWAPPING.store(false, Ordering::SeqCst);
    result
}

fn end_journal(dir: &Path) -> Result<(), String> {
    let path = dir.join(JOURNAL);
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(failed(&path, error)),
        _ => {
            crate::persistence::sync_parent(&path);
            Ok(())
        }
    }
}

/// Flushes `dir` and its shared directories, which entries moved in or out of.
fn flush_moves(dir: &Path, flush: Flush) -> Result<(), String> {
    for name in SHARED {
        let shared = dir.join(name);
        if exists(&shared) {
            flush_dir(&shared, flush)?;
        }
    }
    flush_dir(dir, flush)
}

/// Puts the old state back, however far the swap, or undoing it, got.
fn undo(dir: &Path, journal: &Journal, flush: Flush) -> Result<(), String> {
    let (aside, staged) = (dir.join(&journal.aside), dir.join(&journal.staged));
    if !staged.is_dir() {
        return Err(format!("{} is gone", staged.display()));
    }
    check_shared(dir)?;
    check_shared(&staged)?;
    for what in &journal.brings {
        if !exists(&staged.join(what)) {
            shift(what, dir, &staged)?;
        }
    }
    if aside.is_dir() {
        for what in replaced(&aside)? {
            shift(&what, &aside, dir)?;
        }
        // Before the aside goes, and then the journal.
        flush_moves(dir, flush)?;
        for name in SHARED {
            let _ = std::fs::remove_dir(aside.join(name));
        }
        std::fs::remove_dir(&aside).map_err(|e| failed(&aside, e))?;
    }
    flush_moves(&staged, flush)?;
    flush_moves(dir, flush)
}

/// Why the state in `dir` can't be used, if a restore was cut short while it
/// swapped the old state for the new one.
pub fn cut_short(dir: &Path) -> Option<String> {
    // A directory is a profile of that name.
    let there = std::fs::symlink_metadata(dir.join(JOURNAL)).is_ok_and(|meta| !meta.is_dir());
    there.then(|| {
        format!(
            "a restore was cut short, so {} has parts of two states. Run `oodi restore` with the \
             backup again, which first puts the old state back",
            dir.display()
        )
    })
}

/// Undoes a swap that was cut short.
fn undo_cut_short(dir: &Path, flush: Flush) -> Result<(), String> {
    if cut_short(dir).is_none() {
        return Ok(());
    }
    let path = dir.join(JOURNAL);
    let Some(json) = read(&path)? else {
        return Ok(());
    };
    let undone = serde_json::from_slice::<Journal>(&json)
        .map_err(|e| e.to_string())
        .and_then(|journal| undo(dir, &journal, flush));
    undone.map_err(|error| {
        format!("an earlier restore was cut short, and the old state can't be put back: {error}")
    })?;
    end_journal(dir)
}

#[cfg(test)]
#[path = "restore_tests.rs"]
mod tests;
