use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime};

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{State, WebSocketUpgrade};
use axum::response::IntoResponse;
use futures_util::{SinkExt, StreamExt};
use netstat2::{iterate_sockets_info, AddressFamilyFlags, ProtocolFlags, ProtocolSocketInfo};
use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};
use sysinfo::{
    MemoryRefreshKind, Pid, ProcessRefreshKind, ProcessesToUpdate, RefreshKind, Signal, System,
    Uid, UpdateKind, Users, MINIMUM_CPU_UPDATE_INTERVAL,
};
use tokio::time::{interval, sleep, Duration, MissedTickBehavior};
use uuid::Uuid;

use crate::AppState;

const REFRESH_INTERVAL: Duration = Duration::from_secs(1);
/// Snapshots per socket sample: on Linux, one reads every process's open fds.
const PORT_SAMPLE_INTERVAL: u64 = 3;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMessage {
    Kill {
        pid: u32,
        /// Guards against PID reuse between snapshot and signal.
        start_time: u64,
        #[serde(default)]
        signal: KillSignal,
    },
}

#[derive(Debug, Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum KillSignal {
    #[default]
    Term,
    Kill,
}

#[derive(Debug, PartialEq, Serialize)]
struct ProcessInfo {
    pid: u32,
    parent_pid: Option<u32>,
    name: String,
    command: String,
    /// File name of the executable, as the OS reports it.
    binary: Option<String>,
    cpu: f32,
    memory: u64,
    virtual_memory: u64,
    status: String,
    user: Option<String>,
    start_time: u64,
    /// Bytes per second since the last refresh.
    disk_read: u64,
    disk_write: u64,
    pane_id: Option<Uuid>,
}

#[derive(Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PortInfo {
    pub(crate) pid: Option<u32>,
    pub(crate) protocol: String,
    pub(crate) local_address: String,
    pub(crate) local_port: u16,
    pub(crate) remote_address: Option<String>,
    pub(crate) state: String,
}

pub(crate) fn sample_ports() -> Result<Vec<PortInfo>, String> {
    let sockets = iterate_sockets_info(
        AddressFamilyFlags::IPV4 | AddressFamilyFlags::IPV6,
        ProtocolFlags::TCP | ProtocolFlags::UDP,
    )
    .map_err(|error| format!("Could not read network ports: {error}"))?;
    let mut ports = Vec::new();
    // Processes can close sockets during enumeration.
    for socket in sockets.flatten() {
        let (protocol, local_address, local_port, remote_address, state) =
            match socket.protocol_socket_info {
                ProtocolSocketInfo::Tcp(tcp) => (
                    "TCP",
                    tcp.local_addr.to_string(),
                    tcp.local_port,
                    (tcp.remote_port != 0).then(|| {
                        std::net::SocketAddr::new(tcp.remote_addr, tcp.remote_port).to_string()
                    }),
                    tcp.state.to_string(),
                ),
                ProtocolSocketInfo::Udp(udp) => (
                    "UDP",
                    udp.local_addr.to_string(),
                    udp.local_port,
                    None,
                    "BOUND".to_string(),
                ),
            };
        if local_port == 0 {
            continue;
        }
        let mut pids = socket.associated_pids;
        pids.sort_unstable();
        pids.dedup();
        // Keep sockets whose owner is unavailable (permissions or process exit).
        let owners: Vec<_> = if pids.is_empty() {
            vec![None]
        } else {
            pids.into_iter().map(Some).collect()
        };
        for pid in owners {
            ports.push(PortInfo {
                pid,
                protocol: protocol.to_string(),
                local_address: local_address.clone(),
                local_port,
                remote_address: remote_address.clone(),
                state: state.clone(),
            });
        }
    }
    sort_ports(&mut ports);
    Ok(ports)
}

/// Sorts and drops repeats. State counts: a bound socket can share a listener's
/// address, port, and owner.
fn sort_ports(ports: &mut Vec<PortInfo>) {
    ports.sort_unstable_by(|a, b| a.sort_key().cmp(&b.sort_key()));
    ports.dedup();
}

impl PortInfo {
    fn sort_key(&self) -> (u16, &str, &str, &Option<String>, Option<u32>, &str) {
        (
            self.local_port,
            &self.protocol,
            &self.local_address,
            &self.remote_address,
            self.pid,
            &self.state,
        )
    }
}

#[derive(Debug, Serialize)]
struct PortSample {
    ports: Option<Vec<PortInfo>>,
    ports_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename = "snapshot")]
