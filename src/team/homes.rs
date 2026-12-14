//! Members' homes: one directory per member's handle under `[team] homes`,
//! made from `[team] skeleton` when they first sign in (or first need it),
//! and the environment their panes start with (`prepare`).
//!
//! Homes separate logins and settings, not access: every member runs as the
//! same Unix account and can read every home. Unix only: on Windows, the
//! profile folder doesn't follow `HOME`, so members keep the server's.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use webauthn_rs::prelude::Uuid;

/// A member's variables: set to `Some`, removed for `None`.
pub type Env = Vec<(String, Option<OsString>)>;

pub struct Homes {
    /// Where homes are made, one per handle.
    pub parent: PathBuf,
    /// What a new home starts as a copy of; missing means empty.
    pub skeleton: PathBuf,
    /// The Unix account's own home, whose toolchains members share.
    pub real_home: Option<PathBuf>,
}

static HOMES: OnceLock<Homes> = OnceLock::new();

/// Variables pointing at the account's own config, which a member's home
/// replaces, its SSH agent, which holds the account's keys, and credentials
/// a service may export, which forge CLIs (also as Git credential helpers)
/// and askpass programs would use over the member's own logins, and Git
/// identity overrides, which would name the account rather than them.
const REMOVED: &[&str] = &[
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "GROK_HOME",
    "COPILOT_HOME",
    "COPILOT_GITHUB_TOKEN",
    "COPILOT_PROVIDER_API_KEY",
    "COPILOT_PROVIDER_API_KEY_COMMAND",
    "COPILOT_PROVIDER_BEARER_TOKEN",
    "COPILOT_PROVIDER_HEADERS",
    "COPILOT_PROVIDERS_CONFIG",
    "OPENCODE_CONFIG_DIR",
    "OPENCODE_CONFIG",
    "OPENCODE_CONFIG_CONTENT",
    "OPENCODE_TUI_CONFIG",
    "OPENCODE_AUTH_CONTENT",
    "OPENCODE_TEST_HOME",
    // Antigravity plugin CLI shims and sidecars.
    "ANTIGRAVITY_GEMINI_DIR",
    "ANTIGRAVITY_CONFIG_REL_DIR",
    "JETSKI_APP_DATA_DIR",
    "ANTIGRAVITY_SIDECAR_APP_DATA_DIR",
    "ANTIGRAVITY_EXECUTABLE_DATA_DIR",
    // Antigravity can also use Google Cloud credentials.
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GH_CONFIG_DIR",
    "GLAB_CONFIG_DIR",
    "GIT_CONFIG_GLOBAL",
    "ZDOTDIR",
    "HISTFILE",
    "SSH_AUTH_SOCK",
    "GIT_SSH",
    "GIT_ASKPASS",
    "SSH_ASKPASS",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GITLAB_TOKEN",
    "GITLAB_ACCESS_TOKEN",
    "OAUTH_TOKEN",
    "GITEA_TOKEN",
    "GITEA_SERVER_TOKEN",
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
];

/// OpenSSH's default identities, which it looks for in the account's home
/// (from the password database, never `HOME`).
const SSH_IDENTITIES: [&str; 5] = [
    "id_rsa",
    "id_ecdsa",
    "id_ecdsa_sk",
    "id_ed25519",
    "id_ed25519_sk",
];

/// A shell word: single-quoted.
fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// The `ssh` Git runs for a member: OpenSSH reads `~/.ssh` from the
/// account's home whatever `HOME` says, so this names the member's config
/// (if any, else the system's, which `-F` would skip), known hosts, and
/// identities. Naming identities keeps OpenSSH from adding the account's
/// defaults; paths in a member's `~/.ssh/config` must be absolute, as its
/// `~` is the account's too. Hosts the account knows count as known, since
/// a member's plain `ssh` adds to the account's file; new ones go to theirs.
fn git_ssh_command(home: &Path, real_home: Option<&Path>) -> String {
    let ssh = home.join(".ssh");
    let path = |name: &str| ssh.join(name).to_string_lossy().into_owned();
    let option = |name: &str, value: String| shell_quote(&format!("-o{name}={value}"));
    let quoted = |path: String| format!("\"{path}\"");
    let mut known = vec![quoted(path("known_hosts"))];
    if let Some(real) = real_home {
        known.push(quoted(
            real.join(".ssh/known_hosts").to_string_lossy().into_owned(),
        ));
    }
    let mut command = format!(
        "c={}; [ -e \"$c\" ] || c=/etc/ssh/ssh_config; [ -e \"$c\" ] || c=/dev/null; \
         ssh -F \"$c\" {}",
        shell_quote(&path("config")),
        option("UserKnownHostsFile", known.join(" ")),
    );
    for identity in SSH_IDENTITIES {
        command.push(' ');
        command.push_str(&option("IdentityFile", quoted(path(identity))));
    }
    command
}

