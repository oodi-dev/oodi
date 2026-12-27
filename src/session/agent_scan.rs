//! The reaper's process scan: which agent runs in each pane, and which
//! processes are alive.

use std::collections::HashMap;

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use uuid::Uuid;

use super::agent::{agent_name, detect_pane_agents, AgentProcess, PaneProcess};

pub struct AgentScan {
    starts: HashMap<u32, u64>,
    pub detected: Vec<(Uuid, AgentProcess, String)>,
}

impl AgentScan {
    /// `pane_shells` holds each pane's shell and foreground process group.
    /// None if processes can't be listed.
    pub fn run(pane_shells: &[(Uuid, u32, Option<u32>)]) -> Option<Self> {
        // A new System each time: a kept one misses an exec's new command.
        let mut system = System::new().ok()?;
        let refresh = ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet);
        // On macOS, sysinfo copies every process's arguments and environment,
        // even without `with_cmd`. That is most of a scan, so only programs in
        // panes get it.
        #[cfg(target_os = "macos")]
        let mut starts = {
            let listed = crate::process::list()?;
            let pids = in_panes(&listed, pane_shells);
            system.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, refresh);
            listed
                .into_iter()
                .map(|(pid, _, start_time)| (pid, start_time))
                .collect::<HashMap<_, _>>()
        };
        #[cfg(not(target_os = "macos"))]
        let mut starts = {
            system.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh);
            HashMap::new()
        };
        let processes: Vec<PaneProcess> = system.processes().values().map(pane_process).collect();
        starts.extend(processes.iter().map(|p| (p.pid, p.start_time)));
        let detected = detect_pane_agents(&processes, pane_shells);
        Some(Self { starts, detected })
    }

    /// Whether `process` still runs, rather than another with its PID.
    pub fn alive(&self, process: AgentProcess) -> bool {
        self.starts.get(&process.pid) == Some(&process.start_time)
    }
}

fn pane_process(process: &sysinfo::Process) -> PaneProcess {
    let mut pane_process = PaneProcess {
        pid: process.pid().as_u32(),
        parent: process.parent().map(|pid| pid.as_u32()),
        start_time: process.start_time(),
        name: process.name().to_string_lossy().into_owned(),
        command: process
            .cmd()
            .iter()
            .map(|part| part.to_string_lossy().into_owned())
            .collect(),
        process_group: None,
    };
    if agent_name(&pane_process).is_some() {
        pane_process.process_group = crate::process::group(pane_process.pid as crate::process::Pid)
            .map(|group| group as u32);
    }
    pane_process
}

/// The panes' shells and all their descendants.
#[cfg(target_os = "macos")]
fn in_panes(
    listed: &[(u32, Option<u32>, u64)],
    pane_shells: &[(Uuid, u32, Option<u32>)],
) -> Vec<sysinfo::Pid> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for &(pid, parent, _) in listed {
        if let Some(parent) = parent {
            children.entry(parent).or_default().push(pid);
        }
    }
    let mut pids: Vec<u32> = pane_shells.iter().map(|&(_, pid, _)| pid).collect();
    let mut next = 0;
    while let Some(pid) = pids.get(next) {
        // Taken out, so a PID reused while listing can't loop.
        pids.extend(children.remove(pid).unwrap_or_default());
        next += 1;
    }
    pids.into_iter().map(sysinfo::Pid::from_u32).collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

    /// A shell that runs `script` with `codex` on hand as "$1".
    struct Fixture {
        shell: Child,
        stdin: ChildStdin,
        stdout: BufReader<ChildStdout>,
        directory: std::path::PathBuf,
        pane: Uuid,
    }

    impl Fixture {
        fn new(script: &str) -> Self {
            let directory = std::env::temp_dir().join(format!("oodi-scan-{}", Uuid::new_v4()));
            std::fs::create_dir(&directory).unwrap();
            let codex = directory.join("codex");
            // uutils' multicall cat (Ubuntu 26.04+) refuses to run as `codex`.
            let cat = ["/usr/bin/gnucat", "/bin/cat"]
                .into_iter()
                .find(|path| std::path::Path::new(path).exists())
                .unwrap();
            std::os::unix::fs::symlink(cat, &codex).unwrap();
            let mut shell = Command::new("/bin/sh")
                .args(["-c", script, "sh"])
                .arg(&codex)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            Self {
                stdin: shell.stdin.take().unwrap(),
                stdout: BufReader::new(shell.stdout.take().unwrap()),
                shell,
                directory,
                pane: Uuid::new_v4(),
            }
        }

        /// Sends a line and waits for one back.
        fn round_trip(&mut self) -> String {
            self.stdin.write_all(b"go\n").unwrap();
            let mut line = String::new();
            self.stdout.read_line(&mut line).unwrap();
            line.trim().to_string()
        }

        fn scan(&self) -> AgentScan {
            AgentScan::run(&[(self.pane, self.shell.id(), None)]).unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = self.shell.kill();
            let _ = self.shell.wait();
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    #[test]
    fn exec_changes_the_command_at_the_same_pid() {
        let mut fixture = Fixture::new("read l; echo shell; read l; exec \"$1\"");
        assert_eq!(fixture.round_trip(), "shell");
        assert!(fixture.scan().detected.is_empty());
        // Only the exec'd cat answers the second line.
        fixture.stdin.write_all(b"go\n").unwrap();
        assert_eq!(fixture.round_trip(), "go");
        let scan = fixture.scan();
        let [(pane, process, name)] = scan.detected.as_slice() else {
            panic!("{:?}", scan.detected);
        };
        assert_eq!((*pane, name.as_str()), (fixture.pane, "codex"));
        assert_eq!(process.pid, fixture.shell.id());
    }

    #[test]
    fn finds_nested_agents_and_tells_a_reused_pid_apart() {
        // The trailing `:` keeps each shell from exec'ing its last command.
        let mut fixture = Fixture::new("sh -c '\"$1\"; :' sh \"$1\"; :");
        assert_eq!(fixture.round_trip(), "go");
        let scan = fixture.scan();
        let [(_, process, _)] = scan.detected.as_slice() else {
            panic!("{:?}", scan.detected);
        };
        assert_ne!(process.pid, fixture.shell.id());
        assert!(scan.alive(*process));
        let reused = AgentProcess {
            start_time: process.start_time - 1,
            ..*process
        };
        assert!(!scan.alive(reused));
        // End the agent's input: it and both shells exit.
        fixture.stdin = {
            let mut other = Command::new("/bin/cat")
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            let stdin = other.stdin.take().unwrap();
            other.kill().unwrap();
            other.wait().unwrap();
            stdin
        };
        fixture.shell.wait().unwrap();
        let after = fixture.scan();
        assert!(after.detected.is_empty());
        assert!(!after.alive(*process));
    }

    /// Hooks can report a process outside the pane's tree.
    #[test]
    fn processes_outside_panes_are_alive_as_sysinfo_dates_them() {
        let pid = std::process::id();
        let id = sysinfo::Pid::from_u32(pid);
        let mut system = System::new().unwrap();
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[id]),
            true,
            ProcessRefreshKind::nothing(),
        );
        let start_time = system.process(id).unwrap().start_time();
        let scan = AgentScan::run(&[]).unwrap();
        assert!(scan.detected.is_empty());
        assert!(scan.alive(AgentProcess { pid, start_time }));
    }
}
