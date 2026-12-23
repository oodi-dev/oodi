//! Claude Code, Codex and Copilot CLI trust a repository's worktrees once they trust it, so
//! they ask once per repository. Antigravity CLI trusts exact paths only, and
//! would ask again in every task's new worktree. With `[tasks]
//! trust-worktrees`, a worktree of a repository it trusts (any of its
//! worktrees) is trusted for that session through `--settings`, which agy
//! never saves. A repository it doesn't trust still asks, as the others do.
//!
//! In team mode a member's task agents run in the member's home, whose
//! agents trust nothing at first. A worktree there is trusted when the
//! member's agent or the server's account trusts its repository
//! (`for_member`): Codex for the session (`-c`), agy likewise (with the
//! account's list), and Claude Code, Copilot CLI and Grok Build, which have no
//! session-only way, by recording the worktree in the member's own file.

use std::path::{Path, PathBuf};

use super::AgentCli;

/// agy's user settings, which list `trustedWorkspaces`.
fn agy_settings_file(home: &Path) -> PathBuf {
    home.join(".gemini")
        .join("antigravity-cli")
        .join("settings.json")
}

fn same(a: &Path, b: &Path) -> bool {
    let canonical = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    a == b || canonical(a) == canonical(b)
}

/// Paths agy trusts, from its settings file's contents.
fn trusted_paths(settings: &str) -> Vec<PathBuf> {
    folder_list(serde_json::from_str(settings), "trustedWorkspaces")
}

fn folder_list(settings: serde_json::Result<serde_json::Value>, key: &str) -> Vec<PathBuf> {
    settings
        .ok()
        .and_then(|v| {
            v.get(key)?.as_array().map(|list| {
                list.iter()
                    .filter_map(|p| p.as_str().map(PathBuf::from))
                    .collect()
            })
        })
        .unwrap_or_default()
}

/// Whether `worktree` needs session trust: the launching agy doesn't trust
/// it (`own`), but `eligible` names a worktree of its repository.
fn needs_trust(
    own: &[PathBuf],
    eligible: &[PathBuf],
    worktree: &Path,
    worktrees: &[PathBuf],
) -> bool {
    !own.iter().any(|t| same(t, worktree))
        && worktrees
            .iter()
            .any(|w| eligible.iter().any(|t| same(t, w)))
}

/// The `--settings` value that trusts `worktree` for one agy session, if agy
/// trusts its repository. Blocking: reads files and runs `git`.
#[cfg(test)]
pub fn agy_settings(home: &Path, worktree: &Path) -> Option<String> {
    agy_settings_in(home, None, worktree)
}

/// `agy_settings` for agy in `home`; a repository the account's agy
/// (in `account`) trusts counts too.
pub fn agy_settings_in(home: &Path, account: Option<&Path>, worktree: &Path) -> Option<String> {
    let read = |home: &Path| {
        std::fs::read_to_string(agy_settings_file(home))
            .map(|settings| trusted_paths(&settings))
            .unwrap_or_default()
    };
    let own = read(home);
    let mut eligible = own.clone();
    eligible.extend(account.map(read).unwrap_or_default());
    if eligible.is_empty() {
        return None;
    }
    let worktrees = worktrees_of(worktree)?;
    if !needs_trust(&own, &eligible, worktree, &worktrees) {
        return None;
    }
    // agy compares its working directory, symlinks resolved.
    let mut paths = vec![worktree.to_path_buf()];
    if let Ok(real) = std::fs::canonicalize(worktree) {
        if real != worktree {
            paths.push(real);
        }
    }
    Some(serde_json::json!({ "trustedWorkspaces": paths }).to_string())
}

/// The `permissions.allow` rules saved for agy in `home`. None if the file
/// can't be read, as leaving out its rules would drop them for a session.
pub fn agy_allow_rules(home: &Path) -> Option<Vec<serde_json::Value>> {
    let text = match std::fs::read_to_string(agy_settings_file(home)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Vec::new()),
        Err(_) => return None,
    };
    let text = text.trim_start_matches('\u{feff}');
    let settings: serde_json::Value = serde_json::from_str(text).ok()?;
    match settings.as_object()?.get("permissions") {
        None => Some(Vec::new()),
        Some(permissions) => match permissions.as_object()?.get("allow") {
            None => Some(Vec::new()),
            Some(allow) => allow.as_array().cloned(),
        },
    }
}