/// Reads `[team] homes` and `skeleton`, once at startup; config parsing
/// made them absolute.
pub fn configure(config: &crate::config::TeamConfig) {
    let real_home = dirs::home_dir();
    let parent = match &config.homes {
        Some(homes) => crate::config::expand_home(homes),
        None => real_home.clone().unwrap_or_default().join("members"),
    };
    let skeleton = crate::config::expand_home(config.skeleton.as_deref().unwrap_or("/etc/skel"));
    let _ = HOMES.set(Homes {
        parent,
        skeleton,
        real_home,
    });
}

fn homes() -> &'static Homes {
    HOMES.get_or_init(|| {
        let real_home = dirs::home_dir();
        // Unit tests never touch the account's homes.
        #[cfg(test)]
        let parent = std::env::temp_dir().join(format!("oodi-test-homes-{}", Uuid::new_v4()));
        #[cfg(not(test))]
        let parent = real_home.clone().unwrap_or_default().join("members");
        Homes {
            parent,
            skeleton: PathBuf::from("/etc/skel"),
            real_home,
        }
    })
}

impl Homes {
    /// The home of the member with `handle`; `None` for a handle that isn't
    /// one (a hand-edited store).
    pub fn home_of(&self, handle: &str) -> Option<PathBuf> {
        super::users::is_handle(handle).then(|| self.parent.join(handle))
    }
}

/// The Unix account's own home, whose toolchains members share.
pub fn real_home() -> Option<&'static Path> {
    homes().real_home.as_deref()
}

/// The home of the member with `handle`; `None` where members get no homes.
pub fn home_of(handle: &str) -> Option<PathBuf> {
    if cfg!(not(unix)) {
        return None;
    }
    homes().home_of(handle)
}

/// The variables a member's processes run with: their `HOME` and XDG
/// directories, their `~/.local/bin` first on `PATH`, then the account's
/// own, and the account's toolchain homes, so toolchains aren't installed
/// per member. `USER` and `LOGNAME` stay the account's. `base_path` is
/// what `PATH` continues with: the server's unless given.
pub fn env_for(home: &Path, real_home: Option<&Path>, base_path: Option<&OsString>) -> Env {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
    let mut env: Env = vec![
        ("HOME".into(), Some(home.into())),
        // Avoid a fixed login key in a shared keyring.
        (
            "AGY_CLI_FORCE_FILE_TOKEN_STORAGE".into(),
            Some("true".into()),
        ),
        ("XDG_CONFIG_HOME".into(), Some(home.join(".config").into())),
        (
            "XDG_DATA_HOME".into(),
            Some(home.join(".local/share").into()),
        ),
        (
            "XDG_STATE_HOME".into(),
            Some(home.join(".local/state").into()),
        ),
        ("XDG_CACHE_HOME".into(), Some(home.join(".cache").into())),
    ];
    let toolchain = |name: &str, dir: &str| {
        var(name).map(PathBuf::from).or_else(|| {
            real_home
                .map(|real| real.join(dir))
                .filter(|dir| dir.is_dir())
        })
    };
    let cargo = toolchain("CARGO_HOME", ".cargo");
    let rustup = toolchain("RUSTUP_HOME", ".rustup");
    let mut path = vec![home.join(".local/bin")];
    if let Some(real) = real_home {
        path.push(real.join(".local/bin"));
    }
    path.push(
        cargo
            .clone()
            .unwrap_or_else(|| real_home.unwrap_or(home).join(".cargo"))
            .join("bin"),
    );
    let base_path = base_path.cloned().or_else(|| var("PATH"));
    path.extend(base_path.iter().flat_map(std::env::split_paths));
    let mut seen = std::collections::HashSet::new();
    path.retain(|dir| seen.insert(dir.clone()));
    if let Ok(path) = std::env::join_paths(path) {
        env.push(("PATH".into(), Some(path)));
    }
    for (name, dir) in [("CARGO_HOME", cargo), ("RUSTUP_HOME", rustup)] {
        if let Some(dir) = dir {
            env.push((name.into(), Some(dir.into())));
        }
    }
    env.push((
        "GIT_SSH_COMMAND".into(),
        Some(git_ssh_command(home, real_home).into()),
    ));
    // Not a plain `ssh`, so Git would otherwise probe it.
    env.push(("GIT_SSH_VARIANT".into(), Some("ssh".into())));
    env.extend(REMOVED.iter().map(|name| ((*name).to_owned(), None)));
    env
}

