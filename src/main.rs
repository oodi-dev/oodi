mod agent_cli;
mod agent_hooks;
mod agent_launch;
mod agent_limits;
mod agent_models;
mod agents;
mod api;
mod api_client;
mod audit;
mod auth;
mod automation;
mod backup;
mod browser;
mod capture;
mod chat;
mod config;
mod connect;
mod connection;
mod database;
// The desktop launcher also compiles this shared module.
#[allow(dead_code)]
mod discovery;
mod editor;
mod epics;
mod events;
mod file_git;
mod file_git_ops;
mod file_search;
mod fish_integration;
mod forge;
mod forward;
mod fs_ops;
mod fzf;
mod git;
#[cfg(unix)]
mod handoff;
#[cfg(windows)]
#[path = "handoff_windows.rs"]
mod handoff;
mod health;
mod jsonc;
mod mcp;
mod multipass;
mod native_editor;
mod pane_exit;
mod pane_git;
mod pane_ports;
mod paste_image;
mod pause;
mod persistence;
mod popup;
mod process;
#[cfg(test)]
mod protocol;
mod pty;
mod saved_state;
mod send_notification;
mod server;
mod service;
mod session;
mod shell;
mod sign_in_limit;
mod skill;
mod smart_case;
mod surfaces;
mod system_info;
mod tailscale;
mod tasks;
mod team;
mod telemetry;
mod test_timers;
mod tmux_cli;
mod update_check;
mod upgrade_status;
mod vscode;
mod wallpaper;
mod widget;
mod workspaces;
mod worktree;
mod ws;

use crate::agents::AgentCli;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use clap::{CommandFactory, Parser};
use notify::{RecursiveMode, Watcher};
use time::UtcOffset;
use tokio::sync::RwLock;
use tracing_subscriber::filter::Targets;
use tracing_subscriber::fmt::time::OffsetTime;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, Layer};

use config::CliArgs;
use session::manager::SessionManager;
use ws::control::ServerMessage;

pub type AppState = Arc<RwLock<SessionManager>>;

const CONSOLE_LOG_ENV: &str = "OODI_CONSOLE_LOG";
const FILE_LOG_ENV: &str = "OODI_FILE_LOG";

fn resolve_log_level(configured: &str, environment: Option<String>) -> String {
    environment
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| configured.to_string())
}

/// Daily `lsp.log` files kept; older ones are deleted.
const LSP_LOG_FILES: usize = 14;

fn log_directives(level: &str) -> String {
    let lsp = native_editor::lsp::process::LOG_TARGET;
    let directives = match level.trim() {
        simple @ ("error" | "warn" | "info" | "debug" | "trace") => {
            format!("off,oodi={simple}")
        }
        directives => format!("off,{directives}"),
    };
    // Language servers' records go to `lsp.log` unless a directive names them.
    let named = directives.split(',').any(|directive| {
        let target = directive
            .split(['=', '['])
            .next()
            .unwrap_or_default()
            .trim();
        target == lsp || target.starts_with(&format!("{lsp}::"))
    });
    if named {
        directives
    } else {
        format!("{directives},{lsp}=off")
    }
}

fn make_filter(level: &str) -> EnvFilter {
    EnvFilter::try_new(log_directives(level)).unwrap_or_else(|_| EnvFilter::new("off,oodi=info"))
}

/// A daily log file in `dir`, keeping `keep` files if set, or why it can't be
/// opened (`rolling::daily` panics).
fn daily_log(
    dir: &std::path::Path,
    name: &str,
    keep: Option<usize>,
) -> Result<tracing_appender::rolling::RollingFileAppender, String> {
    let mut builder = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix(name);
    if let Some(keep) = keep {
        builder = builder.max_log_files(keep);
    }
    builder
        .build(dir)
        .map_err(|e| format!("cannot open {name} in {}: {e}", dir.display()))
}

