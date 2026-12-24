//! Agent launchers configure telemetry for this invocation, then hand over the terminal.

use std::ffi::OsString;
use std::process::Command;

use crate::agents::AgentCli;

struct Telemetry {
    endpoint: String,
    authorization: String,
}

impl Telemetry {
    fn from_env(env: &impl Fn(&str) -> Option<OsString>) -> Result<Option<Self>, String> {
        let get = |key: &str| -> Result<Option<String>, String> {
            env(key)
                .filter(|value| !value.is_empty())
                .map(|value| {
                    value
                        .into_string()
                        .map_err(|_| format!("{key} must be valid UTF-8"))
                })
                .transpose()
        };
        let Some(pane) = get("OODI_PANE_ID")? else {
            return Ok(None);
        };
        let pane = uuid::Uuid::parse_str(&pane).map_err(|_| "OODI_PANE_ID is not a pane ID")?;
        let endpoint = match get("OODI_OTEL_ENDPOINT")? {
            Some(endpoint) => endpoint,
            None => {
                let api = get("OODI_API_URL")?
                    .ok_or("this pane has no OODI_OTEL_ENDPOINT or OODI_API_URL")?;
                format!("{}/api/panes/{pane}/telemetry", api.trim_end_matches('/'))
            }
        };
        let url = reqwest::Url::parse(&endpoint).map_err(|_| "invalid oodi telemetry endpoint")?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("oodi telemetry endpoint must be an HTTP(S) URL without credentials, a query, or a fragment".into());
        }
        let token = get("OODI_AUTH_TOKEN")?.ok_or("this pane has no OODI_AUTH_TOKEN")?;
        // A pane token (`p1.<pane>.<MAC>`) adds dots.
        if !crate::discovery::valid_token(&token.replace('.', "_")) {
            return Err("invalid OODI_AUTH_TOKEN".into());
        }
        Ok(Some(Self {
            endpoint: url.as_str().trim_end_matches('/').into(),
            authorization: format!("Bearer {token}"),
        }))
    }
}

/// `Command` only finds `.exe` on Windows, but npm installs agents as `.cmd` shims.
#[cfg(any(windows, test))]
pub(crate) fn windows_program(name: &str, path: &std::ffi::OsStr) -> Option<std::path::PathBuf> {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| [".exe", ".cmd", ".bat"].map(|ext| dir.join(format!("{name}{ext}"))))
        .find(|candidate| candidate.is_file())
}

pub fn program(agent: AgentCli, env: &impl Fn(&str) -> Option<OsString>) -> OsString {
    #[cfg(windows)]
    if let Some(path) = env("PATH").and_then(|path| windows_program(agent.program(), &path)) {
        return path.into();
    }
    #[cfg(not(windows))]
    let _ = env;
    agent.program().into()
}

fn command(
    agent: AgentCli,
    args: &[OsString],
    env: impl Fn(&str) -> Option<OsString>,
) -> Result<Command, String> {
    command_at(agent, program(agent, &env), args, env)
}

