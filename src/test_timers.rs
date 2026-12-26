//! Shorter delays for tests' debug backends. Release builds and Rust unit tests
//! always wait the real ones.

use std::sync::LazyLock;
use std::time::Duration;

fn enabled(name: &str) -> bool {
    cfg!(all(debug_assertions, not(test))) && std::env::var(name).as_deref() == Ok("1")
}

/// Whether `OODI_TEST_FAST_TASKS=1` scales the task runner's delays, in browser
/// test stacks and `tests/restore.rs`.
pub fn fast_tasks() -> bool {
    static FAST: LazyLock<bool> = LazyLock::new(|| enabled("OODI_TEST_FAST_TASKS"));
    *FAST
}

/// Whether `OODI_TEST_FAST_TIMERS=1` shortens the rest, only in browser test stacks.
pub fn fast() -> bool {
    static FAST: LazyLock<bool> = LazyLock::new(|| enabled("OODI_TEST_FAST_TIMERS"));
    *FAST
}

/// Let a browser inspect the pause even if the reset has passed.
pub fn hold_limit_resumes() -> bool {
    fast()
        && std::env::var_os("OODI_FAKE_AGENTS").is_some_and(|dir| {
            std::path::Path::new(&dir)
                .join("hold-limit-resumes")
                .exists()
        })
}

/// `real`, or `fast_millis` in a browser test stack.
pub fn delay(real: Duration, fast_millis: u64) -> Duration {
    if fast() {
        Duration::from_millis(fast_millis)
    } else {
        real
    }
}