#[tokio::main]
async fn main() {
    if let Some(args) = fzf::args_when_linked() {
        std::process::exit(fzf::run(&args).await);
    }
    let args = CliArgs::parse();
    if args.command.is_some() && send_notification::elsewhere(args.profile.as_deref()) {
        // It names a pane of this machine's server.
        std::env::remove_var("OODI_PANE_ID");
    }

    if let Some(config::SubCommand::Completions { shell }) = args.command.as_ref() {
        clap_complete::generate(
            *shell,
            &mut CliArgs::command(),
            "oodi",
            &mut std::io::stdout(),
        );
        return;
    }

    if let Some(config::SubCommand::OpenEditor { file, line, kind }) = args.command.as_ref() {
        std::process::exit(editor::run(file.as_deref(), *line, *kind).await);
    }

    if let Some(config::SubCommand::SendNotification { title, body, level }) = args.command.as_ref()
    {
        let code =
            send_notification::run(args.profile.as_deref(), *level, title, body.as_deref()).await;
        std::process::exit(code);
    }

    match args.command.as_ref() {
        Some(config::SubCommand::Claude { args }) => {
            std::process::exit(agent_launch::run(AgentCli::Claude, args))
        }
        Some(config::SubCommand::Codex { args }) => {
            std::process::exit(agent_launch::run(AgentCli::Codex, args))
        }
        Some(config::SubCommand::Agy { args }) => {
            std::process::exit(agent_launch::run(AgentCli::Agy, args))
        }
        Some(config::SubCommand::Opencode { args }) => {
            std::process::exit(agent_launch::run(AgentCli::Opencode, args))
        }
        Some(config::SubCommand::Copilot { args }) => {
            std::process::exit(agent_launch::run(AgentCli::Copilot, args))
        }
        Some(config::SubCommand::Grok { args }) => {
            std::process::exit(agent_launch::run(AgentCli::Grok, args))
        }
        Some(config::SubCommand::Chat(chat)) => {
            std::process::exit(chat::cli::run(args.profile.as_deref(), chat.clone()).await)
        }
        Some(config::SubCommand::AgentHost(host)) => {
            pty::discard_typeahead();
            std::process::exit(chat::host::run(args.profile.as_deref(), host.clone()).await)
        }
        Some(config::SubCommand::Pick(args)) => std::process::exit(widget::pick(args).await),
        Some(config::SubCommand::Popup(popup_args)) => {
            std::process::exit(popup::run(args.profile.as_deref(), popup_args).await)
        }
        Some(config::SubCommand::Fzf { args }) => std::process::exit(fzf::run(args).await),
        Some(config::SubCommand::GuestShell(args)) => {
            std::process::exit(multipass::guest_shell(args.clone()).await)
        }
        Some(config::SubCommand::Connect(connect)) => {
            std::process::exit(connect::connect_cli(connect, args.profile.as_deref()).await)
        }
        Some(config::SubCommand::ConnectDev(dev)) => {
            std::process::exit(connect::tunnel::dev_register(dev, args.profile.as_deref()))
        }
        Some(config::SubCommand::ConnectEnroll) => {
            std::process::exit(connect::passkeys::enroll_cli(args.profile.as_deref()).await)
        }
        Some(config::SubCommand::TeamSetup) => {
            std::process::exit(team::setup_cli(args.profile.as_deref()).await)
        }
        Some(config::SubCommand::Invite(invite)) => {
            std::process::exit(team::api::invite_cli(invite, args.profile.as_deref()).await)
        }
        Some(config::SubCommand::TeamSeed(seed)) => {
            std::process::exit(team::seed_cli(seed, args.profile.as_deref()))
        }
        Some(config::SubCommand::ConnectPasskeys(passkeys)) => std::process::exit(
            connect::passkeys::passkeys_cli(passkeys, args.profile.as_deref()).await,
        ),
        Some(config::SubCommand::Backup(backup)) => {
            std::process::exit(backup::run(args.profile.as_deref(), backup).await)
        }
        Some(config::SubCommand::Restore(restore)) => {
            std::process::exit(backup::restore::run(args.profile.as_deref(), restore).await)
        }
        Some(config::SubCommand::Audit(filter)) => {
            std::process::exit(audit::run(args.profile.as_deref(), filter).await)
        }
        Some(config::SubCommand::Automation { command }) => {
            std::process::exit(pause::run(args.profile.as_deref(), command.as_ref()).await)
        }
        Some(config::SubCommand::Confirm {
            message,
            default_yes,
        }) => std::process::exit(widget::confirm(message, *default_yes).await),
        Some(config::SubCommand::Input { prompt, default }) => {
            std::process::exit(widget::input(prompt.as_deref(), default.as_deref()).await)
        }
        Some(config::SubCommand::Events { session, json }) => {
            std::process::exit(events::run(args.profile.as_deref(), session.clone(), *json).await)
        }
        Some(config::SubCommand::Skill { command }) => {
            std::process::exit(skill::run(args.profile.as_deref(), command).await)
        }
        Some(config::SubCommand::Task { command }) => {
            std::process::exit(tasks::cli::run(args.profile.as_deref(), command).await)
        }
        Some(config::SubCommand::Workspace { command }) => {
            std::process::exit(workspaces::cli::run(args.profile.as_deref(), command).await)
        }
        Some(config::SubCommand::Epic { command }) => {
            std::process::exit(epics::cli::run(args.profile.as_deref(), command).await)
        }
        Some(config::SubCommand::Agents) => {
            std::process::exit(agent_cli::agents(args.profile.as_deref()).await)
        }
        Some(config::SubCommand::AgentLimits) => {
            std::process::exit(agent_cli::agent_limits(args.profile.as_deref()).await)
        }
        Some(config::SubCommand::Wait {
            pane,
            states,
            timeout,
        }) => std::process::exit(
            agent_cli::wait(args.profile.as_deref(), pane, states, *timeout).await,
        ),
        Some(config::SubCommand::Prompt {
            pane,
            prompt,
            no_wait,
            timeout,
        }) => std::process::exit(
            agent_cli::prompt(
                args.profile.as_deref(),
                pane,
                prompt.as_deref(),
                !no_wait,
                *timeout,
            )
            .await,
        ),
        Some(config::SubCommand::Forward(forward)) => {
            std::process::exit(forward::run(args.profile.as_deref(), forward).await)
        }
        Some(config::SubCommand::Tmux(command)) => {
            std::process::exit(tmux_cli::run(args.profile.as_deref(), command.clone()).await)
        }
        // Before logging starts: servers up to 0.0.252 read only the first line
        // of stderr, which a log that can't open would take.
        Some(config::SubCommand::HandoffVersion) => {
            // Found now, the running server keeps its shells.
            let state_file = persistence::state_path(args.profile.as_deref());
            if let Some(dir) = state_file.ok().flatten().as_deref().and_then(Path::parent) {
                if let Err(error) = saved_state::check_upgrade(dir, config::team_for_upgrade()) {
                    eprintln!("{}{error}", saved_state::UNLOADED);
                    std::process::exit(saved_state::DAMAGED_STATUS);
                }
            }
            println!(
                "{} {} {}",
                handoff::VERSION,
                config::VERSION,
                database::SCHEMA
            );
            return;
        }
        _ => {}
    }

    // Parse config early (before full startup) so we can configure logging from
    // the [log] section. Failures here fall back to defaults silently — the real
    // config load below will log the error.
    let log_config = config::config_path()
        .and_then(|p| config::load(&p).ok())
        .map(|c| c.log)
        .unwrap_or_default();

    let console_level = resolve_log_level(
        &log_config.console_level,
        std::env::var(CONSOLE_LOG_ENV).ok(),
    );
    let file_level = resolve_log_level(&log_config.file_level, std::env::var(FILE_LOG_ENV).ok());
    let console_filter = make_filter(&console_level);
    let file_filter = make_filter(&file_level);

    let local_time = OffsetTime::new(
        UtcOffset::current_local_offset().unwrap_or(UtcOffset::UTC),
        time::macros::format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3][offset_hour sign:mandatory]:[offset_minute]"
        ),
    );

    let console_layer = tracing_subscriber::fmt::layer()
        .with_writer(std::io::stderr)
        .with_filter(console_filter);

    let log_dir = persistence::log_dir().filter(|_| file_level.trim() != "off");
    let mut log_errors = Vec::new();
    let mut open_log = |dir: &std::path::Path, name: &str, keep: Option<usize>| {
        daily_log(dir, name, keep)
            .map_err(|e| log_errors.push(e))
            .ok()
    };
    let file_layer = log_dir
        .as_ref()
        .and_then(|dir| open_log(dir, "oodi.log", None))
        .map(|appender| {
            tracing_subscriber::fmt::layer()
                .with_writer(appender)
                .with_ansi(false)
                .with_timer(local_time.clone())
                .with_filter(file_filter)
        });
    // Language servers' stderr, starts, and exits, in their own file; only
    // the server (no subcommand) runs them.
    let lsp_layer = log_dir
        .as_ref()
        .filter(|_| args.command.is_none())
        .and_then(|dir| open_log(dir, "lsp.log", Some(LSP_LOG_FILES)))
        .map(|appender| {
            tracing_subscriber::fmt::layer()
                .with_writer(appender)
                .with_ansi(false)
                .with_timer(local_time)
                .with_level(false)
                .with_target(false)
                .with_filter(Targets::new().with_target(
                    native_editor::lsp::process::LOG_TARGET,
                    tracing::Level::TRACE,
                ))
        });
    let file_layer_open = file_layer.is_some() || lsp_layer.is_some();
    tracing_subscriber::registry()
        .with(console_layer)
        .with(file_layer)
        .with(lsp_layer)
        .init();
    for error in log_errors {
        tracing::warn!("{error}");
    }

    if let Some(config::SubCommand::Version) = args.command {
        println!("oodi {}", config::VERSION);
        return;
    }

    if let Some(config::SubCommand::GenerateConfig) = args.command {
        print!("{}", config::generate_config_toml());
        return;
    }

    if let Some(config::SubCommand::GenerateClaudeCodeHooks) = args.command {
        print!("{}", AgentCli::Claude.hook_snippet());
        return;
    }

    if let Some(config::SubCommand::GenerateCodexHooks) = args.command {
        print!("{}", AgentCli::Codex.hook_snippet());
        return;
    }

    if let Some(config::SubCommand::GenerateAntigravityHooks) = args.command {
        print!("{}", AgentCli::Agy.hook_snippet());
        return;
    }

    if let Some(config::SubCommand::GenerateGrokHooks) = args.command {
        print!("{}", AgentCli::Grok.hook_snippet());
        return;
    }

    if let Some(config::SubCommand::GenerateCopilotHooks) = args.command {
        print!("{}", AgentCli::Copilot.hook_snippet());
        return;
    }

    if let Some(config::SubCommand::GenerateFishTheme) = args.command {
        print!("{}", fish_integration::theme());
        return;
    }

    if let Some(config::SubCommand::InstallFishIntegration) = args.command {
        match fish_integration::install() {
            Ok(paths) => {
                for path in paths {
                    println!("Installed {}", path.display());
                }
            }
            Err(error) => {
                eprintln!("oodi: {error}");
                std::process::exit(1);
            }
        }
        return;
    }

    if let Some(config::SubCommand::Install { print }) = args.command {
        service::install(&args, print);
        return;
    }

    if let Some(config::SubCommand::Uninstall) = args.command {
        service::uninstall();
        return;
    }

    if let Some(config::SubCommand::Restart) = args.command {
        service::restart();
        return;
    }

    if let Some(config::SubCommand::Upgrade) = args.command {
        std::process::exit(handoff::run_cli(args.profile.as_deref()).await);
    }

    let mut inherited = handoff::take().unwrap_or_else(|error| {
        eprintln!("oodi: {error}");
        std::process::exit(2);
    });
    // Before an upgrade can replace the binary on disk.
    pty::server_exe();
    multipass::set_profile(args.profile.clone());
    #[cfg(unix)]
    process::raise_fd_limit();

    let config_path = config::config_path();
    let mut config_error = None;
    // A users store means team mode was on: doubt about it stops startup.
    let team_was_on = match persistence::state_path(args.profile.as_deref()) {
        Ok(Some(state)) => database::team_was_on(&state),
        _ => false,
    };
    let mut team_startup = Ok(None);
    let loaded = match &config_path {
        Some(path) => {
            let (config, team) = config::load_at_startup(path, team_was_on).await;
            team_startup = team;
            Some((path, config))
        }
        None => None,
    };
    let file_config = match loaded {
        Some((path, loaded)) => match loaded {
            Ok(cfg) => {
                if path.exists() {
                    tracing::info!("loaded config from {}", path.display());
                } else {
                    tracing::info!("no config at {} — using defaults", path.display());
                }
                cfg
            }
            Err(e) => {
                tracing::error!(
                    "failed to load config from {}: {} — using defaults",
                    path.display(),
                    e
                );
                config_error = Some(e);
                config::FileConfig::default()
            }
        },
        None => {
            tracing::warn!(
                "could not resolve config dir (no XDG_CONFIG_HOME or HOME) — using defaults"
            );
            config::FileConfig::default()
        }
    };

    let team_startup = team_startup.unwrap_or_else(|e: String| {
        eprintln!("oodi: team mode: can't tell how members sign in, so not starting: {e}");
        std::process::exit(2);
    });
    let (team_url, sso) = match team_startup {
        Some(team) => (Some(team.url), team.sso),
        None => (None, None),
    };
    if team_url.is_none() && file_config.sso.is_some() {
        tracing::warn!("[sso] is ignored without [team] url");
    }
    // Whether the provider can make admins, with SSO.
    let sso_admins = sso.as_ref().map(config::SsoConfig::names_admins);
    if team_url.is_none() && team_was_on && config_path.is_none() {
        eprintln!("oodi: team mode: no config directory to read [team] url from; not starting");
        std::process::exit(2);
    }
    if let Some(url) = &team_url {
        let _ = audit::DAYS.set(file_config.team.audit_days.map_or(365, |n| n.get()));
        team::set_url(url);
        team::homes::configure(&file_config.team);
    }

    // CLI `--shell` wins over config.toml `shell`, which wins over $SHELL, then
    // the configured default shell.
    let shell = args
        .shell
        .clone()
        .unwrap_or_else(|| config::resolve_shell(file_config.shell.as_deref()));

    // PTY reader threads report a pane's id here when its shell exits (EOF). The
    // drain task below removes the pane and broadcasts the new state to all tabs.
    browser::set_blocking(
        file_config.browser.block_ads,
        file_config.browser.block_autoplay,
    )
    .await;
    let (exit_tx, exit_rx) = tokio::sync::mpsc::unbounded_channel::<uuid::Uuid>();
    // PTY reader threads signal here when OSC title/cwd metadata changes so the
    // debounced task below re-broadcasts state without a full structural mutation.
    let (meta_tx, meta_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let mut manager = SessionManager::new(
        shell,
        file_config,
        exit_tx,
        meta_tx,
        args.port,
        args.shell.clone(),
    );
    if let Some(error) = config_error {
        manager.set_config_error(error);
    }
    let state: AppState = Arc::new(RwLock::new(manager));

    // Restore the saved session tree from disk if present; otherwise start with
    // a single default session. Process state can't be restored — each pane gets
    // a fresh shell, spawned lazily in its saved cwd.
    let state_file = match persistence::state_path(args.profile.as_deref()) {
        Ok(path) => path,
        Err(e) => {
            eprintln!("oodi: {e}");
            std::process::exit(2);
        }
    };
    // Held until exit.
    #[cfg_attr(windows, allow(unused_variables))]
    let profile_lock = match inherited.as_mut().and_then(handoff::Inherited::take_lock) {
        Some(lock) => Some(lock),
        None => state_file.as_ref().map(|path| {
            persistence::ProfileLock::acquire(path).unwrap_or_else(|error| {
                eprintln!("oodi: {error}");
                std::process::exit(2);
            })
        }),
    };
    let state_dir = state_file.as_deref().and_then(Path::parent);
    // What's there may be part of the old state and part of the backup.
    if let Some(error) = state_dir.and_then(backup::restore::cut_short) {
        eprintln!("oodi: not starting: {error}");
        std::process::exit(2);
    }
    // A team's records are others' too, so an admin fixes them first.
    let saved_files = state_dir
        .map(saved_state::Files::read)
        .transpose()
        .unwrap_or_else(state_error);
    if let Some(files) = saved_files.as_ref().filter(|_| team_url.is_some()) {
        if let Err(error) = files.check() {
            eprintln!(
                "oodi: team mode: not starting, to keep the team's saved state: {error}. Repair \
                 the file or restore a copy of it, or move it away to start without it"
            );
            std::process::exit(2);
        }
    }
    if let Some(path) = &state_file {
        backup::configure(path, args.profile.clone());
        let automation = pause::Automation::load(path);
        if automation.paused() {
            tracing::info!("automation is paused: `oodi automation resume` resumes it");
        }
        state.write().await.set_automation(automation);
    }
    let auth = auth::load_token(state_file.as_deref())
        .and_then(|token| auth::Auth::new(token, &args.host, args.port, &args.public_url))
        .unwrap_or_else(|error| {
            eprintln!("oodi: {error}");
            std::process::exit(2);
        });
    let saved = if let Some((dir, files)) = state_dir.zip(saved_files) {
        let root = dir.to_owned();
        let team = team_url.is_some();
        Some(
            tokio::task::spawn_blocking(move || files.load(&root, team))
                .await
                .unwrap_or_else(|e| state_error(e.to_string()))
                .unwrap_or_else(state_error),
        )
    } else {
        None
    };
    if let Some(db) = saved.as_ref().and_then(|s| s.database().ok()) {
        let automation = state.read().await.automation.clone();
        if db
            .lock()
            .unwrap()
            .paused(automation.pause())
            .unwrap_or_else(|e| state_error(e.to_string()))
        {
            automation.recover_pause();
        }
    }
    if let Some(url) = &team_url {
        team::init(
            saved.as_ref(),
            state_file.as_deref(),
            auth::shell_token().unwrap_or_default(),
            sso,
        )
        .and_then(|team| {
            team.map_or(Ok(()), |team| {
                team::spawn_maintenance(team.clone());
                auth.set_team(team)
            })
        })
        .unwrap_or_else(|error| {
            eprintln!("oodi: team mode: {error}");
            std::process::exit(2);
        });
        if let Some(team) = team::get() {
            let events = state.read().await.events().clone();
            team.set_state(state.clone(), events);
        }
        tracing::info!("team mode at {url}");
        if team::get().is_some_and(|team| team.needs_bootstrap()) {
            match sso_admins {
                Some(true) => {}
                Some(false) => eprintln!(
                    "oodi: team mode has no admin with a passkey, and [sso] names none: set \
                     admin-role (Microsoft Entra ID) or admins (Google), or run \
                     `oodi team-setup` for a one-time setup link"
                ),
                None => eprintln!(
                    "oodi: team mode has no admin yet: open {url} with the access token, \
                     or run `oodi team-setup` for a one-time setup link"
                ),
            }
        }
    }
    let auth = Arc::new(auth);
    auth::load_guest_token(state_file.as_deref()).unwrap_or_else(|error| {
        eprintln!("oodi: {error}");
        std::process::exit(2);
    });
    multipass::configure_bridge(auth.clone(), &args.host, args.port);
    if let Some(dir) = state_file.as_ref().and_then(|p| p.parent()) {
        vscode::set_data_dir(dir.join("vscode"));
        browser::set_data_dir(dir.join("browser"));
    }
    let (inherited_listener, inherited_editor) = if let Some(inherited) = inherited {
        let (listener, editor) = inherited.restore(&state).await;
        (Some(listener), Some(editor))
    } else {
        let mut mgr = state.write().await;
        let restored = state_file
            .as_ref()
            .and_then(|p| persistence::load(p))
            .map(|snaps| mgr.restore_from_snapshots(snaps))
            .unwrap_or(0);
        if restored == 0 {
            mgr.create_session(Some("0".to_string())).await;
        } else if let Some(p) = &state_file {
            tracing::info!("restored {} session(s) from {}", restored, p.display());
        }
        (None, None)
    };
    // Before any editor socket opens a sandboxed file.
    native_editor::lsp::config::set_sandboxes(state.read().await.sandbox_mounts());
    native_editor::set_state(state.clone());
    if let Some(editor) = inherited_editor {
        editor.restore().await;
    }

    spawn_pane_exit_handler(exit_rx, state.clone());
    spawn_agent_reaper(state.clone(), agent_manifest_dir());
    spawn_meta_change_handler(meta_rx, state.clone());
    update_check::spawn(state.clone());
    forge::status::spawn(state.clone());
    if state_dir.is_none() {
        state.read().await.turn_off_saving(
            "oodi has no state directory: set HOME or XDG_STATE_HOME, then restart it",
        );
    }
    if let Some((dir, saved)) = state_dir.zip(saved) {
        {
            let mut mgr = state.write().await;
            saved.restore(&mut mgr, dir);
        }
        {
            let mgr = state.read().await;
            let panes = mgr
                .sessions
                .iter()
                .flat_map(|session| &session.windows)
                .flat_map(|window| &window.panes)
                .filter_map(|pane| pane.chat.as_ref().map(|chat| chat.id));
            let steps = mgr
                .tasks
                .list()
                .into_iter()
                .flat_map(|task| task.steps)
                .filter_map(|step| step.chat.map(|chat| chat.id));
            let keep = (!mgr.tasks.incomplete()).then(|| panes.chain(steps).collect());
            mgr.chats.set_dir(dir.join("chats"), keep);
        }
        chat::store::spawn_saver(state.clone());
        chat::resume::spawn(state.clone());
    }
    saved_state::spawn(state.clone());
    tasks::spawn(state.clone());
    workspaces::spawn(state.clone());
    epics::spawn(state.clone());
    epics::compact::spawn(state.clone());
    multipass::spawn_heartbeat(state.clone());
    vscode::find_program(state.clone());
    chat::agents::find_programs(state.clone());

    // Persist the session tree to disk on every state change (debounced).
    let session_writes = Arc::new(tokio::sync::Mutex::new(()));
    if let Some(path) = &state_file {
        spawn_state_saver(path.clone(), state.clone(), session_writes.clone()).await;
    }

    let absolute_path = |path: &std::path::Path| {
        std::path::absolute(path)
            .ok()
            .map(|path| path.to_string_lossy().into_owned())
    };
    let info = server::ServerInfo {
        version: config::VERSION.to_string(),
        profile: args.profile.clone(),
        config_file: config_path.as_deref().and_then(absolute_path),
        state_file: state_file.as_deref().and_then(absolute_path),
        token_file: state_file
            .as_ref()
            .and_then(|path| absolute_path(&path.with_extension("token"))),
        // As `load_token` chose.
        token_source: if auth::env_token().is_some() {
            "OODI_AUTH_TOKEN"
        } else {
            "token file"
        }
        .to_string(),
        listen_address: format!("{}:{}", args.host, args.port),
        executable: pty::server_exe().and_then(absolute_path),
        log_files: log_dir
            .filter(|_| file_layer_open)
            .and_then(|dir| absolute_path(&dir.join("*.log.*"))),
        instance: uuid::Uuid::new_v4().to_string(),
        pid: std::process::id(),
    };

    // Watch the config file and live-reload on change.
    if let Some(path) = config_path {
        spawn_config_watcher(path, state.clone());
    }

    let addr = format!("{}:{}", args.host, args.port);
    tracing::info!("oodi listening on {}", addr);

    let app = server::create_app(state.clone())
        .merge(server::info_routes(info))
        .merge(auth::routes(auth.clone()))
        .merge(connect::passkeys::routes(auth.clone()))
        .merge(connect::routes())
        .merge(team::routes())
        .layer(axum::middleware::from_fn_with_state(
            auth.clone(),
            auth::protect,
        ));
    multipass::set_app(app.clone());
    if let Some(state_file) = state_file.as_deref() {
        connect::install(connect::Server {
            app: app.clone(),
            auth: auth.clone(),
            events: state.read().await.events().clone(),
            state_file: state_file.to_owned(),
            status: std::sync::OnceLock::new(),
        });
        match connect::tunnel::Registration::load(state_file) {
            Ok(Some(registration)) => {
                if let Err(error) = connect::start(registration) {
                    tracing::error!("oodi connect: {error}");
                }
            }
            Ok(None) => {}
            Err(error) => tracing::error!("oodi connect: {error}"),
        }
    }
    if let Some(addr) = &args.connect_listen {
        connect::listen(addr, app.clone()).await;
    }
    if let Some(instance) = state.read().await.guest_instance() {
        multipass::restore_bridge(instance);
    }
    let upgraded = inherited_listener.is_some();
    let listener = match inherited_listener {
        Some(listener) => listener
            .set_nonblocking(true)
            .and_then(|()| tokio::net::TcpListener::from_std(listener)),
        None => tokio::net::TcpListener::bind(&addr).await,
    }
    .unwrap_or_else(|e| {
        eprintln!("error: cannot bind to {addr}: {e}");
        if e.kind() == std::io::ErrorKind::AddrInUse {
            eprintln!(
                "hint: another instance of oodi (or another program) is already using this port."
            );
            eprintln!("      Use --port <PORT> to pick a different port.");
        }
        std::process::exit(1);
    });
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        handoff::configure(
            listener.as_raw_fd(),
            profile_lock.as_ref().map(|lock| lock.raw_fd()),
            state_file.clone(),
        );
    }

    // Bundled desktop servers stop with their app, so only it lists them.
    let _registration = state_file
        .as_ref()
        .filter(|_| args.desktop_parent_pid.is_none())
        .and_then(|path| {
            match discovery::Registration::publish(
                path,
                listener.local_addr().ok()?,
                args.profile.clone(),
                auth::shell_token()?.to_string(),
            ) {
                Ok(registration) => registration,
                Err(error) => {
                    tracing::warn!("could not register server for desktop discovery: {error}");
                    None
                }
            }
        });

    if args.tailscale {
        if let Ok(address) = listener.local_addr() {
            let marker = state_file
                .as_ref()
                .map(|path| path.with_extension("tailscale"));
            let events = state.read().await.events().clone();
            tailscale::spawn(address, auth, marker, events);
        }
    }

    if !args.no_browser && !upgraded {
        let url = format!("http://{}:{}", args.host, args.port);
        if let Err(e) = open::that(&url) {
            tracing::warn!("could not open browser: {}", e);
        }
    }

    let drain_timeout = if args.desktop_parent_pid.is_some() {
        Duration::from_millis(100)
    } else {
        Duration::from_secs(2)
    };
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel();
    // Cuttable, so disabling a team member ends what they opened.
    let serve = axum::serve(connection::Listener(listener), connection::Service(app))
        .with_graceful_shutdown(async move {
            shutdown_signal(args.desktop_parent_pid).await;
            events::shutdown();
            let _ = shutdown_tx.send(());
        });
    tokio::select! {
        result = serve => result.unwrap(),
        _ = async {
            let _ = shutdown_rx.await;
            tokio::time::sleep(drain_timeout).await;
        } => tracing::warn!("timed out waiting for connections to close"),
    }
    connect::shutdown().await;
    ws::nvim::shutdown().await;
    vscode::shutdown().await;
    browser::shutdown().await;
    tailscale::shutdown().await;
    paste_image::shutdown();
    capture::shutdown();
    if let Some(path) = state_file {
        save_on_shutdown(&state, &path, &session_writes).await;
    }
}