fn command_at(
    agent: AgentCli,
    program: OsString,
    args: &[OsString],
    env: impl Fn(&str) -> Option<OsString>,
) -> Result<Command, String> {
    let mut command = Command::new(program);
    let telemetry = if agent.supports_telemetry() {
        Telemetry::from_env(&env)?
    } else {
        None
    };
    if let Some(telemetry) = telemetry {
        match agent {
            AgentCli::Claude => {
                command
                    .env("CLAUDE_CODE_ENABLE_TELEMETRY", "1")
                    .env("OTEL_SDK_DISABLED", "false")
                    .env("OTEL_METRICS_EXPORTER", "otlp")
                    .env("OTEL_LOGS_EXPORTER", "otlp")
                    .env("OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE", "delta");
                for (signal, path) in [("METRICS", "metrics"), ("LOGS", "logs")] {
                    command
                        .env(
                            format!("OTEL_EXPORTER_OTLP_{signal}_ENDPOINT"),
                            format!("{}/v1/{path}", telemetry.endpoint),
                        )
                        .env(
                            format!("OTEL_EXPORTER_OTLP_{signal}_PROTOCOL"),
                            "http/protobuf",
                        )
                        .env(
                            format!("OTEL_EXPORTER_OTLP_{signal}_HEADERS"),
                            format!("Authorization={}", telemetry.authorization),
                        );
                }
                for (name, default) in [
                    ("OTEL_METRIC_EXPORT_INTERVAL", "10000"),
                    ("OTEL_LOGS_EXPORT_INTERVAL", "5000"),
                ] {
                    if env(name).is_none_or(|value| value.is_empty()) {
                        command.env(name, default);
                    }
                }
            }
            AgentCli::Codex => {
                // A whole exporter replaces an existing gRPC exporter. The secret stays in env,
                // since Codex doesn't expand `${VAR}` in a `-c` header.
                let endpoint = toml::Value::String(format!("{}/v1/logs", telemetry.endpoint));
                command
                    .env(
                        "OTEL_EXPORTER_OTLP_LOGS_HEADERS",
                        format!(
                            "Authorization={}",
                            telemetry.authorization.replace(' ', "%20")
                        ),
                    )
                    .args([
                        "-c",
                        &format!(
                            "otel.exporter={{otlp-http={{endpoint={endpoint},protocol=\"binary\"}}}}"
                        ),
                    ]);
            }
            AgentCli::Agy => {
                command
                    .env("ANTIGRAVITY_OTEL_ENABLED", "true")
                    .env("ANTIGRAVITY_OTEL_LOGS_EXPORTER", "otlp")
                    .env("ANTIGRAVITY_OTEL_TRACES_EXPORTER", "none")
                    .env(
                        "ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
                        format!("{}/v1/logs", telemetry.endpoint),
                    )
                    .env(
                        "ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
                        "http/protobuf",
                    )
                    .env(
                        "ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_HEADERS",
                        format!(
                            "Authorization={}",
                            telemetry.authorization.replace(' ', "%20")
                        ),
                    );
            }
            AgentCli::Grok => {
                // Logs carry each request's tokens, so metrics would count them twice.
                // Grok reads headers only from the shared variable.
                command
                    .env("GROK_EXTERNAL_OTEL", "1")
                    .env("OTEL_LOGS_EXPORTER", "otlp")
                    .env("OTEL_METRICS_EXPORTER", "none")
                    .env(
                        "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
                        format!("{}/v1/logs", telemetry.endpoint),
                    )
                    .env("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")
                    .env("OTEL_EXPORTER_OTLP_LOGS_PROTOCOL", "http/protobuf")
                    .env(
                        "OTEL_EXPORTER_OTLP_HEADERS",
                        format!(
                            "Authorization={}",
                            telemetry.authorization.replace(' ', "%20")
                        ),
                    );
            }
            AgentCli::Opencode => {
                // OpenCode splits headers on "=" without URL decoding.
                let inline = env("OPENCODE_CONFIG_CONTENT").unwrap_or_default();
                let inline = inline
                    .to_str()
                    .ok_or("OPENCODE_CONFIG_CONTENT must be UTF-8")?;
                let mut config: serde_yaml::Value = if inline.trim().is_empty() {
                    serde_yaml::Value::Mapping(Default::default())
                } else {
                    crate::jsonc::parse(inline)
                        .map_err(|_| "cannot parse OPENCODE_CONFIG_CONTENT")?
                };
                if !config.is_mapping()
                    || !(config["experimental"].is_null() || config["experimental"].is_mapping())
                {
                    return Err("invalid experimental settings in OPENCODE_CONFIG_CONTENT".into());
                }
                config["experimental"]["openTelemetry"] = true.into();
                command
                    .env(
                        "OPENCODE_CONFIG_CONTENT",
                        serde_json::to_string(&config)
                            .map_err(|_| "cannot encode OpenCode config")?,
                    )
                    .env("OTEL_EXPORTER_OTLP_ENDPOINT", telemetry.endpoint)
                    .env(
                        "OTEL_EXPORTER_OTLP_HEADERS",
                        format!("Authorization={}", telemetry.authorization),
                    );
                for signal in ["TRACES", "LOGS", "METRICS"] {
                    command.env_remove(format!("OTEL_EXPORTER_OTLP_{signal}_ENDPOINT"));
                }
            }
            AgentCli::Copilot => {
                command
                    .env("COPILOT_OTEL_ENABLED", "true")
                    .env("COPILOT_OTEL_EXPORTER_TYPE", "otlp-http")
                    .env_remove("COPILOT_OTEL_FILE_EXPORTER_PATH")
                    // Copilot lets resource attributes override OTEL_SERVICE_NAME.
                    .env_remove("OTEL_RESOURCE_ATTRIBUTES")
                    .env("OTEL_SERVICE_NAME", "github-copilot")
                    .env("OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT", "NO_CONTENT")
                    .env("OTEL_EXPORTER_OTLP_ENDPOINT", &telemetry.endpoint)
                    .env("OTEL_EXPORTER_OTLP_PROTOCOL", "http/json")
                    .env(
                        "OTEL_EXPORTER_OTLP_HEADERS",
                        format!("Authorization={}", telemetry.authorization),
                    );
                // Never forward the pane credential to an inherited destination.
                for signal in ["TRACES", "METRICS", "LOGS"] {
                    for key in ["ENDPOINT", "PROTOCOL", "HEADERS"] {
                        command.env_remove(format!("OTEL_EXPORTER_OTLP_{signal}_{key}"));
                    }
                }
            }
        }
    }
    command.args(args);
    Ok(command)
}

