//! Independent server-to-browser messages. Never share a deflate dictionary.
use axum::{body::Bytes, extract::ws::Message};
use flate2::{write::ZlibEncoder, Compression};
use std::collections::VecDeque;
use std::io::Write;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use tokio::sync::Semaphore;

// Skip typing echo, but compress the short redraws of terminal apps.
const MIN_PANE_BYTES: usize = 128;
const MIN_JSON_BYTES: usize = 1024;
pub const PANE_HEADER: &str = r#"{"type":"compression","format":"deflate"}"#;

#[derive(Clone, Copy)]
pub struct Encoding {
    deflate: bool,
}

impl Encoding {
    // A capability and a bandwidth hint, never a trust decision.
    pub fn new(hint: Option<&str>, relayed: bool) -> Self {
        Self {
            deflate: hint == Some("remote") || (relayed && hint == Some("relay")),
        }
    }

    pub fn pane_header(self) -> Option<Message> {
        self.deflate.then(|| Message::Text(PANE_HEADER.into()))
    }

    pub async fn pane(self, bytes: Bytes) -> Message {
        if !self.deflate {
            return Message::Binary(bytes);
        }
        if bytes.len() >= MIN_PANE_BYTES {
            if let Some(encoded) = compressed(&bytes, true).await {
                return Message::Binary(encoded);
            }
        }
        let mut raw = Vec::with_capacity(1 + bytes.len());
        raw.push(0);
        raw.extend_from_slice(&bytes);
        Message::Binary(raw.into())
    }

    pub async fn json(self, json: String) -> Message {
        if self.deflate && json.len() >= MIN_JSON_BYTES {
            let bytes = Bytes::from(json);
            if let Some(encoded) = compressed(&bytes, false).await {
                return Message::Binary(encoded);
            }
            return Message::Text(bytes.try_into().expect("serialized JSON is UTF-8"));
        }
        Message::Text(json.into())
    }
}

// Repeated broadcasts and simultaneous snapshots share the same work. Match
// exact bytes after any per-client rewriting. Bound both small and large entries.
#[derive(Default)]
struct Recent {
    entries: VecDeque<Arc<Entry>>,
    bytes: usize,
}

struct Entry {
    input: Bytes,
    pane: bool,
    result: OnceLock<Option<Bytes>>,
}

impl Recent {
    fn entry(&mut self, input: Bytes, pane: bool) -> Arc<Entry> {
        const LIMIT: usize = 16 * 1024 * 1024;
        if let Some(hit) = self
            .entries
            .iter()
            .rev()
            .find(|e| e.pane == pane && e.input == input)
        {
            return hit.clone();
        }
        let entry = Arc::new(Entry {
            input,
            pane,
            result: OnceLock::new(),
        });
        let len = entry.input.len();
        if len <= LIMIT {
            while self.entries.len() >= 32 || self.bytes + len > LIMIT {
                self.bytes -= self.entries.pop_front().unwrap().input.len();
            }
            self.bytes += len;
            self.entries.push_back(entry.clone());
        }
        entry
    }
}

async fn compressed(input: &Bytes, pane: bool) -> Option<Bytes> {
    static RECENT: LazyLock<Mutex<Recent>> = LazyLock::new(Default::default);
    static SLOTS: Semaphore = Semaphore::const_new(4);
    let permit = SLOTS.acquire().await.ok()?;
    let input = input.clone();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let entry = RECENT.lock().unwrap().entry(input, pane);
        entry
            .result
            .get_or_init(|| encode(&entry.input, pane))
            .clone()
    })
    .await
    .ok()?
}

fn encode(input: &[u8], pane: bool) -> Option<Bytes> {
    let out = if pane { vec![1] } else { Vec::new() };
    let mut encoder = ZlibEncoder::new(out, Compression::fast());
    encoder.write_all(input).ok()?;
    let out = encoder.finish().ok()?;
    (out.len() < input.len()).then(|| Bytes::from(out))
}

#[cfg(test)]
mod tests;