async fn save_on_shutdown(state: &AppState, path: &Path, writes: &tokio::sync::Mutex<()>) {
    let (snapshots, commands) = {
        let mut mgr = state.write().await;
        mgr.shutting_down = true;
        workspaces::control::defer_pending_agents(&mgr);
        mgr.chats.save_all();
        mgr.tasks.stop();
        if let Err(error) = mgr.save_pending() {
            tracing::error!("changes since the last save are lost: {error}");
        }
        (mgr.all_snapshots(), mgr.command_panes())
    };
    // Let an earlier rename finish without holding the manager lock.
    let _write = writes.lock().await;
    if let Err(error) = persistence::save(path, &snapshots, &commands) {
        tracing::warn!("failed to persist state to {}: {}", path.display(), error);
    }
}

async fn shutdown_signal(parent_pid: Option<u32>) {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = term.recv() => {},
            _ = desktop_parent_exit(parent_pid) => {},
            _ = server::shutdown_requested() => {},
        }
    }
    #[cfg(windows)]
    {
        let mut close = tokio::signal::windows::ctrl_close().expect("install Ctrl-Close handler");
        let mut shutdown =
            tokio::signal::windows::ctrl_shutdown().expect("install Ctrl-Shutdown handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = close.recv() => {},
            _ = shutdown.recv() => {},
            _ = desktop_parent_exit(parent_pid) => {},
            _ = server::shutdown_requested() => {},
        }
    }
}

