//! Shorter delays for browser test stacks' debug backends. Release builds and
//! Rust unit tests always wait the real ones.

use std::sync::LazyLock;
use std::time::Duration;

/// Whether `OODI_TEST_FAST_TIMERS=1` applies.
pub fn fast() -> bool {
    static FAST: LazyLock<bool> = LazyLock::new(|| {
        cfg!(all(debug_assertions, not(test)))
            && std::env::var("OODI_TEST_FAST_TIMERS").as_deref() == Ok("1")
    });
    *FAST
}

/// `real`, or `fast_millis` in a browser test stack.
pub fn delay(real: Duration, fast_millis: u64) -> Duration {
    if fast() {
        Duration::from_millis(fast_millis)
    } else {
        real
    }
}
