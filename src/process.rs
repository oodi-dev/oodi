//! Process groups, names, and working directories across platforms.
//!
//! Windows has no process groups: a pane's "group" is the shell's child that
//! runs a process (or the shell itself), and its foreground group is the
//! shell's newest child.

pub type Pid = i32;

/// Direct children (shell pid, child pid), including background and suspended jobs.
pub fn shell_children(shells: &[u32]) -> Option<Vec<(u32, u32)>> {
    if shells.is_empty() {
        return Some(Vec::new());
    }
    #[cfg(target_os = "macos")]
    let processes = list()?;
    #[cfg(target_os = "macos")]
    let pairs = processes
        .into_iter()
        .filter_map(|(pid, parent, _)| Some((parent?, pid)));
    #[cfg(not(target_os = "macos"))]
    let system = {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
        let mut system = System::new().ok()?;
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().without_tasks(),
        );
        if system.processes().is_empty() {
            return None;
        }
        system
    };
    #[cfg(not(target_os = "macos"))]
    let pairs = system
        .processes()
        .values()
        .filter_map(|p| Some((p.parent()?.as_u32(), p.pid().as_u32())));
    let mut children: Vec<_> = pairs
        .filter(|(parent, _)| shells.contains(parent))
        .collect();
    children.sort_unstable();
    Some(children)
}

#[cfg(all(test, unix))]
pub fn have_children(shells: &[u32]) -> bool {
    shell_children(shells).is_none_or(|children| !children.is_empty())
}

#[cfg(target_os = "linux")]
#[test]
fn threads_are_not_shell_children() {
    // Other tests may spawn real children, so run this check in isolation.
    const CHILD: &str = "OODI_TEST_SHELL_THREADS";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "process::threads_are_not_shell_children"])
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    std::thread::spawn(|| assert!(!have_children(&[std::process::id()])))
        .join()
        .unwrap();
}

/// Process group of `pid`.
#[cfg(unix)]
pub fn group(pid: Pid) -> Option<Pid> {
    match unsafe { libc::getpgid(pid) } {
        group if group > 0 => Some(group),
        _ => None,
    }
}

/// Name of `pid`'s executable.
#[cfg(target_os = "linux")]
pub fn name(pid: Pid) -> Option<String> {
    let name = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    Some(name.trim_end().to_string())
}

#[cfg(target_os = "macos")]
pub fn name(pid: Pid) -> Option<String> {
    let mut name = [0u8; 64];
    let len = unsafe { libc::proc_name(pid, name.as_mut_ptr().cast(), name.len() as u32) };
    (len > 0).then(|| String::from_utf8_lossy(&name[..len as usize]).into_owned())
}

/// Working directory of `pid`.
#[cfg(target_os = "linux")]
pub fn cwd(pid: Pid) -> Option<std::path::PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

#[cfg(target_os = "macos")]
pub fn cwd(pid: Pid) -> Option<std::path::PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info) as libc::c_int;
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            (&raw mut info).cast(),
            size,
        )
    };
    if read != size {
        return None;
    }
    let path: Vec<u8> = info
        .pvi_cdir
        .vip_path
        .as_flattened()
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    (!path.is_empty()).then(|| std::ffi::OsString::from_vec(path).into())
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
pub fn name(_pid: Pid) -> Option<String> {
    None
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
pub fn cwd(_pid: Pid) -> Option<std::path::PathBuf> {
    None
}

/// PID, parent and start time in seconds of every process. As in sysinfo,
/// one whose details are off limits has no parent and starts at 0.
#[cfg(target_os = "macos")]
pub fn list() -> Option<Vec<(u32, Option<u32>, u64)>> {
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    // Spare room for processes started since the count.
    let mut pids: Vec<Pid> = vec![0; usize::try_from(count).ok()? + 256];
    let size = std::mem::size_of_val(pids.as_slice()) as libc::c_int;
    let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), size) };
    pids.truncate(usize::try_from(count).ok().filter(|&count| count > 0)?);
    let list = pids.into_iter().filter_map(|pid| {
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of_val(&info) as libc::c_int;
        let read = unsafe {
            libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size)
        };
        if read == size {
            let parent = Some(info.pbi_ppid).filter(|&parent| parent != 0);
            return Some((pid as u32, parent, info.pbi_start_tvsec));
        }
        let mut path = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let read = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
        (read > 0).then_some((pid as u32, None, 0))
    });
    Some(list.collect())
}

/// Process group of `pid`: its ancestor (or itself) whose parent is a shell
/// this server started, else the shell itself.
#[cfg(windows)]
pub fn group(pid: Pid) -> Option<Pid> {
    let server = std::process::id() as Pid;
    let parents = windows::parents();
    let mut current = pid;
    for _ in 0..64 {
        let parent = *parents.get(&current)?;
        if parent == server {
            return Some(current);
        }
        if parents.get(&parent) == Some(&server) {
            return Some(current);
        }
        current = parent;
    }
    None
}