/// The environment of a process run for the member with `home`: the home
/// made first if it's missing. An error when it can't be, so nothing runs
/// with a home that isn't there. Call it as late as possible, as an admin
/// may fix the home meanwhile.
pub fn prepare(
    home: &Path,
    profile: &Profile,
    base_path: Option<&OsString>,
) -> Result<Env, String> {
    ensure(home, profile)?;
    Ok(env_for(home, homes().real_home.as_deref(), base_path))
}

/// What a new home's Git identity is made from.
#[derive(Clone, Debug)]
pub struct Profile {
    pub name: String,
    pub email: Option<String>,
}

/// Serializes making homes, so two sign-ins don't race.
/// Holds the homes
/// archived since startup, which nothing makes again, as work for a removed
/// member may still be waiting to make theirs.
static MAKING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// Makes `home` if it's missing, then sets up oodi's agent skill and hooks
/// in it in the background. Returns whether it made it; an error if it
/// can't, or if what is there isn't a directory.
pub fn ensure(home: &Path, profile: &Profile) -> Result<bool, String> {
    ensure_from(home, &homes().skeleton, profile)
}

fn ensure_from(home: &Path, skeleton: &Path, profile: &Profile) -> Result<bool, String> {
    let made = {
        let archived = MAKING.lock().unwrap();
        if archived.iter().any(|a| a == home) {
            return Err(format!("{} was archived", home.display()));
        }
        match std::fs::symlink_metadata(home) {
            Ok(meta) if meta.is_dir() => return Ok(false),
            Ok(_) => {
                return Err(format!(
                    "your home {} isn't a directory; ask an admin to fix it",
                    home.display()
                ))
            }
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("cannot read your home {}: {error}", home.display()))
            }
            Err(_) => {}
        }
        create(home, skeleton, profile)
            .map_err(|error| format!("cannot make your home: {error}; ask an admin to fix it"))?
    };
    if made {
        let home = home.to_owned();
        std::thread::spawn(move || {
            if let Err(error) = skill(&home, true) {
                tracing::warn!("team: oodi skill setup in {}: {error}", home.display());
            }
        });
    }
    Ok(made)
}

/// Moves a removed member's home to `<parent>/.archived/<handle>-<date>`
/// (`-2`, `-3`, … if taken), never deleting it. `None` if there was none.
pub fn archive(home: &Path, date: &str) -> Result<Option<PathBuf>, String> {
    let mut archived_homes = MAKING.lock().unwrap();
    // Not made again, even if it was never made.
    if !archived_homes.iter().any(|a| a == home) {
        archived_homes.push(home.to_owned());
    }
    match std::fs::symlink_metadata(home) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("cannot read {}: {error}", home.display())),
    }
    let parent = home.parent().ok_or("a home needs a parent directory")?;
    let name = home
        .file_name()
        .ok_or("a home needs a name")?
        .to_string_lossy();
    let archived = parent.join(".archived");
    match std::fs::symlink_metadata(&archived) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => make_private_dir(&archived)?,
        Err(error) => return Err(format!("cannot read {}: {error}", archived.display())),
        // Never moved through a link, or where others could reach it.
        Ok(meta) if !meta.is_dir() => {
            return Err(format!("{} isn't a directory", archived.display()))
        }
        Ok(meta) => {
            #[cfg(unix)]
            if std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o077 != 0 {
                return Err(format!(
                    "{} is open to others; make it owner-only (chmod 700)",
                    archived.display()
                ));
            }
            #[cfg(not(unix))]
            let _ = meta;
        }
    }
    for n in 1.. {
        let to = archived.join(match n {
            1 => format!("{name}-{date}"),
            n => format!("{name}-{date}-{n}"),
        });
        // Never over another archive.
        match std::fs::symlink_metadata(&to) {
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("cannot read {}: {error}", to.display())),
        }
        std::fs::rename(home, &to)
            .map_err(|e| format!("cannot move {} to {}: {e}", home.display(), to.display()))?;
        return Ok(Some(to));
    }
    unreachable!()
}

