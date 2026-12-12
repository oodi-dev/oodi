//! Subscription usage limits in agents' error messages, and when they reset.

use jiff::civil::{Date, Weekday};
use jiff::tz::TimeZone;
use jiff::Timestamp;

/// Whether an agent's error says a subscription usage limit was hit, as
/// Claude Code's `You've hit your 5-hour limit · resets 4:50pm (Europe/Zurich)`
/// does. Spend caps and usage credits don't reset by themselves soon.
pub fn is_usage_limit(message: &str) -> bool {
    let text = message.to_lowercase().replace('’', "'");
    let hit = text.contains("hit your") && text.contains("limit");
    let usage = text.contains("usage limit") || text.contains("quota will reset");
    let not = ["spend limit", "usage credits", "extra usage", "fast limit"];
    (hit || usage) && !not.iter().any(|n| text.contains(n))
}

/// When the limit a message names resets, in Unix seconds: `resets 4:50pm
/// (Europe/Zurich)`, `resets Dec 15, 4:50pm (…)`, `resets Mon 9am`, or
/// `resets in 2h 30m`, the next such time after `now`. Without a zone, the
/// server's.
pub fn reset_of(message: &str, now: Timestamp) -> Option<u64> {
    let lower = message.to_lowercase();
    let start = lower.find("resets ")? + "resets ".len();
    let rest = &message[start..];
    let (spec, zone) = match rest.find('(') {
        Some(open) => {
            let close = rest[open..].find(')')? + open;
            (&rest[..open], Some(rest[open + 1..close].trim()))
        }
        None => (rest, None),
    };
    let spec = spec
        .split(['·', '.', '\n'])
        .next()
        .unwrap_or_default()
        .trim();
    let tz = zone
        .and_then(|zone| TimeZone::get(zone).ok())
        .unwrap_or_else(TimeZone::system);
    let seconds = resolve(spec, now, tz)?;
    u64::try_from(seconds).ok()
}

fn resolve(spec: &str, now: Timestamp, tz: TimeZone) -> Option<i64> {
    let tokens: Vec<String> = spec
        .split([' ', ','])
        .filter(|t| !t.is_empty() && !t.eq_ignore_ascii_case("at") && !t.eq_ignore_ascii_case("on"))
        .map(str::to_lowercase)
        .collect();
    if tokens.first().is_some_and(|t| t == "in") {
        return in_duration(&tokens[1..], now);
    }
    let (time, before) = tokens.split_last()?;
    let (hour, minute) = clock(time)?;
    let today = now.to_zoned(tz.clone()).date();
    let at = |date: Date| -> Option<i64> {
        let zoned = date.at(hour, minute, 0, 0).to_zoned(tz.clone()).ok()?;
        Some(zoned.timestamp().as_second())
    };
    let now = now.as_second();
    match before {
        [] => {
            let first = at(today)?;
            // Minutes ago, it's the reset that just passed (the limit lifting
            // late), not tomorrow's.
            if first > now - 15 * 60 {
                Some(first)
            } else {
                at(today.tomorrow().ok()?)
            }
        }
        [day] => {
            let weekday = weekday(day)?;
            let mut date = today;
            for _ in 0..8 {
                if date.weekday() == weekday {
                    if let Some(time) = at(date).filter(|time| *time > now) {
                        return Some(time);
                    }
                }
                date = date.tomorrow().ok()?;
            }
            None
        }
        [a, b] => {
            let (month, day) = match (month(a), month(b)) {
                (Some(month), _) => (month, b.parse::<i8>().ok()?),
                (_, Some(month)) => (month, a.parse::<i8>().ok()?),
                _ => return None,
            };
            let this_year = Date::new(today.year(), month, day).ok().and_then(at)?;
            // A date earlier this year is next year's (after New Year's).
            if this_year > now - 24 * 60 * 60 {
                Some(this_year)
            } else {
                Date::new(today.year() + 1, month, day).ok().and_then(at)
            }
        }
        _ => None,
    }
}

/// `4:50pm`, `4pm`, `4:50 pm` (already joined), or `16:50`.
fn clock(token: &str) -> Option<(i8, i8)> {
    let (digits, meridiem) = if let Some(rest) = token.strip_suffix("am") {
        (rest, Some(false))
    } else if let Some(rest) = token.strip_suffix("pm") {
        (rest, Some(true))
    } else {
        (token, None)
    };
    let (hour, minute) = match digits.split_once(':') {
        Some((hour, minute)) => (hour.parse::<i8>().ok()?, minute.parse::<i8>().ok()?),
        None if meridiem.is_some() => (digits.parse::<i8>().ok()?, 0),
        None => return None,
    };
    if !(0..60).contains(&minute) {
        return None;
    }
    let hour = match meridiem {
        Some(pm) if (1..=12).contains(&hour) => hour % 12 + if pm { 12 } else { 0 },
        Some(_) => return None,
        None if (0..24).contains(&hour) => hour,
        None => return None,
    };
    Some((hour, minute))
}

fn month(token: &str) -> Option<i8> {
    const MONTHS: [&str; 12] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let index = MONTHS
        .iter()
        .position(|m| token.len() >= 3 && token.starts_with(m))?;
    Some(index as i8 + 1)
}

