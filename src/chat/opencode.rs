//! OpenCode has no ask or accept-edits flag. Add defaults only where the user
//! hasn't set a policy. Later matching rules win, even over a deny.

use std::process::Stdio;

use tokio::process::Command;

use super::drivers::Permissions;

// Preserve JSON object order when forwarding inline config and pattern rules.
use serde_yaml::Value;

/// --cwd belongs to ACP. A terminal starts in the pane's worktree.
pub(crate) fn terminal_args(configured: &[String]) -> Vec<String> {
    let mut args = configured.iter().peekable();
    let mut terminal = Vec::new();
    while let Some(arg) = args.next() {
        if arg == "--cwd" {
            args.next_if(|next| !next.starts_with('-'));
        } else if !arg.starts_with("--cwd=") {
            terminal.push(arg.clone());
        }
    }
    terminal
}

pub(crate) async fn configure(
    command: &mut Command,
    permissions: Permissions,
    add_dirs: &[String],
) -> Result<(), String> {
    let mut probe = Command::new(command.as_std().get_program());
    probe
        .args(["debug", "config"])
        .env("OODI_CHAT_HOST", "1")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    // ACP uses session/new's pane directory even when its server gets --cwd.
    if command.as_std().get_args().any(|arg| arg == "--pure") {
        probe.arg("--pure");
    }
    if let Ok(inherited) = std::env::var("OPENCODE_PERMISSION") {
        let normalized = normalize(&inherited);
        for child in [&mut probe, &mut *command] {
            if let Some(value) = &normalized {
                child.env("OPENCODE_PERMISSION", value);
            } else {
                child.env_remove("OPENCODE_PERMISSION");
            }
        }
    }

    // The output can contain credentials. Never log it or forward it to ACP.
    let output = tokio::time::timeout(std::time::Duration::from_secs(15), probe.output())
        .await
        .map_err(|_| "OpenCode config timed out")?
        .map_err(|e| format!("cannot read OpenCode config: {e}"))?;
    if !output.status.success() {
        return Err("opencode debug config failed".into());
    }
    let config: Value =
        serde_json::from_slice(&output.stdout).map_err(|_| "cannot parse OpenCode config")?;
    // The launcher may already have enabled telemetry for this child.
    let inherited = command
        .as_std()
        .get_envs()
        .find(|(key, _)| *key == "OPENCODE_CONFIG_CONTENT")
        .and_then(|(_, value)| value?.to_str().map(String::from))
        .or_else(|| std::env::var("OPENCODE_CONFIG_CONTENT").ok())
        .unwrap_or_default();
    let content = defaults(permissions, &config, &inherited, add_dirs)?;
    command.env("OPENCODE_CONFIG_CONTENT", content);
    Ok(())
}

fn normalize(inherited: &str) -> Option<String> {
    match serde_json::from_str::<serde_json::Value>(inherited) {
        Ok(serde_json::Value::Object(_)) => Some(inherited.into()),
        Ok(serde_json::Value::String(action))
            if matches!(action.as_str(), "ask" | "deny" | "allow") =>
        {
            Some(serde_json::json!({"*":action}).to_string())
        }
        _ => {
            tracing::debug!("ignoring invalid OPENCODE_PERMISSION");
            None
        }
    }
}

// Permission names themselves can be patterns. Adding a later exact rule
// would take precedence even over a matching denial.
fn matches_wildcard(rules: &Value, action: &str) -> bool {
    rules.as_mapping().is_some_and(|rules| {
        rules.keys().filter_map(Value::as_str).any(|key| {
            if !key.contains(['*', '?']) {
                return false;
            }
            let pattern = regex::escape(key).replace(r"\*", ".*").replace(r"\?", ".");
            regex::Regex::new(&format!("^{pattern}$")).map_or(true, |re| re.is_match(action))
        })
    })
}

