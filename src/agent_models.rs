//! The models each agent CLI offers, for the new task form's menus. As with
//! plan limits, each read starts the CLI without a prompt: Claude Code's
//! `initialize` control request, Codex's `model/list`, `agy models`, `grok models`,
//! `opencode models`, and Copilot SDK `models.list`.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::agent_limits::{
    exchange, find_in, programs_paths, run_to_end, AskShell, Requests, AGY_PROGRAM, CLAUDE_ARGS,
    CODEX_ARGS, READ_TIMEOUT,
};
use crate::agents::AgentCli;
use crate::team::RunAs;
use crate::AppState;

/// Models change with CLI updates, so a list is kept a while.
const KEEP: Duration = Duration::from_secs(600);
/// A failed read isn't repeated for every menu that opens.
const KEEP_FAILURE: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct AgentModel {
    /// What `--model` takes.
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    /// The efforts it accepts, `None` when the CLI doesn't say.
    pub efforts: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AgentModels {
    pub models: Vec<AgentModel>,
    /// The model the CLI uses without `--model`, when it says.
    pub default: Option<AgentModel>,
    pub error: Option<String>,
}

struct Cached {
    at: Instant,
    models: AgentModels,
}

type Caches = [Mutex<Option<Cached>>; AgentCli::ALL.len()];

/// Per member (`RunAs::key`, `None` for the server), whose logins may offer
/// different models, then per CLI, held across a read so concurrent menus
/// share it. Members are few, so theirs are kept.
static CACHE: LazyLock<std::sync::Mutex<HashMap<Option<Uuid>, &'static Caches>>> =
    LazyLock::new(Default::default);

fn caches(key: Option<Uuid>) -> &'static Caches {
    let mut caches = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    caches
        .entry(key)
        .or_insert_with(|| Box::leak(Box::default()))
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/agent-models/{cli}", get(models))
}

async fn models(State(state): State<AppState>, Path(cli): Path<AgentCli>) -> Json<AgentModels> {
    if !cli.supports_tasks() && !cli.supports_chat() {
        return Json(AgentModels::default());
    }
    let run_as = match RunAs::actor().await {
        Ok(run_as) => run_as,
        Err(error) => {
            return Json(AgentModels {
                error: Some(error),
                ..Default::default()
            })
        }
    };
    let mut cached = caches(run_as.key())[cli.index()].lock().await;
    if let Some(cached) = cached.as_ref() {
        let keep = if cached.models.error.is_some() {
            KEEP_FAILURE
        } else {
            KEEP
        };
        if cached.at.elapsed() < keep {
            return Json(cached.models.clone());
        }
    }
    let shell = state.read().await.shell().to_owned();
    let program = cli.probe_program();
    let [path] = programs_paths(&shell, [program.clone()], AskShell::Retry, &run_as).await;
    let read = match cli {
        AgentCli::Claude => read_claude(program, path, &run_as).await,
        AgentCli::Codex => read_codex(program, path, &run_as).await,
        AgentCli::Agy => read_agy(path, &run_as).await,
        AgentCli::Copilot => crate::agent_limits::copilot_request(path, &run_as, "models.list")
            .await
            .and_then(|result| parse_copilot(&result.ok_or("Sign in to Copilot to list models")?)),
        AgentCli::Grok | AgentCli::Opencode => read_models(cli, program, path, &run_as).await,
    };
    let models = read.unwrap_or_else(|error| {
        tracing::warn!("agent models: {error}");
        AgentModels {
            error: Some(error),
            ..Default::default()
        }
    });
    *cached = Some(Cached {
        at: Instant::now(),
        models: models.clone(),
    });
    Json(models)
}

async fn read_claude(
    program: OsString,
    path: Option<OsString>,
    run_as: &RunAs,
) -> Result<AgentModels, String> {
    let reply = exchange(
        program,
        path,
        run_as,
        CLAUDE_ARGS,
        Requests::JsonLines(&[json!({
            "type": "control_request",
            "request_id": "models",
            "request": { "subtype": "initialize" },
        })]),
        READ_TIMEOUT,
        |mut message| {
            (message["type"] == "control_response" && message["response"]["request_id"] == "models")
                .then(|| message["response"].take())
        },
    )
    .await?;
    if reply["subtype"] != "success" {
        return Err("Claude Code refused initialize".into());
    }
    parse_claude(&reply["response"]["models"])
}