/// The agent at `program` with telemetry set up, on pipes, in its own process group (so a
/// Ctrl-C in the pane reaches only the caller), killed when dropped.
pub fn piped(
    agent: AgentCli,
    program: OsString,
    args: &[OsString],
) -> Result<tokio::process::Command, String> {
    let mut command = command_at(agent, program, args, |name| std::env::var_os(name))?;
    command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut command = tokio::process::Command::from(command);
    command.kill_on_drop(true);
    Ok(command)
}

/// Unix replaces the wrapper so PTY process detection and signals see the agent.
pub fn run(agent: AgentCli, args: &[OsString]) -> i32 {
    let argv: Vec<_> = std::env::args_os().collect();
    exec(agent, forwarded_args(&argv, args))
}

/// Runs the agent with exactly `args`, as `run` does.
pub fn exec(agent: AgentCli, args: &[OsString]) -> i32 {
    execute(agent, command(agent, args, |name| std::env::var_os(name)))
}

fn terminal_command(
    agent: AgentCli,
    args: &[OsString],
    permissions: crate::tasks::Permissions,
    env: impl Fn(&str) -> Option<OsString>,
) -> Result<Command, String> {
    let mut child = command(agent, args, env)?;
    if agent == AgentCli::Copilot {
        // Assisted approval prevents interactive startup.
        child.env_remove("COPILOT_ASSISTED_APPROVAL");
        if permissions != crate::tasks::Permissions::Bypass {
            child.env_remove("COPILOT_ALLOW_ALL");
        }
    }
    Ok(child)
}

/// Apply task and workspace permissions in the pane's environment.
pub async fn terminal(
    agent: AgentCli,
    args: &[OsString],
    permissions: crate::tasks::Permissions,
    add_dirs: &[String],
) -> i32 {
    use crate::tasks::Permissions;
    let command = terminal_command(agent, args, permissions, |key| std::env::var_os(key));
    if agent != AgentCli::Opencode
        || !matches!(permissions, Permissions::Ask | Permissions::AcceptEdits)
    {
        return execute(agent, command);
    }
    let prepared = async {
        let mut child = tokio::process::Command::from(command?);
        crate::chat::opencode::configure(&mut child, permissions, add_dirs).await?;
        Ok(child.into_std())
    }
    .await;
    execute(agent, prepared)
}

fn execute(agent: AgentCli, prepared: Result<Command, String>) -> i32 {
    let mut command = match prepared {
        Ok(command) => command,
        Err(error) => {
            eprintln!("oodi: {error}");
            return 1;
        }
    };
    #[cfg(unix)]
    let error = std::os::unix::process::CommandExt::exec(&mut command);
    #[cfg(windows)]
    let error = match command.status() {
        Ok(status) => return status.code().unwrap_or(1),
        Err(error) => error,
    };
    eprintln!("oodi: cannot run {}: {error}", agent.program());
    if error.kind() == std::io::ErrorKind::NotFound {
        127
    } else {
        126
    }
}