#[cfg(unix)]
async fn desktop_parent_exit(parent_pid: Option<u32>) {
    let Some(parent_pid) = parent_pid else {
        std::future::pending::<()>().await;
        return;
    };
    loop {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if unsafe { libc::getppid() } as u32 != parent_pid {
            return;
        }
    }
}

#[cfg(windows)]
async fn desktop_parent_exit(parent_pid: Option<u32>) {
    let Some(parent_pid) = parent_pid else {
        std::future::pending::<()>().await;
        return;
    };
    // Not `spawn_blocking`: the runtime waits for those on exit.
    let (exited, exit) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        process::wait_exit(parent_pid as process::Pid);
        let _ = exited.send(());
    });
    let _ = exit.await;
}

/// Watch the config file's parent directory (so editor atomic rename-on-save is
/// caught) and, on change, re-load + re-resolve binds and broadcast the new
/// config to all connected control sockets. A parse error keeps the last good
/// config — see `handle_config_reload`.
fn spawn_config_watcher(path: std::path::PathBuf, state: AppState) {
    let Some(dir) = path.parent().map(|p| p.to_path_buf()) else {
        return;
    };
    if !dir.exists() {
        tracing::warn!(
            "config dir {} does not exist — live reload disabled",
            dir.display()
        );
        return;
    }

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();

    let mut watcher =
        match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if res.is_ok_and(|event| changes_config(event.kind)) {
                let _ = tx.send(());
            }
        }) {
            Ok(w) => w,
            Err(e) => {
                tracing::error!("failed to create config watcher: {}", e);
                return;
            }
        };

    if let Err(e) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
        tracing::error!("failed to watch {}: {}", dir.display(), e);
        return;
    }

    tokio::spawn(async move {
        // Keep the watcher alive for the lifetime of this task.
        let _watcher = watcher;
        while rx.recv().await.is_some() {
            // Debounce: editors often emit several events per save. Drain the
            // burst, then reload once.
            tokio::time::sleep(Duration::from_millis(100)).await;
            while rx.try_recv().is_ok() {}
            handle_config_reload(&path, &state).await;
        }
    });
}

