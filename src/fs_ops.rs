use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Debug, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<String>,
    pub extension: Option<String>,
    pub is_ignored: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FileContent {
    pub path: String,
    pub content: String,
    pub mime_type: String,
    pub encoding: String,
    pub size: u64,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FileMetadata {
    pub path: String,
    pub size: u64,
    pub modified: Option<String>,
    pub created: Option<String>,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub permissions: String,
}

/// A path as the browser handles it: `/`-separated (`C:/Users/…` on Windows).
pub fn client_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    #[cfg(windows)]
    return path.replace('\\', "/");
    #[cfg(not(windows))]
    path.into_owned()
}

pub fn validate_path(root: &Path, requested: &str) -> Result<PathBuf, String> {
    resolve_path(root, requested).map_err(|e| format!("Cannot resolve path: {e}"))
}

fn resolve_path(root: &Path, requested: &str) -> std::io::Result<PathBuf> {
    let candidate = if requested == "~" {
        dirs::home_dir().ok_or(std::io::ErrorKind::NotFound)?
    } else if let Some(rest) = requested.strip_prefix("~/") {
        dirs::home_dir()
            .ok_or(std::io::ErrorKind::NotFound)?
            .join(rest)
    } else if requested.starts_with('/') || Path::new(requested).is_absolute() {
        PathBuf::from(requested)
    } else {
        root.join(requested)
    };
    #[cfg(unix)]
    {
        candidate.canonicalize()
    }
    // Without the `\\?\` prefix where possible.
    #[cfg(windows)]
    {
        dunce::canonicalize(&candidate)
    }
}

fn directory_error(error: std::io::Error) -> String {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::PermissionDenied => "Permission denied",
        ErrorKind::NotFound | ErrorKind::NotADirectory => "Folder not found",
        _ => "Folder unavailable",
    }
    .into()
}

fn directory_path(root: &Path, path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path == "." {
        Ok(root.to_path_buf())
    } else {
        resolve_path(root, path).map_err(directory_error)
    }
}

