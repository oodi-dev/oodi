//! Members' homes: one directory per member's handle under `[team] homes`,
//! made from `[team] skeleton` when they first sign in (or first need it),
//! and the environment their panes start with (`member_env`).
//!
//! Homes separate logins and settings, not access: every member runs as the
//! same Unix account and can read every home.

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
/// replaces, and its SSH agent, which holds the account's keys.
const REMOVED: [&str; 10] = [
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "GROK_HOME",
    "GEMINI_CLI_HOME",
    "GH_CONFIG_DIR",
    "GLAB_CONFIG_DIR",
    "GIT_CONFIG_GLOBAL",
    "ZDOTDIR",
    "HISTFILE",
    "SSH_AUTH_SOCK",
];

/// Reads `[team] homes` and `skeleton`, once at startup.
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
        Homes {
            parent: real_home.clone().unwrap_or_default().join("members"),
            skeleton: PathBuf::from("/etc/skel"),
            real_home,
        }
    })
}

impl Homes {
    /// The home of the member with `handle`; `None` for a handle that isn't
    /// one (a hand-edited store).
    pub fn home_of(&self, handle: &str) -> Option<PathBuf> {
        (!handle.is_empty() && super::users::handle_base(handle) == handle)
            .then(|| self.parent.join(handle))
    }
}

/// The home of the member with `handle`.
pub fn home_of(handle: &str) -> Option<PathBuf> {
    homes().home_of(handle)
}

/// The variables a member's processes run with: their `HOME` and XDG
/// directories, their `~/.local/bin` first on `PATH`, then the account's
/// own, and the account's toolchain homes, so toolchains aren't installed
/// per member. `USER` and `LOGNAME` stay the account's.
pub fn env_for(home: &Path, real_home: Option<&Path>) -> Env {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
    let mut env: Env = vec![
        ("HOME".into(), Some(home.into())),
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
    path.extend(var("PATH").iter().flat_map(std::env::split_paths));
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
    env.extend(REMOVED.iter().map(|name| ((*name).to_owned(), None)));
    env
}

/// A member's environment, their home made first if it's missing; `None`
/// outside team mode and for unknown members.
pub fn member_env(member: Uuid) -> Option<Env> {
    let team = super::get()?;
    let (home, profile) = team.home_profile(member)?;
    if let Err(error) = ensure(&home, &profile) {
        tracing::warn!(%member, "team: {error}");
    }
    Some(env_for(&home, homes().real_home.as_deref()))
}

/// What a new home's Git identity is made from.
#[derive(Clone)]
pub struct Profile {
    pub name: String,
    pub email: Option<String>,
}

/// Serializes making homes, so two sign-ins don't race.
static MAKING: Mutex<()> = Mutex::new(());

/// Makes `home` if it's missing, then sets up oodi's agent skill and hooks
/// in it in the background. Returns whether it made it.
pub fn ensure(home: &Path, profile: &Profile) -> Result<bool, String> {
    let made = {
        let _making = MAKING.lock().unwrap();
        if std::fs::symlink_metadata(home).is_ok() {
            return Ok(false);
        }
        create(home, &homes().skeleton, profile)?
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
    pub skill: Option<SkillPart>,
    pub context_hook: Option<SkillPart>,
    pub status_hooks: SkillPart,
}

/// Runs `oodi skill setup` (if `setup`), then `oodi skill status`, in
/// `home`'s environment, and returns the status.
pub fn skill(home: &Path, setup: bool) -> Result<Vec<AgentSkill>, String> {
    let exe = crate::pty::server_exe().ok_or("cannot find the oodi executable")?;
    let env = env_for(home, homes().real_home.as_deref());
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
    if setup {
        let out = run(&["skill", "setup", "--json"])?;
        if !out.status.success() && out.stdout.is_empty() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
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
        let env = env_for(&home, Some(&real));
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
        assert_eq!(get("GIT_CONFIG_GLOBAL"), None);
        assert!(!env.iter().any(|(n, _)| n == "USER" || n == "LOGNAME"));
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
        for bad in ["", "..", "a/b", "Ada", "-a"] {
            assert_eq!(homes.home_of(bad), None, "{bad}");
        }
    }
}
