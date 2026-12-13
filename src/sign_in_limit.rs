//! Rate limits for unauthenticated passkey ceremony starts (team and oodi
//! connect sign-in, enrollment), per client with a global ceiling, so one
//! client can't keep everyone else from signing in.
//!
//! A client is its peer address (IPv6 by /64), or, when the peer is one of
//! `[team] trusted-proxies`, the address that proxy appended to
//! `X-Forwarded-For`. Relayed requests (oodi connect) carry no address, as
//! the relay hides them, so they share one bucket, as do loopback peers,
//! which are usually proxies (Vite, `tailscale serve`) for many clients.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use axum::extract::connect_info::ConnectInfo;
use axum::http::request::Parts;
use axum::http::HeaderMap;

/// Starts per minute from one client.
pub const PER_CLIENT: u32 = 20;
/// Starts per minute from clients sharing a bucket: relayed, local, or
/// unknown ones.
pub const SHARED: u32 = 60;
/// Starts per minute from everyone together.
pub const GLOBAL: u32 = 600;
/// Clients remembered per window; later new ones share the overflow bucket.
const MAX_CLIENTS: usize = 4096;
const WINDOW: Duration = Duration::from_secs(60);

static TRUSTED_PROXIES: RwLock<Vec<IpAddr>> = RwLock::new(Vec::new());

/// Sets the proxies whose `X-Forwarded-For` names the client (config load).
pub fn configure(proxies: &[IpAddr]) {
    *TRUSTED_PROXIES.write().unwrap() = proxies.iter().map(IpAddr::to_canonical).collect();
}

/// Who a ceremony start came from, as far as the limit is concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Client {
    /// An IPv4 address, or an IPv6 /64.
    Addr(IpAddr),
    /// Through oodi connect's relay.
    Relayed,
    /// From this machine, most likely through a proxy.
    Local,
    /// No address known.
    Unknown,
    /// A new client once the window's table is full.
    Overflow,
}

impl Client {
    pub fn of(
        peer: Option<SocketAddr>,
        relayed: bool,
        headers: &HeaderMap,
        trusted: &[IpAddr],
    ) -> Self {
        if relayed {
            return Client::Relayed;
        }
        let Some(peer) = peer.map(|p| p.ip().to_canonical()) else {
            return Client::Unknown;
        };
        let address = if trusted.contains(&peer) {
            forwarded_client(headers).unwrap_or(peer)
        } else {
            peer
        };
        if address.is_loopback() {
            return Client::Local;
        }
        Client::Addr(group(address))
    }

    fn limit(self) -> u32 {
        match self {
            Client::Addr(_) => PER_CLIENT,
            _ => SHARED,
        }
    }
}

/// The address the nearest proxy appended or set: the last entry of the
/// last `X-Forwarded-For` field, split on raw bytes, so what clients put
/// before it can't make another entry count. `None` if that entry isn't an
/// address.
fn forwarded_client(headers: &HeaderMap) -> Option<IpAddr> {
    let field = headers.get_all("x-forwarded-for").iter().next_back()?;
    let entry = field.as_bytes().rsplit(|&b| b == b',').next()?;
    let entry = std::str::from_utf8(entry).ok()?.trim();
    let address = entry
        .parse::<IpAddr>()
        .or_else(|_| entry.parse::<SocketAddr>().map(|s| s.ip()))
        .ok()?;
    Some(address.to_canonical())
}

/// IPv6 clients usually hold a whole /64.
fn group(address: IpAddr) -> IpAddr {
    match address {
        IpAddr::V6(v6) => {
            let bits = u128::from(v6) & !((1u128 << 64) - 1);
            IpAddr::V6(bits.into())
        }
        v4 => v4,
    }
}

impl<S: Send + Sync> axum::extract::FromRequestParts<S> for Client {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0);
        let relayed = parts.extensions.get::<crate::connect::Tunneled>().is_some();
        let trusted = TRUSTED_PROXIES.read().unwrap();
        Ok(Client::of(peer, relayed, &parts.headers, &trusted))
    }
}

/// Counts starts in fixed one-minute windows.
pub struct StartLimit {
    window: Mutex<Window>,
}

struct Window {
    started: Instant,
    total: u32,
    clients: HashMap<Client, u32>,
}

impl Default for StartLimit {
    fn default() -> Self {
        Self {
            window: Mutex::new(Window {
                started: Instant::now(),
                total: 0,
                clients: HashMap::new(),
            }),
        }
    }
}

