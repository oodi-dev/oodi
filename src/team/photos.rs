//! Members' profile photos, which the server fetches from the identity
//! provider after a sign-in (`sso.rs`): owner-only files in `state.avatars`
//! beside the users store, each named by its member and version. The store
//! says which version a member has; files it doesn't name are deleted.

use std::path::{Path, PathBuf};

use axum::{
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use webauthn_rs::prelude::Uuid;

use super::users::{Member, Store};
use super::{not_a_member, sso, Team};
use crate::auth::Principal;
use crate::connect::passkeys::Refusal;

/// Largest photo kept.
pub(super) const MAX_PHOTO: usize = 1024 * 1024;

pub(super) fn dir(state_file: &Path) -> PathBuf {
    state_file.with_extension("avatars")
}

/// The type of an image browsers may show, by its content, whatever the
/// provider called it. Never SVG, which can hold scripts.
pub(super) fn image_type(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if data.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

/// A photo's version: a digest of it, so the same one again changes nothing.
fn version(data: &[u8]) -> String {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, data).as_ref()[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn file_name(member: &Member) -> Option<String> {
    Some(format!("{}-{}", member.id, member.photo.as_ref()?))
}

/// Whether `file_name` made `name`, or `write_private` its temporary file's.
fn is_photo_name(name: &str) -> bool {
    let name = name.strip_suffix(".tmp").unwrap_or(name);
    let hex = |text: &str| text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    name.split_at_checked(36).is_some_and(|(member, rest)| {
        member
            .parse::<Uuid>()
            .is_ok_and(|id| id.to_string() == member)
            && rest
                .strip_prefix('-')
                .is_some_and(|version| version.len() == 32 && hex(version))
    })
}

/// Whether `dir` exists; an error if it isn't a directory itself, such as a
/// link to one.
fn check_dir(dir: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(dir) {
        Ok(found) if found.is_dir() => Ok(true),
        Ok(_) => Err(format!("{} isn't a directory", dir.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("{}: {error}", dir.display())),
    }
}

/// Deletes photos that are no member's: replaced, or of one removed. Nothing
/// else: `dir` is also where a profile named `state.avatars` keeps its state.
pub(super) fn prune(dir: &Path, store: &Store) {
    let files = match check_dir(dir) {
        Ok(false) => return,
        Ok(true) => std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display())),
        Err(error) => Err(error),
    };
    let files = match files {
        Ok(files) => files,
        Err(error) => {
            tracing::warn!("team: clearing old photos: {error}");
            return;
        }
    };
    let kept: Vec<String> = store.members.iter().filter_map(file_name).collect();
    for file in files.flatten() {
        let stale = file
            .file_name()
            .to_str()
            .is_some_and(|name| is_photo_name(name) && !kept.iter().any(|k| k == name));
        if stale {
            if let Err(error) = std::fs::remove_file(file.path()) {
                tracing::warn!("team: deleting {}: {error}", file.path().display());
            }
        }
    }
}

/// The photo at `path` and its type, if it is still `version`: members'
/// shells can write to the file.
fn read(path: &Path, version: &str) -> Option<(&'static str, Vec<u8>)> {
    let data = crate::discovery::read_private_bytes(path, MAX_PHOTO as u64).ok()?;
    let kind = image_type(&data)?;
    (self::version(&data) == version).then_some((kind, data))
}

/// A sign-in's photo to fetch.
pub(super) struct PhotoRequest {
    pub source: sso::PhotoSource,
    /// Which of the member's sign-ins it is of (`Team::next_photo_turn`).
    pub turn: u64,
}

impl Team {
    /// Numbers a sign-in of `member`'s, so that only the latest one's photo
    /// is kept, whichever arrives last. Call under the store lock.
    pub(super) fn next_photo_turn(&self, member: Uuid) -> u64 {
        let mut turns = self.photo_turns.lock().unwrap();
        let turn = turns.entry(member).or_default();
        *turn += 1;
        *turn
    }

    /// Replaces `member`'s photo with the one `request` leads to, or with
    /// none if the provider has none oodi takes. Runs after the sign-in, so
    /// it can neither delay nor fail it; if the provider can't say, what is
    /// there stays.
    pub(super) async fn fetch_photo(
        &self,
        provider: &sso::Provider,
        member: Uuid,
        request: PhotoRequest,
    ) {
        let photo = match provider.photo(request.source).await {
            Ok(photo) => photo,
            Err(error) => {
                tracing::warn!(%member, "sso: fetching a profile photo: {error}");
                return;
            }
        };
        let mut store = self.store.lock().unwrap();
        // Signed in again meanwhile, which fetches its own.
        if self.photo_turns.lock().unwrap().get(&member) != Some(&request.turn) {
            return;
        }
        if let Err(error) = self.set_photo(&mut store, member, photo.as_deref()) {
            tracing::warn!(%member, "team: saving a profile photo: {error}");
        }
    }

    fn set_photo(
        &self,
        store: &mut Store,
        member: Uuid,
        photo: Option<&[u8]>,
    ) -> Result<(), String> {
        let mut next = store.clone();
        let Some(entry) = next.member_mut(member) else {
            // Removed meanwhile.
            return Ok(());
        };
        let changed = entry.photo.take();
        entry.photo = photo.map(version);
        let changed = changed != entry.photo;
        // Before tabs hear of it; also if its file was lost or changed.
        if let (Some(name), Some(version), Some(photo)) = (file_name(entry), &entry.photo, photo) {
            let path = self.photos.join(name);
            let exists = check_dir(&self.photos)?;
            if read(&path, version).is_none() {
                if !exists {
                    crate::ws::nvim::create_private_dir(&self.photos)?;
                }
                crate::persistence::write_private(&path, photo)?;
            }
        }
        if changed {
            if let Err(error) = self.save(&next) {
                prune(&self.photos, store);
                return Err(error);
            }
            *store = next;
        }
        Ok(())
    }

    /// `member`'s photo, for anyone signed in. Browsers ask each time whether
    /// it is still the one they have, so none shows it once signed out.
    pub(super) async fn avatar(
        &self,
        principal: Option<&Principal>,
        headers: &HeaderMap,
        member: Uuid,
    ) -> Result<Response, Refusal> {
        if matches!(principal, None | Some(Principal::Guest(_))) {
            return Err(not_a_member());
        }
        let none = || Refusal(StatusCode::NOT_FOUND, "No photo of that member.".into());
        let (path, version) = {
            let store = self.store.lock().unwrap();
            let member = store.member(member).ok_or_else(none)?;
            let name = file_name(member).ok_or_else(none)?;
            (
                self.photos.join(name),
                member.photo.clone().unwrap_or_default(),
            )
        };
        let etag = format!("\"{version}\"");
        let cache = [
            (header::CACHE_CONTROL, "private, no-cache"),
            (header::ETAG, etag.as_str()),
        ];
        if crate::server::etag_matches(headers, &etag) {
            return Ok((StatusCode::NOT_MODIFIED, cache).into_response());
        }
        let photo = tokio::task::spawn_blocking(move || read(&path, &version)).await;
        let (kind, data) = photo.ok().flatten().ok_or_else(none)?;
        Ok((
            cache,
            [
                (header::CONTENT_TYPE, kind),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; sandbox",
                ),
            ],
            data,
        )
            .into_response())
    }
}