/// Makes `home` from `skeleton`, owner-only, with a Git identity unless the
/// skeleton has one. Built beside it and renamed into place, so a home is
/// never half made.
pub fn create(home: &Path, skeleton: &Path, profile: &Profile) -> Result<bool, String> {
    let parent = home.parent().ok_or("a home needs a parent directory")?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("cannot create {}: {e}", parent.display()))?;
    let name = home.file_name().ok_or("a home needs a name")?;
    let building = parent.join(format!(
        ".{}.new-{}",
        name.to_string_lossy(),
        Uuid::new_v4().simple()
    ));
    let result = (|| {
        make_private_dir(&building)?;
        // The skeleton itself may be a link (/etc/skel often isn't).
        if skeleton.is_dir() {
            copy_tree(skeleton, &building)?;
        }
        write_git_identity(&building, profile)?;
        match std::fs::symlink_metadata(home) {
            Ok(_) => Ok(false),
            Err(_) => std::fs::rename(&building, home)
                .map(|()| true)
                .map_err(|e| format!("cannot create {}: {e}", home.display())),
        }
    })();
    if std::fs::symlink_metadata(&building).is_ok() {
        let _ = std::fs::remove_dir_all(&building);
    }
    if result == Ok(true) {
        tracing::info!("team: made {}", home.display());
    }
    result
}

fn make_private_dir(dir: &Path) -> Result<(), String> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder
        .create(dir)
        .map_err(|e| format!("cannot create {}: {e}", dir.display()))
}

/// Copies `from`'s contents into `to`, keeping links as links, never
/// following one, and skipping what isn't a file, directory, or link.
fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    let read = |e: std::io::Error| format!("cannot read {}: {e}", from.display());
    for entry in std::fs::read_dir(from).map_err(read)? {
        let entry = entry.map_err(read)?;
        let source = entry.path();
        let target = to.join(entry.file_name());
        let kind = entry.file_type().map_err(read)?;
        let write = |e: std::io::Error| format!("cannot copy {}: {e}", source.display());
        if kind.is_symlink() {
            #[cfg(unix)]
            {
                let link = std::fs::read_link(&source).map_err(write)?;
                std::os::unix::fs::symlink(link, &target).map_err(write)?;
            }
        } else if kind.is_dir() {
            std::fs::create_dir(&target).map_err(write)?;
            copy_tree(&source, &target)?;
            let mode = std::fs::symlink_metadata(&source).map_err(write)?;
            std::fs::set_permissions(&target, mode.permissions()).map_err(write)?;
        } else if kind.is_file() {
            // `copy` follows links; this entry isn't one, but may become one.
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                let mut input = std::fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW)
                    .open(&source)
                    .map_err(write)?;
                let mode = input.metadata().map_err(write)?.permissions();
                let mut output = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)
                    .map_err(write)?;
                std::io::copy(&mut input, &mut output).map_err(write)?;
                output.set_permissions(mode).map_err(write)?;
            }
            #[cfg(not(unix))]
            std::fs::copy(&source, &target).map_err(write)?;
        }
    }
    Ok(())
}

/// A Git config string: quoted, with `\` and `"` escaped and control
/// characters dropped.
fn git_value(value: &str) -> String {
    let escaped: String = value
        .chars()
        .filter(|c| !c.is_control())
        .flat_map(|c| match c {
            '\\' | '"' => vec!['\\', c],
            c => vec![c],
        })
        .collect();
    format!("\"{escaped}\"")
}

/// `user.name` and `user.email` in `~/.gitconfig`, unless the skeleton
/// gave it one.
fn write_git_identity(home: &Path, profile: &Profile) -> Result<(), String> {
    let path = home.join(".gitconfig");
    if std::fs::symlink_metadata(&path).is_ok() {
        return Ok(());
    }
    let mut text = format!("[user]\n\tname = {}\n", git_value(&profile.name));
    if let Some(email) = &profile.email {
        text.push_str(&format!("\temail = {}\n", git_value(email)));
    }
    std::fs::write(&path, text).map_err(|e| format!("cannot write {}: {e}", path.display()))
}

