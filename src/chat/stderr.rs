//! The end of an agent's stderr, for saying why it exited. It is saved and
//! sent to browsers, so anything that looks like a credential is left out.

use std::collections::VecDeque;
use std::sync::LazyLock;

use regex::{Captures, Regex};

const MAX_LINES: usize = 8;
const MAX_LINE: usize = 300;
const HIDDEN: &str = "[hidden]";

static ESCAPES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])").unwrap()
});
/// `Bearer x`, `api_key=x`, `"token": "x"`: the name stays.
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)((?:\bauthorization|\bcookie)["']?\s*[:=]\s*|\b(?:bearer|basic)\s+|[\w-]*(?:key|token|secret|passw(?:or)?d|credentials?)["']?\s*[:=]\s*["']?)(\S.*)"#,
    )
    .unwrap()
});
static USERINFO: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"://[^/\s@]+@").unwrap());
static KNOWN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z]|xai|AKIA|AIza)[-_A-Za-z0-9]{8,}")
        .unwrap()
});
static OPAQUE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_+=-]{24,}").unwrap());

#[derive(Default)]
pub struct Tail {
    lines: VecDeque<String>,
    /// Values of the environment's secrets, which match exactly.
    secrets: Vec<String>,
}

impl Tail {
    pub fn from_env() -> Self {
        let secrets = std::env::vars_os()
            .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)))
            .filter(|(name, value)| secret_name(name) && value.len() >= 6)
            .map(|(_, value)| value)
            .collect();
        Self {
            lines: VecDeque::new(),
            secrets,
        }
    }

    pub fn push(&mut self, line: &str) {
        let line = ESCAPES.replace_all(line, "");
        let line: String = line
            .chars()
            .map(|c| if c == '\t' { ' ' } else { c })
            .filter(|c| !c.is_control() && !bidi(*c))
            .collect();
        let mut line = self.redact(line.trim_end());
        if line.trim().is_empty() {
            return;
        }
        if let Some((end, _)) = line.char_indices().nth(MAX_LINE) {
            line.truncate(end);
            line.push('…');
        }
        if self.lines.len() == MAX_LINES {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }

    pub fn text(&self) -> Option<String> {
        (!self.lines.is_empty()).then(|| {
            self.lines
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join("\n")
        })
    }

    fn redact(&self, line: &str) -> String {
        let mut line = line.to_owned();
        for secret in &self.secrets {
            line = line.replace(secret, HIDDEN);
        }
        let line = NAMED.replace_all(&line, |found: &Captures| format!("{}{HIDDEN}", &found[1]));
        let line = USERINFO.replace_all(&line, format!("://{HIDDEN}@"));
        let line = KNOWN.replace_all(&line, HIDDEN);
        OPAQUE
            .replace_all(&line, |found: &Captures| {
                let word = &found[0];
                let mixed = word.contains(|c: char| c.is_ascii_digit())
                    && word.contains(|c: char| c.is_ascii_alphabetic());
                // Session ids help, and aren't secret.
                let session = word.len() == 36 && uuid::Uuid::parse_str(word).is_ok();
                if mixed && !session {
                    HIDDEN.to_owned()
                } else {
                    word.to_owned()
                }
            })
            .into_owned()
    }
}

/// `text`'s end, as `Tail` keeps it.
pub fn end_of(text: &str) -> Option<String> {
    let mut tail = Tail::from_env();
    text.lines().for_each(|line| tail.push(line));
    tail.text()
}

fn secret_name(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    ["KEY", "TOKEN", "SECRET", "PASSW", "CREDENTIAL", "AUTH"]
        .iter()
        .any(|part| name.contains(part))
        // Paths and switches, whose values are plain words.
        && !["_FILE", "_PATH", "_DIR", "_SOCK"]
            .iter()
            .any(|end| name.ends_with(end))
}

/// Characters that reorder the text around them.
fn bidi(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_bounded_end_without_control_characters() {
        let mut tail = Tail::default();
        assert_eq!(tail.text(), None);
        for i in 0..20 {
            tail.push(&format!("line {i}"));
        }
        tail.push("");
        tail.push("\x1b[31mNo conversation\x1b[0m found\x07\u{202e}");
        tail.push(&"é ".repeat(MAX_LINE));
        let text = tail.text().unwrap();
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines.len(), MAX_LINES);
        assert_eq!(lines[0], "line 14");
        assert_eq!(lines[6], "No conversation found");
        assert_eq!(lines[7].chars().count(), MAX_LINE + 1);
    }

    #[test]
    fn hides_credentials() {
        let mut tail = Tail {
            secrets: vec!["hunter2!".into()],
            ..Tail::default()
        };
        let cases = [
            ("login as hunter2! failed", "login as [hidden] failed"),
            ("Invalid API key: sk-ant-abc", "Invalid API key: [hidden]"),
            (
                "bad key sk-ant-api03-xyz987 given",
                "bad key [hidden] given",
            ),
            ("Authorization: Bearer abc", "Authorization: [hidden]"),
            (r#"{"access_token":"abc"}"#, r#"{"access_token":"[hidden]"#),
            ("ANTHROPIC_API_KEY=abc", "ANTHROPIC_API_KEY=[hidden]"),
            ("get https://me:pw@host/x", "get https://[hidden]@host/x"),
            ("got 9f8e7d6c5b4a39281706f5e4d3c2b1a0", "got [hidden]"),
            (
                "No session 0e3f1a2b-0000-4000-8000-000000000001",
                "No session 0e3f1a2b-0000-4000-8000-000000000001",
            ),
            (
                "Error: Cannot find module '/usr/lib/node_modules/x/cli.js'",
                "Error: Cannot find module '/usr/lib/node_modules/x/cli.js'",
            ),
        ];
        for (line, shown) in cases {
            tail.lines.clear();
            tail.push(line);
            assert_eq!(tail.text().as_deref(), Some(shown));
        }
        assert!(secret_name("GH_TOKEN") && secret_name("OPENAI_API_KEY"));
        assert!(!secret_name("SSH_AUTH_SOCK") && !secret_name("HOME"));
    }
}