struct ProcessSnapshot {
    processes: Vec<ProcessInfo>,
    #[serde(flatten)]
    ports: Option<PortSample>,
    #[serde(flatten)]
    stats: SampleStats,
}

#[derive(Debug, Serialize)]
struct SampleStats {
    seq: u64,
    sampled_at: u64,
    /// Panes whose programs aren't descendants of their shell.
    uncounted_panes: Vec<Uuid>,
    cpu_count: usize,
    mem_used: u64,
    mem_total: u64,
    load_average: [f64; 3],
}

#[derive(Serialize)]
#[serde(tag = "type", rename = "delta")]
struct ProcessDelta<'a> {
    #[serde(flatten)]
    stats: &'a SampleStats,
    removed: Vec<u32>,
    added: Vec<&'a ProcessInfo>,
    changed: Vec<ProcessChange<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ports: Option<PortDelta<'a>>,
}

struct ProcessChange<'a> {
    old: &'a ProcessInfo,
    new: &'a ProcessInfo,
}

impl Serialize for ProcessChange<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("pid", &self.new.pid)?;
        // Omitted means unchanged. An explicit null clears an optional field.
        macro_rules! changed {
            ($($field:ident),*) => {
                $(if self.old.$field != self.new.$field {
                    map.serialize_entry(stringify!($field), &self.new.$field)?;
                })*
            };
        }
        changed!(
            parent_pid,
            name,
            command,
            binary,
            cpu,
            memory,
            virtual_memory,
            status,
            user,
            disk_read,
            disk_write,
            pane_id
        );
        map.end()
    }
}

#[derive(Serialize)]
struct PortDelta<'a> {
    /// Indices in the previous sample, then insertions in final order.
    removed: Vec<usize>,
    added: Vec<(usize, &'a PortInfo)>,
    error: Option<&'a str>,
}

impl<'a> PortDelta<'a> {
    fn between(old: &PortSample, new: &'a PortSample) -> Self {
        let mut removed = Vec::new();
        let mut added = Vec::new();
        let mut previous = old.ports.iter().flatten().enumerate().peekable();
        for (index, port) in new.ports.iter().flatten().enumerate() {
            while let Some((i, _)) = previous.next_if(|(_, p)| p.sort_key() < port.sort_key()) {
                removed.push(i);
            }
            if previous.next_if(|(_, p)| *p == port).is_none() {
                added.push((index, port));
            }
        }
        removed.extend(previous.map(|(i, _)| i));
        Self {
            removed,
            added,
            error: new.ports_error.as_deref(),
        }
    }
}

impl PortSample {
    fn drop_stale_owners(&mut self, reused: &HashSet<u32>) -> Option<PortDelta<'static>> {
        let ports = self.ports.as_mut()?;
        if reused.is_empty() {
            return None;
        }
        let mut removed = Vec::new();
        for (i, port) in ports.iter().enumerate() {
            if port.pid.is_some_and(|pid| reused.contains(&pid)) {
                removed.push(i);
            }
        }
        if removed.is_empty() {
            return None;
        }
        for &i in removed.iter().rev() {
            ports.remove(i);
        }
        Some(PortDelta {
            removed,
            added: Vec::new(),
            error: None,
        })
    }
}

/// Each socket starts empty and retains exactly the last view it sent.
#[derive(Default)]
struct ProcessStream {
    previous: Option<ProcessSnapshot>,
    /// First start time seen for each PID since the last port sample.
    port_starts: HashMap<u32, u64>,
}

impl ProcessStream {
    fn encode(&mut self, mut next: ProcessSnapshot) -> serde_json::Result<String> {
        if next.ports.is_some() {
            self.port_starts.clear();
            self.port_starts
                .extend(next.processes.iter().map(|p| (p.pid, p.start_time)));
        }
        let Some(previous) = &mut self.previous else {
            let text = serde_json::to_string(&next)?;
            self.previous = Some(next);
            return Ok(text);
        };
        let mut by_pid: HashMap<_, _> = previous.processes.iter().map(|p| (p.pid, p)).collect();
        let mut added = Vec::new();
        let mut changed = Vec::new();
        for new in &next.processes {
            match by_pid.remove(&new.pid) {
                Some(old) if old.start_time == new.start_time => {
                    if old != new {
                        changed.push(ProcessChange { old, new });
                    }
                }
                _ => added.push(new),
            }
        }
        let old_ports = previous.ports.as_mut().expect("first frame samples ports");
        let ports = match &next.ports {
            Some(sample) => Some(PortDelta::between(old_ports, sample)),
            None => {
                // A socket can appear after process refresh but before port sampling.
                let mut reused = HashSet::new();
                for process in &added {
                    let start = self
                        .port_starts
                        .entry(process.pid)
                        .or_insert(process.start_time);
                    if *start != process.start_time {
                        reused.insert(process.pid);
                    }
                }
                old_ports.drop_stale_owners(&reused)
            }
        };
        let text = serde_json::to_string(&ProcessDelta {
            stats: &next.stats,
            removed: by_pid.into_keys().collect(),
            added,
            changed,
            ports,
        })?;
        if next.ports.is_none() {
            next.ports = previous.ports.take();
        }
        self.previous = Some(next);
        Ok(text)
    }
}