/// inotify reports reads, so a reload would otherwise trigger the next one.
fn changes_config(kind: notify::EventKind) -> bool {
    use notify::event::{AccessKind, AccessMode};
    match kind {
        notify::EventKind::Access(kind) => kind == AccessKind::Close(AccessMode::Write),
        _ => true,
    }
}

/// Persist the session tree to disk whenever it changes. Every structural
/// mutation (and the cwd/title metadata handler) ends by broadcasting on
/// `events()`, so subscribing here gives us one signal per change. Debounced —
/// a burst of mutations collapses into a single write after a short quiet
/// period. A write failure is logged but never disrupts the session.
async fn spawn_state_saver(
    path: std::path::PathBuf,
    state: AppState,
    writes: Arc<tokio::sync::Mutex<()>>,
) {
    // Subscribe before spawning so we don't miss events emitted between now and
    // the task's first poll.
    let mut events = state.read().await.events().subscribe();
    tokio::spawn(async move {
        loop {
            match events.recv().await {
                Ok(_) => {}
                // Lagged: we dropped some events but the next snapshot is still
                // current, so just save. Closed: sender gone, nothing left to do.
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
            // Debounce: drain the rest of the burst, then save once.
            tokio::time::sleep(Duration::from_millis(250)).await;
            loop {
                match events.try_recv() {
                    Ok(_) => continue,
                    Err(tokio::sync::broadcast::error::TryRecvError::Empty) => break,
                    Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::TryRecvError::Closed) => break,
                }
            }
            let Some(save) = prepare_session_save(&state, path.clone(), writes.clone()).await
            else {
                break;
            };
            if let Err(e) = tokio::task::spawn_blocking(save)
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
            {
                tracing::warn!("failed to persist state to {}: {}", path.display(), e);
            }
        }
    });
}