fn parse_claude(models: &Value) -> Result<AgentModels, String> {
    let entries = models.as_array().ok_or("Claude Code listed no models")?;
    let model = |entry: &Value| {
        let efforts = if entry["supportsEffort"] == true {
            strings(&entry["supportedEffortLevels"])
        } else {
            Vec::new()
        };
        Some(AgentModel {
            id: entry["value"].as_str()?.to_owned(),
            label: entry["displayName"].as_str()?.to_owned(),
            description: entry["description"].as_str().map(str::to_owned),
            efforts: Some(efforts),
        })
    };
    // "default" is a choice in Claude Code's own menu; here it's the empty one.
    let is_default = |entry: &&Value| entry["value"] == "default";
    let default = entries.iter().find(is_default).and_then(|entry| {
        let resolved = entry["resolvedModel"].as_str();
        // Named as the model it resolves to.
        let named = entries
            .iter()
            .filter(|other| !is_default(other))
            .find(|other| resolved.is_some() && other["resolvedModel"].as_str() == resolved)
            .and_then(model);
        named.or_else(|| model(entry))
    });
    Ok(AgentModels {
        models: entries
            .iter()
            .filter(|entry| !is_default(entry))
            .filter_map(model)
            .collect(),
        default,
        error: None,
    })
}

async fn read_codex(
    program: OsString,
    path: Option<OsString>,
    run_as: &RunAs,
) -> Result<AgentModels, String> {
    let reply = exchange(
        program,
        path,
        run_as,
        CODEX_ARGS,
        Requests::JsonLines(&[
            json!({
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "oodi", "version": env!("CARGO_PKG_VERSION") } },
            }),
            json!({ "method": "initialized" }),
            json!({ "id": 2, "method": "model/list", "params": {} }),
        ]),
        READ_TIMEOUT,
        |message| (message["id"] == 2).then_some(message),
    )
    .await?;
    if let Some(message) = reply["error"]["message"].as_str() {
        return Err(format!("codex model/list: {message}"));
    }
    parse_codex(&reply["result"]["data"])
}

fn parse_codex(data: &Value) -> Result<AgentModels, String> {
    let entries = data.as_array().ok_or("Codex listed no models")?;
    let model = |entry: &Value| {
        let efforts = entry["supportedReasoningEfforts"]
            .as_array()
            .map(|efforts| {
                efforts
                    .iter()
                    .filter_map(|e| e["reasoningEffort"].as_str().map(str::to_owned))
                    .collect()
            });
        let id = entry["model"].as_str().or(entry["id"].as_str())?;
        Some(AgentModel {
            id: id.to_owned(),
            label: entry["displayName"].as_str().unwrap_or(id).to_owned(),
            description: entry["description"].as_str().map(str::to_owned),
            efforts,
        })
    };
    let shown = entries.iter().filter(|entry| entry["hidden"] != true);
    Ok(AgentModels {
        models: shown.filter_map(model).collect(),
        default: entries
            .iter()
            .find(|entry| entry["isDefault"] == true)
            .and_then(model),
        error: None,
    })
}

async fn read_agy(path: Option<OsString>, run_as: &RunAs) -> Result<AgentModels, String> {
    let program = run_as
        .search_path(path.as_deref())
        .and_then(|search| find_in(OsStr::new(AGY_PROGRAM), &search))
        .ok_or_else(|| format!("{AGY_PROGRAM}: not found"))?;
    // An agy without the command would take "models" as a prompt.
    let help = run_to_end(&program, path.clone(), run_as, &["--help"], READ_TIMEOUT).await?;
    let help = [help.stdout, help.stderr].concat();
    if !has_models_command(&String::from_utf8_lossy(&help)) {
        return Err(format!("{AGY_PROGRAM} has no models command"));
    }
    let output = run_to_end(&program, path, run_as, &["models"], READ_TIMEOUT).await?;
    if !output.status.success() {
        return Err(format!("{AGY_PROGRAM} models failed: {}", output.status));
    }
    Ok(AgentModels {
        models: parse_agy(&String::from_utf8_lossy(&output.stdout)),
        default: None,
        error: None,
    })
}