#[derive(Debug, Serialize)]
struct KillResult {
    #[serde(rename = "type")]
    message_type: &'static str,
    pid: u32,
    success: bool,
    message: String,
}

#[derive(Debug, Serialize)]
struct ErrorMessage {
    #[serde(rename = "type")]
    message_type: &'static str,
    message: String,
}

/// Resolves UIDs to user names, reloading the user list once per snapshot on a miss.
struct UserNames {
    users: Users,
    names: HashMap<Uid, String>,
}

impl UserNames {
    fn new() -> Result<Self, sysinfo::Error> {
        Ok(Self {
            users: Users::new_with_refreshed_list()?,
            names: HashMap::new(),
        })
    }

    fn resolve(&mut self, uid: &Uid, reloaded: &mut bool) -> String {
        if let Some(name) = self.names.get(uid) {
            return name.clone();
        }
        if self.users.get_user_by_id(uid).is_none() && !*reloaded {
            self.users.refresh();
            *reloaded = true;
        }
        let name = self
            .users
            .get_user_by_id(uid)
            .map(|user| user.name().to_string())
            .unwrap_or_else(|| uid.to_string());
        self.names.insert(uid.clone(), name.clone());
        name
    }
}

/// Finds the nearest ancestor that is a pane's shell, memoizing the chain.
pub(crate) struct AncestorPanes<'a> {
    parents: HashMap<u32, u32>,
    shells: &'a HashMap<u32, Uuid>,
    memo: HashMap<u32, Option<Uuid>>,
}

impl<'a> AncestorPanes<'a> {
    pub(crate) fn new(parents: HashMap<u32, u32>, shells: &'a HashMap<u32, Uuid>) -> Self {
        Self {
            parents,
            shells,
            memo: HashMap::new(),
        }
    }

    fn find(&mut self, pid: u32) -> Option<Uuid> {
        let mut chain = Vec::new();
        let mut current = pid;
        let pane = loop {
            if let Some(&pane) = self.shells.get(&current) {
                break Some(pane);
            }
            if let Some(&pane) = self.memo.get(&current) {
                break pane;
            }
            chain.push(current);
            match self.parents.get(&current) {
                // Parents can form a cycle when PIDs are reused mid-refresh.
                Some(&parent) if chain.len() < 64 => current = parent,
                _ => break None,
            }
        };
        self.memo.extend(chain.into_iter().map(|pid| (pid, pane)));
        pane
    }

    /// The nearest ancestor pane, else that of the shell leading the session
    /// (orphans reparented to init). Processes that call `setsid` and reparent,
    /// like daemons, belong to no pane.
    pub(crate) fn owner(
        &mut self,
        pid: u32,
        session: impl FnOnce() -> Option<u32>,
    ) -> Option<Uuid> {
        self.find(pid)
            .or_else(|| self.shells.get(&session()?).copied())
    }
}

struct ProcessSampler {
    system: System,
    users: UserNames,
    refresh: ProcessRefreshKind,
    cpu_count: usize,
    last_refresh: Option<Instant>,
    /// Seconds between the last two refreshes.
    refresh_seconds: f64,
    snapshots: u64,
    stream: ProcessStream,
}

impl ProcessSampler {
    fn new() -> Result<Self, sysinfo::Error> {
        Ok(Self {
            system: System::new_with_specifics(
                RefreshKind::nothing().with_memory(MemoryRefreshKind::nothing().with_ram()),
            )?,
            users: UserNames::new()?,
            last_refresh: None,
            refresh_seconds: 1.0,
            snapshots: 0,
            stream: ProcessStream::default(),
            // On Linux, tasks would list each thread as a process with the
            // whole process's memory.
            refresh: ProcessRefreshKind::nothing()
                .without_tasks()
                .with_cpu()
                .with_memory()
                .with_disk_usage()
                .with_user(UpdateKind::OnlyIfNotSet)
                .with_cmd(UpdateKind::OnlyIfNotSet)
                .with_exe(UpdateKind::OnlyIfNotSet),
            // Per-process CPU% is relative to one logical CPU.
            cpu_count: std::thread::available_parallelism().map_or(1, usize::from),
        })
    }