/// The worktrees of `worktree`'s repository, the main one first.
fn worktrees_of(worktree: &Path) -> Option<Vec<PathBuf>> {
    Some(
        crate::worktree::records(worktree)
            .ok()?
            .into_iter()
            .map(|r| PathBuf::from(r.path))
            .collect(),
    )
}

/// Whether `trusted` covers one of `worktrees`: names it, or, with
/// `inherits` (Claude Code, Copilot CLI, Grok Build), a folder holding it.
fn covers(trusted: &[PathBuf], worktrees: &[PathBuf], inherits: bool) -> bool {
    let canonical = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let trusted: Vec<PathBuf> = trusted.iter().map(|t| canonical(t)).collect();
    worktrees.iter().map(|w| canonical(w)).any(|worktree| {
        trusted.iter().any(|t| {
            *t == worktree || (inherits && worktree.starts_with(t) && t.parent().is_some())
        })
    })
}

/// Claude Code's global config: `projects` keyed by folder, with
/// `hasTrustDialogAccepted`.
fn claude_file(home: &Path, account: bool) -> PathBuf {
    match std::env::var_os("CLAUDE_CONFIG_DIR").filter(|_| account) {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir).join(".claude.json"),
        _ => home.join(".claude.json"),
    }
}

fn claude_trusted(contents: &str) -> Vec<PathBuf> {
    let Ok(serde_json::Value::Object(config)) = serde_json::from_str(contents) else {
        return Vec::new();
    };
    let Some(serde_json::Value::Object(projects)) = config.get("projects") else {
        return Vec::new();
    };
    projects
        .iter()
        .filter(|(_, p)| p.get("hasTrustDialogAccepted") == Some(&serde_json::Value::Bool(true)))
        .map(|(path, _)| PathBuf::from(path))
        .collect()
}

/// A tool's home inside `home`, or the account's from `var`.
fn tool_dir(home: &Path, account: bool, var: &str, dir: &str) -> PathBuf {
    match std::env::var_os(var).filter(|_| account) {
        Some(set) if !set.is_empty() => PathBuf::from(set),
        _ => home.join(dir),
    }
}

/// Codex's `[projects."<path>"] trust_level = "trusted"`.
fn codex_trusted(contents: &str) -> Vec<PathBuf> {
    let Ok(config) = contents.parse::<toml::Table>() else {
        return Vec::new();
    };
    let Some(projects) = config.get("projects").and_then(toml::Value::as_table) else {
        return Vec::new();
    };
    projects
        .iter()
        .filter(|(_, p)| p.get("trust_level").and_then(toml::Value::as_str) == Some("trusted"))
        .map(|(path, _)| PathBuf::from(path))
        .collect()
}

/// Grok Build's `trusted_folders.toml`: `[folders."<path>"] trusted = true`.
fn grok_trusted(contents: &str) -> Vec<PathBuf> {
    let Ok(config) = contents.parse::<toml::Table>() else {
        return Vec::new();
    };
    let Some(folders) = config.get("folders").and_then(toml::Value::as_table) else {
        return Vec::new();
    };
    folders
        .iter()
        .filter(|(_, f)| f.get("trusted").and_then(toml::Value::as_bool) == Some(true))
        .map(|(path, _)| PathBuf::from(path))
        .collect()
}

/// A trust file, how to read it, and whether a folder's trust covers what
/// it holds.
type TrustFile = (PathBuf, fn(&str) -> Vec<PathBuf>, bool);

