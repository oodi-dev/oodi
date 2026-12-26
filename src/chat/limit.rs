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
/// `resets in 2h 30m`: the first such instant after `now`. Without a zone,
/// the server's.
pub fn reset_of(message: &str, now: Timestamp) -> Option<u64> {
    let lower = message.to_lowercase().replace('’', "'");
    // Claude Code's `resets …`, Codex's `try again at …`.
    let start = ["resets ", "try again at "]
        .iter()
        .find_map(|marker| Some(lower.find(marker)? + marker.len()))?;
    let message = &lower;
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
    let mut tokens: Vec<String> = spec
        .split([' ', ','])
        .filter(|t| !t.is_empty() && !t.eq_ignore_ascii_case("at") && !t.eq_ignore_ascii_case("on"))
        .map(str::to_lowercase)
        .collect();
    if tokens.first().is_some_and(|t| t == "in") {
        return in_duration(&tokens[1..], now);
    }
    // `4:50 pm`: the meridiem joins its time.
    if tokens.len() >= 2 && matches!(tokens.last().map(String::as_str), Some("am" | "pm")) {
        let meridiem = tokens.pop()?;
        tokens.last_mut()?.push_str(&meridiem);
    }
    let (time, before) = tokens.split_last()?;
    let (hour, minute) = clock(time)?;
    let today = now.to_zoned_datetime(tz.clone()).date();
    let now = now.as_second();
    // The first instant after `now` at that time on `date`: both of a
    // repeated hour (summer time ending), and skipped ones moved forward.
    let at = |date: Date| -> Option<i64> {
        let ambiguous = tz.to_ambiguous_zoned_datetime(date.at(hour, minute, 0, 0));
        let times = match ambiguous.offset() {
            jiff::tz::AmbiguousOffset::Fold { .. } => {
                vec![ambiguous.clone().earlier().ok()?, ambiguous.later().ok()?]
            }
            _ => vec![ambiguous.compatible().ok()?],
        };
        times
            .into_iter()
            .map(|zoned| zoned.timestamp().as_second())
            .find(|at| *at > now)
    };
    // The first matching day, from today on.
    let first = |matches: &dyn Fn(Date) -> bool, days: usize| -> Option<i64> {
        let mut date = today.yesterday().ok()?;
        for _ in 0..days {
            if matches(date) {
                if let Some(time) = at(date) {
                    return Some(time);
                }
            }
            date = date.tomorrow().ok()?;
        }
        None
    };
    match before {
        [] => first(&|_| true, 3),
        [day] => {
            let weekday = weekday(day)?;
            first(&|date| date.weekday() == weekday, 9)
        }
        [a, b] | [a, b, _] => {
            let (month, day) = match (month(a), month(b)) {
                (Some(month), _) => (month, day_of(b)?),
                (_, Some(month)) => (month, day_of(a)?),
                _ => return None,
            };
            // The year given, else this year's or next year's (after New
            // Year's).
            let years = match before {
                [_, _, year] => vec![year.parse::<i16>().ok()?],
                _ => vec![today.year(), today.year() + 1],
            };
            years
                .into_iter()
                .filter_map(|year| Date::new(year, month, day).ok())
                .find_map(at)
        }
        _ => None,
    }
}

/// `4:50pm`, `4pm`, or `16:50`.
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

/// `15`, or `3rd` as Codex writes it.
fn day_of(token: &str) -> Option<i8> {
    let digits = token.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    digits.parse().ok()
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
        .map(|t| {
            t.to_zoned_datetime(TimeZone::system())
                .strftime("%H:%M")
                .to_string()
        })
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
        // Past it, even just: tomorrow's.
        for now in ["2026-12-12T15:55:00Z", "2026-12-12T16:30:00Z"] {
            assert_eq!(
                reset(message, now).as_deref(),
                Some("2026-12-13T15:50:00Z"),
                "{now}"
            );
        }
        // Summer time (UTC+2).
        assert_eq!(
            reset(message, "2026-07-01T08:00:00Z").as_deref(),
            Some("2026-07-01T14:50:00Z")
        );
        // Another zone, and a space before the meridiem.
        assert_eq!(
            reset("resets 9 AM (America/New_York)", "2026-12-12T13:00:00Z").as_deref(),
            Some("2026-12-12T14:00:00Z")
        );
        assert_eq!(
            reset("resets 4:50 pm (UTC)", "2026-12-12T13:00:00Z").as_deref(),
            Some("2026-12-12T16:50:00Z")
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
    fn a_skipped_hour_moves_forward_by_the_gap() {
        assert_eq!(
            reset("resets 2:30am (Europe/Zurich)", "2026-03-29T00:00:00Z").as_deref(),
            Some("2026-03-29T01:30:00Z")
        );
    }

    #[test]
    fn a_repeated_hour_takes_its_next_occurrence() {
        // Summer time ends in Zurich on 2026-10-25: 2:30am is 00:30Z, then
        // 01:30Z. After the first, the second.
        let message = "resets 2:30am (Europe/Zurich)";
        assert_eq!(
            reset(message, "2026-10-25T00:00:00Z").as_deref(),
            Some("2026-10-25T00:30:00Z")
        );
        assert_eq!(
            reset(message, "2026-10-25T00:45:00Z").as_deref(),
            Some("2026-10-25T01:30:00Z")
        );
        // A skipped time (summer time starting, 2026-03-29) moves forward.
        assert_eq!(
            reset(message, "2026-03-28T23:00:00Z").as_deref(),
            Some("2026-03-29T01:30:00Z")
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
        // Codex's, the same day and another, in the server's zone.
        let codex = |time: &str| {
            format!(
                "You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to \
                 purchase more credits or try again at {time}."
            )
        };
        let local = |text: &str| {
            jiff::civil::DateTime::strptime("%Y-%m-%d %H:%M", text)
                .unwrap()
                .to_zoned_datetime(TimeZone::system())
                .unwrap()
                .timestamp()
                .to_string()
        };
        let noon = local("2026-12-12 12:00");
        assert_eq!(
            reset(&codex("5:10 PM"), &noon),
            Some(local("2026-12-12 17:10"))
        );
        assert_eq!(
            reset(&codex("Jan 3rd, 2027 5:10 PM"), &noon),
            Some(local("2027-01-03 17:10"))
        );
        assert_eq!(reset("You've hit your usage limit", now), None);
        assert_eq!(reset("resets soon", now), None);
    }
}