/// Keep the writer permit from snapshot through rename, even if the
/// blocking job outlives the task that started it.
async fn prepare_session_save(
    state: &AppState,
    path: std::path::PathBuf,
    writes: Arc<tokio::sync::Mutex<()>>,
) -> Option<impl FnOnce() -> Result<(), String> + Send + 'static> {
    let write = writes.lock_owned().await;
    let mgr = state.read().await;
    if mgr.shutting_down {
        return None;
    }
    let (snapshots, commands) = (mgr.all_snapshots(), mgr.command_panes());
    Some(move || {
        let _write = write;
        persistence::save(&path, &snapshots, &commands)
    })
}

/// Drain OSC metadata-change signals and broadcast a fresh state snapshot.
/// Debounced: rapid OSC updates (e.g. many cwd changes during shell init) are
/// collapsed into one broadcast after a short quiet period.
fn spawn_meta_change_handler(
    mut meta_rx: tokio::sync::mpsc::UnboundedReceiver<()>,
    state: AppState,
) {
    tokio::spawn(async move {
        while meta_rx.recv().await.is_some() {
            // Drain burst, then broadcast once.
            tokio::time::sleep(Duration::from_millis(100)).await;
            while meta_rx.try_recv().is_ok() {}
            // Most changes are titles and cwds, which need no write lock.
            if state.read().await.program_status_pending() {
                let mut mgr = state.write().await;
                mgr.sync_program_status(std::time::Instant::now());
                ws::control::broadcast_state(&mgr);
            } else {
                ws::control::broadcast_state(&*state.read().await);
            }
        }
    });
}

/// Drain pane-exit notifications (a shell hit EOF) and, for each, remove the
/// pane — cascading up to window/session — then broadcast the new state to all
/// control sockets so every tab re-renders without the dead pane.
fn spawn_pane_exit_handler(
    mut exit_rx: tokio::sync::mpsc::UnboundedReceiver<uuid::Uuid>,
    state: AppState,
) {
    tokio::spawn(async move {
        while let Some(pane_id) = exit_rx.recv().await {
            let mut mgr = state.write().await;
            mgr.handle_pane_exit(pane_id).await;
            ws::control::broadcast_state(&mgr);
        }
    });
}

fn agent_manifest_dir() -> Option<std::path::PathBuf> {
    config::config_path().and_then(|path| path.parent().map(|p| p.join("agent-detection")))
}