// A folder may allow reading names but deny access to every entry.
async fn read_entries<T>(
    path: &Path,
    map: impl Fn(tokio::fs::DirEntry, std::fs::Metadata) -> T,
) -> Result<Vec<T>, String> {
    let mut dir = tokio::fs::read_dir(path).await.map_err(directory_error)?;
    let mut entries = Vec::new();
    let mut failure = None;
    while let Some(entry) = dir.next_entry().await.map_err(directory_error)? {
        match entry.metadata().await {
            Ok(metadata) => entries.push(map(entry, metadata)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => failure = Some(error),
        }
    }
    if entries.is_empty() {
        if let Some(error) = failure {
            return Err(directory_error(error));
        }
    }
    Ok(entries)
}

pub async fn list_dir(root: &Path, path: &str) -> Result<(Vec<FileEntry>, String), String> {
    let dir_path = directory_path(root, path)?;
    let resolved_path = client_path(&dir_path);
    let mut entries = read_entries(&dir_path, |entry, metadata| {
        let name = entry.file_name().to_string_lossy().to_string();
        let extension = entry
            .path()
            .extension()
            .map(|e| e.to_string_lossy().to_string());

        FileEntry {
            name,
            is_dir: metadata.is_dir(),
            size: metadata.len(),
            modified: metadata
                .modified()
                .ok()
                .and_then(|t| time_to_string(t).ok()),
            extension,
            is_ignored: false,
        }
    })
    .await?;

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    let names: Vec<String> = entries.iter().map(|e| e.name.clone()).collect();
    let ignore_dir = dir_path.clone();
    let ignored =
        tokio::task::spawn_blocking(move || crate::file_git::ignored_names(&ignore_dir, &names))
            .await
            .unwrap_or_default();
    for entry in &mut entries {
        entry.is_ignored = ignored.contains(&entry.name);
    }

    Ok((entries, resolved_path))
}

/// Git's heuristic: a NUL or invalid UTF-8 in the first 8 KiB.
pub(crate) fn looks_binary(head: &[u8]) -> bool {
    if head.contains(&0) {
        return true;
    }
    match std::str::from_utf8(head) {
        Ok(_) => false,
        // A multi-byte character cut off at the end of the sample is fine.
        Err(e) => e.error_len().is_some(),
    }
}

/// Write beside `target` and rename over it, keeping its permissions, so
/// readers never see half a file.
pub fn write_atomic(target: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::{ErrorKind, Write};
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    let dir = target.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (tmp, mut file) = loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let tmp = dir.join(format!(".{name}.{}.{n}.tmp", std::process::id()));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
        {
            Ok(file) => break (tmp, file),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    };
    let result = file
        .write_all(data)
        .and_then(|()| file.sync_all())
        .and_then(|()| match std::fs::metadata(target) {
            Ok(meta) => std::fs::set_permissions(&tmp, meta.permissions()),
            Err(_) => Ok(()),
        })
        .and_then(|()| std::fs::rename(&tmp, target));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// `path` resolved, if it's a readable binary file, which the system opener
/// gets. Other files are left to the editor.
async fn binary_file(root: &Path, path: &str) -> Option<PathBuf> {
    use tokio::io::AsyncReadExt;

    let file_path = validate_path(root, path).ok()?;
    // Opening a FIFO would wait for a writer.
    if !tokio::fs::metadata(&file_path).await.ok()?.is_file() {
        return None;
    }
    let file = tokio::fs::File::open(&file_path).await.ok()?;
    let mut head = Vec::with_capacity(8192);
    file.take(8192).read_to_end(&mut head).await.ok()?;
    looks_binary(&head).then_some(file_path)
}

/// Whether `open_if_binary` would run the system opener, without running it.
pub async fn opens_on_server(root: &Path, path: &str) -> bool {
    binary_file(root, path).await.is_some()
}

/// How far a launch got. Neither says that a window appeared.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Launch {
    /// The opener exited successfully.
    Accepted,
    /// The opener hasn't failed so far.
    #[cfg_attr(windows, allow(dead_code))]
    Running,
}

/// Opens a binary file with the system opener (`open`, `xdg-open`, or the
/// Windows file association). Returns `None`, without opening, for others.
pub async fn open_if_binary(root: &Path, path: &str) -> Result<Option<Launch>, String> {
    match binary_file(root, path).await {
        Some(file_path) => open_with_system(file_path).await.map(Some),
        None => Ok(None),
    }
}

/// Open `file_path` in its associated application.
#[cfg(windows)]
async fn open_with_system(file_path: PathBuf) -> Result<Launch, String> {
    tokio::task::spawn_blocking(move || open::that(&file_path))
        .await
        .map_err(|e| e.to_string())?
        .map(|()| Launch::Accepted)
        .map_err(|e| format!("Windows could not open it: {e}"))
}

#[cfg(not(windows))]
async fn open_with_system(file_path: PathBuf) -> Result<Launch, String> {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    run_opener(opener, &file_path, std::time::Duration::from_secs(2)).await
}

#[cfg(not(windows))]
async fn run_opener(
    opener: &str,
    file_path: &Path,
    limit: std::time::Duration,
) -> Result<Launch, String> {
    let failed = |e: &dyn std::fmt::Display| {
        format!("{opener} failed ({e}). The server may have no desktop or no app for this file.")
    };
    let mut child = tokio::process::Command::new(opener)
        .arg(file_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => {
                format!("The server has no {opener} command to open files with.")
            }
            _ => format!("Cannot run {opener}: {e}"),
        })?;
    // Report a quick failure (e.g. no handler); a long-running opener is
    // reaped in the background.
    match tokio::time::timeout(limit, child.wait()).await {
        Ok(Ok(status)) if !status.success() => Err(failed(&status)),
        Ok(Err(e)) => Err(failed(&e)),
        Ok(Ok(_)) => Ok(Launch::Accepted),
        Err(_) => {
            tokio::spawn(async move {
                let _ = child.wait().await;
            });
            Ok(Launch::Running)
        }
    }
}