fn defaults(
    permissions: Permissions,
    config: &Value,
    inherited: &str,
    add_dirs: &[String],
) -> Result<String, String> {
    let mut inline: Value = if inherited.trim().is_empty() {
        Value::Mapping(Default::default())
    } else {
        crate::jsonc::parse(inherited).map_err(|_| "cannot parse OPENCODE_CONFIG_CONTENT")?
    };
    if !inline.is_mapping() {
        return Err("expected an object in OPENCODE_CONFIG_CONTENT".into());
    }
    // OpenCode matches <directory>/* recursively. Never turn a path into a broader glob.
    let mut directories = serde_yaml::Mapping::new();
    for dir in add_dirs {
        let path = std::path::Path::new(dir);
        if path.is_absolute() && path.parent().is_some() && !dir.contains(['*', '?']) {
            directories.insert(
                path.join("*").to_string_lossy().into_owned().into(),
                "allow".into(),
            );
        }
    }
    // A global edit rule would also enable edits in plan and explore.
    for agent in ["build", "general", "plan", "explore"] {
        let local = &config["agent"][agent]["permission"];
        for action in ["external_directory", "bash", "edit"] {
            if action == "edit"
                && (permissions == Permissions::AcceptEdits || matches!(agent, "plan" | "explore"))
            {
                continue;
            }
            if !local[action].is_null()
                || matches_wildcard(local, action)
                || matches_wildcard(&config["permission"], action)
            {
                continue;
            }
            let global = &config["permission"][action];
            if action == "external_directory" {
                if directories.is_empty() {
                    continue;
                }
                let mut rules = directories.clone();
                if let Some(patterns) = global.as_mapping() {
                    // Keep the order of existing rules, including an exact match.
                    rules.retain(|key, _| !patterns.contains_key(key));
                    rules.extend(patterns.clone());
                } else if !global.is_null() {
                    continue;
                }
                inline["agent"][agent]["permission"][action] = Value::Mapping(rules);
            } else if global.is_null() {
                inline["agent"][agent]["permission"][action] = "ask".into();
            } else if let Some(patterns) = global.as_mapping() {
                if !patterns.contains_key("*") {
                    // mergeDeep would append * after the more specific rules.
                    let mut rules = serde_yaml::Mapping::new();
                    rules.insert("*".into(), "ask".into());
                    rules.extend(patterns.clone());
                    inline["agent"][agent]["permission"][action] = Value::Mapping(rules);
                }
            }
        }
    }
    serde_json::to_string(&inline).map_err(|_| "cannot encode OpenCode config".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn inherited_permissions() {
        for value in ["ask", "allow", "deny"] {
            assert_eq!(
                normalize(&json!(value).to_string()),
                Some(json!({"*":value}).to_string())
            );
        }
        assert_eq!(normalize("invalid"), None);
        let patterns = r#"{"bash":{"pwd":"allow","*":"deny"}}"#;
        assert_eq!(normalize(patterns).as_deref(), Some(patterns));
    }

    #[test]
    fn asks_only_for_actions_needing_approval() {
        for mode in [Permissions::Ask, Permissions::AcceptEdits] {
            let content = defaults(mode, &Value::Null, "", &[]).unwrap();
            let config: serde_json::Value = serde_json::from_str(&content).unwrap();
            for name in ["build", "general", "plan", "explore"] {
                let rules = &config["agent"][name]["permission"];
                assert_eq!(rules["bash"], "ask");
                if mode == Permissions::Ask && matches!(name, "build" | "general") {
                    assert_eq!(rules["edit"], "ask");
                } else {
                    assert!(rules["edit"].is_null());
                }
            }
            assert!(config["permission"].is_null());
        }
    }

    #[test]
    fn wildcard_tool_denials_survive_defaults() {
        let config = serde_json::from_str(
            r#"{
            "permission":{"b*":"deny", "web*":"ask"},
            "agent":{"build":{"permission":{"ed?t":"deny"}}}
        }"#,
        )
        .unwrap();
        let content = defaults(Permissions::Ask, &config, "", &[]).unwrap();
        let inline: serde_json::Value = serde_json::from_str(&content).unwrap();
        assert_eq!(
            inline,
            json!({"agent":{"general":{"permission":{"edit":"ask"}}}})
        );
    }

    #[test]
    fn grants_only_added_directories_before_user_rules() {
        let dir = std::env::temp_dir().join("epic 10");
        let pattern = dir.join("*").to_string_lossy().into_owned();
        let denied = dir.join("private").join("*").to_string_lossy().into_owned();
        let config = json!({
            "permission":{"external_directory":{&denied:"deny"}},
            "agent":{"general":{"permission":{"external_directory":"deny"}}}
        });
        let dirs = [
            dir.to_string_lossy().into_owned(),
            format!("{}?", dir.display()),
        ];
        for mode in [Permissions::Ask, Permissions::AcceptEdits] {
            let content = defaults(
                mode,
                &serde_json::from_value(config.clone()).unwrap(),
                "",
                &dirs,
            )
            .unwrap();
            let inline: Value = serde_json::from_str(&content).unwrap();
            let rules = inline["agent"]["build"]["permission"]["external_directory"]
                .as_mapping()
                .unwrap();
            assert_eq!(
                rules.keys().filter_map(Value::as_str).collect::<Vec<_>>(),
                [pattern.as_str(), denied.as_str()]
            );
            assert_eq!(rules[&Value::String(pattern.clone())], "allow");
            assert_eq!(rules[&Value::String(denied.clone())], "deny");
            assert!(inline["agent"]["general"]["permission"]["external_directory"].is_null());
        }
    }

    #[test]
    fn existing_directory_denial_stays_after_catchall() {
        let dir = std::env::temp_dir().join("epic");
        let pattern = dir.join("*").to_string_lossy().into_owned();
        let mut config = Value::Null;
        config["permission"]["external_directory"]["*"] = "allow".into();
        config["permission"]["external_directory"][pattern.clone()] = "deny".into();
        let content = defaults(
            Permissions::Ask,
            &config,
            "",
            &[dir.to_string_lossy().into_owned()],
        )
        .unwrap();
        let inline: Value = serde_json::from_str(&content).unwrap();
        assert_eq!(
            inline["agent"]["build"]["permission"]["external_directory"],
            config["permission"]["external_directory"]
        );
        assert!(content.contains(r#""external_directory":{"*":"allow","#));
    }

    #[test]
    fn keeps_denials_patterns_and_inline_config() {
        let config = r#"{
            "permission":{"bash":{"rm *":"deny","git status *":"allow"},"edit":"deny"},
            "agent":{"plan":{"permission":{"bash":"deny"}}}
        }"#;
        let inherited = r#"{"model":"local/test",/* keep */"agent":{"build":{"steps":5,}}}"#;
        let content = defaults(
            Permissions::Ask,
            &serde_json::from_str(config).unwrap(),
            inherited,
            &[],
        )
        .unwrap();
        assert!(content.contains(r#""bash":{"*":"ask","rm *":"deny","git status *":"allow"}"#));
        let inline: serde_json::Value = serde_json::from_str(&content).unwrap();
        assert_eq!(inline["agent"]["build"]["steps"], 5);
        assert_eq!(inline["model"], "local/test");
        assert!(inline["agent"]["build"]["permission"]["edit"].is_null());
        assert!(inline["agent"]["plan"].is_null());
    }
}
