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
    MemoryRefreshKind, Pid, Process, ProcessRefreshKind, ProcessesToUpdate, RefreshKind, Signal,
    System, UpdateKind, MINIMUM_CPU_UPDATE_INTERVAL,
};
use tokio::time::{interval, sleep, Duration, MissedTickBehavior};
use uuid::Uuid;

use crate::AppState;

const REFRESH_INTERVAL: Duration = Duration::from_secs(1);
/// Snapshots per socket sample: on Linux, one reads every process's open fds.
const PORT_SAMPLE_INTERVAL: u64 = 3;
/// The lowest default client port: Linux's. macOS and Windows start higher.
const EPHEMERAL_PORTS_START: u16 = 32768;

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

/// A process in a pane.
#[derive(Debug, PartialEq, Serialize)]
struct ProcessInfo {
    pid: u32,
    parent_pid: Option<u32>,
    name: String,
    command: String,
    cpu: f32,
    memory: u64,
    start_time: u64,
    /// Bytes per second since the last refresh.
    disk_read: u64,
    disk_write: u64,
    pane_id: Uuid,
}

/// Everything outside panes, summed up. What runs there is never sent.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct OutsidePanes {
    cpu: f32,
    #[cfg_attr(test, ts(type = "number"))]
    memory: u64,
    #[cfg_attr(test, ts(type = "number"))]
    disk_read: u64,
    #[cfg_attr(test, ts(type = "number"))]
    disk_write: u64,
    processes: usize,
    /// As of the last port sample.
    ports: usize,
}

/// A socket that waits for others to connect, held by a process in a pane.
/// Fields are in sort order.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ListeningPort {
    local_port: u16,
    protocol: String,
    local_address: String,
    pid: u32,
}

/// A socket of any process.
#[derive(Debug, PartialEq)]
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
    /// Nothing tells a UDP server from a client but its port: client sockets
    /// (DNS, QUIC) are bound too, and come and go.
    fn is_listening(&self) -> bool {
        match self.protocol.as_str() {
            "UDP" => self.local_port < EPHEMERAL_PORTS_START,
            _ => self.state == "LISTEN",
        }
    }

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

/// Splits the listening sockets into those of processes in panes and the number
/// of the others'. A socket whose owner `in_pane` doesn't know is neither.
fn split_ports(ports: Vec<PortInfo>, in_pane: &HashMap<u32, bool>) -> (Vec<ListeningPort>, usize) {
    let (mut inside, mut outside) = (Vec::new(), Vec::new());
    for port in ports.into_iter().filter(PortInfo::is_listening) {
        let Some((pid, &in_pane)) = port.pid.and_then(|pid| Some((pid, in_pane.get(&pid)?))) else {
            continue;
        };
        if in_pane { &mut inside } else { &mut outside }.push(ListeningPort {
            local_port: port.local_port,
            protocol: port.protocol,
            local_address: port.local_address,
            pid,
        });
    }
    for ports in [&mut inside, &mut outside] {
        ports.sort_unstable();
        ports.dedup();
    }
    // As the page counts a pane's: a port on IPv4 and IPv6 is one, and so is
    // a socket that forked workers share.
    let mut addresses: HashMap<_, Vec<&str>> = HashMap::new();
    for port in &outside {
        addresses
            .entry((port.pid, &port.protocol, port.local_port))
            .or_default()
            .push(&port.local_address);
    }
    let sockets: HashSet<_> = addresses
        .into_iter()
        .map(|((_, protocol, port), addresses)| (protocol, port, addresses))
        .collect();
    let count = sockets.len();
    (inside, count)
}

#[derive(Debug, Serialize)]
struct PortSample {
    ports: Option<Vec<ListeningPort>>,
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
    outside: OutsidePanes,
    cpu_count: usize,
    mem_total: u64,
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
        changed!(parent_pid, name, command, cpu, memory, disk_read, disk_write, pane_id);
        map.end()
    }
}

#[derive(Serialize)]
struct PortDelta<'a> {
    /// Indices in the previous sample, then insertions in final order.
    removed: Vec<usize>,
    added: Vec<(usize, &'a ListeningPort)>,
    error: Option<&'a str>,
}

