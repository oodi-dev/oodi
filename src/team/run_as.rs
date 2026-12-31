//! Whom oodi runs a program for outside panes: the server, in its own
//! environment, or a member, in their home (`homes::env_for`). Plan limits,
//! model lists, Health, and the file browser's Git operations run as the
//! member asking, and key their caches by `RunAs::key`.

use std::cell::RefCell;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use webauthn_rs::prelude::Uuid;

/// The server, or a member whose home exists.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RunAs {
    member: Option<(Uuid, PathBuf)>,
}

/// `member` where they have a home of their own.
fn home_key(member: Option<Uuid>, team: bool, homes: bool) -> Option<Uuid> {
    member.filter(|_| team && homes)
}

thread_local! {
    /// What `RunAs::spawn_blocking` runs its work as, for `RunAs::thread`.
    static THREAD: RefCell<RunAs> = RefCell::default();
}

impl RunAs {
    /// The server's own environment.
    pub fn server() -> Self {
        Self::default()
    }

    /// As the member the current request or command acts as
    /// (`team::actor`), their home made if it's missing: an error when it
    /// can't be, so nothing runs with the server's home in its place. The
    /// server outside team mode, for the access token, and where members
    /// get no homes.
    pub async fn actor() -> Result<Self, String> {
        Self::member(super::actor()).await
    }

    /// As `member`, as `actor` does. Only no member, team mode off, and
    /// platforms without homes give the server: a member who is gone,
    /// disabled, suspended, or without a valid handle is an error.
    pub async fn member(member: Option<Uuid>) -> Result<Self, String> {
        let (Some(id), Some(team)) = (Self::key_for(member), super::get()) else {
            return Ok(Self::server());
        };
        let (home, profile) = team.work_home(id)?;
        let checked = home.clone();
        tokio::task::spawn_blocking(move || super::homes::ensure(&checked, &profile))
            .await
            .map_err(|error| error.to_string())??;
        Ok(Self {
            member: Some((id, home)),
        })
    }

    /// The `key` of `member`'s `RunAs`, without making it: `None` where they
    /// run as the server.
    pub fn key_for(member: Option<Uuid>) -> Option<Uuid> {
        home_key(member, super::get().is_some(), cfg!(unix))
    }

    /// For tests: as a member with `home`, made or not.
    #[cfg(test)]
    pub fn at(member: Uuid, home: PathBuf) -> Self {
        Self {
            member: Some((member, home)),
        }
    }

    /// What caches of what ran this way are kept under: the member, `None`
    /// for the server.
    pub fn key(&self) -> Option<Uuid> {
        self.member.as_ref().map(|(id, _)| *id)
    }

    pub fn home(&self) -> Option<&Path> {
        self.member.as_ref().map(|(_, home)| home.as_path())
    }

    fn env(&self, base: Option<&OsStr>) -> Option<super::homes::Env> {
        let home = self.home()?;
        Some(super::homes::env_for(
            home,
            super::homes::real_home(),
            base.map(OsString::from).as_ref(),
        ))
    }

    /// The `PATH` a program runs with when it would otherwise get `base`
    /// (`None`: the server's own, inherited): for a member, their
    /// directories first, then `base`.
    pub fn path(&self, base: Option<&OsStr>) -> Option<OsString> {
        let Some(env) = self.env(base) else {
            return base.map(Into::into);
        };
        env.into_iter()
            .find(|(name, _)| name == "PATH")
            .and_then(|(_, value)| value)
    }

    /// Where a program that would run with `base` is looked for.
    pub fn search_path(&self, base: Option<&OsStr>) -> Option<OsString> {
        self.path(base).or_else(|| std::env::var_os("PATH"))
    }

    /// Gives `command` this environment, its `PATH` continuing with `base`
    /// (`None`: the server's).
    pub fn apply(&self, command: &mut std::process::Command, base: Option<&OsStr>) {
        let Some(env) = self.env(base) else {
            if let Some(base) = base {
                command.env("PATH", base);
            }
            return;
        };
        for (name, value) in env {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
    }

    /// Gives `command` the environment of whoever the current work acts as
    /// (`actor`): a task's owner under the task runner. Its `PATH`
    /// continues with the one it already sets, else the server's.
    pub async fn apply_actor(command: &mut tokio::process::Command) -> Result<(), String> {
        let base = command
            .as_std()
            .get_envs()
            .find(|(name, _)| *name == "PATH")
            .and_then(|(_, value)| value.map(OsString::from));
        Self::actor()
            .await?
            .apply(command.as_std_mut(), base.as_deref());
        Ok(())
    }

    /// Runs `f` on a blocking thread, where `RunAs::thread` is this.
    pub async fn spawn_blocking<R: Send + 'static>(
        self,
        f: impl FnOnce() -> R + Send + 'static,
    ) -> Result<R, tokio::task::JoinError> {
        /// Puts back what the thread ran as, even if `f` panics: the
        /// pool reuses the thread for others' work.
        struct Restore(Option<RunAs>);
        impl Drop for Restore {
            fn drop(&mut self) {
                let before = self.0.take().unwrap_or_default();
                THREAD.with(|thread| *thread.borrow_mut() = before);
            }
        }
        tokio::task::spawn_blocking(move || {
            let _restore = Restore(Some(THREAD.with(|thread| thread.replace(self))));
            f()
        })
        .await
    }