/// Where `cli` keeps trust, in `home` (the account's honors its variables),
/// how to read it, and whether a folder's trust covers what it holds.
fn trust_file(cli: AgentCli, home: &Path, account: bool) -> Option<TrustFile> {
    Some(match cli {
        AgentCli::Claude => (claude_file(home, account), claude_trusted, true),
        AgentCli::Codex => (
            tool_dir(home, account, "CODEX_HOME", ".codex").join("config.toml"),
            codex_trusted,
            false,
        ),
        AgentCli::Copilot => (
            tool_dir(home, account, "COPILOT_HOME", ".copilot").join("config.json"),
            |contents| folder_list(crate::jsonc::parse(contents), "trustedFolders"),
            true,
        ),
        AgentCli::Grok => (
            tool_dir(home, account, "GROK_HOME", ".grok").join("trusted_folders.toml"),
            grok_trusted,
            true,
        ),
        // `agy_settings_in` reads both homes.
        AgentCli::Agy => return None,
        // OpenCode loads global plugins without a workspace trust grant.
        AgentCli::Opencode => return None,
    })
}

/// Whether `cli` in `home` trusts one of `worktrees`: itself, or (Claude
/// Code, Copilot CLI, Grok Build) a folder holding it.
fn trusts(cli: AgentCli, home: &Path, account: bool, worktrees: &[PathBuf]) -> bool {
    let Some((file, read, inherits)) = trust_file(cli, home, account) else {
        return false;
    };
    let trusted = std::fs::read_to_string(file)
        .map(|contents| read(&contents))
        .unwrap_or_default();
    covers(&trusted, worktrees, inherits)
}

/// Whether the server's account, with home `account`, trusts one of
/// `worktrees` for `cli`.
type AccountTrusts<'a> = &'a dyn Fn(AgentCli, &[PathBuf]) -> bool;

/// Whether the member's `cli` trusts `worktree` itself: as `trusts`, or
/// through the main worktree (Claude Code, Codex, Copilot CLI). Another
/// worktree's trust, perhaps granted here, doesn't count.
fn member_trusts(cli: AgentCli, home: &Path, worktree: &Path, main: Option<&Path>) -> bool {
    let mut targets = vec![worktree.to_path_buf()];
    if matches!(cli, AgentCli::Claude | AgentCli::Codex | AgentCli::Copilot) {
        targets.extend(main.map(Path::to_path_buf));
    }
    trusts(cli, home, false, &targets)
}

/// The contents of `file`, `None` if missing.
fn read(file: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(file) {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", file.display())),
    }
}

/// Rewrites `file` in member home `home` with `edit` of its contents.
/// Refuses a link or a path out of the home. One at a time, and again if
/// something else changed it meanwhile (the agent writes its own).
fn update(
    home: &Path,
    file: &Path,
    edit: impl Fn(Option<&str>) -> Result<String, String>,
) -> Result<(), String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let linked = std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_symlink());
    if linked || !crate::team::homes::stays_inside(home, file) {
        return Err(format!("{} leads out of the home", file.display()));
    }
    for _ in 0..5 {
        let before = read(file)?;
        let contents = edit(before.as_deref())?;
        if replace(file, &contents, &before)? {
            return Ok(());
        }
    }
    Err(format!("{} keeps changing", file.display()))
}