fn spawn_agent_reaper(state: AppState, manifests: Option<std::path::PathBuf>) {
    use crate::session::agent::{agent_name, detect_pane_agents, PaneProcess};
    use crate::session::detection::Detector;
    use std::collections::HashMap;
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

    tokio::spawn(async move {
        // Overrides cannot panic here; only a bad bundled manifest can.
        let Ok(mut detector) = tokio::task::spawn_blocking(move || Detector::new(manifests)).await
        else {
            tracing::error!("agent detection failed to start");
            return;
        };
        state.write().await.set_detector(detector.clone());
        let mut interval = tokio::time::interval(Duration::from_millis(300));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut process_checked = None;
        let mut manifests_checked = std::time::Instant::now();
        loop {
            interval.tick().await;
            let now = std::time::Instant::now();
            let reload = if now.duration_since(manifests_checked) >= Duration::from_secs(5) {
                manifests_checked = now;
                let mut next = detector.clone();
                let result = tokio::task::spawn_blocking(move || {
                    let changed = next.reload();
                    (next, changed)
                })
                .await;
                match result {
                    Ok((loaded, changed)) => {
                        if changed {
                            state.write().await.set_detector(loaded.clone());
                        }
                        detector = loaded;
                        changed
                    }
                    Err(error) => {
                        tracing::error!(%error, "agent manifest reload failed; keeping current rules");
                        false
                    }
                }
            } else {
                false
            };
            let mut changed = false;
            if process_checked.is_none_or(|last| now.duration_since(last) >= Duration::from_secs(1))
            {
                process_checked = Some(now);
                let pane_shells = state.read().await.pane_shells();
                let scan = tokio::task::spawn_blocking(move || {
                    let mut system = System::new().ok()?;
                    system.refresh_processes_specifics(
                        ProcessesToUpdate::All,
                        true,
                        ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet),
                    );
                    let processes: Vec<PaneProcess> = system
                        .processes()
                        .values()
                        .map(|process| {
                            let mut pane_process = PaneProcess {
                                pid: process.pid().as_u32(),
                                parent: process.parent().map(|pid| pid.as_u32()),
                                start_time: process.start_time(),
                                name: process.name().to_string_lossy().into_owned(),
                                command: process
                                    .cmd()
                                    .iter()
                                    .map(|part| part.to_string_lossy().into_owned())
                                    .collect(),
                                process_group: None,
                            };
                            if agent_name(&pane_process).is_some() {
                                pane_process.process_group =
                                    crate::process::group(pane_process.pid as crate::process::Pid)
                                        .map(|group| group as u32);
                            }
                            pane_process
                        })
                        .collect();
                    let starts: HashMap<u32, u64> = processes
                        .iter()
                        .map(|process| (process.pid, process.start_time))
                        .collect();
                    let detected = detect_pane_agents(&processes, &pane_shells);
                    Some((starts, detected))
                })
                .await;
                // Without a scan, `alive` would report every agent dead.
                if let Ok(Some((starts, detected))) = scan {
                    let mut mgr = state.write().await;
                    let alive = |process: crate::session::agent::AgentProcess| {
                        starts.get(&process.pid) == Some(&process.start_time)
                    };
                    changed |= mgr.reap_stale_agents(now, alive);
                    changed |= mgr.update_detected_agents(&detected, alive);
                    changed |= mgr.end_agents_at_prompt(now, Duration::from_secs(3));
                }
            }
            let mut mgr = state.write().await;
            changed |= mgr.sync_program_status(now);
            changed |= mgr.scan_agent_screens(&detector, now, reload);
            if changed {
                ws::control::broadcast_state(&mgr);
            }
            for (pane_id, held) in mgr.release_held_alerts(now) {
                server::deliver_pane_alert(&mut mgr, pane_id, held.event, held.alert);
            }
        }
    });
}

/// Held while config.toml is saved or reloaded, so a save's read, merge, write,
/// and install aren't interleaved with another's or the watcher's.
static CONFIG_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn handle_config_reload(path: &std::path::Path, state: &AppState) {
    let _lock = CONFIG_LOCK.lock().await;
    // A save already loaded what it wrote.
    let text = tokio::fs::read_to_string(path).await.ok();
    {
        let mut mgr = state.write().await;
        if text.is_some_and(|text| mgr.is_saved_config(&text)) {
            return;
        }
        mgr.set_saved_config(None);
    }
    let file_config = match config::load_with_colors(path).await {
        Ok(cfg) => cfg,
        Err(e) => {
            tracing::error!("config reload failed: {} — keeping previous config", e);
            let mut mgr = state.write().await;
            let json = serde_json::to_string(&ServerMessage::Config {
                config: Box::new(mgr.set_config_error(e).clone()),
            })
            .unwrap();
            let _ = mgr.events().send(json);
            return;
        }
    };
    install_config(state, file_config, None, "Config reloaded").await;
    tracing::info!("config reloaded from {}", path.display());
}

/// Write the session-only overrides plus `update` into config.toml at `path`
/// and load it, which drops the overrides. Nothing is written unless the
/// result loads, remote palettes included.
pub(crate) async fn save_config(
    path: &std::path::Path,
    update: &config::ConfigUpdate,
    state: &AppState,
) -> Result<(), String> {
    let _lock = CONFIG_LOCK.lock().await;
    let overrides = state.read().await.overrides_with(update);
    let saved = tokio::task::spawn_blocking({
        let path = path.to_path_buf();
        move || config::render_config(&path, &overrides)
    })
    .await
    .map_err(|e| e.to_string())??;
    let file_config = config::resolve_remote_colors(saved.config.clone())
        .await
        .map_err(|e| format!("Couldn't save settings: {e}"))?;
    let saved = tokio::task::spawn_blocking(move || saved.write().map(|()| saved))
        .await
        .map_err(|e| e.to_string())??;
    let message = format!("Saved to {}", path.display());
    install_config(state, file_config, Some(saved.text), &message).await;
    Ok(())
}

/// Install a loaded config.toml, dropping session-only overrides, and
/// broadcast it with a toast of `message`. `saved` is the text a save wrote.
async fn install_config(
    state: &AppState,
    file_config: config::FileConfig,
    saved: Option<String>,
    message: &str,
) {
    let blocking = (
        file_config.browser.block_ads,
        file_config.browser.block_autoplay,
    );
    let json = {
        let mut mgr = state.write().await;
        mgr.set_saved_config(saved);
        // Also drops any session-only overrides picked from the command palette.
        let client_config = mgr.set_file_config(file_config).clone();
        serde_json::to_string(&ServerMessage::Config {
            config: Box::new(client_config),
        })
        .unwrap()
    };

    let toast_json = serde_json::to_string(&ServerMessage::Toast {
        message: message.into(),
        level: ws::control::NotificationLevel::Info,
        persistent: false,
    })
    .unwrap();

    let mgr = state.read().await;
    let _ = mgr.events().send(json);
    let _ = mgr.events().send(toast_json);
    update_check::config_reloaded(&mgr);
    drop(mgr);
    browser::set_blocking(blocking.0, blocking.1).await;
}

fn state_error<T>(error: String) -> T {
    eprintln!("oodi: not starting: {error}");
    std::process::exit(2);
}

#[cfg(test)]
mod tests {
    use super::{changes_config, log_directives, resolve_log_level};
    use notify::event::{AccessKind, AccessMode, CreateKind, EventKind, ModifyKind};

    #[test]
    fn config_reads_do_not_reload() {
        assert!(!changes_config(EventKind::Access(AccessKind::Open(
            AccessMode::Any
        ))));
        assert!(!changes_config(EventKind::Access(AccessKind::Close(
            AccessMode::Read
        ))));
        assert!(changes_config(EventKind::Access(AccessKind::Close(
            AccessMode::Write
        ))));
        assert!(changes_config(EventKind::Modify(ModifyKind::Any)));
        assert!(changes_config(EventKind::Create(CreateKind::File)));
    }

    #[test]
    fn environment_log_level_overrides_config_when_non_empty() {
        assert_eq!(
            resolve_log_level("warn", Some("debug".to_string())),
            "debug"
        );
        assert_eq!(resolve_log_level("warn", Some("  ".to_string())), "warn");
        assert_eq!(resolve_log_level("warn", None), "warn");
    }

