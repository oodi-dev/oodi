use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Level {
    Normal,
    Warning,
    Critical,
}

#[derive(Default)]
pub(super) struct Monitor {
    last_warning: Option<Instant>,
    last_critical: Option<Instant>,
}

impl Monitor {
    pub(super) fn sample(&mut self) -> Option<Level> {
        self.update(read(), Instant::now())
    }

    fn update(&mut self, level: Option<Level>, now: Instant) -> Option<Level> {
        match level {
            Some(Level::Critical) => self.last_critical = Some(now),
            Some(Level::Warning) => self.last_warning = Some(now),
            Some(Level::Normal) => {}
            None => {
                *self = Self::default();
                return None;
            }
        }

        let recent = |at| now.duration_since(at) <= Duration::from_secs(5);
        Some(if self.last_critical.is_some_and(recent) {
            Level::Critical
        } else if self.last_warning.is_some_and(recent) {
            Level::Warning
        } else {
            Level::Normal
        })
    }
}

#[cfg(target_os = "macos")]
fn read() -> Option<Level> {
    let mut value = 0i32;
    let mut size = std::mem::size_of_val(&value);
    // SAFETY: The name is NUL-terminated and size bounds the writable output.
    let result = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&raw mut value).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    mac_level((result == 0 && size == std::mem::size_of_val(&value)).then_some(value))
}

#[cfg(any(target_os = "macos", test))]
fn mac_level(value: Option<i32>) -> Option<Level> {
    match value? {
        1 => Some(Level::Normal),
        2 => Some(Level::Warning),
        4 => Some(Level::Critical),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn read() -> Option<Level> {
    psi_level(&std::fs::read_to_string("/proc/pressure/memory").ok()?)
}

#[cfg(any(target_os = "linux", test))]
fn psi_level(input: &str) -> Option<Level> {
    let mut fields = input
        .lines()
        .find_map(|line| line.strip_prefix("some "))?
        .split_whitespace();
    let stalled = fields
        .find_map(|field| field.strip_prefix("avg10="))?
        .parse::<f64>()
        .ok()?;
    match stalled {
        20.0..=100.0 => Some(Level::Critical),
        5.0..20.0 => Some(Level::Warning),
        0.0..5.0 => Some(Level::Normal),
        _ => None,
    }
}

#[cfg(windows)]
fn read() -> Option<Level> {
    use windows_sys::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    let mut info = PERFORMANCE_INFORMATION::default();
    // SAFETY: The buffer is writable and matches the supplied size.
    if unsafe {
        GetPerformanceInfo(
            &mut info,
            std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32,
        )
    } == 0
    {
        return None;
    }
    commit_level(info.CommitTotal, info.CommitLimit)
}

#[cfg(any(windows, test))]
fn commit_level(used: usize, limit: usize) -> Option<Level> {
    if limit == 0 || used > limit {
        return None;
    }
    Some(match used as u128 * 100 / limit as u128 {
        95.. => Level::Critical,
        85.. => Level::Warning,
        _ => Level::Normal,
    })
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn read() -> Option<Level> {
    None
}

#[cfg(test)]
mod tests {
    use super::{Level::*, *};

    #[test]
    fn exact_mac_values() {
        assert_eq!(mac_level(Some(1)), Some(Normal));
        assert_eq!(mac_level(Some(2)), Some(Warning));
        assert_eq!(mac_level(Some(4)), Some(Critical));
        for value in [None, Some(0), Some(3), Some(6), Some(8)] {
            assert_eq!(mac_level(value), None);
        }
    }

    #[test]
    fn linux_stalls() {
        for (value, expected) in [
            ("4.99", Normal),
            ("5", Warning),
            ("19.99", Warning),
            ("20", Critical),
            ("100", Critical),
        ] {
            assert_eq!(
                psi_level(&format!(
                    "some avg10={value} avg60=99 total=1\nfull avg10=0"
                )),
                Some(expected)
            );
        }
        for input in [
            "",
            "full avg10=90",
            "some avg60=90",
            "some avg10=NaN",
            "some avg10=-1",
            "some avg10=101",
        ] {
            assert_eq!(psi_level(input), None);
        }
    }

    #[test]
    fn windows_commit() {
        assert_eq!(commit_level(0, 0), None);
        assert_eq!(commit_level(101, 100), None);
        assert_eq!(commit_level(84, 100), Some(Normal));
        assert_eq!(commit_level(85, 100), Some(Warning));
        assert_eq!(commit_level(94, 100), Some(Warning));
        assert_eq!(commit_level(95, 100), Some(Critical));
    }

    #[test]
    fn warnings_during_a_critical_hold_still_count() {
        let mut monitor = Monitor::default();
        let start = Instant::now();
        let mut at =
            |seconds, level| monitor.update(Some(level), start + Duration::from_secs(seconds));
        assert_eq!(at(0, Critical), Some(Critical));
        for second in 1..=5 {
            assert_eq!(at(second, Warning), Some(Critical));
        }
        assert_eq!(at(6, Normal), Some(Warning));
        assert_eq!(at(7, Warning), Some(Warning));
        assert_eq!(at(12, Normal), Some(Warning));
        assert_eq!(at(13, Normal), Some(Normal));
    }

    #[test]
    fn only_sustained_drops_take_effect() {
        let mut monitor = Monitor::default();
        let start = Instant::now();
        let mut at = |seconds, level| monitor.update(level, start + Duration::from_secs(seconds));
        assert_eq!(at(0, Some(Normal)), Some(Normal));
        assert_eq!(at(1, Some(Warning)), Some(Warning));
        assert_eq!(at(2, Some(Normal)), Some(Warning));
        assert_eq!(at(3, Some(Critical)), Some(Critical));
        assert_eq!(at(4, Some(Warning)), Some(Critical));
        assert_eq!(at(8, Some(Normal)), Some(Critical));
        assert_eq!(at(9, Some(Warning)), Some(Warning));
        assert_eq!(at(10, None), None);
        assert_eq!(at(11, Some(Normal)), Some(Normal));
    }
}
