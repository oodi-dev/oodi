//! Recognizes the `oodi task report` command that ends a task step, which
//! drivers approve without asking. Anything a shell might read differently
//! isn't recognized, and stays with the user.

use std::path::Path;

use crate::tasks::cli::{parse_report, ReportCommand};

const NAMES: [&str; 3] = ["oodi", "\"$OODI_BIN\"", "\"${OODI_BIN:-oodi}\""];

/// Whether `command` only reports on `step`: one simple command of literal
/// words, with at most a heredoc whose quoted delimiter makes its body data.
pub fn reports(command: &str, step: usize) -> bool {
    parse(command).is_some_and(|report| {
        let (ReportCommand::Done { step: named, .. } | ReportCommand::Findings { step: named, .. }) =
            report;
        named.is_none_or(|named| named == step)
    })
}

fn parse(command: &str) -> Option<ReportCommand> {
    let command = command.trim_start_matches(blank);
    let args = NAMES
        .iter()
        .find_map(|name| command.strip_prefix(name))
        .filter(|args| args.starts_with([' ', '\t']))?;
    let (words, rest) = words(args)?;
    if !rest.chars().all(blank) && !only_heredoc(rest) {
        return None;
    }
    match words.as_slice() {
        [task, report, args @ ..] if task == "task" && report == "report" => parse_report(args),
        _ => None,
    }
}

/// The script of Codex's `/bin/zsh -lc 'script'`, whose words it joined with
/// shell quoting.
pub fn shell_script(command: &str) -> Option<String> {
    let user = std::env::var("SHELL").ok();
    let (words, rest) = words(command)?;
    let [shell, flag, script] = <[String; 3]>::try_from(words).ok()?;
    let path = Path::new(&shell);
    let known = ["sh", "bash", "zsh"].iter().any(|name| {
        path.file_name().is_some_and(|file| file == *name)
            && (user.as_ref() == Some(&shell)
                || [Path::new("/bin"), Path::new("/usr/bin")]
                    .iter()
                    .any(|dir| path == dir.join(name)))
    });
    (known && matches!(flag.as_str(), "-lc" | "-c") && rest.is_empty()).then_some(script)
}

fn blank(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n')
}

/// The literal words up to a line's end or a `<`, and the rest from there.
/// None if a word has syntax or an expansion.
fn words(text: &str) -> Option<(Vec<String>, &str)> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut chars = text.char_indices();
    while let Some((at, c)) = chars.next() {
        match c {
            ' ' | '\t' => words.extend(word.take()),
            // A number right before `<` would be a file descriptor.
            '<' if word.is_some() => return None,
            '\n' | '<' => {
                words.extend(word.take());
                return Some((words, &text[at..]));
            }
            '\'' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()?.1 {
                        // fish takes `\'` as an escaped quote.
                        '\'' if word.ends_with('\\') => return None,
                        '\'' => break,
                        c => word.push(c),
                    }
                }
            }
            '"' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()?.1 {
                        '"' => break,
                        '$' | '`' => return None,
                        '\\' => match chars.next()?.1 {
                            '\n' => return None,
                            c @ ('$' | '`' | '"' | '\\') => word.push(c),
                            c => word.extend(['\\', c]),
                        },
                        c => word.push(c),
                    }
                }
            }
            // zsh expands a leading `=`, even after empty quotes.
            '=' if word.as_ref().is_none_or(String::is_empty) => return None,
            c if c.is_ascii_alphanumeric() || "-_./:,+@=".contains(c) => {
                word.get_or_insert_default().push(c);
            }
            _ => return None,
        }
    }
    words.extend(word);
    Some((words, ""))
}

