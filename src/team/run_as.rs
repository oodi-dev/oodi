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

    /// As `member`, as `actor` does.
    pub async fn member(member: Option<Uuid>) -> Result<Self, String> {
        let Some(id) = member else {
            return Ok(Self::server());
        };
        let Some((home, profile)) = super::homes::member_home(id) else {
            return Ok(Self::server());
        };
        let checked = home.clone();
        tokio::task::spawn_blocking(move || super::homes::ensure(&checked, &profile))
            .await
            .map_err(|error| error.to_string())??;
        Ok(Self {
            member: Some((id, home)),
        })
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

    /// Runs `f` on a blocking thread, where `RunAs::thread` is this.
    pub async fn spawn_blocking<R: Send + 'static>(
        self,
        f: impl FnOnce() -> R + Send + 'static,
    ) -> Result<R, tokio::task::JoinError> {
        tokio::task::spawn_blocking(move || {
            let before = THREAD.with(|thread| thread.replace(self));
            let result = f();
            THREAD.with(|thread| *thread.borrow_mut() = before);
            result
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

    #[tokio::test]
    async fn blocking_work_runs_as_its_spawner() {
        let run_as = RunAs::at(Uuid::new_v4(), PathBuf::from("/homes/ada"));
        let seen = run_as.clone().spawn_blocking(RunAs::thread).await.unwrap();
        assert_eq!(seen, run_as);
        let after = tokio::task::spawn_blocking(RunAs::thread).await.unwrap();
        assert_eq!(after, RunAs::server());
    }
}
