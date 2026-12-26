//! `oodi backup [FILE]`.

use std::io::{ErrorKind, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;

use super::{archive, capture, Source, CANCELED};
use crate::persistence::ProfileLock;

/// The server may first wait for Git and copy large folders.
const REPLY: Duration = Duration::from_secs(10 * 60);
pub(super) const INTERRUPTED: i32 = 130;

#[derive(clap::Args, Clone, Debug)]
pub struct BackupArgs {
    /// The file to write, which mustn't exist, a directory to write a file
    /// named by the time to (the current one by default), or - for stdout.
    pub file: Option<PathBuf>,
}

pub async fn run(profile: Option<&str>, args: &BackupArgs) -> i32 {
    status(back_up(profile, args).await)
}

/// Says how it went, and returns the exit status.
pub(crate) fn status(done: Result<Option<PathBuf>, String>) -> i32 {
    match done {
        Ok(Some(path)) => {
            println!("{}", path.display());
            0
        }
        Ok(None) => 0,
        Err(_) if CANCELED.load(Ordering::Relaxed) => {
            eprintln!("oodi: backup canceled");
            INTERRUPTED
        }
        Err(error) => {
            eprintln!("oodi: {error}");
            1
        }
    }
}

pub(super) async fn interrupted() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            }
        } else {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
    CANCELED.store(true, Ordering::Relaxed);
}

/// Returns the file written, if not stdout.
async fn back_up(profile: Option<&str>, args: &BackupArgs) -> Result<Option<PathBuf>, String> {
    let target = target(args.file.as_deref(), profile)?;
    // A pane's server may run another profile, or use a directory its shell's
    // environment doesn't name.
    let env = |name| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    let in_pane = profile.is_none() && env("OODI_API_URL") && env("OODI_AUTH_TOKEN");
    if in_pane {
        return from_server(profile, target).await;
    }
    let state_file = crate::persistence::state_path(profile)?
        .ok_or("cannot resolve the oodi state directory")?;
    let source = Source {
        state_file,
        profile: profile.map(str::to_owned),
    };
    // Taking the lock would create it.
    if !source.dir().is_dir() {
        return Err(format!("no saved state in {}", source.dir().display()));
    }
    match ProfileLock::acquire(&source.state_file) {
        Ok(lock) => from_files(source, lock, target).await,
        Err(locked) => match crate::send_notification::server(profile) {
            Ok(_) => from_server(profile, target).await,
            Err(error) => Err(format!(
                "{locked}, and {error}: run this in one of that server's panes"
            )),
        },
    }
}

/// Has the running server make the archive.
async fn from_server(
    profile: Option<&str>,
    target: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let (url, token) = crate::send_notification::server(profile)?;
    download(&url, &token, target).await
}

