//! The archive: a tar.gz with the state directory's files under `state/` and
//! then `manifest.json`, last as it lists the others' checksums, so an archive
//! without it is incomplete.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{Context, SHA256};
use flate2::write::GzEncoder;
use serde::{Deserialize, Serialize};
use tar::{EntryType, Header};

use super::capture::{Captured, Extent};

/// Raised when an older oodi couldn't restore the archive.
pub const FORMAT: u32 = 2;
pub const MANIFEST: &str = "manifest.json";
pub const STATE: &str = "state";

#[derive(Serialize, Deserialize, Debug)]
pub struct Manifest {
    pub format: u32,
    /// The oodi version that made it.
    pub oodi: String,
    /// When the state was as archived, in Unix seconds.
    pub created_at: u64,
    pub profile: Option<String>,
    /// Where the state was, which Git's worktrees in it name.
    pub state_dir: String,
    /// Every file and link, by path in the archive; not directories.
    pub files: Vec<Entry>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Entry {
    pub path: String,
    #[serde(flatten)]
    pub content: Content,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(untagged)]
pub enum Content {
    File { size: u64, sha256: String },
    Link { link: String },
}

/// Writes `captured` to `out`, then removes its copies.
pub fn write(captured: Captured, out: impl Write) -> Result<(), String> {
    let mut archive = Archive {
        tar: tar::Builder::new(GzEncoder::new(out, flate2::Compression::default())),
        files: Vec::new(),
        at: captured.at,
    };
    archive.dir(STATE, None)?;
    for (name, bytes) in &captured.files {
        let path = format!("{STATE}/{name}");
        archive.file(&path, &bytes[..], bytes.len() as u64, 0o600, captured.at)?;
    }
    archive.tree(captured.staging.path(), STATE, &captured.linked)?;
    let manifest = Manifest {
        format: FORMAT,
        oodi: crate::config::VERSION.into(),
        created_at: captured.at,
        profile: captured.profile.clone(),
        state_dir: captured.state_dir.to_string_lossy().into_owned(),
        files: std::mem::take(&mut archive.files),
    };
    let json = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
    archive.file(MANIFEST, &json[..], json.len() as u64, 0o600, captured.at)?;
    archive
        .tar
        .into_inner()
        .and_then(GzEncoder::finish)
        .and_then(|mut out| out.flush())
        .map_err(|e| e.to_string())
}

struct Archive<W: Write> {
    tar: tar::Builder<GzEncoder<W>>,
    files: Vec<Entry>,
    at: u64,
}

impl<W: Write> Archive<W> {
    fn header(kind: EntryType, size: u64, mode: u32, modified: u64) -> Header {
        let mut header = Header::new_gnu();
        header.set_entry_type(kind);
        header.set_size(size);
        header.set_mode(mode);
        header.set_mtime(modified);
        header.set_uid(0);
        header.set_gid(0);
        header
    }

    fn dir(&mut self, path: &str, modified: Option<u64>) -> Result<(), String> {
        let modified = modified.unwrap_or(self.at);
        let mut header = Self::header(EntryType::Directory, 0, 0o700, modified);
        self.tar
            .append_data(&mut header, format!("{path}/"), std::io::empty())
            .map_err(|e| format!("{path}: {e}"))
    }

    fn file(
        &mut self,
        path: &str,
        from: impl Read,
        size: u64,
        mode: u32,
        modified: u64,
    ) -> Result<(), String> {
        let mut header = Self::header(EntryType::Regular, size, mode, modified);
        let mut from = Hashed {
            // A chat may have grown since.
            from: from.take(size),
            hash: Context::new(&SHA256),
            read: 0,
        };
        self.tar
            .append_data(&mut header, path, &mut from)
            .map_err(|e| format!("{path}: {e}"))?;
        if from.read != size {
            return Err(format!("{path} got shorter while it was read"));
        }
        let sha256 = from.hash.finish();
        let sha256 = sha256.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        self.files.push(Entry {
            path: path.into(),
            content: Content::File { size, sha256 },
        });
        Ok(())
    }

    /// The target as it is: `append_link` would tidy it, changing what Git
    /// tracks.
    fn link(&mut self, path: &str, target: &str, modified: u64) -> std::io::Result<()> {
        let mut header = Self::header(EntryType::Symlink, 0, 0o700, modified);
        if header.set_link_name_literal(target).is_err() {
            // Too long for the header: GNU tar's entry before it.
            let name = [target.as_bytes(), b"\0"].concat();
            let mut long = Self::header(EntryType::GNULongLink, name.len() as u64, 0o644, 0);
            long.set_path("././@LongLink")?;
            long.set_cksum();
            self.tar.append(&long, &name[..])?;
        }
        self.tar.append_data(&mut header, path, std::io::empty())
    }

    /// Everything in `dir`, under `path`; of `linked` files, what they held.
    fn tree(
        &mut self,
        dir: &Path,
        path: &str,
        linked: &HashMap<PathBuf, Extent>,
    ) -> Result<(), String> {
        let failed = |path: &Path, e: std::io::Error| format!("{}: {e}", path.display());
        let mut entries = std::fs::read_dir(dir)
            .and_then(|entries| entries.collect::<Result<Vec<_>, _>>())
            .map_err(|e| failed(dir, e))?;
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let from = entry.path();
            let name = entry.file_name();
            let unnamable = || format!("{path}/{} isn't UTF-8: rename it", name.to_string_lossy());
            let path = format!("{path}/{}", name.to_str().ok_or_else(unnamable)?);
            let meta = entry.metadata().map_err(|e| failed(&from, e))?;
            let extent = linked.get(&from);
            let modified = extent
                .map(|extent| extent.modified)
                .or_else(|| meta.modified().ok())
                .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(self.at, |at| at.as_secs());
            if meta.is_dir() {
                self.dir(&path, Some(modified))?;
                self.tree(&from, &path, linked)?;
            } else if meta.is_symlink() {
                let target = std::fs::read_link(&from).map_err(|e| failed(&from, e))?;
                let target = target
                    .to_str()
                    .ok_or_else(|| format!("{path} links to a name that isn't UTF-8"))?;
                self.link(&path, target, modified)
                    .map_err(|e| format!("{path}: {e}"))?;
                self.files.push(Entry {
                    path,
                    content: Content::Link {
                        link: target.into(),
                    },
                });
            } else {
                let file = std::fs::File::open(&from).map_err(|e| failed(&from, e))?;
                let size = extent.map_or(meta.len(), |extent| extent.size);
                self.file(&path, file, size, owner_mode(&meta), modified)?;
            }
        }
        Ok(())
    }
}

/// The owner's permissions only. Git tracks whether files are executable.
fn owner_mode(meta: &std::fs::Metadata) -> u32 {
    #[cfg(unix)]
    let mode = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o700;
    #[cfg(not(unix))]
    let mode = {
        let _ = meta;
        0o600
    };
    mode
}

struct Hashed<R> {
    from: R,
    hash: Context,
    read: u64,
}

impl<R: Read> Read for Hashed<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.from.read(buf)?;
        self.hash.update(&buf[..n]);
        self.read += n as u64;
        Ok(n)
    }
}