pub async fn read_file(root: &Path, path: &str) -> Result<FileContent, String> {
    let file_path = validate_path(root, path)?;
    let metadata = tokio::fs::metadata(&file_path)
        .await
        .map_err(|e| format!("Cannot read metadata: {}", e))?;

    let size = metadata.len();
    if size > 10 * 1024 * 1024 {
        return Err("File too large (>10MB).".to_string());
    }

    let mut mime = mime_guess::from_path(&file_path)
        .first_or_octet_stream()
        .to_string();

    let data = tokio::fs::read(&file_path)
        .await
        .map_err(|e| format!("Cannot read file: {}", e))?;

    // Agrees with `open_if_binary`: a NUL is valid UTF-8, but not text.
    let is_utf8 =
        !looks_binary(&data[..data.len().min(8192)]) && std::str::from_utf8(&data).is_ok();
    if mime == "application/octet-stream" && is_utf8 {
        mime = "text/plain".to_string();
    }

    let is_text = mime.starts_with("text/")
        || mime == "application/json"
        || mime == "application/javascript"
        || mime == "application/toml"
        || mime == "application/xml"
        || mime == "application/x-yaml";

    const PREVIEW_LIMIT: usize = 512 * 1024;

    let (content, encoding, truncated) = if is_text || is_utf8 {
        let full = String::from_utf8_lossy(&data);
        if full.len() > PREVIEW_LIMIT {
            let truncated_str = &full[..full.floor_char_boundary(PREVIEW_LIMIT)];
            (truncated_str.to_string(), "utf-8".to_string(), true)
        } else {
            (full.to_string(), "utf-8".to_string(), false)
        }
    } else {
        (
            base64::engine::general_purpose::STANDARD.encode(&data),
            "base64".to_string(),
            false,
        )
    };

    Ok(FileContent {
        path: path.to_string(),
        content,
        mime_type: mime,
        encoding,
        size,
        truncated,
    })
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TreeNode {
    pub name: String,
    pub is_dir: bool,
    pub children: Option<Vec<TreeNode>>,
    pub truncated: bool,
}

pub async fn list_tree(
    root: &Path,
    path: &str,
    max_depth: usize,
    max_items: usize,
) -> Result<TreeNode, String> {
    let dir_path = directory_path(root, path)?;

    let name = dir_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| client_path(&dir_path));

    build_tree_node(&dir_path, &name, max_depth, max_items).await
}

async fn build_tree_node(
    path: &Path,
    name: &str,
    remaining_depth: usize,
    max_items: usize,
) -> Result<TreeNode, String> {
    if remaining_depth == 0 {
        return Ok(TreeNode {
            name: name.to_string(),
            is_dir: true,
            children: None,
            truncated: true,
        });
    }

    let mut entries = read_entries(path, |entry, metadata| {
        (
            entry.file_name().to_string_lossy().into_owned(),
            metadata.is_dir(),
        )
    })
    .await?;
    let total = entries.len();
    entries.retain(|(name, _)| !name.starts_with('.'));

    entries.sort_by(|a, b| match (a.1, b.1) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.0.to_lowercase().cmp(&b.0.to_lowercase()),
    });

    entries.truncate(max_items);
    let truncated = entries.len() < total;

    let mut children = Vec::new();
    for (entry_name, is_dir) in entries {
        if is_dir {
            let child_path = path.join(&entry_name);
            let child = Box::pin(build_tree_node(
                &child_path,
                &entry_name,
                remaining_depth - 1,
                max_items,
            ))
            .await
            .unwrap_or(TreeNode {
                name: entry_name,
                is_dir: true,
                children: None,
                truncated: true,
            });
            children.push(child);
        } else {
            children.push(TreeNode {
                name: entry_name,
                is_dir: false,
                children: None,
                truncated: false,
            });
        }
    }

    Ok(TreeNode {
        name: name.to_string(),
        is_dir: true,
        children: Some(children),
        truncated,
    })
}