/// One part `oodi skill` installs for an agent.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct SkillPart {
    pub path: String,
    /// `current`, `outdated`, `missing`, `foreign`, or `error`.
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub error: Option<String>,
}

/// What `oodi skill status` reports for one agent.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct AgentSkill {
    pub agent: String,
    /// Its CLI is on `PATH`, or it left config in the home.
    pub found: bool,
    pub skill: SkillPart,
    pub context_hook: Option<SkillPart>,
    pub status_hooks: SkillPart,
}

/// One step `oodi skill setup --json` reports.
#[derive(Deserialize)]
struct SetupStep {
    path: PathBuf,
    change: String,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Deserialize)]
struct SetupReport {
    steps: Vec<SetupStep>,
}

/// What a setup report says failed, if anything.
fn failures(report: &SetupReport) -> Option<String> {
    let failed: Vec<String> = report
        .steps
        .iter()
        .filter_map(|step| {
            let reason = match (step.change.as_str(), &step.error) {
                ("failed" | "conflict", Some(error)) => error.as_str(),
                ("failed", None) => "failed",
                ("conflict", None) => "something oodi didn't write is in the way",
                _ => return None,
            };
            Some(format!("{}: {reason}", step.path.display()))
        })
        .collect();
    (!failed.is_empty()).then(|| format!("setup failed for {}", failed.join("; ")))
}

/// Whether `path`, which needn't exist, stays inside `home` once links are
/// resolved: its deepest existing ancestor (or itself) must resolve there.
pub(crate) fn stays_inside(home: &Path, path: &Path) -> bool {
    let Ok(home) = std::fs::canonicalize(home) else {
        return false;
    };
    for ancestor in path.ancestors() {
        if std::fs::symlink_metadata(ancestor).is_ok() {
            return std::fs::canonicalize(ancestor).is_ok_and(|real| real.starts_with(&home));
        }
    }
    false
}