impl<'a> PortDelta<'a> {
    fn between(old: &PortSample, new: &'a PortSample) -> Self {
        let mut removed = Vec::new();
        let mut added = Vec::new();
        let mut previous = old.ports.iter().flatten().enumerate().peekable();
        for (index, port) in new.ports.iter().flatten().enumerate() {
            while let Some((i, _)) = previous.next_if(|(_, p)| *p < port) {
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
            if reused.contains(&port.pid) {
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
    /// Start time of each PID at the last port sample.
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
                let reused = added
                    .iter()
                    .filter(|process| {
                        self.port_starts
                            .get(&process.pid)
                            .is_some_and(|start| *start != process.start_time)
                    })
                    .map(|process| process.pid)
                    .collect();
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

/// A process and the parent it was started by, which may be gone.
struct ParentLink {
    pid: u32,
    parent: u32,
    start_time: u64,
}

/// The parents of all processes, to find the panes they run in.
pub(crate) fn process_parents(system: &System) -> HashMap<u32, u32> {
    live_parents(
        system.processes().values().filter_map(|process| {
            Some(ParentLink {
                pid: process.pid().as_u32(),
                parent: process.parent()?.as_u32(),
                start_time: process.start_time(),
            })
        }),
        |pid| Some(system.process(Pid::from_u32(pid))?.start_time()),
    )
}

/// Drops parents that are gone or started after the child: Windows keeps the
/// PID of a parent that exited, which another process can get.
fn live_parents(
    links: impl IntoIterator<Item = ParentLink>,
    start_time: impl Fn(u32) -> Option<u64>,
) -> HashMap<u32, u32> {
    links
        .into_iter()
        .filter(|link| start_time(link.parent).is_some_and(|parent| parent <= link.start_time))
        .map(|link| (link.pid, link.parent))
        .collect()
}

fn owner(panes: &mut AncestorPanes, process: &Process) -> Option<Uuid> {
    panes.owner(process.pid().as_u32(), || {
        // On Windows this is a Terminal Services session.
        process.session_id().filter(|_| cfg!(unix)).map(Pid::as_u32)
    })
}

struct ProcessSampler {
    system: System,
    refresh: ProcessRefreshKind,
    cpu_count: usize,
    last_refresh: Option<Instant>,
    /// Seconds between the last two refreshes.
    refresh_seconds: f64,
    snapshots: u64,
    /// At the last port sample.
    outside_ports: usize,
    stream: ProcessStream,
}

impl ProcessSampler {
    fn new() -> Result<Self, sysinfo::Error> {
        Ok(Self {
            system: System::new_with_specifics(
                RefreshKind::nothing().with_memory(MemoryRefreshKind::nothing().with_ram()),
            )?,
            last_refresh: None,
            refresh_seconds: 1.0,
            snapshots: 0,
            outside_ports: 0,
            stream: ProcessStream::default(),
            // On Linux, tasks would list each thread as a process with the
            // whole process's memory.
            refresh: ProcessRefreshKind::nothing()
                .without_tasks()
                .with_cpu()
                .with_memory()
                .with_disk_usage()
                .with_cmd(UpdateKind::OnlyIfNotSet),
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
        let parents = process_parents(&self.system);
        self.snapshot_with(parents, shells)
    }

    fn snapshot_with(
        &mut self,
        parents: HashMap<u32, u32>,
        shells: &HashMap<u32, Uuid>,
    ) -> ProcessSnapshot {
        let sampled_at = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let mut panes = AncestorPanes::new(parents, shells);
        let rate = |bytes: u64| (bytes as f64 / self.refresh_seconds) as u64;
        let mut processes = Vec::new();
        let mut outside = OutsidePanes::default();
        let mut in_pane = HashMap::new();
        for process in self.system.processes().values() {
            let pid = process.pid().as_u32();
            let pane = owner(&mut panes, process);
            in_pane.insert(pid, pane.is_some());
            let disk = process.disk_usage();
            let (disk_read, disk_write) = (rate(disk.read_bytes), rate(disk.written_bytes));
            let Some(pane_id) = pane else {
                outside.cpu += process.cpu_usage();
                outside.memory += process.memory();
                outside.disk_read += disk_read;
                outside.disk_write += disk_write;
                outside.processes += 1;
                continue;
            };
            let name = process.name().to_string_lossy().into_owned();
            let command = process
                .cmd()
                .iter()
                .map(|part| part.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" ");
            processes.push(ProcessInfo {
                pid,
                parent_pid: panes.parents.get(&pid).copied(),
                name: name.clone(),
                command: if command.is_empty() { name } else { command },
                cpu: process.cpu_usage(),
                memory: process.memory(),
                start_time: process.start_time(),
                disk_read,
                disk_write,
                pane_id,
            });
        }
        processes.sort_unstable_by_key(|p| p.pid);
        let ports =
            self.snapshots
                .is_multiple_of(PORT_SAMPLE_INTERVAL)
                .then(|| match sample_ports() {
                    Ok(ports) => {
                        let (ports, others) = split_ports(ports, &in_pane);
                        self.outside_ports = others;
                        PortSample {
                            ports: Some(ports),
                            ports_error: None,
                        }
                    }
                    Err(error) => {
                        self.outside_ports = 0;
                        PortSample {
                            ports: None,
                            ports_error: Some(error),
                        }
                    }
                });
        outside.ports = self.outside_ports;
        self.snapshots = self.snapshots.wrapping_add(1);
        ProcessSnapshot {
            processes,
            ports,
            stats: SampleStats {
                seq: self.snapshots,
                sampled_at,
                uncounted_panes: Vec::new(),
                outside,
                cpu_count: self.cpu_count,
                mem_total: self.system.total_memory(),
            },
        }
    }
}

/// Signals a process in one of the panes of `shells`. It reads all processes
/// itself, as a refresh between two samples would skew the sampler's CPU usage.
fn kill(shells: &HashMap<u32, Uuid>, pid: u32, start_time: u64, signal: KillSignal) -> KillResult {
    kill_with(process_parents, shells, pid, start_time, signal)
}

fn kill_with(
    parents: impl FnOnce(&System) -> HashMap<u32, u32>,
    shells: &HashMap<u32, Uuid>,
    pid: u32,
    start_time: u64,
    signal: KillSignal,
) -> KillResult {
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

    let Ok(mut system) = System::new_with_specifics(RefreshKind::nothing()) else {
        return result(false, "Could not read processes");
    };
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    let Some(process) = system.process(Pid::from_u32(pid)) else {
        return result(false, "Process no longer exists");
    };
    // A reused PID has another start time.
    if process.start_time() != start_time {
        return result(false, "Process no longer exists (PID was reused)");
    }
    if owner(&mut AncestorPanes::new(parents(&system), shells), process).is_none() {
        return result(false, "Refusing to signal a process outside panes");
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

fn pane_shells(panes: &[(Uuid, u32, bool)]) -> HashMap<u32, Uuid> {
    panes
        .iter()
        .map(|&(pane, shell, _)| (shell, pane))
        .collect()
}

async fn send_snapshot(
    ws_tx: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    sampler: &SharedSampler,
    state: &AppState,
) -> Result<(), ()> {
    let panes = state.read().await.shell_pids();
    let shells = pane_shells(&panes);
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
                        if handle_command(&mut ws_tx, &state, text.as_ref()).await.is_err() {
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
    state: &AppState,
    text: &str,
) -> Result<(), ()> {
    match serde_json::from_str::<ClientMessage>(text) {
        Ok(ClientMessage::Kill {
            pid,
            start_time,
            signal,
        }) => {
            let shells = pane_shells(&state.read().await.shell_pids());
            let result =
                tokio::task::spawn_blocking(move || kill(&shells, pid, start_time, signal))
                    .await
                    .map_err(|_| ())?;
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

    fn listener(local_port: u16) -> ListeningPort {
        ListeningPort {
            local_port,
            protocol: "TCP".into(),
            local_address: "127.0.0.1".into(),
            pid: 1,
        }
    }

    fn process(pid: u32) -> ProcessInfo {
        ProcessInfo {
            pid,
            parent_pid: Some(1),
            name: "sh".into(),
            command: "sh -l".into(),
            cpu: 0.0,
            memory: 100,
            start_time: 10,
            disk_read: 0,
            disk_write: 0,
            pane_id: Uuid::nil(),
        }
    }

    fn sample(seq: u64, pids: &[u32], ports: Option<Vec<ListeningPort>>) -> ProcessSnapshot {
        ProcessSnapshot {
            stats: SampleStats {
                seq,
                sampled_at: 100 + seq,
                uncounted_panes: vec![],
                outside: OutsidePanes {
                    memory: seq * 100,
                    ..OutsidePanes::default()
                },
                cpu_count: 4,
                mem_total: 4096,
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
            sample(1, &[1, 2, 4], Some(vec![listener(80), listener(82)])),
        );
        assert_eq!(view["type"], "snapshot");
        assert!(view["processes"][0].get("run_time").is_none());

        let mut next = sample(2, &[1, 3, 4], Some(vec![listener(81), listener(82)]));
        next.processes[0].cpu = 2.5;
        next.processes[0].parent_pid = None;
        let full = serde_json::to_value(&next).unwrap();
        let delta = frame(&mut stream, next);
        assert_eq!(delta["type"], "delta");
        assert_eq!(delta["removed"], json!([2]));
        assert_eq!(
            delta["changed"],
            json!([{"pid": 1, "parent_pid": null, "cpu": 2.5}])
        );
        assert_eq!(delta["added"], json!([process(3)]));
        assert_eq!(delta["ports"]["removed"], json!([0]));
        assert_eq!(delta["ports"]["added"], json!([[0, listener(81)]]));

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
    fn returning_after_an_absent_tick_keeps_ports_only_for_the_same_process() {
        for reused in [false, true] {
            let mut stream = ProcessStream::default();
            frame(&mut stream, sample(1, &[1], Some(vec![listener(80)])));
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
        frame(&mut stream, sample(1, &[1], Some(vec![listener(80)])));
        let mut next = sample(2, &[1], None);
        next.processes[0].start_time += 1;
        let delta = frame(&mut stream, next);
        assert_eq!(delta["added"][0]["start_time"], 11);
        assert_eq!(delta["added"][0]["command"], "sh -l");
        assert_eq!(delta["changed"], serde_json::json!([]));
        assert_eq!(delta["ports"]["removed"], serde_json::json!([0]));
        let delta = frame(&mut stream, sample(3, &[], Some(vec![listener(80)])));
        assert_eq!(delta["ports"]["added"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn reconnect_starts_with_processes_and_ports() {
        let first = || sample(1, &[2], Some(vec![listener(80)]));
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
        let snapshot = sampler.snapshot(&HashMap::from([(child.id(), pane)]));
        // Only the pane's processes are listed. This one is outside.
        let listed: Vec<_> = snapshot
            .processes
            .iter()
            .map(|p| (p.pid, p.pane_id))
            .collect();
        assert_eq!(listed, [(child.id(), pane)]);
        let outside = &snapshot.stats.outside;
        assert!(outside.processes > 0 && outside.memory > 0);
        let snapshot = sampler.snapshot(&HashMap::from([(std::process::id(), pane)]));
        for pid in [child.id(), std::process::id()] {
            assert!(snapshot
                .processes
                .iter()
                .any(|p| p.pid == pid && p.pane_id == pane));
        }
        child.kill().unwrap();
        child.wait().unwrap();
    }

    #[test]
    fn ports_split_by_pane_and_count_once_outside() {
        let port = |pid: Option<u32>, address: &str, local_port| PortInfo {
            pid,
            local_address: address.into(),
            local_port,
            ..socket("LISTEN")
        };
        let udp = |local_port| PortInfo {
            protocol: "UDP".into(),
            local_port,
            pid: Some(2),
            ..socket("BOUND")
        };
        let ports = vec![
            port(Some(1), "127.0.0.1", 82),
            port(Some(1), "127.0.0.1", 80),
            // One port on two addresses, shared with a forked worker.
            port(Some(2), "0.0.0.0", 443),
            port(Some(2), "::", 443),
            port(Some(3), "0.0.0.0", 443),
            port(Some(3), "::", 443),
            // Another socket on the same port.
            port(Some(3), "127.0.0.1", 444),
            port(Some(2), "127.0.0.2", 444),
            // A server's, and a client's.
            udp(53),
            udp(50000),
            // Unknown owners, and a connection.
            port(None, "127.0.0.1", 90),
            port(Some(9), "127.0.0.1", 91),
            PortInfo {
                pid: Some(1),
                remote_address: Some("127.0.0.1:99".into()),
                ..socket("ESTABLISHED")
            },
        ];
        let in_pane = HashMap::from([(1, true), (2, false), (3, false)]);
        let (inside, outside) = split_ports(ports, &in_pane);
        assert_eq!(inside, [listener(80), listener(82)]);
        assert_eq!(outside, 4);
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

    fn start_time_of(pid: u32) -> u64 {
        let mut system = System::new_with_specifics(RefreshKind::nothing()).unwrap();
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
            true,
            ProcessRefreshKind::nothing(),
        );
        system.process(Pid::from_u32(pid)).unwrap().start_time()
    }

    #[test]
    fn parents_that_are_gone_or_newer_are_dropped() {
        let links = [(2, 1, 50), (3, 1, 40), (4, 1, 39), (5, 9, 50)];
        let links = links.map(|(pid, parent, start_time)| ParentLink {
            pid,
            parent,
            start_time,
        });
        let parents = live_parents(links, |pid| (pid == 1).then_some(40));
        assert_eq!(parents, HashMap::from([(2, 1), (3, 1)]));
    }

    #[test]
    fn a_reused_parent_pid_gives_no_pane() {
        let mut child = spawn_sleeper();
        let (pid, shell) = (child.id(), std::process::id());
        let start_time = start_time_of(pid);
        let shells = HashMap::from([(shell, Uuid::new_v4())]);
        // The child's recorded parent, now a pane's shell `age` seconds older.
        let parents = |age: i64| {
            let link = ParentLink {
                pid,
                parent: shell,
                start_time,
            };
            live_parents([link], |_| start_time.checked_add_signed(-age))
        };
        let mut sampler = ProcessSampler::new().unwrap();
        sampler.refresh();
        let mut listed = |age| {
            let snapshot = sampler.snapshot_with(parents(age), &shells);
            snapshot.processes.iter().any(|p| p.pid == pid)
        };
        assert!(listed(1));
        assert!(!listed(-1));

        let refused = kill_with(|_| parents(-1), &shells, pid, start_time, KillSignal::Kill);
        assert!(!refused.success);
        assert!(
            refused.message.contains("outside panes"),
            "{}",
            refused.message
        );
        assert!(child.try_wait().unwrap().is_none());
        let sent = kill_with(|_| parents(1), &shells, pid, start_time, KillSignal::Kill);
        assert!(sent.success, "{}", sent.message);
        child.wait().unwrap();
    }

    #[test]
    fn kill_needs_the_start_time_and_a_pane() {
        let mut child = spawn_sleeper();
        let pid = child.id();
        let start_time = start_time_of(pid);
        let shells = HashMap::from([(std::process::id(), Uuid::new_v4())]);

        let stale = kill(&shells, pid, start_time + 1, KillSignal::Term);
        assert!(!stale.success);
        let outside = kill(&HashMap::new(), pid, start_time, KillSignal::Kill);
        assert!(!outside.success);
        assert!(
            outside.message.contains("outside panes"),
            "{}",
            outside.message
        );
        assert!(child.try_wait().unwrap().is_none());

        let fresh = kill(&shells, pid, start_time, KillSignal::Kill);
        assert!(fresh.success, "{}", fresh.message);
        child.wait().unwrap();
    }

    #[test]
    fn kill_refuses_server_and_init() {
        for pid in [std::process::id(), 1] {
            let shells = HashMap::from([(pid, Uuid::new_v4())]);
            assert!(!kill(&shells, pid, 0, KillSignal::Term).success);
        }
    }

    #[test]
    fn kill_message_defaults_to_term() {
        let message: ClientMessage =
            serde_json::from_str(r#"{"type":"kill","pid":42,"start_time":7}"#).unwrap();
        let ClientMessage::Kill { signal, .. } = message;
        assert!(matches!(signal, KillSignal::Term));
    }
}