    /// What blocking work runs as: the server, unless started by
    /// `spawn_blocking`.
    pub fn thread() -> Self {
        THREAD.with(|thread| thread.borrow().clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(command: &std::process::Command, name: &str) -> Option<Option<OsString>> {
        command
            .get_envs()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.map(Into::into))
    }

    #[test]
    fn the_server_keeps_its_environment() {
        let mut command = std::process::Command::new("true");
        RunAs::server().apply(&mut command, None);
        assert_eq!(command.get_envs().count(), 0);
        RunAs::server().apply(&mut command, Some(OsStr::new("/shell/bin")));
        assert_eq!(var(&command, "PATH"), Some(Some("/shell/bin".into())));
        assert_eq!(RunAs::server().path(None), None);
        assert_eq!(RunAs::server().key(), None);
    }

    #[test]
    fn members_without_homes_share_the_servers_caches() {
        let (ada, bob) = (Some(Uuid::new_v4()), Some(Uuid::new_v4()));
        assert_eq!(home_key(ada, true, true), ada);
        assert_ne!(home_key(ada, true, true), home_key(bob, true, true));
        // As on Windows, and outside team mode.
        assert_eq!(home_key(ada, true, false), None);
        assert_eq!(home_key(ada, false, true), None);
        assert_eq!(home_key(None, true, true), None);
    }

    #[test]
    fn a_member_runs_in_their_home() {
        let id = Uuid::new_v4();
        let run_as = RunAs::at(id, PathBuf::from("/homes/bob"));
        assert_eq!(run_as.key(), Some(id));
        let mut command = std::process::Command::new("true");
        run_as.apply(&mut command, Some(OsStr::new("/shell/bin")));
        assert_eq!(var(&command, "HOME"), Some(Some("/homes/bob".into())));
        assert_eq!(var(&command, "GH_CONFIG_DIR"), Some(None));
        let path = var(&command, "PATH").flatten().unwrap();
        let dirs: Vec<_> = std::env::split_paths(&path).collect();
        assert_eq!(dirs[0], Path::new("/homes/bob/.local/bin"));
        assert_eq!(dirs.last().unwrap(), Path::new("/shell/bin"));
        assert_eq!(run_as.path(Some(OsStr::new("/shell/bin"))), Some(path));
    }

    /// What a credential helper gives Git when a service exported
    /// `GH_TOKEN`: the helper says `$HOME` without one, as `gh` would read the
    /// login there.
    fn credential(run_as: &RunAs) -> String {
        use std::io::Write;
        let mut command = std::process::Command::new("git");
        command
            .env("GH_TOKEN", "service-token")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0");
        run_as.apply(&mut command, None);
        let mut child = command
            .args([
                "-c",
                r#"credential.helper=!f() { echo username=x; echo "password=${GH_TOKEN:-login-in-$HOME}"; }; f"#,
                "credential",
                "fill",
            ])
            .current_dir(std::env::temp_dir())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"protocol=https\nhost=forge.example\n\n")
            .unwrap();
        let out = child.wait_with_output().unwrap();
        String::from_utf8(out.stdout).unwrap()
    }

    #[test]
    fn service_credentials_reach_only_the_server() {
        assert!(credential(&RunAs::server()).contains("password=service-token\n"));
        let member = RunAs::at(Uuid::new_v4(), PathBuf::from("/homes/bob"));
        assert!(credential(&member).contains("password=login-in-/homes/bob\n"));
    }

    #[tokio::test]
    async fn blocking_work_runs_as_its_spawner() {
        let run_as = RunAs::at(Uuid::new_v4(), PathBuf::from("/homes/ada"));
        let seen = run_as.clone().spawn_blocking(RunAs::thread).await.unwrap();
        assert_eq!(seen, run_as);
        let after = tokio::task::spawn_blocking(RunAs::thread).await.unwrap();
        assert_eq!(after, RunAs::server());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_panic_leaves_no_member_on_the_thread() {
        // One blocking thread, so the next work reuses it.
        let run_as = RunAs::at(Uuid::new_v4(), PathBuf::from("/homes/ada"));
        assert!(run_as
            .spawn_blocking(|| panic!("in the member's work"))
            .await
            .is_err());
        let after = tokio::task::spawn_blocking(RunAs::thread).await.unwrap();
        assert_eq!(after, RunAs::server());
    }
}