impl StartLimit {
    /// Counts a start from `client`; false if it or everyone is over.
    pub fn admit(&self, client: Client) -> bool {
        let mut window = self.window.lock().unwrap();
        if window.started.elapsed() >= WINDOW {
            *window = Window {
                started: Instant::now(),
                total: 0,
                clients: HashMap::new(),
            };
        }
        if window.total >= GLOBAL {
            return false;
        }
        let client = if window.clients.len() >= MAX_CLIENTS && !window.clients.contains_key(&client)
        {
            Client::Overflow
        } else {
            client
        };
        let count = window.clients.entry(client).or_default();
        if *count >= client.limit() {
            return false;
        }
        *count += 1;
        window.total += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(s: &str) -> Client {
        Client::Addr(group(s.parse().unwrap()))
    }

    #[test]
    fn one_client_cannot_lock_out_another() {
        let limit = StartLimit::default();
        let attacker = addr("203.0.113.7");
        for _ in 0..PER_CLIENT {
            assert!(limit.admit(attacker));
        }
        assert!(!limit.admit(attacker));
        assert!(limit.admit(addr("198.51.100.1")));
    }

    #[test]
    fn ipv6_clients_are_grouped_by_64() {
        let limit = StartLimit::default();
        for i in 0..PER_CLIENT {
            assert!(limit.admit(addr(&format!("2001:db8:1:2::{i:x}"))));
        }
        assert!(!limit.admit(addr("2001:db8:1:2:ffff::1")));
        assert!(limit.admit(addr("2001:db8:1:3::1")));
    }

    #[test]
    fn shared_buckets_get_more_and_everyone_has_a_ceiling() {
        let limit = StartLimit::default();
        for _ in 0..SHARED {
            assert!(limit.admit(Client::Relayed));
        }
        assert!(!limit.admit(Client::Relayed));
        let mut admitted = SHARED;
        let mut i = 0u32;
        while admitted < GLOBAL {
            assert!(limit.admit(Client::Addr(IpAddr::from(i.to_be_bytes()))));
            admitted += 1;
            if admitted.is_multiple_of(PER_CLIENT) {
                i += 1;
            }
        }
        assert!(!limit.admit(addr("192.0.2.200")));
    }

    #[test]
    fn a_full_table_shares_the_overflow_bucket() {
        let limit = StartLimit::default();
        {
            let mut window = limit.window.lock().unwrap();
            for i in 0..MAX_CLIENTS as u32 {
                window
                    .clients
                    .insert(Client::Addr(IpAddr::from(i.to_be_bytes())), 0);
            }
        }
        for i in 0..SHARED {
            assert!(limit.admit(addr(&format!("10.1.0.{i}"))));
        }
        assert!(!limit.admit(addr("10.2.0.1")));
        // Known clients keep their own count.
        assert!(limit.admit(Client::Addr(IpAddr::from(5u32.to_be_bytes()))));
    }

    #[test]
    fn forwarded_clients_count_only_behind_a_trusted_proxy() {
        let mut headers = HeaderMap::new();
        headers.append(
            "x-forwarded-for",
            "192.0.2.9, 198.51.100.4".parse().unwrap(),
        );
        let proxy: SocketAddr = "127.0.0.1:5000".parse().unwrap();
        let loopback: IpAddr = "127.0.0.1".parse().unwrap();
        assert_eq!(Client::of(Some(proxy), false, &headers, &[]), Client::Local);
        let direct: SocketAddr = "192.0.2.5:5000".parse().unwrap();
        assert_eq!(
            Client::of(Some(direct), false, &headers, &[loopback]),
            addr("192.0.2.5")
        );
        assert_eq!(
            Client::of(Some(proxy), false, &headers, &[loopback]),
            addr("198.51.100.4")
        );
        let mapped: SocketAddr = "[::ffff:127.0.0.1]:5000".parse().unwrap();
        assert_eq!(
            Client::of(Some(mapped), false, &headers, &[loopback]),
            addr("198.51.100.4")
        );
        // A proxy that sent no header counts as the client.
        assert_eq!(
            Client::of(Some(proxy), false, &HeaderMap::new(), &[loopback]),
            Client::Local
        );
        assert_eq!(
            Client::of(Some(proxy), true, &headers, &[loopback]),
            Client::Relayed
        );
        assert_eq!(Client::of(None, false, &headers, &[]), Client::Unknown);
    }

    #[test]
    fn only_the_last_forwarded_entry_counts() {
        let proxy: SocketAddr = "127.0.0.1:5000".parse().unwrap();
        let trusted: [IpAddr; 1] = ["127.0.0.1".parse().unwrap()];
        let client = |fields: &[&[u8]]| {
            let mut headers = HeaderMap::new();
            for field in fields {
                headers.append(
                    "x-forwarded-for",
                    axum::http::HeaderValue::from_bytes(field).unwrap(),
                );
            }
            Client::of(Some(proxy), false, &headers, &trusted)
        };
        // Repeated fields: the last one's last entry.
        assert_eq!(
            client(&[b"192.0.2.1", b"192.0.2.2, 198.51.100.4"]),
            addr("198.51.100.4")
        );
        // A client's opaque prefix doesn't hide the proxy's entry.
        assert_eq!(
            client(&[b"192.0.2.1", b"\xff\xfe, 198.51.100.5"]),
            addr("198.51.100.5")
        );
        assert_eq!(client(&[b"[2001:db8::1]:443"]), addr("2001:db8::1"));
        // An invalid last entry falls back to the peer, never an earlier one.
        assert_eq!(
            client(&[b"192.0.2.1", b"198.51.100.4, junk"]),
            Client::Local
        );
        assert_eq!(client(&[b"192.0.2.1, \xff"]), Client::Local);
    }
}