    fn refresh(&mut self) {
        self.system
            .refresh_memory_specifics(MemoryRefreshKind::nothing().with_ram());
        self.system
            .refresh_processes_specifics(ProcessesToUpdate::All, true, self.refresh);
        let now = Instant::now();
        if let Some(last) = self.last_refresh.replace(now) {
            self.refresh_seconds = (now - last).as_secs_f64();
        }
    }

    fn snapshot(&mut self, shells: &HashMap<u32, Uuid>) -> ProcessSnapshot {
        let sampled_at = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let mut users_reloaded = false;
        let mut panes = AncestorPanes::new(
            self.system
                .processes()
                .values()
                .filter_map(|process| Some((process.pid().as_u32(), process.parent()?.as_u32())))
                .collect(),
            shells,
        );
        let rate = |bytes: u64| (bytes as f64 / self.refresh_seconds) as u64;
        let mut processes: Vec<_> = self
            .system
            .processes()
            .values()
            .map(|process| {
                let name = process.name().to_string_lossy().into_owned();
                let command = process
                    .cmd()
                    .iter()
                    .map(|part| part.to_string_lossy())
                    .collect::<Vec<_>>()
                    .join(" ");
                let disk = process.disk_usage();
                ProcessInfo {
                    pid: process.pid().as_u32(),
                    parent_pid: process.parent().map(Pid::as_u32),
                    name: name.clone(),
                    command: if command.is_empty() { name } else { command },
                    binary: process
                        .exe()
                        .and_then(|exe| exe.file_name())
                        .map(|name| name.to_string_lossy().into_owned()),
                    cpu: process.cpu_usage(),
                    memory: process.memory(),
                    virtual_memory: process.virtual_memory(),
                    status: process.status().to_string(),
                    user: process
                        .user_id()
                        .map(|uid| self.users.resolve(uid, &mut users_reloaded)),
                    start_time: process.start_time(),
                    disk_read: rate(disk.read_bytes),
                    disk_write: rate(disk.written_bytes),
                    pane_id: panes.owner(process.pid().as_u32(), || {
                        // On Windows this is a Terminal Services session.
                        process.session_id().filter(|_| cfg!(unix)).map(Pid::as_u32)
                    }),
                }
            })
            .collect();
        processes.sort_unstable_by_key(|p| p.pid);
        let ports =
            self.snapshots
                .is_multiple_of(PORT_SAMPLE_INTERVAL)
                .then(|| match sample_ports() {
                    Ok(ports) => PortSample {
                        ports: Some(ports),
                        ports_error: None,
                    },
                    Err(error) => PortSample {
                        ports: None,
                        ports_error: Some(error),
                    },
                });
        self.snapshots = self.snapshots.wrapping_add(1);
        let load_average =
            System::load_average().map_or([0.0; 3], |load| [load.one, load.five, load.fifteen]);
        ProcessSnapshot {
            processes,
            ports,
            stats: SampleStats {
                seq: self.snapshots,
                sampled_at,
                uncounted_panes: Vec::new(),
                cpu_count: self.cpu_count,
                mem_used: self.system.used_memory(),
                mem_total: self.system.total_memory(),
                load_average,
            },
        }
    }

    fn kill(&mut self, pid: u32, start_time: u64, signal: KillSignal) -> KillResult {
        let result = |success: bool, message: &str| KillResult {
            message_type: "kill_result",
            pid,
            success,
            message: message.to_string(),
        };

        if pid == std::process::id() {
            return result(false, "Refusing to signal the oodi server");
        }
        if pid <= 1 {
            return result(false, "Refusing to signal the init process");
        }

        // Re-read this PID so a reused PID is detected by its start time.
        let target = Pid::from_u32(pid);
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[target]),
            true,
            ProcessRefreshKind::nothing().without_tasks(),
        );
        let Some(process) = self.system.process(target) else {
            return result(false, "Process no longer exists");
        };
        if process.start_time() != start_time {
            return result(false, "Process no longer exists (PID was reused)");
        }

        let (signal, sent) = match signal {
            KillSignal::Term => (Signal::Term, "Termination signal sent"),
            KillSignal::Kill => (Signal::Kill, "Kill signal sent"),
        };
        match process.kill_with(signal) {
            Some(true) => result(true, sent),
            Some(false) => result(false, "Could not signal process (permission denied?)"),
            None if process.kill() => result(true, "Kill signal sent"),
            None => result(false, "Could not signal process on this platform"),
        }
    }
}