fn weekday(token: &str) -> Option<Weekday> {
    use Weekday::*;
    let days = [
        ("mon", Monday),
        ("tue", Tuesday),
        ("wed", Wednesday),
        ("thu", Thursday),
        ("fri", Friday),
        ("sat", Saturday),
        ("sun", Sunday),
    ];
    days.iter()
        .find(|(name, _)| token.len() >= 3 && token.starts_with(name))
        .map(|(_, day)| *day)
}

/// `2h 30m`, `45m`, `1d 2h`, `3 hours`.
fn in_duration(tokens: &[String], now: Timestamp) -> Option<i64> {
    let mut seconds = 0_i64;
    let mut pending: Option<i64> = None;
    for token in tokens {
        let split = token
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(token.len());
        let (number, unit) = token.split_at(split);
        let number = if number.is_empty() {
            pending.take()?
        } else {
            number.parse::<i64>().ok()?
        };
        let unit = match unit {
            "" => {
                pending = Some(number);
                continue;
            }
            u if u.starts_with('d') => 24 * 60 * 60,
            u if u.starts_with('h') => 60 * 60,
            u if u.starts_with('m') => 60,
            u if u.starts_with('s') => 1,
            _ => return None,
        };
        seconds += number * unit;
    }
    (seconds > 0).then(|| now.as_second() + seconds)
}

/// Seconds since the Unix epoch.
pub fn now_seconds() -> u64 {
    Timestamp::now().as_second().max(0) as u64
}

/// `at` as the server's local time of day, for agent statuses.
pub fn local_time(at: u64) -> String {
    Timestamp::from_second(at as i64)
        .map(|t| t.to_zoned(TimeZone::system()).strftime("%H:%M").to_string())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> Timestamp {
        text.parse().unwrap()
    }

    fn reset(message: &str, now: &str) -> Option<String> {
        reset_of(message, at(now)).map(|s| Timestamp::from_second(s as i64).unwrap().to_string())
    }

    #[test]
    fn recognizes_usage_limits() {
        assert!(is_usage_limit(
            "You've hit your 5-hour limit · resets 4:50pm (Europe/Zurich)"
        ));
        assert!(is_usage_limit(
            "You’ve hit your weekly limit · resets Dec 15, 9am"
        ));
        assert!(is_usage_limit("You've hit your usage limit"));
        assert!(is_usage_limit("Opus usage limit reached"));
        assert!(!is_usage_limit("You've hit your monthly spend limit"));
        assert!(!is_usage_limit("You're out of usage credits."));
        assert!(!is_usage_limit("There's an issue with the selected model"));
    }

    #[test]
    fn a_time_resolves_in_its_zone_to_the_next_occurrence() {
        let message = "You've hit your 5-hour limit · resets 4:50pm (Europe/Zurich)";
        // 14:00 in Zurich (CET, UTC+1).
        assert_eq!(
            reset(message, "2026-12-12T13:00:00Z").as_deref(),
            Some("2026-12-12T15:50:00Z")
        );
        // Well past it: tomorrow's.
        assert_eq!(
            reset(message, "2026-12-12T16:30:00Z").as_deref(),
            Some("2026-12-13T15:50:00Z")
        );
        // Just past it: the reset that passed, as a limit may lift late.
        assert_eq!(
            reset(message, "2026-12-12T15:55:00Z").as_deref(),
            Some("2026-12-12T15:50:00Z")
        );
        // Summer time (UTC+2).
        assert_eq!(
            reset(message, "2026-07-01T08:00:00Z").as_deref(),
            Some("2026-07-01T14:50:00Z")
        );
        // Another zone.
        assert_eq!(
            reset("resets 9am (America/New_York)", "2026-12-12T13:00:00Z").as_deref(),
            Some("2026-12-12T14:00:00Z")
        );
    }

    #[test]
    fn rolls_over_past_midnight() {
        // 23:30 in Zurich; a reset at 12:30am is tomorrow's.
        assert_eq!(
            reset("resets 12:30am (Europe/Zurich)", "2026-12-12T22:30:00Z").as_deref(),
            Some("2026-12-12T23:30:00Z")
        );
        // 00:10 the next day in Zurich, though still the 12th in UTC.
        assert_eq!(
            reset("resets 1am (Europe/Zurich)", "2026-12-12T23:10:00Z").as_deref(),
            Some("2026-12-13T00:00:00Z")
        );
    }

    #[test]
    fn dates_weekdays_and_durations() {
        let now = "2026-12-12T13:00:00Z"; // a Saturday
        assert_eq!(
            reset(
                "You've hit your weekly limit · resets Dec 15, 4:50pm (Europe/Zurich)",
                now
            )
            .as_deref(),
            Some("2026-12-15T15:50:00Z")
        );
        assert_eq!(
            reset("resets Dec 15 at 4pm (UTC)", now).as_deref(),
            Some("2026-12-15T16:00:00Z")
        );
        // After New Year's.
        assert_eq!(
            reset("resets Jan 2, 9am (UTC)", now).as_deref(),
            Some("2027-01-02T09:00:00Z")
        );
        assert_eq!(
            reset("resets Mon 9am (UTC)", now).as_deref(),
            Some("2026-12-14T09:00:00Z")
        );
        assert_eq!(
            reset("resets in 2h 30m", now).as_deref(),
            Some("2026-12-12T15:30:00Z")
        );
        assert_eq!(
            reset("resets 16:05 (UTC)", now).as_deref(),
            Some("2026-12-12T16:05:00Z")
        );
        assert_eq!(reset("You've hit your usage limit", now), None);
        assert_eq!(reset("resets soon", now), None);
    }
}