pub async fn get_metadata(root: &Path, path: &str) -> Result<FileMetadata, String> {
    let file_path = validate_path(root, path)?;
    let metadata = tokio::fs::symlink_metadata(&file_path)
        .await
        .map_err(|e| format!("Cannot read metadata: {}", e))?;

    #[cfg(unix)]
    let permissions = {
        use std::os::unix::fs::PermissionsExt;
        format!("{:o}", metadata.permissions().mode() & 0o777)
    };
    #[cfg(not(unix))]
    let permissions = if metadata.permissions().readonly() {
        "readonly".to_string()
    } else {
        "readwrite".to_string()
    };

    Ok(FileMetadata {
        path: path.to_string(),
        size: metadata.len(),
        modified: metadata
            .modified()
            .ok()
            .and_then(|t| time_to_string(t).ok()),
        created: metadata.created().ok().and_then(|t| time_to_string(t).ok()),
        is_dir: metadata.is_dir(),
        is_symlink: metadata.is_symlink(),
        permissions,
    })
}

/// What would make renaming `from` to `to` fail, found before servers are
/// asked to update references (`willRenameFiles`).
pub fn check_rename(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::symlink_metadata(from).map_err(|e| format!("Cannot rename: {}", e))?;
    match to.parent() {
        Some(dir) if !dir.is_dir() => Err(format!(
            "Cannot rename: {} is not a directory",
            dir.display()
        )),
        _ => Ok(()),
    }
}

/// What would make creating `target` fail, found before servers are asked
/// (`willCreateFiles`).
/// `name` as `create_entry` was given it.
pub fn check_create(target: &Path, name: &str) -> Result<(), String> {
    match std::fs::symlink_metadata(target) {
        Ok(_) => Err(format!("{} already exists", name.trim_end_matches('/'))),
        Err(_) => Ok(()),
    }
}

pub async fn rename_file(from: &str, to: &str) -> Result<(), String> {
    tokio::fs::rename(from, to)
        .await
        .map_err(|e| format!("Cannot rename: {}", e))
}

/// What `create_entry` creates: the path, and whether it is a directory.
pub fn entry_target(dir: &Path, name: &str) -> Result<(PathBuf, bool), String> {
    let is_dir = name.ends_with('/');
    let rel = Path::new(name.trim_end_matches('/'));
    if rel.as_os_str().is_empty()
        || name.contains('\0')
        || !rel
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return Err("Invalid name".to_string());
    }
    Ok((dir.join(rel), is_dir))
}

/// Creates a file, or a directory if `name` ends in '/', under `dir`. Missing
/// parents are created; existing entries are never overwritten.
pub async fn create_entry(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let (target, is_dir) = entry_target(dir, name)?;
    let rel = Path::new(name.trim_end_matches('/'));
    if tokio::fs::symlink_metadata(&target).await.is_ok() {
        return Err(format!("{} already exists", rel.display()));
    }
    if is_dir {
        tokio::fs::create_dir_all(&target).await
    } else {
        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("Cannot create: {}", e))?;
        }
        tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .await
            .map(drop)
    }
    .map_err(|e| format!("Cannot create: {}", e))?;
    Ok(target)
}

async fn copy_entry(src: std::path::PathBuf, dst: std::path::PathBuf) -> Result<(), String> {
    let meta = tokio::fs::symlink_metadata(&src)
        .await
        .map_err(|e| format!("Cannot stat {}: {}", src.display(), e))?;
    if meta.is_dir() {
        tokio::fs::create_dir_all(&dst)
            .await
            .map_err(|e| format!("Cannot create dir {}: {}", dst.display(), e))?;
        let mut rd = tokio::fs::read_dir(&src)
            .await
            .map_err(|e| format!("Cannot read dir {}: {}", src.display(), e))?;
        while let Some(entry) = rd.next_entry().await.map_err(|e| e.to_string())? {
            let child_dst = dst.join(entry.file_name());
            Box::pin(copy_entry(entry.path(), child_dst)).await?;
        }
    } else {
        tokio::fs::copy(&src, &dst)
            .await
            .map_err(|e| format!("Cannot copy {} → {}: {}", src.display(), dst.display(), e))?;
    }
    Ok(())
}