/// Foreground process group of the terminal whose shell is `shell`.
#[cfg(windows)]
pub fn foreground(shell: Pid) -> Option<Pid> {
    let children: Vec<Pid> = windows::parents()
        .into_iter()
        .filter(|&(_, parent)| parent == shell)
        .map(|(pid, _)| pid)
        .collect();
    children
        .into_iter()
        .filter_map(|pid| Some((windows::start_time(pid)?, pid)))
        .max()
        .map(|(_, pid)| pid)
        .or(Some(shell))
}

/// Name of `pid`'s executable, without `.exe`.
#[cfg(windows)]
pub fn name(pid: Pid) -> Option<String> {
    let name = windows::name(pid)?;
    Some(
        std::path::Path::new(&name)
            .file_stem()?
            .to_string_lossy()
            .into_owned(),
    )
}

/// Whether process group `group` still has a member.
#[cfg(unix)]
pub fn group_alive(group: Pid) -> bool {
    let sent = unsafe { libc::kill(-group, 0) } == 0;
    sent || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// Whether `group`, a process on Windows, still runs.
#[cfg(windows)]
pub fn group_alive(group: Pid) -> bool {
    windows::running(group)
}

/// Raise the soft open-file limit to the hard one: each pane holds several
/// descriptors, and launchd starts services at 256.
#[cfg(unix)]
pub fn raise_fd_limit() {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return;
    }
    let target = limit.rlim_max;
    // macOS rejects a soft limit above kern.maxfilesperproc.
    #[cfg(target_os = "macos")]
    let target = {
        let mut max: libc::c_int = 0;
        let mut len = std::mem::size_of::<libc::c_int>();
        let found = unsafe {
            libc::sysctlbyname(
                c"kern.maxfilesperproc".as_ptr(),
                (&mut max as *mut libc::c_int).cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        } == 0;
        if found && max > 0 {
            target.min(max as libc::rlim_t)
        } else {
            target
        }
    };
    if target <= limit.rlim_cur {
        return;
    }
    let previous = limit.rlim_cur;
    limit.rlim_cur = target;
    if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) } != 0 {
        tracing::warn!(
            "could not raise the open-file limit from {previous}: {}",
            std::io::Error::last_os_error()
        );
    }
}

/// Block until `pid` exits; returns at once if it can't be watched.
#[cfg(windows)]
pub fn wait_exit(pid: Pid) {
    windows::wait_exit(pid);
}

#[cfg(windows)]
mod windows {
    use super::Pid;
    use std::collections::HashMap;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, FILETIME, INVALID_HANDLE_VALUE,
        WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, WaitForSingleObject, INFINITE,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    };

    /// Calls `f` with every running process.
    fn each_process(mut f: impl FnMut(&PROCESSENTRY32W)) {
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut ok = Process32FirstW(snapshot, &mut entry);
            while ok != 0 {
                f(&entry);
                ok = Process32NextW(snapshot, &mut entry);
            }
            CloseHandle(snapshot);
        }
    }

    /// Parent of every running process.
    pub fn parents() -> HashMap<Pid, Pid> {
        let mut parents = HashMap::new();
        each_process(|entry| {
            parents.insert(entry.th32ProcessID as Pid, entry.th32ParentProcessID as Pid);
        });
        parents
    }

    pub fn name(pid: Pid) -> Option<String> {
        let mut name = None;
        each_process(|entry| {
            if entry.th32ProcessID as Pid == pid {
                let exe = &entry.szExeFile;
                let len = exe.iter().position(|&c| c == 0).unwrap_or(exe.len());
                name = Some(String::from_utf16_lossy(&exe[..len]));
            }
        });
        name
    }

    pub fn wait_exit(pid: Pid) {
        unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid as u32);
            if !handle.is_null() {
                WaitForSingleObject(handle, INFINITE);
                CloseHandle(handle);
            }
        }
    }

    pub fn running(pid: Pid) -> bool {
        unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid as u32);
            if handle.is_null() {
                // A protected process exists, like EPERM on Unix.
                return GetLastError() == ERROR_ACCESS_DENIED;
            }
            let running = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
            CloseHandle(handle);
            running
        }
    }

    pub fn start_time(pid: Pid) -> Option<u64> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32);
            if handle.is_null() {
                return None;
            }
            let zero = FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            };
            let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
            let ok = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
            CloseHandle(handle);
            (ok != 0)
                .then_some((created.dwHighDateTime as u64) << 32 | created.dwLowDateTime as u64)
        }
    }
}