pub(crate) async fn download(
    url: &str,
    token: &str,
    target: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(REPLY)
        .build()
        .map_err(|e| e.to_string())?;
    let mut out = Out::create(target)?;
    let fetch = async {
        let failed = |e: reqwest::Error| format!("the server didn't send the whole backup: {e}");
        let mut response = client
            .post(format!("{url}/api/server/backup"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| format!("can't reach the server: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(if body.is_empty() {
                format!("the server refused: {status}")
            } else {
                body
            });
        }
        let id = response
            .headers()
            .get(super::ID_HEADER)
            .and_then(|id| id.to_str().ok()?.parse::<uuid::Uuid>().ok());
        while let Some(chunk) = response.chunk().await.map_err(failed)? {
            out.write_all(&chunk).map_err(|e| out.failed(e))?;
        }
        id.ok_or_else(|| "the server's reply isn't a backup".to_owned())
    };
    let id = tokio::select! {
        id = fetch => id?,
        () = interrupted() => return Err("interrupted".into()),
    };
    let written = out.finish()?;
    let saved = client
        .post(format!("{url}/api/server/backup/{id}/saved"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status);
    if let Err(error) = saved {
        eprintln!("oodi: the backup is complete, but Health won't show it: {error}");
    }
    Ok(written)
}

/// Makes the archive while no server runs the profile.
pub(super) async fn from_files(
    source: Source,
    lock: ProfileLock,
    target: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let work = tokio::task::spawn_blocking(move || {
        let mut out = Out::create(target)?;
        let captured =
            capture::stopped(&source).map_err(|e| format!("can't back up: {}", e.text()))?;
        if let Err(error) = crate::database::audit_stopped_backup(source.dir()) {
            eprintln!("oodi: cannot record backup: {error}");
        }
        // A server may start: what's left reads only the copies.
        drop(lock);
        let at = captured.at;
        let buffered = std::io::BufWriter::with_capacity(super::CHUNK, &mut out);
        archive::write(captured, buffered).map_err(|e| out.context(&e))?;
        let written = out.finish()?;
        if let Err(error) = super::record(&source.state_file, at) {
            eprintln!("oodi: the backup is complete, but Health won't show it: {error}");
        }
        Ok(written)
    });
    let mut work = std::pin::pin!(work);
    let done = tokio::select! {
        done = &mut work => done,
        () = interrupted() => {
            // It stops at the next file or write, and cleans up.
            match tokio::time::timeout(Duration::from_secs(5), &mut work).await {
                Ok(done) => done,
                Err(_) => return Err("interrupted".into()),
            }
        }
    };
    done.map_err(|e| e.to_string())?
}

/// The file to write, or none for stdout.
fn target(file: Option<&Path>, profile: Option<&str>) -> Result<Option<PathBuf>, String> {
    let file = file.unwrap_or(Path::new("."));
    if file == Path::new("-") {
        if std::io::stdout().is_terminal() {
            return Err("not writing an archive to a terminal: pipe it, or name a file".into());
        }
        return Ok(None);
    }
    let path = if file.is_dir() {
        let profile = profile.map(|name| format!("{name}-")).unwrap_or_default();
        let time = jiff::ZonedDateTime::now().strftime("%Y%m%d-%H%M%S");
        file.join(format!("oodi-backup-{profile}{time}.tar.gz"))
    } else {
        file.to_owned()
    };
    let path = std::path::absolute(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    refuse_existing(&path)?;
    Ok(Some(path))
}

fn refuse_existing(path: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Err(exists(path)),
        Err(_) => Ok(()),
    }
}

fn exists(path: &Path) -> String {
    format!("{} exists already", path.display())
}

/// Gives the whole file `partial` the name `path`, unless something has it.
pub(super) fn publish(partial: &Path, path: &Path) -> std::io::Result<()> {
    match std::fs::hard_link(partial, path) {
        Ok(()) => {
            let _ = std::fs::remove_file(partial);
            Ok(())
        }
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Err(error),
        Err(_) => publish_unlinked(partial, path),
    }
}

/// `publish` on a filesystem without links: claims the name with an empty
/// file, then replaces it.
pub(super) fn publish_unlinked(partial: &Path, path: &Path) -> std::io::Result<()> {
    drop(crate::discovery::create_private_file(path)?);
    std::fs::rename(partial, path).inspect_err(|_| {
        let _ = std::fs::remove_file(path);
    })
}

/// Where the archive goes. A file has another name until it's complete, and
/// goes if it never is.
pub(super) struct Out {
    to: To,
    /// Finds an archive cut short, which no length tells of.
    check: flate2::write::GzDecoder<std::io::Sink>,
}

enum To {
    Stdout(std::io::Stdout),
    File {
        file: Option<std::fs::File>,
        partial: PathBuf,
        path: PathBuf,
    },
}

impl Out {
    pub(super) fn create(target: Option<PathBuf>) -> Result<Self, String> {
        let to = match target {
            None => To::Stdout(std::io::stdout()),
            Some(path) => {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                let id = uuid::Uuid::new_v4().simple();
                let partial = path.with_file_name(format!(".{name}.{id}.partial"));
                let file = crate::discovery::create_private_file(&partial)
                    .map_err(|e| format!("can't write {}: {e}", path.display()))?;
                To::File {
                    file: Some(file),
                    partial,
                    path,
                }
            }
        };
        Ok(Self {
            to,
            check: flate2::write::GzDecoder::new(std::io::sink()),
        })
    }

    fn context(&self, error: &str) -> String {
        match &self.to {
            To::Stdout(_) => format!("can't write the backup: {error}"),
            To::File { path, .. } => format!("can't write {}: {error}", path.display()),
        }
    }

    fn failed(&self, error: std::io::Error) -> String {
        self.context(&error.to_string())
    }

    /// Checks that the archive is complete and gives the file its name.
    pub(super) fn finish(mut self) -> Result<Option<PathBuf>, String> {
        self.check
            .try_finish()
            .map_err(|_| "the backup was cut short".to_owned())?;
        self.flush().map_err(|e| self.failed(e))?;
        let To::File {
            file,
            partial,
            path,
        } = &mut self.to
        else {
            return Ok(None);
        };
        // Closed before the rename, as Windows needs.
        let synced = file.take().map_or(Ok(()), |file| file.sync_all());
        let failed = |e: std::io::Error| format!("can't write {}: {e}", path.display());
        synced.map_err(failed)?;
        publish(partial, path).map_err(|e| match e.kind() {
            ErrorKind::AlreadyExists => exists(path),
            _ => failed(e),
        })?;
        crate::persistence::sync_parent(path);
        Ok(Some(path.clone()))
    }
}

impl Write for Out {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if CANCELED.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("interrupted"));
        }
        let n = match &mut self.to {
            To::Stdout(out) => out.write(data)?,
            To::File { file, .. } => file.as_mut().map_or(Ok(0), |file| file.write(data))?,
        };
        self.check.write_all(&data[..n])?;
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match &mut self.to {
            To::Stdout(out) => out.flush(),
            To::File { file, .. } => file.as_mut().map_or(Ok(()), Write::flush),
        }
    }
}

impl Drop for Out {
    fn drop(&mut self) {
        if let To::File { file, partial, .. } = &mut self.to {
            drop(file.take());
            // Gone if it was renamed.
            let _ = std::fs::remove_file(partial);
        }
    }
}