fn has_models_command(help: &str) -> bool {
    help.lines()
        .any(|line| line.split_whitespace().next() == Some("models") && line.starts_with(' '))
}

/// Lines of an id and a label, separated by a tab.
fn parse_agy(output: &str) -> Vec<AgentModel> {
    output
        .lines()
        .filter_map(|line| {
            let (id, label) = line.split_once('\t')?;
            let id = id.trim();
            (!id.is_empty() && !id.contains(char::is_whitespace)).then(|| AgentModel {
                id: id.to_owned(),
                label: label.trim().to_owned(),
                description: None,
                efforts: None,
            })
        })
        .collect()
}

fn parse_copilot(result: &Value) -> Result<AgentModels, String> {
    let entries = result["models"]
        .as_array()
        .ok_or("Copilot listed no models")?;
    let models = entries
        .iter()
        .filter(|entry| entry["policy"]["state"] != "disabled")
        .filter_map(|entry| {
            let id = entry["id"].as_str()?;
            Some(AgentModel {
                id: id.into(),
                label: entry["name"].as_str().unwrap_or(id).into(),
                description: entry["warningText"]["dataRetention"]
                    .as_str()
                    .map(str::to_owned),
                efforts: Some(strings(&entry["supportedReasoningEfforts"])),
            })
        })
        .collect();
    Ok(AgentModels {
        models,
        ..Default::default()
    })
}

async fn read_models(
    cli: AgentCli,
    program: OsString,
    path: Option<OsString>,
    run_as: &RunAs,
) -> Result<AgentModels, String> {
    let program = run_as
        .search_path(path.as_deref())
        .and_then(|search| find_in(&program, &search))
        .ok_or_else(|| format!("{}: not found", program.to_string_lossy()))?;
    let output = run_to_end(&program, path, run_as, &["models"], READ_TIMEOUT).await?;
    if !output.status.success() {
        return Err(format!(
            "{} models failed: {}",
            cli.program(),
            output.status
        ));
    }
    let output = String::from_utf8_lossy(&output.stdout);
    Ok(if cli == AgentCli::Opencode {
        parse_opencode(&output)
    } else {
        parse_grok(&output)
    })
}

fn parse_opencode(output: &str) -> AgentModels {
    let models = output
        .lines()
        .map(str::trim)
        .filter(|id| {
            !id.contains(char::is_whitespace)
                && id
                    .split_once('/')
                    .is_some_and(|(provider, model)| !provider.is_empty() && !model.is_empty())
        })
        .map(|id| AgentModel {
            id: id.into(),
            label: id.into(),
            description: None,
            efforts: None,
        })
        .collect();
    AgentModels {
        models,
        ..Default::default()
    }
}