type SharedSampler = Arc<Mutex<ProcessSampler>>;

/// Runs sysinfo work on the blocking pool; a full refresh can take tens of ms.
async fn with_sampler<T: Send + 'static>(
    sampler: &SharedSampler,
    f: impl FnOnce(&mut ProcessSampler) -> T + Send + 'static,
) -> Result<T, ()> {
    let sampler = sampler.clone();
    tokio::task::spawn_blocking(move || f(&mut sampler.lock().unwrap()))
        .await
        .map_err(|_| ())
}

async fn send_snapshot(
    ws_tx: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    sampler: &SharedSampler,
    state: &AppState,
) -> Result<(), ()> {
    let panes = state.read().await.shell_pids();
    let shells: HashMap<u32, Uuid> = panes
        .iter()
        .map(|&(pane, shell, _)| (shell, pane))
        .collect();
    let uncounted_panes = panes
        .iter()
        .filter(|(_, _, counted)| !counted)
        .map(|&(pane, _, _)| pane)
        .collect();
    let text = with_sampler(sampler, move |sampler| {
        sampler.refresh();
        let mut snapshot = sampler.snapshot(&shells);
        snapshot.stats.uncounted_panes = uncounted_panes;
        sampler.stream.encode(snapshot)
    })
    .await?
    .map_err(|_| ())?;
    ws_tx.send(Message::Text(text.into())).await.map_err(|_| ())
}

pub async fn handle(
    State(state): State<AppState>,
    principal: Option<axum::Extension<crate::auth::Principal>>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    let principal = principal.map(|axum::Extension(p)| p);
    ws.on_upgrade(move |socket| async move {
        crate::team::while_valid(principal, handle_socket(socket, state)).await;
    })
}