    #[test]
    fn simple_levels_target_oodi_and_full_directives_are_preserved() {
        assert_eq!(log_directives("debug"), "off,oodi=debug,lsp=off");
        assert_eq!(
            log_directives("oodi=trace,tower_http=info"),
            "off,oodi=trace,tower_http=info,lsp=off"
        );
        // Naming the language server target opts into it.
        assert_eq!(log_directives("warn,lsp=info"), "off,warn,lsp=info");
        assert_eq!(log_directives("lsp[x]=debug"), "off,lsp[x]=debug");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn screen_detection_and_ctrl_c_exit_work_without_hooks_or_viewers() {
        use super::*;
        use crate::session::AgentState;
        use tokio::sync::mpsc;
        let directory = std::env::temp_dir().join(format!("oodi-agent-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let executable = directory.join("codex");
        // uutils' multicall cat (Ubuntu 26.04+) refuses to run as `codex`.
        let cat = ["/usr/bin/gnucat", "/bin/cat"]
            .into_iter()
            .find(|path| std::path::Path::new(path).exists())
            .unwrap();
        std::os::unix::fs::symlink(cat, &executable).unwrap();
        let (exit_tx, _) = mpsc::unbounded_channel();
        let (meta_tx, _) = mpsc::unbounded_channel();
        let mut manager = SessionManager::new(
            "/bin/sh".into(),
            config::FileConfig::default(),
            exit_tx,
            meta_tx,
            8044,
            None,
        );
        let session = manager.create_session(None).await;
        let pane_id = manager.snapshot_by_id(session).unwrap().windows[0].panes[0].id;
        let pane = manager.find_pane_mut(pane_id).unwrap();
        pane.pty.ensure_spawned(80, 24).unwrap();
        let input = pane.pty.input_tx.clone();
        let shell_pid = pane.pty.shell_pid().unwrap();
        // Titles from before detection are stale.
        let command = format!(
            "printf '\\033]2;Action Required\\007'; '{}'\r",
            executable.display()
        );
        input.send_wait(command.into_bytes()).await.unwrap();
        let state = Arc::new(RwLock::new(manager));
        spawn_agent_reaper(state.clone(), None);
        tokio::time::timeout(Duration::from_secs(8), async {
            while state.read().await.running_agent_panes().is_empty() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("process scan detects the agent");
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert_eq!(
            state.read().await.agent_status(pane_id).unwrap().state,
            AgentState::Unknown
        );
        // The fake agent (cat) echoes the title back.
        input
            .send_wait(b"\x1b]2;Action Required\x07\r".to_vec())
            .await
            .unwrap();
        let detected = tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                if state
                    .read()
                    .await
                    .agent_status(pane_id)
                    .is_some_and(|status| status.state == AgentState::Blocked)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await;
        assert!(
            detected.is_ok(),
            "screen manifest detects approval without hooks"
        );
        input.send_wait(vec![3]).await.unwrap();
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                if state.read().await.running_agent_panes().is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("Ctrl-C clears agent presence without an end hook");
        let pane_screen = state
            .read()
            .await
            .find_pane(pane_id)
            .unwrap()
            .pty
            .screen_snapshot();
        assert!(pane_screen.is_none(), "screen parsing stops with the agent");
        assert_eq!(
            state
                .read()
                .await
                .find_pane(pane_id)
                .unwrap()
                .pty
                .shell_pid(),
            Some(shell_pid)
        );
        state.write().await.kill_pane(session, pane_id);
        std::fs::remove_dir_all(directory).unwrap();
    }

    pub(super) fn config_state() -> super::AppState {
        use super::{config, Arc, RwLock, SessionManager};
        let (exit_tx, _) = tokio::sync::mpsc::unbounded_channel();
        let (meta_tx, _) = tokio::sync::mpsc::unbounded_channel();
        Arc::new(RwLock::new(SessionManager::new(
            "/bin/sh".into(),
            config::FileConfig::default(),
            exit_tx,
            meta_tx,
            8004,
            None,
        )))
    }

    #[tokio::test]
    async fn concurrent_saves_keep_every_change() {
        use super::config::ConfigUpdate;
        let dir = std::env::temp_dir().join(format!("oodi-save-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        std::fs::write(&path, "# mine\n").unwrap();
        let state = config_state();
        let updates = [
            ConfigUpdate {
                animations: Some(false),
                ..ConfigUpdate::default()
            },
            ConfigUpdate {
                show_pane_titles: Some(false),
                ..ConfigUpdate::default()
            },
            ConfigUpdate {
                font_size: Some(15.0),
                ..ConfigUpdate::default()
            },
            ConfigUpdate {
                scrollback: Some(5000),
                ..ConfigUpdate::default()
            },
            ConfigUpdate {
                wallpaper_opacity: Some(0.5),
                ..ConfigUpdate::default()
            },
            ConfigUpdate {
                backdrop_blur: Some(3.0),
                ..ConfigUpdate::default()
            },
        ];
        let saves = updates.iter().map(|update| {
            let (path, state) = (path.clone(), state.clone());
            let update = update.clone();
            tokio::spawn(async move { super::save_config(&path, &update, &state).await })
        });
        for save in futures_util::future::join_all(saves).await {
            save.unwrap().unwrap();
        }
        let text = std::fs::read_to_string(&path).unwrap();
        for line in [
            "# mine",
            "animations = false",
            "show-pane-titles = false",
            "font-size = 15.0",
            "scrollback = 5000",
            "wallpaper-opacity = 0.5",
            "backdrop-blur = 3.0",
        ] {
            assert!(text.contains(line), "{line} missing from {text}");
        }
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["config.toml"]);
        let config = state.read().await.config().clone();
        assert!(!config.animations && !config.show_pane_titles);
        assert!(state.read().await.is_saved_config(&text));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn save_fails_without_writing_when_a_remote_palette_is_unavailable() {
        use super::{config, Arc};
        use std::sync::atomic::{AtomicBool, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/dark.yml", listener.local_addr().unwrap());
        let up = Arc::new(AtomicBool::new(false));
        tokio::spawn({
            let up = up.clone();
            async move {
                let palette = include_str!("../extras/colors/oodi-default-dark.yml");
                loop {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut request = [0; 4096];
                    let _ = socket.read(&mut request).await;
                    let response = if up.load(Ordering::SeqCst) {
                        format!(
                            "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{palette}",
                            palette.len()
                        )
                    } else {
                        "HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".into()
                    };
                    let _ = socket.write_all(response.as_bytes()).await;
                }
            }
        });
        let dir = std::env::temp_dir().join(format!("oodi-save-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        let original = format!("colors-dark = \"{url}\"\n");
        std::fs::write(&path, &original).unwrap();
        let state = config_state();
        let update = config::ConfigUpdate {
            console_level: Some("trace".into()),
            ..config::ConfigUpdate::default()
        };

        let error = super::save_config(&path, &update, &state)
            .await
            .unwrap_err();
        assert!(error.contains("503"), "{error}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert!(!state.read().await.is_saved_config(&original));

        up.store(true, Ordering::SeqCst);
        super::save_config(&path, &update, &state).await.unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("console-level = \"trace\""), "{text}");
        let config = state.read().await.config().clone();
        assert_eq!(config.colors_dark.as_deref(), Some(url.as_str()));
        assert!(config.config_error.is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