/// A free name for `name` in `dest_dir`, not one of `taken`.
fn unique_dest(
    dest_dir: &Path,
    name: &str,
    taken: &std::collections::HashSet<PathBuf>,
) -> std::path::PathBuf {
    let free = |p: &PathBuf| !p.exists() && !taken.contains(p);
    let candidate = dest_dir.join(name);
    if free(&candidate) {
        return candidate;
    }
    let p = Path::new(name);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| name.to_string());
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let mut i = 1usize;
    loop {
        let new_name = if i == 1 {
            format!("{}_copy{}", stem, ext)
        } else {
            format!("{}_copy_{}{}", stem, i, ext)
        };
        let candidate = dest_dir.join(&new_name);
        if free(&candidate) {
            return candidate;
        }
        i += 1;
    }
}

/// Copies each of `src_paths` into `dest_dir` under a free name: the errors,
/// and what was copied.
pub async fn copy_entries(
    src_paths: Vec<String>,
    dest_dir: &str,
) -> Result<(Vec<String>, Vec<PathBuf>), String> {
    let dest = PathBuf::from(dest_dir);
    if !dest.is_dir() {
        return Err(format!("Destination is not a directory: {}", dest_dir));
    }
    let mut errors = Vec::new();
    let mut copied = Vec::new();
    for src_str in src_paths {
        let src = PathBuf::from(&src_str);
        let name = match src.file_name() {
            Some(n) => n.to_string_lossy().to_string(),
            None => {
                errors.push(format!("Cannot determine filename for {}", src_str));
                continue;
            }
        };
        let dst = unique_dest(&dest, &name, &Default::default());
        match copy_entry(src, dst.clone()).await {
            Ok(()) => copied.push(dst),
            Err(e) => errors.push(e),
        }
    }
    Ok((errors, copied))
}

/// A source and where it moves, or why it can't.
pub type MoveTarget = Result<(PathBuf, PathBuf), String>;

/// Where each of `src_paths` moves in `dest_dir`: a free name there.
pub fn move_targets(src_paths: &[String], dest_dir: &str) -> Result<Vec<MoveTarget>, String> {
    let dest = PathBuf::from(dest_dir);
    if !dest.is_dir() {
        return Err(format!("Destination is not a directory: {}", dest_dir));
    }
    let mut taken = std::collections::HashSet::new();
    Ok(src_paths
        .iter()
        .map(|src_str| {
            let src = PathBuf::from(src_str);
            let name = src
                .file_name()
                .ok_or_else(|| format!("Cannot determine filename for {}", src_str))?
                .to_string_lossy()
                .to_string();
            let dst = unique_dest(&dest, &name, &taken);
            taken.insert(dst.clone());
            Ok((src, dst))
        })
        .collect())
}

/// Moves `src` to `dst`, copying across filesystems.
pub async fn move_entry(src: &Path, dst: &Path) -> Result<(), String> {
    // Try rename first (atomic, works within same filesystem)
    if tokio::fs::rename(src, dst).await.is_ok() {
        return Ok(());
    }
    // Fall back to copy + delete for cross-device moves
    copy_entry(src.to_path_buf(), dst.to_path_buf()).await?;
    delete_file_path(src).await.map_err(|e| {
        format!(
            "Copied but could not remove source {}: {}",
            src.display(),
            e
        )
    })
}

async fn delete_file_path(path: &Path) -> Result<(), String> {
    let meta = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|e| format!("Cannot stat: {}", e))?;
    if meta.is_dir() {
        tokio::fs::remove_dir_all(path)
            .await
            .map_err(|e| format!("Cannot delete directory: {}", e))
    } else {
        tokio::fs::remove_file(path)
            .await
            .map_err(|e| format!("Cannot delete file: {}", e))
    }
}