async fn handle_socket(socket: WebSocket, state: AppState) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let Ok(Ok(sampler)) =
        tokio::task::spawn_blocking(|| ProcessSampler::new().map(|s| Arc::new(Mutex::new(s))))
            .await
    else {
        return;
    };

    // CPU usage needs a baseline. On macOS a newly seen process only records
    // CPU times on its second refresh, so prime twice before waiting.
    let primed = with_sampler(&sampler, |sampler| {
        sampler.refresh();
        sampler.refresh();
    })
    .await;
    if primed.is_err() {
        return;
    }
    sleep(MINIMUM_CPU_UPDATE_INTERVAL).await;
    if send_snapshot(&mut ws_tx, &sampler, &state).await.is_err() {
        return;
    }

    let mut tick = interval(REFRESH_INTERVAL);
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    // `interval` ticks immediately on its first call; the initial snapshot was
    // sent above, so wait for the first complete measurement interval.
    tick.tick().await;

    loop {
        tokio::select! {
            _ = tick.tick() => {
                if send_snapshot(&mut ws_tx, &sampler, &state).await.is_err() {
                    break;
                }
            }
            message = ws_rx.next() => {
                match message {
                    Some(Ok(Message::Text(text))) => {
                        if handle_command(&mut ws_tx, &sampler, text.as_ref()).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

async fn handle_command(
    ws_tx: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    sampler: &SharedSampler,
    text: &str,
) -> Result<(), ()> {
    match serde_json::from_str::<ClientMessage>(text) {
        Ok(ClientMessage::Kill {
            pid,
            start_time,
            signal,
        }) => {
            let result = with_sampler(sampler, move |sampler| {
                sampler.kill(pid, start_time, signal)
            })
            .await?;
            send_json(ws_tx, &result).await
        }
        Err(error) => {
            let message = ErrorMessage {
                message_type: "error",
                message: format!("Invalid message: {error}"),
            };
            send_json(ws_tx, &message).await
        }
    }
}

async fn send_json<T: Serialize>(
    ws_tx: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    message: &T,
) -> Result<(), ()> {
    let text = serde_json::to_string(message).map_err(|_| ())?;
    ws_tx.send(Message::Text(text.into())).await.map_err(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_include_tcp_listener_and_udp_owner() {
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let ports = sample_ports().unwrap();
        for (protocol, port, state) in [
            ("TCP", tcp.local_addr().unwrap().port(), "LISTEN"),
            ("UDP", udp.local_addr().unwrap().port(), "BOUND"),
        ] {
            let entry = ports
                .iter()
                .find(|entry| {
                    entry.protocol == protocol
                        && entry.local_port == port
                        && entry.pid == Some(std::process::id())
                })
                .unwrap_or_else(|| panic!("missing {protocol} port {port}"));
            assert_eq!(entry.local_address, "127.0.0.1");
            assert_eq!(entry.state, state);
            assert!(entry.remote_address.is_none());
        }
    }

    #[test]
    fn pane_owner_follows_ancestors_then_session() {
        let (pane, other) = (Uuid::new_v4(), Uuid::new_v4());
        let shells = HashMap::from([(10, pane), (20, other)]);
        let parents = HashMap::from([
            (10, 1),
            (11, 10),
            (12, 11),
            // A nested shell's session doesn't override its ancestry.
            (13, 11),
            // Reparented to init.
            (14, 1),
            // A daemon: its own session, under init.
            (15, 1),
            (16, 1),
        ]);
        let sessions = HashMap::from([
            (1, 1),
            (10, 10),
            (11, 10),
            (12, 10),
            (13, 20),
            (14, 10),
            (15, 15),
            (16, 1),
        ]);
        let mut panes = AncestorPanes::new(parents, &shells);
        // Twice, so answers from the memo are checked too.
        for _ in 0..2 {
            for pid in [10, 11, 12, 13, 14] {
                let owner = panes.owner(pid, || sessions.get(&pid).copied());
                assert_eq!(owner, Some(pane), "pid {pid}");
            }
            for pid in [1, 15, 16, 99] {
                let owner = panes.owner(pid, || sessions.get(&pid).copied());
                assert_eq!(owner, None, "pid {pid}");
            }
        }
    }

    #[test]
    fn pane_owner_reads_the_session_only_without_an_ancestor() {
        let pane = Uuid::new_v4();
        let shells = HashMap::from([(10, pane)]);
        let mut panes = AncestorPanes::new(HashMap::from([(11, 10)]), &shells);
        assert_eq!(
            panes.owner(11, || panic!("read the session of a pane's child")),
            Some(pane)
        );
    }

    #[test]
    fn pane_owner_stops_at_parent_cycles() {
        let shells = HashMap::new();
        let mut panes = AncestorPanes::new(HashMap::from([(5, 6), (6, 5)]), &shells);
        assert_eq!(panes.owner(5, || None), None);
    }

    fn socket(state: &str) -> PortInfo {
        PortInfo {
            pid: Some(1),
            protocol: "TCP".into(),
            local_address: "127.0.0.1".into(),
            local_port: 80,
            remote_address: None,
            state: state.into(),
        }
    }

    fn process(pid: u32) -> ProcessInfo {
        ProcessInfo {
            pid,
            parent_pid: Some(1),
            name: "sh".into(),
            command: "sh -l".into(),
            binary: Some("sh".into()),
            cpu: 0.0,
            memory: 100,
            virtual_memory: 200,
            status: "Sleep".into(),
            user: Some("demo".into()),
            start_time: 10,
            disk_read: 0,
            disk_write: 0,
            pane_id: None,
        }
    }

    fn sample(seq: u64, pids: &[u32], ports: Option<Vec<PortInfo>>) -> ProcessSnapshot {
        ProcessSnapshot {
            stats: SampleStats {
                seq,
                sampled_at: 100 + seq,
                uncounted_panes: vec![],
                cpu_count: 4,
                mem_used: seq * 100,
                mem_total: 4096,
                load_average: [1.0; 3],
            },
            processes: pids.iter().copied().map(process).collect(),
            ports: ports.map(|ports| PortSample {
                ports: Some(ports),
                ports_error: None,
            }),
        }
    }

    fn frame(stream: &mut ProcessStream, sample: ProcessSnapshot) -> serde_json::Value {
        serde_json::from_str(&stream.encode(sample).unwrap()).unwrap()
    }

    #[test]
    fn deltas_reconstruct_the_full_sample() {
        use serde_json::json;
        let mut stream = ProcessStream::default();
        let mut view = frame(
            &mut stream,
            sample(1, &[1, 2, 4], Some(vec![socket("CLOSE"), socket("LISTEN")])),
        );
        assert_eq!(view["type"], "snapshot");
        assert!(view["processes"][0].get("run_time").is_none());

        let mut next = sample(2, &[1, 3, 4], Some(vec![socket("BOUND"), socket("LISTEN")]));
        next.processes[0].cpu = 2.5;
        next.processes[0].user = None;
        let full = serde_json::to_value(&next).unwrap();
        let delta = frame(&mut stream, next);
        assert_eq!(delta["type"], "delta");
        assert_eq!(delta["removed"], json!([2]));
        assert_eq!(
            delta["changed"],
            json!([{"pid": 1, "cpu": 2.5, "user": null}])
        );
        assert_eq!(delta["added"], json!([process(3)]));
        assert_eq!(delta["ports"]["removed"], json!([0]));
        assert_eq!(delta["ports"]["added"], json!([[0, socket("BOUND")]]));

        let rows = view["processes"].as_array_mut().unwrap();
        rows.retain(|p| !delta["removed"].as_array().unwrap().contains(&p["pid"]));
        rows.extend_from_slice(delta["added"].as_array().unwrap());
        rows.sort_by_key(|p| p["pid"].as_u64());
        for patch in delta["changed"].as_array().unwrap() {
            let row = rows.iter_mut().find(|p| p["pid"] == patch["pid"]).unwrap();
            row.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
        }
        let ports = view["ports"].as_array_mut().unwrap();
        for i in delta["ports"]["removed"].as_array().unwrap().iter().rev() {
            ports.remove(i.as_u64().unwrap() as usize);
        }
        for pair in delta["ports"]["added"].as_array().unwrap() {
            ports.insert(pair[0].as_u64().unwrap() as usize, pair[1].clone());
        }
        view["ports_error"] = delta["ports"]["error"].clone();
        for (key, value) in delta.as_object().unwrap() {
            if key != "ports" && key != "type" && view.get(key).is_some() {
                view[key] = value.clone();
            }
        }
        assert_eq!(view, full);
    }

    #[test]
    fn a_socket_can_be_sampled_before_its_owner() {
        let mut stream = ProcessStream::default();
        frame(&mut stream, sample(1, &[2], Some(vec![socket("LISTEN")])));
        let delta = frame(&mut stream, sample(2, &[1, 2], None));
        assert_eq!(delta["added"][0]["pid"], 1);
        assert!(delta.get("ports").is_none());

        let mut next = sample(3, &[1, 2], None);
        next.processes[0].start_time += 1;
        let delta = frame(&mut stream, next);
        assert_eq!(delta["ports"]["removed"], serde_json::json!([0]));
    }

    #[test]
    fn returning_after_an_absent_tick_keeps_ports_only_for_the_same_process() {
        for reused in [false, true] {
            let mut stream = ProcessStream::default();
            frame(&mut stream, sample(1, &[1], Some(vec![socket("LISTEN")])));
            let delta = frame(&mut stream, sample(2, &[], None));
            assert_eq!(delta["removed"], serde_json::json!([1]));
            assert!(delta.get("ports").is_none());

            let mut next = sample(3, &[1], None);
            if reused {
                next.processes[0].start_time += 1;
            }
            let delta = frame(&mut stream, next);
            if reused {
                assert_eq!(delta["ports"]["removed"], serde_json::json!([0]));
            } else {
                assert!(delta.get("ports").is_none());
            }
        }
    }

    #[test]
    fn pid_reuse_replaces_the_row_and_drops_stale_ports() {
        let mut stream = ProcessStream::default();
        frame(&mut stream, sample(1, &[1], Some(vec![socket("LISTEN")])));
        let mut next = sample(2, &[1], None);
        next.processes[0].start_time += 1;
        let delta = frame(&mut stream, next);
        assert_eq!(delta["added"][0]["start_time"], 11);
        assert_eq!(delta["added"][0]["command"], "sh -l");
        assert_eq!(delta["changed"], serde_json::json!([]));
        assert_eq!(delta["ports"]["removed"], serde_json::json!([0]));
        let delta = frame(&mut stream, sample(3, &[], Some(vec![socket("LISTEN")])));
        assert_eq!(delta["ports"]["added"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn reconnect_starts_with_processes_and_ports() {
        let first = || sample(1, &[2], Some(vec![socket("LISTEN")]));
        let mut stream = ProcessStream::default();
        let snapshot = frame(&mut stream, first());
        let delta = frame(&mut stream, sample(2, &[2], None));
        assert!(delta.get("ports").is_none());
        assert_eq!(delta["seq"], 2);
        assert_eq!(delta["changed"], serde_json::json!([]));
        let delta = frame(&mut stream, sample(3, &[2], Some(vec![])));
        assert_eq!(delta["ports"]["removed"], serde_json::json!([0]));
        assert_eq!(frame(&mut ProcessStream::default(), first()), snapshot);
    }

    #[test]
    fn repeated_sockets_keep_each_state() {
        let mut ports = vec![socket("LISTEN"), socket("CLOSE"), socket("LISTEN")];
        sort_ports(&mut ports);
        let states: Vec<_> = ports.iter().map(|port| port.state.as_str()).collect();
        assert_eq!(states, ["CLOSE", "LISTEN"]);
    }

    #[test]
    fn snapshots_carry_ports_only_when_sampled() {
        let mut sampler = ProcessSampler::new().unwrap();
        sampler.refresh();
        let shells = HashMap::new();
        let mut sampled = Vec::new();
        for _ in 0..=PORT_SAMPLE_INTERVAL {
            let snapshot = serde_json::to_value(sampler.snapshot(&shells)).unwrap();
            assert_eq!(
                snapshot.get("ports").is_some(),
                snapshot.get("ports_error").is_some()
            );
            sampled.push(snapshot.get("ports").is_some());
        }
        assert!(sampled[0] && sampled[PORT_SAMPLE_INTERVAL as usize]);
        assert!(!sampled[1..PORT_SAMPLE_INTERVAL as usize]
            .iter()
            .any(|sampled| *sampled));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn threads_are_not_listed_as_processes() {
        let stop = Arc::new(std::sync::Barrier::new(2));
        let thread = std::thread::spawn({
            let stop = stop.clone();
            move || {
                stop.wait();
            }
        });
        let mut sampler = ProcessSampler::new().unwrap();
        sampler.refresh();
        let threads = sampler
            .system
            .processes()
            .values()
            // Kernel threads are top-level entries in `/proc`, whatever the refresh.
            .filter(|process| process.thread_kind() == Some(sysinfo::ThreadKind::Userland))
            .count();
        stop.wait();
        thread.join().unwrap();
        assert_eq!(threads, 0);
    }

    #[test]
    fn snapshot_assigns_children_of_a_shell_to_its_pane() {
        let mut child = spawn_sleeper();
        let mut sampler = ProcessSampler::new().unwrap();
        sampler.refresh();
        let pane = Uuid::new_v4();
        let snapshot = sampler.snapshot(&HashMap::from([(std::process::id(), pane)]));
        let process = |pid| snapshot.processes.iter().find(|p| p.pid == pid).unwrap();
        assert_eq!(process(child.id()).pane_id, Some(pane));
        assert_eq!(process(std::process::id()).pane_id, Some(pane));
        assert!(snapshot.ports.is_some());
        child.kill().unwrap();
        child.wait().unwrap();
    }

    fn spawn_sleeper() -> std::process::Child {
        #[cfg(unix)]
        let (program, args) = ("sleep", ["30"].as_slice());
        #[cfg(windows)]
        let (program, args) = ("ping", ["-n", "31", "127.0.0.1"].as_slice());
        std::process::Command::new(program)
            .args(args)
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("spawn sleeper")
    }

    #[test]
    fn kill_rejects_mismatched_start_time() {
        let mut child = spawn_sleeper();
        let mut sampler = ProcessSampler::new().unwrap();
        let pid = child.id();
        sampler.system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
            true,
            ProcessRefreshKind::nothing(),
        );
        let start_time = sampler
            .system
            .process(Pid::from_u32(pid))
            .unwrap()
            .start_time();

        let stale = sampler.kill(pid, start_time + 1, KillSignal::Term);
        assert!(!stale.success);
        assert!(child.try_wait().unwrap().is_none());

        let fresh = sampler.kill(pid, start_time, KillSignal::Kill);
        assert!(fresh.success, "{}", fresh.message);
        child.wait().unwrap();
    }

    #[test]
    fn kill_refuses_server_and_init() {
        let mut sampler = ProcessSampler::new().unwrap();
        assert!(
            !sampler
                .kill(std::process::id(), 0, KillSignal::Term)
                .success
        );
        assert!(!sampler.kill(1, 0, KillSignal::Term).success);
    }

    #[test]
    fn kill_message_defaults_to_term() {
        let message: ClientMessage =
            serde_json::from_str(r#"{"type":"kill","pid":42,"start_time":7}"#).unwrap();
        let ClientMessage::Kill { signal, .. } = message;
        assert!(matches!(signal, KillSignal::Term));
    }
}