/// `Default model: ID`, then an indented line per model under `Available
/// models:`, the current one starred and the default marked `(default)`.
fn parse_grok(output: &str) -> AgentModels {
    let model = |id: &str| AgentModel {
        id: id.to_owned(),
        label: id.to_owned(),
        description: None,
        efforts: None,
    };
    let mut models = Vec::new();
    let mut default = None;
    let mut listing = false;
    for line in output.lines() {
        if let Some(id) = line.trim().strip_prefix("Default model:") {
            default = Some(id.trim().to_owned()).filter(|id| !id.is_empty());
        } else if line.trim() == "Available models:" {
            listing = true;
        } else if listing && line.starts_with(char::is_whitespace) {
            let entry = line.trim().trim_start_matches('*').trim_start();
            let id = entry.split_whitespace().next().unwrap_or_default();
            if !id.is_empty() {
                if entry.ends_with("(default)") && default.is_none() {
                    default = Some(id.to_owned());
                }
                models.push(model(id));
            }
        } else if !line.trim().is_empty() {
            listing = false;
        }
    }
    AgentModels {
        default: default.map(|id| {
            models
                .iter()
                .find(|m| m.id == id)
                .cloned()
                .unwrap_or_else(|| model(&id))
        }),
        models,
        error: None,
    }
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_models_name_the_default_after_its_model() {
        let models = json!([
            { "value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)",
              "description": "Opus 5.5 · Best", "supportsEffort": true, "supportedEffortLevels": ["low", "max"] },
            { "value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5",
              "description": "Complex work", "supportsEffort": true, "supportedEffortLevels": ["low", "max"] },
            { "value": "claude-haiku-4-5", "resolvedModel": "claude-haiku-4-5", "displayName": "Haiku 4.5" },
        ]);
        let parsed = parse_claude(&models).unwrap();
        let ids: Vec<_> = parsed.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["opus", "claude-haiku-4-5"]);
        assert_eq!(parsed.default.unwrap().label, "Opus 5.5");
        assert_eq!(
            parsed.models[0].efforts,
            Some(vec!["low".into(), "max".into()])
        );
        assert_eq!(parsed.models[1].efforts, Some(vec![]), "no effort setting");
        assert!(parse_claude(&Value::Null).is_err());
    }

    #[test]
    fn codex_models_skip_hidden_ones() {
        let data = json!([
            { "id": "a", "model": "gpt-a", "displayName": "GPT-A", "isDefault": true, "hidden": false,
              "supportedReasoningEfforts": [{ "reasoningEffort": "low" }, { "reasoningEffort": "high" }] },
            { "id": "b", "model": "gpt-b", "displayName": "GPT-B", "hidden": true },
        ]);
        let parsed = parse_codex(&data).unwrap();
        assert_eq!(parsed.models.len(), 1);
        assert_eq!(parsed.models[0].id, "gpt-a");
        assert_eq!(
            parsed.default.unwrap().efforts,
            Some(vec!["low".into(), "high".into()])
        );
    }

    #[test]
    fn opencode_provider_models() {
        let list = parse_opencode(
            "opencode/big-pickle\nrouter/vendor/model\r\nwarning: see a/b\n/model\nx/\n",
        );
        assert_eq!(list.models.len(), 2);
        assert_eq!(list.models[0].id, "opencode/big-pickle");
        assert_eq!(list.models[1].label, "router/vendor/model");
    }

    #[test]
    fn copilot_lists_enabled_models_and_their_efforts() {
        let list = parse_copilot(&json!({"models":[
            {"id":"a","name":"A","supportedReasoningEfforts":["low","high"]},
            {"id":"b"},
            {"id":"c","policy":{"state":"disabled"}}
        ]}))
        .unwrap();
        assert_eq!(list.models.len(), 2);
        assert_eq!(list.models[0].label, "A");
        assert_eq!(list.models[0].efforts.as_ref().unwrap(), &["low", "high"]);
        assert_eq!(list.models[1].efforts, Some(vec![]));
    }

    #[test]
    fn grok_models_list_and_default() {
        let parsed = parse_grok(
            "You are logged in with cursor.com.\n\nDefault model: grok-4.7\n\n\
             Available models:\n  * grok-4.7 (default)\n    grok-code-fast\n",
        );
        let ids: Vec<_> = parsed.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["grok-4.7", "grok-code-fast"]);
        assert_eq!(parsed.default.unwrap().id, "grok-4.7");
        assert!(parse_grok("Not logged in.\n").models.is_empty());
    }

    #[test]
    fn agy_models_and_help() {
        let models =
            parse_agy("Fetching…\ngemini-4-high\tGemini 4 (High)\n\nclaude-opus\tClaude Opus\n");
        let ids: Vec<_> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["gemini-4-high", "claude-opus"]);
        assert_eq!(models[0].label, "Gemini 4 (High)");
        assert!(has_models_command(
            "Commands:\n  models          List available models\n"
        ));
        assert!(!has_models_command(
            "Usage: agy [prompt]\n  --model  Model for the session\n"
        ));
    }
}