/// Runs `oodi skill setup` (if `setup`), then `oodi skill status`, in
/// `home`'s environment, and returns the status. Setup is refused if
/// anything it would write resolves outside the home (a link from the
/// skeleton), and fails with the steps that failed.
pub fn skill(home: &Path, setup: bool) -> Result<Vec<AgentSkill>, String> {
    let exe = crate::pty::server_exe().ok_or("cannot find the oodi executable")?;
    let env = env_for(home, homes().real_home.as_deref(), None);
    let run = |args: &[&str]| {
        let mut command = std::process::Command::new(exe);
        command.args(args).stdin(std::process::Stdio::null());
        #[cfg(unix)]
        for var in crate::pty::PANE_ENV {
            command.env_remove(var);
        }
        for (name, value) in &env {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
        command
            .output()
            .map_err(|e| format!("cannot run oodi skill: {e}"))
    };
    let report = |args: &[&str]| -> Result<SetupReport, String> {
        let out = run(args)?;
        serde_json::from_slice(&out.stdout).map_err(|_| {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
            if stderr.is_empty() {
                format!("oodi skill setup failed ({})", out.status)
            } else {
                stderr
            }
        })
    };
    if setup {
        let planned = report(&["skill", "setup", "--dry-run", "--json"])?;
        let outside: Vec<String> = planned
            .steps
            .iter()
            .filter(|step| !stays_inside(home, &step.path))
            .map(|step| step.path.display().to_string())
            .collect();
        if !outside.is_empty() {
            return Err(format!(
                "not set up: {} would be written outside your home, through a link",
                outside.join(", ")
            ));
        }
        if let Some(error) = failures(&report(&["skill", "setup", "--json"])?) {
            return Err(error);
        }
    }
    let out = run(&["skill", "status", "--json"])?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    serde_json::from_slice(&out.stdout).map_err(|e| format!("oodi skill status: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oodi-homes-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::symlink_metadata(path)
            .unwrap()
            .permissions()
            .mode()
            & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn archiving_moves_homes_aside_never_over_another() {
        let dir = temp();
        let home = dir.join("bob");
        assert_eq!(archive(&home, "2026-12-13"), Ok(None));
        for n in 0..2 {
            std::fs::create_dir_all(home.join(".config")).unwrap();
            std::fs::write(home.join("notes"), n.to_string()).unwrap();
            let to = archive(&home, "2026-12-13").unwrap().unwrap();
            let name = ["bob-2026-12-13", "bob-2026-12-13-2"][n];
            assert_eq!(to, dir.join(".archived").join(name));
            assert_eq!(
                std::fs::read_to_string(to.join("notes")).unwrap(),
                n.to_string()
            );
            assert!(!home.exists());
        }
        assert_eq!(mode(&dir.join(".archived")), 0o700);
        // Archived homes aren't made again, as by work queued for them.
        let profile = Profile {
            name: "Bob".into(),
            email: None,
        };
        assert!(ensure_from(&home, &dir.join("skel"), &profile).is_err());
        assert!(!home.exists());
    }

    #[cfg(unix)]
    #[test]
    fn archiving_refuses_a_linked_or_open_archive() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp();
        let outside = dir.join("outside");
        let homes = dir.join("homes");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(homes.join("bob")).unwrap();
        std::os::unix::fs::symlink(&outside, homes.join(".archived")).unwrap();
        assert!(archive(&homes.join("bob"), "2026-12-13").is_err());
        assert!(homes.join("bob").is_dir());
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
        std::fs::remove_file(homes.join(".archived")).unwrap();
        std::fs::create_dir_all(homes.join("cy")).unwrap();
        std::fs::create_dir(homes.join(".archived")).unwrap();
        std::fs::set_permissions(
            homes.join(".archived"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        assert!(archive(&homes.join("cy"), "2026-12-13").is_err());
        assert!(homes.join("cy").is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn homes_copy_the_skeleton_without_following_links() {
        let dir = temp();
        let secret = dir.join("secret");
        std::fs::write(&secret, "the account's").unwrap();
        let skeleton = dir.join("skel");
        std::fs::create_dir_all(skeleton.join(".config/fish")).unwrap();
        std::fs::write(skeleton.join(".profile"), "export A=1\n").unwrap();
        std::fs::write(skeleton.join(".config/fish/config.fish"), "set B 2\n").unwrap();
        std::os::unix::fs::symlink(&secret, skeleton.join("link")).unwrap();
        std::os::unix::fs::symlink(&dir, skeleton.join("outside")).unwrap();
        let profile = Profile {
            name: "Ada \"The\" Lovelace\\".into(),
            email: Some("ada@example.com".into()),
        };
        let home = dir.join("members/ada");
        assert_eq!(create(&home, &skeleton, &profile), Ok(true));
        assert_eq!(mode(&home), 0o700);
        assert_eq!(
            std::fs::read_to_string(home.join(".config/fish/config.fish")).unwrap(),
            "set B 2\n"
        );
        // Links stay links.
        assert_eq!(std::fs::read_link(home.join("link")).unwrap(), secret);
        assert_eq!(std::fs::read_link(home.join("outside")).unwrap(), dir);
        assert_eq!(
            std::fs::read_to_string(home.join(".gitconfig")).unwrap(),
            "[user]\n\tname = \"Ada \\\"The\\\" Lovelace\\\\\"\n\temail = \"ada@example.com\"\n"
        );
        // Made once; nothing left beside it.
        assert_eq!(create(&home, &skeleton, &profile), Ok(false));
        let names: Vec<_> = std::fs::read_dir(dir.join("members"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["ada"]);
        // A skeleton's own .gitconfig wins; a missing skeleton makes an empty home.
        std::fs::write(skeleton.join(".gitconfig"), "[core]\n").unwrap();
        let bob = dir.join("members/bob");
        create(&bob, &skeleton, &profile).unwrap();
        assert_eq!(
            std::fs::read_to_string(bob.join(".gitconfig")).unwrap(),
            "[core]\n"
        );
        let eve = dir.join("members/eve");
        create(&eve, &dir.join("none"), &profile).unwrap();
        assert_eq!(
            std::fs::read_dir(&eve).unwrap().count(),
            1,
            "only .gitconfig"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_environment_puts_the_member_first() {
        let dir = temp();
        let real = dir.join("real");
        std::fs::create_dir_all(real.join(".rustup")).unwrap();
        let home = dir.join("members/ada");
        let env = env_for(&home, Some(&real), None);
        let get = |name: &str| {
            env.iter()
                .find(|(n, _)| n == name)
                .map(|(_, v)| v.clone())
                .unwrap_or_else(|| panic!("{name}"))
        };
        assert_eq!(get("HOME"), Some(home.clone().into()));
        assert_eq!(get("XDG_CONFIG_HOME"), Some(home.join(".config").into()));
        let path: Vec<_> = std::env::split_paths(&get("PATH").unwrap()).collect();
        assert_eq!(path[0], home.join(".local/bin"));
        assert_eq!(path[1], real.join(".local/bin"));
        if std::env::var_os("RUSTUP_HOME").is_none() {
            assert_eq!(get("RUSTUP_HOME"), Some(real.join(".rustup").into()));
        }
        assert_eq!(get("CLAUDE_CONFIG_DIR"), None);
        assert_eq!(get("COPILOT_HOME"), None);
        assert_eq!(get("COPILOT_GITHUB_TOKEN"), None);
        assert_eq!(get("COPILOT_PROVIDER_API_KEY"), None);
        assert_eq!(get("COPILOT_PROVIDER_API_KEY_COMMAND"), None);
        assert_eq!(get("COPILOT_PROVIDER_BEARER_TOKEN"), None);
        assert_eq!(get("COPILOT_PROVIDER_HEADERS"), None);
        assert_eq!(get("COPILOT_PROVIDERS_CONFIG"), None);
        for key in [
            "OPENCODE_CONFIG_DIR",
            "OPENCODE_CONFIG",
            "OPENCODE_CONFIG_CONTENT",
            "OPENCODE_TUI_CONFIG",
            "OPENCODE_AUTH_CONTENT",
            "OPENCODE_TEST_HOME",
        ] {
            assert_eq!(get(key), None, "{key}");
        }
        assert_eq!(get("ANTIGRAVITY_GEMINI_DIR"), None);
        assert_eq!(get("ANTIGRAVITY_CONFIG_REL_DIR"), None);
        assert_eq!(get("JETSKI_APP_DATA_DIR"), None);
        assert_eq!(get("ANTIGRAVITY_SIDECAR_APP_DATA_DIR"), None);
        assert_eq!(get("ANTIGRAVITY_EXECUTABLE_DATA_DIR"), None);
        assert_eq!(get("AGY_CLI_FORCE_FILE_TOKEN_STORAGE"), Some("true".into()));
        assert_eq!(get("GOOGLE_APPLICATION_CREDENTIALS"), None);
        assert_eq!(get("GIT_CONFIG_GLOBAL"), None);
        assert!(!env.iter().any(|(n, _)| n == "USER" || n == "LOGNAME"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_home_that_cant_be_made_is_an_error_until_fixed() {
        let dir = temp();
        let skeleton = dir.join("none");
        let profile = Profile {
            name: "Ada".into(),
            email: None,
        };
        // Its parent is a file: an error, and nothing is accepted as the home.
        std::fs::write(dir.join("members"), "").unwrap();
        let home = dir.join("members/ada");
        assert!(ensure_from(&home, &skeleton, &profile).is_err());
        assert!(ensure_from(&home, &skeleton, &profile).is_err());
        // Fixed, the next try makes it.
        std::fs::remove_file(dir.join("members")).unwrap();
        assert_eq!(ensure_from(&home, &skeleton, &profile), Ok(true));
        assert_eq!(ensure_from(&home, &skeleton, &profile), Ok(false));
        // A file or a link where the home should be isn't one.
        let file = dir.join("members/bob");
        std::fs::write(&file, "").unwrap();
        assert!(ensure_from(&file, &skeleton, &profile).is_err());
        let link = dir.join("members/eve");
        std::os::unix::fs::symlink(&home, &link).unwrap();
        assert!(ensure_from(&link, &skeleton, &profile).is_err());
        let dangling = dir.join("members/fay");
        std::os::unix::fs::symlink(dir.join("gone"), &dangling).unwrap();
        assert!(ensure_from(&dangling, &skeleton, &profile).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn setup_stays_inside_the_home() {
        let dir = temp();
        let home = dir.join("home");
        let outside = dir.join("outside");
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        assert!(stays_inside(&home, &home.join(".codex/hooks.json")));
        assert!(stays_inside(&home, &home.join(".agents/skills/oodi")));
        // A linked directory, or a linked file, leads out.
        std::os::unix::fs::symlink(&outside, home.join(".claude")).unwrap();
        assert!(!stays_inside(&home, &home.join(".claude/settings.json")));
        std::os::unix::fs::symlink(outside.join("x.json"), home.join(".codex/hooks.json")).unwrap();
        assert!(!stays_inside(&home, &home.join(".codex/hooks.json")));
        // A link that stays inside is fine.
        std::os::unix::fs::symlink(home.join(".codex"), home.join(".grok")).unwrap();
        assert!(stays_inside(&home, &home.join(".grok/hooks/oodi.json")));
        assert!(std::fs::read_dir(&outside).unwrap().next().is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn setup_failures_name_their_steps() {
        let report: SetupReport = serde_json::from_value(serde_json::json!({ "steps": [
            { "path": "/h/.claude/settings.json", "change": "updated" },
            { "path": "/h/.codex/hooks.json", "change": "failed", "error": "permission denied" },
            { "path": "/h/.agents/skills/oodi", "change": "conflict" },
            { "path": "/h/.grok/hooks/oodi.json", "change": "failed" },
        ] }))
        .unwrap();
        assert_eq!(
            failures(&report).unwrap(),
            "setup failed for /h/.codex/hooks.json: permission denied; \
             /h/.agents/skills/oodi: something oodi didn't write is in the way; \
             /h/.grok/hooks/oodi.json: failed"
        );
        assert_eq!(failures(&SetupReport { steps: Vec::new() }), None);
    }

    /// What `ssh -G host` resolves, through `GIT_SSH_COMMAND` for `home`, or
    /// as the account's plain `ssh` without one.
    #[cfg(unix)]
    fn ssh_config(home: Option<&Path>, host: &str) -> String {
        let command = match home {
            Some(home) => format!(
                "{} -G {host}",
                git_ssh_command(home, Some(Path::new("/account")))
            ),
            None => format!("ssh -G {host}"),
        };
        let out = std::process::Command::new("sh")
            .args(["-c", &command])
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn git_over_ssh_uses_the_members_ssh_files() {
        if crate::vscode::find_on_path("ssh").is_none() {
            return;
        }
        let dir = temp();
        let home = dir.join("members/o'brien");
        std::fs::create_dir_all(home.join(".ssh")).unwrap();
        let lines = |config: &str, key: &str| -> Vec<String> {
            config
                .lines()
                .filter_map(|line| line.strip_prefix(&format!("{key} ")))
                .map(str::to_owned)
                .collect()
        };
        // No config of their own: still only their identities, never the account's.
        let config = ssh_config(Some(&home), "forge.example");
        assert_eq!(lines(&config, "hostname"), ["forge.example"]);
        let identities = lines(&config, "identityfile");
        assert_eq!(identities.len(), SSH_IDENTITIES.len(), "{config}");
        assert!(identities
            .iter()
            .all(|file| file.starts_with(home.join(".ssh").to_str().unwrap())));
        // New hosts go to theirs; the account's known ones still count.
        assert_eq!(
            lines(&config, "userknownhostsfile"),
            [format!(
                "{} /account/.ssh/known_hosts",
                home.join(".ssh/known_hosts").display()
            )]
        );
        // Their config applies; the account's own ssh never reads it.
        std::fs::write(
            home.join(".ssh/config"),
            "Host oodi-test-forge\n  Hostname member.example\n",
        )
        .unwrap();
        let config = ssh_config(Some(&home), "oodi-test-forge");
        assert_eq!(lines(&config, "hostname"), ["member.example"]);
        let account = ssh_config(None, "oodi-test-forge");
        assert_eq!(lines(&account, "hostname"), ["oodi-test-forge"]);
        assert!(!lines(&account, "identityfile")
            .iter()
            .any(|file| file.starts_with(home.to_str().unwrap())));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_handles_name_homes() {
        let homes = Homes {
            parent: PathBuf::from("/h"),
            skeleton: PathBuf::new(),
            real_home: None,
        };
        assert_eq!(homes.home_of("ada-2"), Some(PathBuf::from("/h/ada-2")));
        assert!(homes.home_of(&format!("{}-2", "a".repeat(32))).is_some());
        for bad in ["", "..", "a/b", "Ada", "-a"] {
            assert_eq!(homes.home_of(bad), None, "{bad}");
        }
    }
}