/// `<<'EOF'`, its body and its terminator, with nothing after them.
fn only_heredoc(text: &str) -> bool {
    let body = || {
        let text = text.strip_prefix("<<")?.trim_start_matches([' ', '\t']);
        let quote = text.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
        let (delimiter, text) = text[1..].split_once(quote)?;
        let literal = |c: char| c.is_ascii_alphanumeric() || c == '_';
        if delimiter.is_empty() || !delimiter.chars().all(literal) {
            return None;
        }
        let (line, body) = text.split_once('\n')?;
        line.chars().all(blank).then_some((delimiter, body))
    };
    let Some((delimiter, body)) = body() else {
        return false;
    };
    let mut lines = body.split('\n');
    lines.any(|line| line == delimiter) && lines.all(|line| line.chars().all(blank))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: &str = "1. `src/a.rs`: costs $5, \"quoted\", it's $(odd) && <b> | c > d\n\n  EOF";

    #[test]
    fn accepts_reports_on_their_own() {
        for command in [
            format!("oodi task report findings --step 2 <<'EOF'\n{BODY}\nEOF"),
            format!("oodi task report done <<'EOF'\n{BODY}\nEOF\n"),
            format!("\"${{OODI_BIN:-oodi}}\" task report findings --step 2 <<'EOF'\n{BODY}\nEOF"),
            format!("\"$OODI_BIN\" task report done --step=2 << \"END_1\"\n{BODY}\nEND_1\n\n"),
            "oodi task report findings --summary \"Two \\\"bad\\\" \\$ things; here\"".into(),
            "oodi task report findings - --summary 'One & two' --step 2 <<'EOF'\nx\nEOF".into(),
            "oodi task report done 'It works: $(not run) `nor this`'".into(),
            "  oodi  task report done Done.\n".into(),
        ] {
            assert!(reports(&command, 2), "{command}");
        }
    }

    #[test]
    fn leaves_anything_else_to_the_user() {
        let report = "oodi task report done --step 2 <<'EOF'\nx\nEOF";
        for command in [
            // Chaining, pipes, and text after the terminator.
            format!("git status --short && {report}"),
            format!("cd /tmp\n{report}"),
            format!("{report}\nrm -rf x"),
            format!("{report}\nEOF"),
            format!("{report} "),
            "oodi task report done x && rm x".into(),
            "oodi task report done x; rm x".into(),
            "oodi task report done x;rm".into(),
            "oodi task report done x & rm x".into(),
            "oodi task report done x\nrm x".into(),
            "oodi task report done x\r\nrm x".into(),
            "oodi task report done x\n\u{a0}".into(),
            "oodi task report done x | sh".into(),
            "cat x | oodi task report done".into(),
            "oodi task report done <<'EOF' && rm x\ny\nEOF".into(),
            "oodi task report done <<'EOF' | sh\ny\nEOF".into(),
            "(oodi task report done x)".into(),
            // Substitution and expansion.
            "oodi task report done \"$(cat x)\"".into(),
            "oodi task report done \"`cat x`\"".into(),
            "oodi task report done $(cat x)".into(),
            "oodi task report done `cat x`".into(),
            "oodi task report done <(cat x)".into(),
            "oodi task report done \"$HOME\"".into(),
            "oodi task report done $HOME".into(),
            "oodi task report done $'x'".into(),
            "oodi task report done *".into(),
            "oodi task report done ~".into(),
            "oodi task report done {a,b}".into(),
            "oodi task report done =ls".into(),
            "oodi task report done \"\"=ls".into(),
            "oodi task report done a\\ b".into(),
            "oodi task report done x # y".into(),
            "oodi task report findings --summary 'a\\' 'b; rm x #'".into(),
            // Heredocs whose body isn't plain data.
            "oodi task report done <<EOF\n$(cat x)\nEOF".into(),
            "oodi task report done <<\\EOF\nx\nEOF".into(),
            "oodi task report done <<-'EOF'\nx\nEOF".into(),
            "oodi task report done <<$'EOF'\nx\nEOF".into(),
            "oodi task report done <<'EOF'\nx".into(),
            "oodi task report done <<'EOF'\nx\nEOF\ny\nEOF".into(),
            "oodi task report done <<'EOF' <<'END'\nx\nEOF\ny\nEND".into(),
            "oodi task report done <<<'x'".into(),
            // Other redirections.
            "oodi task report done < x".into(),
            "oodi task report done x > y".into(),
            "oodi task report done x 2>&1".into(),
            "oodi task report done 2<<'EOF'\nx\nEOF".into(),
            "oodi task report done <<'EOF' > y\nx\nEOF".into(),
            // Another step.
            "oodi task report done --step 1 x".into(),
            "oodi task report done --step=3 <<'EOF'\nx\nEOF".into(),
            // Other programs, commands, and options.
            "OODI_PANE_ID=x oodi task report done x".into(),
            "env oodi task report done x".into(),
            "sudo oodi task report done x".into(),
            "./oodi task report done x".into(),
            "$OODI_BIN task report done x".into(),
            "\"${OODI_BIN:-sh}\" task report done x".into(),
            "oodi-dev task report done x".into(),
            "oodi task cancel 2".into(),
            "oodi task reports done x".into(),
            "oodi task report".into(),
            "oodi task report help".into(),
            "oodi task report done --help".into(),
            "oodi --profile dev task report done x".into(),
            "oodi task report done --profile dev x".into(),
            "oodi task report done --summary x".into(),
            "oodi task report done --step x".into(),
            "oodi task report done --step 2 --step 2 x".into(),
            "oodi task report done x y".into(),
            "oodi task report done 'x".into(),
            String::new(),
        ] {
            assert!(!reports(&command, 2), "{command}");
        }
    }

    #[test]
    fn unwraps_only_a_known_shell() {
        for (command, script) in [
            ("/bin/zsh -lc 'a && b'", "a && b"),
            ("/usr/bin/bash -c \"it's\"'$x'", "it's$x"),
            ("/bin/sh -lc a", "a"),
        ] {
            assert_eq!(shell_script(command).as_deref(), Some(script));
        }
        for command in [
            "oodi task report done x",
            "zsh -lc 'a'",
            "/work/zsh -lc 'a'",
            "/bin/zsh -ic 'a'",
            "/bin/zsh -lc 'a' b",
            "/bin/zsh -lc 'a' && b",
            "/bin/zsh -lc 'a'\nb",
            "/bin/zsh -lc \"$x\"",
            "/bin/python -c 'a'",
        ] {
            assert_eq!(shell_script(command), None, "{command}");
        }
    }
}