fn forwarded_args<'a>(argv: &'a [OsString], parsed: &[OsString]) -> &'a [OsString] {
    let mut start = argv.len() - parsed.len();
    // Clap consumes a leading `--`; it belongs to the wrapped agent.
    if start > 0 && argv[start - 1] == "--" {
        start -= 1;
    }
    &argv[start..]
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    #[test]
    fn forwards_agent_flags_and_positionals() {
        for agent in ["claude", "codex", "agy", "grok", "opencode", "copilot"] {
            for args in [
                vec!["--help"],
                vec!["-h"],
                vec!["--version"],
                vec!["help"],
                vec!["--profile", "dev", "--model", "test"],
                vec!["exec", "--json", "a prompt with spaces", "--", "-literal"],
                vec!["--", "-literal"],
                vec!["--", "--"],
                vec![""],
                vec![],
            ] {
                let argv: Vec<OsString> = ["oodi", "--profile", "oodi-profile", agent]
                    .into_iter()
                    .chain(args.iter().copied())
                    .map(Into::into)
                    .collect();
                let parsed = crate::config::CliArgs::try_parse_from(&argv).unwrap();
                assert_eq!(parsed.profile.as_deref(), Some("oodi-profile"));
                let forwarded = match parsed.command.unwrap() {
                    crate::config::SubCommand::Claude { args }
                    | crate::config::SubCommand::Codex { args }
                    | crate::config::SubCommand::Agy { args }
                    | crate::config::SubCommand::Grok { args }
                    | crate::config::SubCommand::Copilot { args }
                    | crate::config::SubCommand::Opencode { args } => args,
                    _ => panic!("wrong command"),
                };
                assert_eq!(forwarded_args(&argv, &forwarded), args, "{agent}");
            }
        }
    }

    fn env(name: &str) -> Option<OsString> {
        match name {
            "OODI_PANE_ID" => Some("00000000-0000-0000-0000-000000000001".into()),
            "OODI_OTEL_ENDPOINT" => Some("http://127.0.0.1:8044/api/panes/test/telemetry/".into()),
            "OODI_AUTH_TOKEN" => Some("test-token".into()),
            _ => None,
        }
    }

    fn settings(command: &Command) -> std::collections::HashMap<String, String> {
        command
            .get_envs()
            .filter_map(|(key, value)| Some((key.to_str()?.into(), value?.to_str()?.into())))
            .collect()
    }

    #[test]
    fn windows_lookup_follows_path_order_and_prefers_executables() {
        let root = std::env::temp_dir().join(format!("oodi-agent-path-{}", uuid::Uuid::new_v4()));
        let (first, second) = (root.join("first"), root.join("second"));
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let path = std::env::join_paths([&first, &second]).unwrap();
        assert_eq!(windows_program("codex", &path), None);
        std::fs::write(second.join("codex.exe"), "").unwrap();
        assert_eq!(
            windows_program("codex", &path),
            Some(second.join("codex.exe"))
        );
        std::fs::write(first.join("codex.cmd"), "").unwrap();
        assert_eq!(
            windows_program("codex", &path),
            Some(first.join("codex.cmd"))
        );
        std::fs::write(first.join("codex.exe"), "").unwrap();
        assert_eq!(
            windows_program("codex", &path),
            Some(first.join("codex.exe"))
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn outside_panes_adds_no_args_or_environment() {
        let args: Vec<OsString> = ["--help", "--profile", "agent-profile"]
            .into_iter()
            .map(Into::into)
            .collect();
        for agent in AgentCli::ALL {
            let command = command(agent, &args, |_| None).unwrap();
            assert_eq!(command.get_program(), agent.program());
            assert_eq!(command.get_args().collect::<Vec<_>>(), args);
            assert_eq!(command.get_envs().count(), 0);
        }
    }

    #[test]
    fn claude_sets_both_signal_destinations_and_keeps_custom_intervals() {
        let command = command(AgentCli::Claude, &["--resume".into()], |name| {
            if name == "OTEL_METRIC_EXPORT_INTERVAL" {
                Some("2000".into())
            } else {
                env(name)
            }
        })
        .unwrap();
        let settings = settings(&command);
        assert_eq!(settings["CLAUDE_CODE_ENABLE_TELEMETRY"], "1");
        assert_eq!(settings["OTEL_METRICS_EXPORTER"], "otlp");
        assert_eq!(settings["OTEL_LOGS_EXPORTER"], "otlp");
        assert_eq!(
            settings["OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE"],
            "delta"
        );
        for (signal, path) in [("METRICS", "metrics"), ("LOGS", "logs")] {
            assert_eq!(
                settings[&format!("OTEL_EXPORTER_OTLP_{signal}_ENDPOINT")],
                format!("http://127.0.0.1:8044/api/panes/test/telemetry/v1/{path}")
            );
            assert_eq!(
                settings[&format!("OTEL_EXPORTER_OTLP_{signal}_PROTOCOL")],
                "http/protobuf"
            );
            assert_eq!(
                settings[&format!("OTEL_EXPORTER_OTLP_{signal}_HEADERS")],
                "Authorization=Bearer test-token"
            );
        }
        assert!(!settings.contains_key("OTEL_METRIC_EXPORT_INTERVAL"));
        assert_eq!(settings["OTEL_LOGS_EXPORT_INTERVAL"], "5000");
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["--resume"]);
    }

    #[test]
    fn codex_replaces_the_exporter_without_putting_credentials_in_args() {
        let command = command(
            AgentCli::Codex,
            &["exec".into(), "--json".into(), "prompt".into()],
            env,
        )
        .unwrap();
        let args: Vec<_> = command
            .get_args()
            .map(|value| value.to_str().unwrap())
            .collect();
        assert_eq!(args[0], "-c");
        assert_eq!(&args[2..], ["exec", "--json", "prompt"]);
        let config: toml::Value = toml::from_str(args[1]).unwrap();
        let exporter = &config["otel"]["exporter"]["otlp-http"];
        assert_eq!(exporter["protocol"].as_str(), Some("binary"));
        // Codex sends a `${VAR}` header literally, so none may be configured here.
        assert!(exporter.get("headers").is_none());
        assert!(!args.join(" ").contains("test-token"));
        assert_eq!(
            settings(&command)["OTEL_EXPORTER_OTLP_LOGS_HEADERS"],
            "Authorization=Bearer%20test-token"
        );
    }

    #[test]
    fn agy_exports_logs_only() {
        let command = command(AgentCli::Agy, &["--continue".into()], env).unwrap();
        let settings = settings(&command);
        assert_eq!(settings["ANTIGRAVITY_OTEL_ENABLED"], "true");
        assert_eq!(settings["ANTIGRAVITY_OTEL_LOGS_EXPORTER"], "otlp");
        assert_eq!(settings["ANTIGRAVITY_OTEL_TRACES_EXPORTER"], "none");
        assert_eq!(
            settings["ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_PROTOCOL"],
            "http/protobuf"
        );
        assert_eq!(
            settings["ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"],
            "http://127.0.0.1:8044/api/panes/test/telemetry/v1/logs"
        );
        assert_eq!(
            settings["ANTIGRAVITY_OTEL_EXPORTER_OTLP_LOGS_HEADERS"],
            "Authorization=Bearer%20test-token"
        );
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["--continue"]);
    }

    #[test]
    fn opencode_preserves_inline_settings() {
        let command = command(AgentCli::Opencode, &["--auto".into()], |key| match key {
            "OPENCODE_CONFIG_CONTENT" => Some(r#"{"experimental":{"batch_tool":true},"permission":{"bash":{"*":"ask","ls":"deny"}},}"#.into()),
            _ => env(key),
        }).unwrap();
        let settings = settings(&command);
        assert_eq!(
            settings["OTEL_EXPORTER_OTLP_ENDPOINT"],
            "http://127.0.0.1:8044/api/panes/test/telemetry"
        );
        assert_eq!(
            settings["OTEL_EXPORTER_OTLP_HEADERS"],
            "Authorization=Bearer test-token"
        );
        let inline = &settings["OPENCODE_CONFIG_CONTENT"];
        assert!(inline.contains(r#""openTelemetry":true"#));
        assert!(inline.contains(r#""batch_tool":true"#));
        assert!(inline.contains(r#""*":"ask","ls":"deny""#));
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["--auto"]);
    }

    #[test]
    fn copilot_terminal_permissions_override_inherited_flags() {
        use crate::tasks::Permissions;
        let removed =
            |command: &Command, key: &str| command.get_envs().any(|(k, v)| k == key && v.is_none());
        for mode in [
            Permissions::Ask,
            Permissions::AcceptEdits,
            Permissions::Auto,
            Permissions::Bypass,
        ] {
            let child = terminal_command(AgentCli::Copilot, &[], mode, env).unwrap();
            assert!(removed(&child, "COPILOT_ASSISTED_APPROVAL"));
            assert_eq!(
                removed(&child, "COPILOT_ALLOW_ALL"),
                mode != Permissions::Bypass
            );
        }
        let wrapper = command(AgentCli::Copilot, &[], env).unwrap();
        assert!(!removed(&wrapper, "COPILOT_ALLOW_ALL"));
        assert!(!removed(&wrapper, "COPILOT_ASSISTED_APPROVAL"));
    }

    #[test]
    fn copilot_uses_the_pane_endpoint_and_literal_bearer_space() {
        let command = command(AgentCli::Copilot, &[], env).unwrap();
        assert!(command
            .get_envs()
            .any(|(key, value)| key == "OTEL_RESOURCE_ATTRIBUTES" && value.is_none()));
        let settings = settings(&command);
        assert_eq!(settings["OTEL_SERVICE_NAME"], "github-copilot");
        assert_eq!(
            settings["OTEL_EXPORTER_OTLP_ENDPOINT"],
            "http://127.0.0.1:8044/api/panes/test/telemetry"
        );
        assert_eq!(
            settings["OTEL_EXPORTER_OTLP_HEADERS"],
            "Authorization=Bearer test-token"
        );
        assert_eq!(
            settings["OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT"],
            "NO_CONTENT"
        );
    }

    #[test]
    fn grok_exports_logs_only() {
        let command = command(AgentCli::Grok, &["--resume".into()], env).unwrap();
        let settings = settings(&command);
        assert_eq!(settings["GROK_EXTERNAL_OTEL"], "1");
        assert_eq!(settings["OTEL_LOGS_EXPORTER"], "otlp");
        assert_eq!(settings["OTEL_METRICS_EXPORTER"], "none");
        assert_eq!(
            settings["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"],
            "http://127.0.0.1:8044/api/panes/test/telemetry/v1/logs"
        );
        assert_eq!(
            settings["OTEL_EXPORTER_OTLP_HEADERS"],
            "Authorization=Bearer%20test-token"
        );
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["--resume"]);
    }

    #[test]
    fn derives_endpoints_for_older_panes() {
        let telemetry = Telemetry::from_env(&|name| match name {
            "OODI_OTEL_ENDPOINT" => None,
            "OODI_API_URL" => Some("http://127.0.0.1:8044/".into()),
            _ => env(name),
        })
        .unwrap()
        .unwrap();
        assert_eq!(
            telemetry.endpoint,
            "http://127.0.0.1:8044/api/panes/00000000-0000-0000-0000-000000000001/telemetry"
        );
    }

    #[test]
    fn incomplete_or_invalid_pane_configuration_is_an_error_without_secrets() {
        for (key, value) in [
            ("OODI_AUTH_TOKEN", None),
            ("OODI_AUTH_TOKEN", Some("secret\nvalue")),
            ("OODI_OTEL_ENDPOINT", None),
            (
                "OODI_OTEL_ENDPOINT",
                Some("https://secret@example.test/telemetry"),
            ),
            (
                "OODI_OTEL_ENDPOINT",
                Some("https://example.test/telemetry?token=secret"),
            ),
            ("OODI_OTEL_ENDPOINT", Some("file:///tmp/secret")),
            ("OODI_PANE_ID", Some("secret")),
        ] {
            let error = Telemetry::from_env(&|name| {
                if name == key {
                    value.map(Into::into)
                } else {
                    env(name)
                }
            })
            .err()
            .expect("invalid pane config");
            assert!(!error.contains("secret"));
        }
    }
}
