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

/// Deletes photos that are no member's: replaced, or of one removed.
pub(super) fn prune(dir: &Path, store: &Store) {
    let kept: Vec<String> = store.members.iter().filter_map(file_name).collect();
    let files = match std::fs::read_dir(dir) {
        Ok(files) => files,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            tracing::warn!("team: {}: {error}", dir.display());
            return;
        }
    };
    for file in files.flatten() {
        if !file
            .file_name()
            .to_str()
            .is_some_and(|f| kept.iter().any(|k| k == f))
        {
            if let Err(error) = std::fs::remove_file(file.path()) {
                tracing::warn!("team: deleting {}: {error}", file.path().display());
            }
        }
    }
}

impl Team {
    /// Replaces `member`'s photo with the one `source` leads to, or with
    /// none if the provider has none oodi takes. Runs after the sign-in, so
    /// it can neither delay nor fail it; if the provider can't say, what is
    /// there stays.
    pub(super) async fn fetch_photo(
        &self,
        provider: &sso::Provider,
        member: Uuid,
        source: sso::PhotoSource,
    ) {
        let signed_in = |store: &Store| {
            let member = store.member(member)?;
            let mut used = member
                .identities()
                .filter(|i| i.issuer == provider.issuer())
                .map(|i| i.last_used);
            used.next()
        };
        let before = signed_in(&self.store.lock().unwrap());
        let photo = match provider.photo(source).await {
            Ok(photo) => photo,
            Err(error) => {
                tracing::warn!(%member, "sso: fetching a profile photo: {error}");
                return;
            }
        };
        let mut store = self.store.lock().unwrap();
        // Removed meanwhile, or signed in again, which fetches its own.
        if before.is_none() || signed_in(&store) != before {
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
            return Ok(());
        };
        let changed = entry.photo.take();
        entry.photo = photo.map(version);
        let changed = changed != entry.photo;
        // Before tabs hear of it; also if its file was lost.
        if let (Some(name), Some(photo)) = (file_name(entry), photo) {
            let path = self.photos.join(name);
            if !path.exists() {
                if !self.photos.exists() {
                    crate::ws::nvim::create_private_dir(&self.photos)?;
                }
                crate::connect::write_private(&path, photo)?;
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
            (self.photos.join(name), member.photo.clone())
        };
        let etag = format!("\"{}\"", version.unwrap_or_default());
        let cache = [
            (header::CACHE_CONTROL, "private, no-cache"),
            (header::ETAG, etag.as_str()),
        ];
        if crate::server::etag_matches(headers, &etag) {
            return Ok((StatusCode::NOT_MODIFIED, cache).into_response());
        }
        let data = tokio::fs::read(path).await.map_err(|_| none())?;
        // Checked again: members' shells can write to the file.
        let kind = image_type(&data).ok_or_else(none)?;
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
