/// Parse JSON with comments and trailing commas.
pub fn parse<T: serde::de::DeserializeOwned>(text: &str) -> serde_json::Result<T> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    // Drop comments.
    let mut plain = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    while let Some(c) = chars.next() {
        if in_string {
            plain.push(c);
            match c {
                '\\' => plain.extend(chars.next()),
                '"' => in_string = false,
                _ => {}
            }
            continue;
        }
        match (c, chars.peek()) {
            ('/', Some('/')) => while chars.next_if(|&c| c != '\n').is_some() {},
            ('/', Some('*')) => {
                chars.next();
                let mut last = ' ';
                for c in chars.by_ref() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
                plain.push(' ');
            }
            _ => {
                in_string = c == '"';
                plain.push(c);
            }
        }
    }
    // Drop trailing commas.
    let mut json = String::with_capacity(plain.len());
    let mut in_string = false;
    let mut escaped = false;
    for (i, c) in plain.char_indices() {
        if in_string {
            in_string = escaped || c != '"';
            escaped = !escaped && c == '\\';
        } else if c == '"' {
            in_string = true;
        } else if c == ',' && plain[i + 1..].trim_start().starts_with(['}', ']']) {
            continue;
        }
        json.push(c);
    }
    serde_json::from_str(&json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_settings_with_comments_and_trailing_commas() {
        let value = parse::<serde_json::Value>(
            "\u{feff}{\n  // line\n  \"a\": \"//not a comment\", /* block */\n  \"b\": [1, 2,],\n  \"c\": \"q\\\",\",\n}\n",
        )
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({ "a": "//not a comment", "b": [1, 2], "c": "q\"," })
        );
        assert!(parse::<serde_json::Value>("{\"a\": }").is_err());
    }
}