pub async fn trash_file(root: &Path, path: &str) -> Result<(), String> {
    let file_path = validate_path(root, path)?;
    tokio::task::spawn_blocking(move || {
        trash::delete(&file_path).map_err(|e| format!("Cannot trash: {}", e))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

pub async fn delete_file(root: &Path, path: &str) -> Result<(), String> {
    let file_path = validate_path(root, path)?;
    let meta = tokio::fs::symlink_metadata(&file_path)
        .await
        .map_err(|e| format!("Cannot stat: {}", e))?;
    if meta.is_dir() {
        tokio::fs::remove_dir_all(&file_path)
            .await
            .map_err(|e| format!("Cannot delete directory: {}", e))
    } else {
        tokio::fs::remove_file(&file_path)
            .await
            .map_err(|e| format!("Cannot delete file: {}", e))
    }
}

fn time_to_string(time: SystemTime) -> Result<String, String> {
    let duration = time
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|e| e.to_string())?;
    let secs = duration.as_secs();
    Ok(format!("{}", secs))
}

#[cfg(test)]
mod create_entry_tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("oodi-fs-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn directory_errors_omit_paths_and_system_details() {
        let dir = TempDir::new();
        let missing = dir.0.join("private");
        assert_eq!(
            list_dir(&missing, ".").await.unwrap_err(),
            "Folder not found"
        );
        assert_eq!(
            list_tree(&dir.0, "private", 1, 20).await.unwrap_err(),
            "Folder not found"
        );
        let error = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "private");
        assert_eq!(directory_error(error), "Permission denied");
    }

    #[tokio::test]
    async fn preview_distinguishes_hidden_entries_from_an_empty_folder() {
        let dir = TempDir::new();
        let empty = list_tree(&dir.0, ".", 1, 20).await.unwrap();
        assert!(!empty.truncated);
        std::fs::write(dir.0.join(".hidden"), "").unwrap();
        let hidden = list_tree(&dir.0, ".", 1, 20).await.unwrap();
        assert!(hidden.truncated);
        assert!(hidden.children.unwrap().is_empty());
    }

    #[tokio::test]
    async fn creates_nested_files_and_dirs() {
        let dir = TempDir::new();
        create_entry(&dir.0, "a/b/c.txt").await.unwrap();
        assert!(dir.0.join("a/b/c.txt").is_file());
        create_entry(&dir.0, "x/y/z/").await.unwrap();
        assert!(dir.0.join("x/y/z").is_dir());
    }

    #[tokio::test]
    async fn rejects_existing_and_escaping_names() {
        let dir = TempDir::new();
        create_entry(&dir.0, "f").await.unwrap();
        assert!(create_entry(&dir.0, "f").await.is_err());
        for bad in ["", "/", "../x", "a/../../x", "/etc/x"] {
            assert!(create_entry(&dir.0, bad).await.is_err(), "{bad}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_binary_files() {
        assert!(looks_binary(b"\0\0\0 ftypisom"));
        assert!(looks_binary(b"\xff\xfe\xfd text"));
        assert!(!looks_binary(b""));
        assert!(!looks_binary("plain text, caf\u{e9}".as_bytes()));
        // A character split at the sample boundary.
        assert!(!looks_binary(&"\u{e9}".as_bytes()[..1]));
    }

    #[tokio::test]
    async fn only_binary_files_go_to_the_server_opener() {
        let dir = std::env::temp_dir().join(format!("oodi-opener-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("folder.bin")).unwrap();
        std::fs::write(dir.join("blob.bin"), b"\0\x01").unwrap();
        std::fs::write(dir.join("notes.bin"), "text").unwrap();
        assert!(opens_on_server(&dir, "blob.bin").await);
        for (path, encoding) in [("blob.bin", "base64"), ("notes.bin", "utf-8")] {
            assert_eq!(read_file(&dir, path).await.unwrap().encoding, encoding);
        }
        for path in ["notes.bin", "folder.bin", "missing.bin"] {
            assert!(!opens_on_server(&dir, path).await, "{path}");
            assert_eq!(open_if_binary(&dir, path).await, Ok(None), "{path}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn opener_outcomes_stay_distinct() {
        use std::time::Duration;
        let run = |opener, arg, limit| run_opener(opener, Path::new(arg), limit);
        let long = Duration::from_secs(30);
        assert_eq!(run("true", "blob.bin", long).await, Ok(Launch::Accepted));
        assert_eq!(
            run("sleep", "1", Duration::from_millis(20)).await,
            Ok(Launch::Running)
        );
        let failed = run("false", "blob.bin", long).await.unwrap_err();
        assert!(failed.contains("no desktop"), "{failed}");
        let missing = run("oodi-no-such-opener", "blob.bin", long).await;
        assert!(missing.unwrap_err().contains("has no oodi-no-such-opener"));
    }
}