/// Writes `contents` over `file` through a temporary file beside it,
/// owner-only, if it still holds `before`. Whether it did.
fn replace(file: &Path, contents: &str, before: &Option<String>) -> Result<bool, String> {
    use std::io::Write;
    let dir = file.parent().ok_or("no folder")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let temp = dir.join(format!(
        ".{}.oodi-{}",
        file.file_name().unwrap_or_default().to_string_lossy(),
        uuid::Uuid::new_v4()
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options
        .open(&temp)
        .and_then(|mut f| f.write_all(contents.as_bytes()).and_then(|()| f.sync_all()))
        .map_err(|e| format!("{}: {e}", file.display()));
    let unchanged = written.and_then(|()| Ok(read(file)? == *before));
    let done = match unchanged {
        Ok(true) => std::fs::rename(&temp, file)
            .map(|()| true)
            .map_err(|e| format!("{}: {e}", file.display())),
        other => other,
    };
    if done != Ok(true) {
        let _ = std::fs::remove_file(&temp);
    }
    done
}

/// Records `folder` as trusted in Claude Code's config in `home`, keeping
/// the rest.
fn record_claude(home: &Path, folder: &Path) -> Result<(), String> {
    let file = claude_file(home, false);
    update(home, &file, |contents| {
        let mut config = match contents.map(serde_json::from_str) {
            Some(Ok(serde_json::Value::Object(config))) => config,
            Some(_) => return Err(format!("{} isn't a JSON object", file.display())),
            None => Default::default(),
        };
        let projects = config
            .entry("projects")
            .or_insert_with(|| serde_json::json!({}));
        let projects = projects
            .as_object_mut()
            .ok_or_else(|| format!("{}'s projects isn't an object", file.display()))?;
        let project = projects
            .entry(folder.to_string_lossy())
            .or_insert_with(|| serde_json::json!({}));
        match project.as_object_mut() {
            Some(project) => {
                project.insert("hasTrustDialogAccepted".into(), true.into());
            }
            None => *project = serde_json::json!({ "hasTrustDialogAccepted": true }),
        }
        serde_json::to_string_pretty(&config).map_err(|e| e.to_string())
    })
}

fn record_copilot(home: &Path, folder: &Path) -> Result<(), String> {
    let file = home.join(".copilot/config.json");
    update(home, &file, |contents| {
        let contents = contents.unwrap_or("{}");
        let header: String = contents
            .split_inclusive('\n')
            .take_while(|line| line.trim_start().starts_with("//"))
            .collect();
        let mut config =
            crate::jsonc::parse::<serde_json::Value>(contents).map_err(|e| e.to_string())?;
        let folders = config
            .as_object_mut()
            .ok_or_else(|| format!("{} isn't a JSON object", file.display()))?
            .entry("trustedFolders")
            .or_insert_with(|| serde_json::json!([]))
            .as_array_mut()
            .ok_or_else(|| format!("{}'s trustedFolders isn't an array", file.display()))?;
        let path = serde_json::json!(folder);
        if !folders.contains(&path) {
            folders.push(path);
        }
        let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
        Ok(format!("{header}{json}\n"))
    })
}

/// Records `folder` as trusted in Grok Build's `trusted_folders.toml` in
/// `home`, keeping the rest.
fn record_grok(home: &Path, folder: &Path) -> Result<(), String> {
    let file = home.join(".grok").join("trusted_folders.toml");
    update(home, &file, |contents| {
        let mut doc = contents
            .unwrap_or_default()
            .parse::<toml_edit::DocumentMut>()
            .map_err(|e| format!("{}: {e}", file.display()))?;
        let folders = doc
            .entry("folders")
            .or_insert_with(|| {
                let mut table = toml_edit::Table::new();
                table.set_implicit(true);
                toml_edit::Item::Table(table)
            })
            .as_table_mut()
            .ok_or_else(|| format!("{}'s folders isn't a table", file.display()))?;
        let mut entry = toml_edit::Table::new();
        entry["trusted"] = toml_edit::value(true);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        entry["decided_at"] = toml_edit::value(i64::try_from(now).unwrap_or(i64::MAX));
        folders.insert(&folder.to_string_lossy(), toml_edit::Item::Table(entry));
        Ok(doc.to_string())
    })
}

/// For `cli` run as a task's agent in member home `home`: trusts
/// `worktree` when the server's account (`account`, its home) trusts its
/// repository and the member's agent doesn't. Returns arguments for the
/// session (Codex); records it in the member's file for Claude Code, Copilot CLI and
/// Grok Build. agy: see `agy_settings_in`. Blocking: reads files and runs
/// `git`.
pub fn for_member(
    cli: AgentCli,
    home: &Path,
    account: &Path,
    worktree: &Path,
) -> Result<Vec<String>, String> {
    let account_trusts = |cli, worktrees: &[PathBuf]| trusts(cli, account, true, worktrees);
    grant(cli, home, &account_trusts, worktree)
}

fn grant(
    cli: AgentCli,
    home: &Path,
    account_trusts: AccountTrusts,
    worktree: &Path,
) -> Result<Vec<String>, String> {
    if cli == AgentCli::Agy {
        return Ok(Vec::new());
    }
    let Some(worktrees) = worktrees_of(worktree) else {
        return Ok(Vec::new());
    };
    // Eligible when the account trusts any worktree of the repository.
    let main = worktrees.first().map(PathBuf::as_path);
    if member_trusts(cli, home, worktree, main) || !account_trusts(cli, &worktrees) {
        return Ok(Vec::new());
    }
    // The agents key folders by their working directory, symlinks resolved.
    let real = std::fs::canonicalize(worktree).unwrap_or_else(|_| worktree.to_path_buf());
    match cli {
        AgentCli::Claude => record_claude(home, &real).map(|()| Vec::new()),
        AgentCli::Copilot => record_copilot(home, &real).map(|()| Vec::new()),
        AgentCli::Grok => record_grok(home, &real).map(|()| Vec::new()),
        AgentCli::Codex => {
            // Codex keys trust by the repository's main worktree.
            let mut folders = vec![real];
            if let Some(main) = worktrees.first() {
                folders.push(std::fs::canonicalize(main).unwrap_or_else(|_| main.clone()));
            }
            folders.dedup();
            // One inline table: Codex splits a `-c` key on every dot, quoted
            // or not. It stands in for the member's `projects` this session.
            let projects: Vec<String> = folders
                .iter()
                .map(|folder| {
                    // JSON's quoting is also TOML's.
                    let key = serde_json::to_string(&folder.to_string_lossy()).unwrap();
                    format!("{key}={{trust_level=\"trusted\"}}")
                })
                .collect();
            Ok(vec![
                "-c".to_string(),
                format!("projects={{{}}}", projects.join(",")),
            ])
        }
        AgentCli::Agy | AgentCli::Opencode => Ok(Vec::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_agy_rules_are_read_or_unknown() {
        let home = TempDir::new();
        assert_eq!(agy_allow_rules(home.path()), Some(vec![]), "no file");
        let file = agy_settings_file(home.path());
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        for (settings, rules) in [
            ("{}", Some(vec![])),
            (r#"{"permissions":{"deny":["command(rm)"]}}"#, Some(vec![])),
            (
                "\u{feff}{\"permissions\":{\"allow\":[\"command(ls)\"]}}",
                Some(vec!["command(ls)".into()]),
            ),
            (r#"{"permissions":{"allow":"command(ls)"}}"#, None),
            ("{", None),
        ] {
            std::fs::write(&file, settings).unwrap();
            assert_eq!(agy_allow_rules(home.path()), rules, "{settings}");
        }
    }

    #[test]
    fn reads_trusted_workspaces() {
        let settings = r#"{"model":"m","trustedWorkspaces":["/r/app","/tmp"]}"#;
        assert_eq!(
            trusted_paths(settings),
            [PathBuf::from("/r/app"), PathBuf::from("/tmp")]
        );
        assert!(trusted_paths("{}").is_empty());
        assert!(trusted_paths("not json").is_empty());
    }

    #[test]
    fn trusts_worktrees_of_trusted_repositories_only() {
        let worktrees = [PathBuf::from("/r/app"), PathBuf::from("/r/app-task-3")];
        let new = Path::new("/r/app-task-3");
        let needs = |trusted: &[PathBuf], worktrees: &[PathBuf]| {
            needs_trust(trusted, trusted, new, worktrees)
        };
        // The main worktree, or any other, counts for the repository.
        assert!(needs(&[PathBuf::from("/r/app")], &worktrees));
        let other = [
            PathBuf::from("/r/app-task-1"),
            PathBuf::from("/r/app-task-3"),
        ];
        assert!(needs(&[PathBuf::from("/r/app-task-1")], &other));
        // Already trusted, or a repository agy doesn't trust: nothing to add.
        assert!(!needs(&[PathBuf::from("/r/app-task-3")], &worktrees));
        assert!(!needs(&[PathBuf::from("/r")], &worktrees));
        assert!(!needs(&[], &worktrees));
        // Only the launching agy's own trust makes it unneeded: the
        // account's, of this very worktree, still makes it eligible.
        let account = [PathBuf::from("/r/app-task-3")];
        assert!(needs_trust(&[], &account, new, &worktrees));
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("oodi-trust-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A repository at `<dir>/app` with a worktree at `<dir>/app-task-1`.
    fn repo_with_worktree(dir: &Path) -> (PathBuf, PathBuf) {
        let main = dir.join("app");
        let task = dir.join("app-task-1");
        let git = |dir: &Path, args: &[&str]| {
            let out = std::process::Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap();
            assert!(out.status.success(), "{out:?}");
        };
        std::fs::create_dir(&main).unwrap();
        git(&main, &["init", "-q", "-b", "main"]);
        git(
            &main,
            &[
                "-c",
                "user.name=T",
                "-c",
                "user.email=t@e",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "init",
            ],
        );
        git(
            &main,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "task",
                task.to_str().unwrap(),
            ],
        );
        (main, task)
    }

    #[test]
    fn session_trust_for_a_real_worktree() {
        let home = TempDir::new();
        let repos = TempDir::new();
        let (main, task) = repo_with_worktree(repos.path());
        let file = agy_settings_file(home.path());
        assert_eq!(agy_settings(home.path(), &task), None, "no settings file");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let main = std::fs::canonicalize(&main).unwrap();
        std::fs::write(
            &file,
            serde_json::json!({ "trustedWorkspaces": [main] }).to_string(),
        )
        .unwrap();
        let settings = agy_settings(home.path(), &task).expect("trusted through its repository");
        let value: serde_json::Value = serde_json::from_str(&settings).unwrap();
        assert_eq!(value["trustedWorkspaces"][0], task.to_str().unwrap());
        let real = std::fs::canonicalize(&task).unwrap();
        if real != task {
            assert_eq!(value["trustedWorkspaces"][1], real.to_str().unwrap());
        }
        // Once trusted itself, it needs nothing.
        std::fs::write(
            &file,
            serde_json::json!({ "trustedWorkspaces": [main, real] }).to_string(),
        )
        .unwrap();
        assert_eq!(agy_settings(home.path(), &task), None);
    }

    #[test]
    fn members_trust_what_the_account_trusts() {
        let member = TempDir::new();
        let account = TempDir::new();
        let repos = TempDir::new();
        let (main, task) = repo_with_worktree(repos.path());
        let main = std::fs::canonicalize(&main).unwrap();
        let real = std::fs::canonicalize(&task).unwrap();
        // The account's files, as `trust_file` finds them without variables.
        let account_trusts =
            |cli, worktrees: &[PathBuf]| trusts(cli, account.path(), false, worktrees);
        let grant = |cli| grant(cli, member.path(), &account_trusts, &task).unwrap();

        // Nobody trusts it: it asks, as it would anywhere.
        for cli in [
            AgentCli::Claude,
            AgentCli::Codex,
            AgentCli::Grok,
            AgentCli::Copilot,
            AgentCli::Agy,
        ] {
            assert!(grant(cli).is_empty());
        }
        assert!(!member.path().join(".claude.json").exists());

        let write = |path: PathBuf, contents: String| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, contents).unwrap();
        };
        let key = |p: &Path| serde_json::to_string(&p.to_string_lossy()).unwrap();
        // The account trusts the repository (Claude Code: a folder holding it).
        write(
            account.path().join(".claude.json"),
            serde_json::json!({"projects": {repos.path().to_string_lossy(): {"hasTrustDialogAccepted": true}}}).to_string(),
        );
        write(
            account.path().join(".codex/config.toml"),
            format!("[projects.{}]\ntrust_level = \"trusted\"\n", key(&main)),
        );
        write(
            account.path().join(".grok/trusted_folders.toml"),
            format!("[folders.{}]\ntrusted = true\n", key(&main)),
        );
        let header =
            "// User settings belong in settings.json.\n// This file is managed automatically.\n";
        let copilot = member.path().join(".copilot/config.json");
        assert!(!copilot.exists());
        write(
            account.path().join(".copilot/config.json"),
            format!(
                "{header}{}",
                serde_json::json!({"trustedFolders":[repos.path()]})
            ),
        );
        write(
            copilot.clone(),
            format!(
                "{header}{}",
                serde_json::json!({"theme":"dark","trustedFolders":["/other"]})
            ),
        );
        assert!(grant(AgentCli::Copilot).is_empty());
        assert!(grant(AgentCli::Copilot).is_empty());
        let contents = std::fs::read_to_string(copilot).unwrap();
        assert!(contents.starts_with(header));
        let settings = crate::jsonc::parse::<serde_json::Value>(&contents).unwrap();
        assert_eq!(
            settings,
            serde_json::json!({"theme":"dark","trustedFolders":["/other",real]})
        );
        // The member's own config is kept.
        write(
            member.path().join(".claude.json"),
            serde_json::json!({"theme": "dark", "projects": {"/x": {"allowedTools": []}}})
                .to_string(),
        );

        assert!(grant(AgentCli::Claude).is_empty());
        let claude: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(member.path().join(".claude.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(claude["theme"], "dark");
        assert!(claude["projects"]["/x"].is_object());
        assert_eq!(
            claude["projects"][real.to_str().unwrap()]["hasTrustDialogAccepted"],
            true
        );

        let codex = grant(AgentCli::Codex);
        assert_eq!(codex.len(), 2);
        assert_eq!(codex[0], "-c");
        assert_eq!(codex_override(&codex[1]), [main.clone(), real.clone()]);

        assert!(grant(AgentCli::Grok).is_empty());
        let grok =
            std::fs::read_to_string(member.path().join(".grok/trusted_folders.toml")).unwrap();
        assert_eq!(grok_trusted(&grok), std::slice::from_ref(&real));

        // Now the member trusts it: nothing more.
        let before = std::fs::read_to_string(member.path().join(".claude.json")).unwrap();
        assert!(grant(AgentCli::Claude).is_empty());
        assert_eq!(
            std::fs::read_to_string(member.path().join(".claude.json")).unwrap(),
            before
        );
        assert!(grant(AgentCli::Grok).is_empty());
        write(
            member.path().join(".codex/config.toml"),
            format!("[projects.{}]\ntrust_level = \"trusted\"\n", key(&main)),
        );
        assert!(grant(AgentCli::Codex).is_empty());

        // agy: the member's list and the account's.
        write(
            agy_settings_file(account.path()),
            serde_json::json!({ "trustedWorkspaces": [main] }).to_string(),
        );
        assert!(agy_settings_in(member.path(), None, &task).is_none());
        assert!(agy_settings_in(member.path(), Some(account.path()), &task).is_some());
        // The account trusting this very worktree doesn't make the member's
        // agy trust it.
        write(
            agy_settings_file(account.path()),
            serde_json::json!({ "trustedWorkspaces": [real] }).to_string(),
        );
        assert!(agy_settings_in(member.path(), Some(account.path()), &task).is_some());
    }

    /// Parses a `-c` value as Codex does (a TOML value; the key is split on
    /// dots), returning the folders it trusts, sorted.
    fn codex_override(arg: &str) -> Vec<PathBuf> {
        let (key, value) = arg.split_once('=').unwrap();
        assert_eq!(key.split('.').collect::<Vec<_>>(), ["projects"]);
        let table: toml::Table = format!("_x_ = {value}").parse().unwrap();
        let projects = table["_x_"].as_table().unwrap();
        projects
            .iter()
            .inspect(|(_, p)| assert_eq!(p["trust_level"].as_str(), Some("trusted")))
            .map(|(path, _)| PathBuf::from(path))
            .collect()
    }

    /// `grant` with the account trusting everything.
    fn granted(cli: AgentCli, home: &Path, worktree: &Path) -> Result<Vec<String>, String> {
        grant(cli, home, &|_, _| true, worktree)
    }

    #[test]
    fn codex_trusts_a_path_with_dots() {
        let member = TempDir::new();
        let repos = TempDir::new();
        let dotted = repos.path().join("v1.2");
        std::fs::create_dir(&dotted).unwrap();
        let (main, task) = repo_with_worktree(&dotted);
        let args = granted(AgentCli::Codex, member.path(), &task).unwrap();
        let real = |p: &Path| std::fs::canonicalize(p).unwrap();
        assert_eq!(codex_override(&args[1]), [real(&main), real(&task)]);
    }

    #[test]
    fn a_sibling_worktrees_grant_doesnt_cover_another() {
        let member = TempDir::new();
        let repos = TempDir::new();
        let (main, first) = repo_with_worktree(repos.path());
        let second = repos.path().join("app-task-2");
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(&main)
            .args(["worktree", "add", "-q", "-b", "task-2"])
            .arg(&second)
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        let real = |p: &Path| std::fs::canonicalize(p).unwrap();
        for cli in [AgentCli::Claude, AgentCli::Grok, AgentCli::Copilot] {
            granted(cli, member.path(), &first).unwrap();
            granted(cli, member.path(), &second).unwrap();
        }
        let claude: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(member.path().join(".claude.json")).unwrap(),
        )
        .unwrap();
        let grok =
            std::fs::read_to_string(member.path().join(".grok/trusted_folders.toml")).unwrap();
        for worktree in [&first, &second] {
            let key = real(worktree).to_string_lossy().into_owned();
            assert_eq!(claude["projects"][&key]["hasTrustDialogAccepted"], true);
            assert!(trusts(
                AgentCli::Copilot,
                member.path(),
                false,
                &[real(worktree)]
            ));
            assert!(grok_trusted(&grok).contains(&real(worktree)));
        }
        let trusted = TempDir::new();
        record_copilot(trusted.path(), &real(&main)).unwrap();
        granted(AgentCli::Copilot, trusted.path(), &second).unwrap();
        assert!(!trusts(
            AgentCli::Copilot,
            trusted.path(),
            false,
            &[real(&second)]
        ));
        // The main worktree's trust covers its worktrees for Claude Code.
        std::fs::remove_file(member.path().join(".claude.json")).unwrap();
        record_claude(member.path(), &real(&main)).unwrap();
        let before = std::fs::read_to_string(member.path().join(".claude.json")).unwrap();
        granted(AgentCli::Claude, member.path(), &second).unwrap();
        assert_eq!(
            std::fs::read_to_string(member.path().join(".claude.json")).unwrap(),
            before
        );
    }

    #[cfg(unix)]
    #[test]
    fn trust_stays_in_the_home() {
        let member = TempDir::new();
        let outside = TempDir::new();
        let repos = TempDir::new();
        let (_, task) = repo_with_worktree(repos.path());
        // A linked file, inside or out, and a linked folder.
        let target = outside.path().join("claude.json");
        std::fs::write(&target, "{}").unwrap();
        let file = member.path().join(".claude.json");
        std::os::unix::fs::symlink(&target, &file).unwrap();
        assert!(granted(AgentCli::Claude, member.path(), &task).is_err());
        let inside = member.path().join("real.json");
        std::fs::write(&inside, "{}").unwrap();
        std::fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(&inside, &file).unwrap();
        assert!(granted(AgentCli::Claude, member.path(), &task).is_err());
        std::os::unix::fs::symlink(outside.path(), member.path().join(".grok")).unwrap();
        assert!(granted(AgentCli::Grok, member.path(), &task).is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "{}");
        assert_eq!(std::fs::read_to_string(&inside).unwrap(), "{}");
        assert!(std::fs::symlink_metadata(&file)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 1);
    }

    #[test]
    fn concurrent_grants_keep_every_entry() {
        let member = TempDir::new();
        let file = member.path().join(".claude.json");
        std::fs::write(&file, r#"{"theme":"dark"}"#).unwrap();
        let folders: Vec<PathBuf> = (0..16).map(|i| PathBuf::from(format!("/w/{i}"))).collect();
        std::thread::scope(|scope| {
            for folder in &folders {
                scope.spawn(|| record_claude(member.path(), folder).unwrap());
            }
        });
        let claude: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(claude["theme"], "dark");
        assert_eq!(claude_trusted(&claude.to_string()).len(), folders.len());
    }

    #[test]
    fn a_change_meanwhile_is_kept() {
        let member = TempDir::new();
        let file = member.path().join(".claude.json");
        std::fs::write(&file, "{}").unwrap();
        let mut first = true;
        let edit = std::cell::RefCell::new(|contents: Option<&str>| {
            // The agent saves its own change after the first read.
            if std::mem::take(&mut first) {
                std::fs::write(&file, r#"{"theme":"dark"}"#).unwrap();
            }
            let mut config: serde_json::Value = serde_json::from_str(contents.unwrap()).unwrap();
            config["ours"] = true.into();
            Ok(config.to_string())
        });
        update(member.path(), &file, |c| (edit.borrow_mut())(c)).unwrap();
        let config: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(config["theme"], "dark");
        assert_eq!(config["ours"], true);
    }
}
