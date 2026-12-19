//! Each agent gets status hooks and a skill teaching it the oodi CLI.
//! A SessionStart hook names its pane, except for Grok Build, whose
//! hooks cannot add context. The skill runs `oodi skill show` and the
//! hook runs `oodi skill context` to read from the installed oodi.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::Method;
use serde::Serialize;
use serde_json::{json, Value};

use crate::agent_hooks::{self, Owner};
use crate::agents::AgentCli;

/// The guide, also the skill `npx skills add oodi-dev/oodi` installs.
const SKILL_SOURCE: &str = include_str!("../skills/oodi/SKILL.md");

/// Marks a skill `oodi skill setup` installed.
const MARKER: &str =
    "<!-- Installed by \"oodi skill setup\". Remove it with \"oodi skill remove\". -->";

/// Ends the context hook's command, marking it as oodi's.
const CONTEXT_MARKER: &str = " # oodi-context";

/// Bump when the stub changes, so `context` can tell an old one.
const STUB_VERSION: &str = "1";

#[derive(clap::Subcommand, Clone)]
pub enum SkillCommand {
    /// Set up Claude Code, Codex, Antigravity CLI, Grok Build, OpenCode, and GitHub Copilot CLI when found,
    /// or select agents with --agent. Each gets status hooks and the oodi
    /// skill. All except Grok Build also get a hook that tells them their pane.
    /// With no agent found, install only the skill in ~/.agents/skills.
    /// Run again to update what an older oodi installed.
    Setup {
        /// Only this agent. Repeatable.
        #[arg(long = "agent", value_enum, value_name = "AGENT")]
        agents: Vec<AgentCli>,
        /// Report what would change without changing anything.
        #[arg(long)]
        dry_run: bool,
        /// Replace a skill named oodi that oodi didn't install (moved to the trash).
        #[arg(long)]
        force: bool,
        /// Print the result as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Report what is installed for each agent.
    Status {
        /// Only this agent. Repeatable.
        #[arg(long = "agent", value_enum, value_name = "AGENT")]
        agents: Vec<AgentCli>,
        /// Print the result as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Remove what setup installed, leaving a skill oodi didn't install and
    /// every other hook alone.
    Remove {
        /// Only this agent. Repeatable.
        #[arg(long = "agent", value_enum, value_name = "AGENT")]
        agents: Vec<AgentCli>,
        /// Report what would change without changing anything.
        #[arg(long)]
        dry_run: bool,
        /// Print the result as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Print the guide the skill gives agents.
    Show,
    /// Print the SessionStart hook's context for this pane.
    #[command(hide = true)]
    Context {
        #[arg(long, value_enum)]
        agent: Option<AgentCli>,
    },
}

impl AgentCli {
    /// How the user invokes the skill by name.
    fn invocation(self) -> &'static str {
        match self {
            AgentCli::Claude
            | AgentCli::Agy
            | AgentCli::Grok
            | AgentCli::Opencode
            | AgentCli::Copilot => "/oodi",
            AgentCli::Codex => "$oodi",
        }
    }

    /// Where it reads the skill.
    fn skill_dir(self, home: &Path) -> PathBuf {
        match self {
            AgentCli::Claude => agent_hooks::claude_dir(home).join("skills").join("oodi"),
            // Copilot stops reading shared skills with a custom home.
            AgentCli::Copilot if agent_hooks::copilot_dir(home) != home.join(".copilot") => {
                agent_hooks::copilot_dir(home).join("skills/oodi")
            }
            AgentCli::Codex | AgentCli::Grok | AgentCli::Opencode | AgentCli::Copilot => {
                shared_dir(home)
            }
            AgentCli::Agy => agent_hooks::antigravity_dir(home)
                .join("skills")
                .join("oodi"),
        }
    }

    /// It left its config behind, or it is on `PATH`.
    fn found(self, home: &Path) -> bool {
        self.configured(home) || crate::vscode::find_on_path(self.program()).is_some()
    }

    fn configured(self, home: &Path) -> bool {
        match self {
            AgentCli::Claude => agent_hooks::claude_dir(home).is_dir(),
            AgentCli::Codex => agent_hooks::codex_dir(home).is_dir(),
            AgentCli::Agy => home.join(".gemini/antigravity-cli").is_dir(),
            AgentCli::Opencode => agent_hooks::opencode_dir(home).is_dir(),
            AgentCli::Copilot => agent_hooks::copilot_dir(home).is_dir(),
            AgentCli::Grok => agent_hooks::grok_dir(home).is_dir(),
        }
    }

    fn context_path(self, status: &Path) -> PathBuf {
        if self == Self::Opencode {
            status.with_file_name("oodi-context.js")
        } else {
            status.to_owned()
        }
    }

    /// The SessionStart hook naming the pane. Grok Build cannot add context.
    fn context_hook(self) -> Option<Hooks> {
        // Antigravity and Copilot expect a JSON object even when there is nothing to say.
        let fallback = match self {
            AgentCli::Agy | AgentCli::Copilot => "printf '{}'",
            AgentCli::Claude | AgentCli::Codex => "true",
            AgentCli::Grok => return None,
            AgentCli::Opencode => {
                return Some(Hooks::Plugin(include_str!(
                    "../extras/opencode/oodi-context.js"
                )))
            }
        };
        let command = format!(
            "\"${{OODI_BIN:-oodi}}\" skill context --agent {} 2>/dev/null || {fallback}{CONTEXT_MARKER}",
            self.program()
        );
        let handler = json!({ "type": "command", "command": command, "timeout": 5 });
        Some(match self {
            AgentCli::Copilot => Hooks::Merged {
                generated: json!({
                    "version": 1,
                    "hooks": { "sessionStart": [
                        { "type": "command", "bash": command, "timeoutSec": 5 }
                    ] }
                }),
                is_ours: is_context_hook,
            },
            AgentCli::Agy => Hooks::Named {
                generated: json!({ "oodi-context": { "SessionStart": [handler] } }),
                is_ours: is_context_hook,
            },
            _ => Hooks::Merged {
                generated: json!({ "hooks": { "SessionStart": [{ "hooks": [handler] }] } }),
                is_ours: is_context_hook,
            },
        })
    }

    /// The hooks reporting its state.
    fn status_hooks(self) -> Hooks {
        let Some(generated) = self.generated_hooks() else {
            return Hooks::Plugin(self.hook_snippet());
        };
        match self {
            AgentCli::Agy => Hooks::Named {
                generated,
                is_ours: agent_hooks::is_oodi_hook,
            },
            AgentCli::Copilot => Hooks::Merged {
                generated,
                is_ours: agent_hooks::is_copilot_hook,
            },
            _ => Hooks::Merged {
                generated,
                is_ours: agent_hooks::is_oodi_hook,
            },
        }
    }

    /// Its status hooks are installed.
    fn has_oodi_hooks(self) -> bool {
        self.hook_path().is_ok_and(|path| {
            matches!(
                hooks_state(&path, &self.status_hooks()),
                Ok(Installed::Current | Installed::Outdated)
            )
        })
    }

    /// Whether anything setup installs for this agent is missing or from another
    /// oodi version.
    fn incomplete(self) -> bool {
        let Ok(home) = home() else {
            return false;
        };
        let Ok(path) = self.hook_path() else {
            return false;
        };
        let stale = |state: Installed| matches!(state, Installed::Missing | Installed::Outdated);
        let skill = skill_state(&self.skill_dir(&home));
        let context = self
            .context_hook()
            .and_then(|hook| hooks_state(&self.context_path(&path), &hook).ok());
        let status = hooks_state(&path, &self.status_hooks()).ok();
        stale(skill) || context.is_some_and(stale) || status.is_some_and(stale)
    }
}

/// Hooks setup puts in an agent's config file. `is_ours` picks out the
/// handlers oodi installed.
enum Hooks {
    Plugin(&'static str),
    /// Handlers in `hooks.<event>` groups, among the user's.
    Merged {
        generated: Value,
        is_ours: fn(&Value) -> bool,
    },
    /// Antigravity's: whole hooks named at the top level. One of oodi's
    /// names holding a handler oodi didn't write is the user's.
    Named {
        generated: Value,
        is_ours: fn(&Value) -> bool,
    },
}

impl Hooks {
    fn read(&self, path: &Path) -> Result<Option<Value>, String> {
        if !matches!(self, Self::Plugin(_)) {
            return agent_hooks::read(path);
        }
        match fs::read_to_string(path) {
            Ok(text) => Ok(Some(Value::String(text))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("cannot read {}: {e}", path.display())),
        }
    }

    fn write(&self, path: &Path, config: &Value) -> Result<(), String> {
        match self {
            Self::Plugin(source) => agent_hooks::write_config(path, source),
            _ => agent_hooks::write_json(path, config),
        }
    }

    fn owner(&self, config: &Value) -> Owner {
        match self {
            Hooks::Plugin(_) => {
                if config.as_str().and_then(|s| s.lines().next())
                    == Some("// Installed by oodi skill setup.")
                {
                    Owner::Ours
                } else {
                    Owner::Foreign
                }
            }
            Hooks::Merged { generated, is_ours } => {
                if agent_hooks::contains(config, generated, *is_ours) {
                    Owner::Ours
                } else {
                    Owner::Absent
                }
            }
            Hooks::Named { generated, is_ours } => {
                agent_hooks::named_owners(config, generated, *is_ours)
            }
        }
    }

    /// `config` with these hooks.
    fn merged(&self, path: &Path, config: Option<Value>) -> Result<Value, String> {
        match self {
            Hooks::Merged { generated, is_ours } => {
                agent_hooks::merged(path, config, generated, *is_ours)
            }
            Hooks::Plugin(source) => Ok(Value::String(source.to_string())),
            Hooks::Named { generated, is_ours } => {
                agent_hooks::with_named(path, config, generated, *is_ours)
            }
        }
    }

    /// `config` without these hooks; `None` if it had none.
    fn without(&self, config: &Value) -> Option<Value> {
        match self {
            Hooks::Merged { generated, is_ours } => {
                agent_hooks::without(config, generated, *is_ours)
            }
            Hooks::Plugin(_) => Some(Value::Null),
            Hooks::Named { generated, is_ours } => {
                agent_hooks::without_named(config, generated, *is_ours)
            }
        }
    }
}

fn shared_dir(home: &Path) -> PathBuf {
    home.join(".agents").join("skills").join("oodi")
}

fn is_context_hook(handler: &Value) -> bool {
    handler
        .get("command")
        .or_else(|| handler.get("bash"))
        .and_then(Value::as_str)
        .is_some_and(|command| command.ends_with(CONTEXT_MARKER))
}

/// `SKILL_SOURCE`'s frontmatter and body.
fn split_source() -> (&'static str, &'static str) {
    let rest = SKILL_SOURCE
        .strip_prefix("---\n")
        .expect("SKILL.md starts with frontmatter");
    let end = rest.find("\n---\n").expect("SKILL.md's frontmatter ends");
    (&rest[..end], rest[end + 5..].trim_start())
}

pub fn guide() -> &'static str {
    split_source().1
}

/// The SKILL.md `setup` installs: the guide's frontmatter, pointing at
/// `oodi skill show`.
fn stub() -> String {
    let description = split_source()
        .0
        .lines()
        .find(|line| line.starts_with("description:"))
        .expect("SKILL.md has a description");
    format!(
        "---\nname: oodi\n{description}\nmetadata:\n  oodi-stub: \"{STUB_VERSION}\"\n---\n\n\
         {MARKER}\n\n\
         Run `\"${{OODI_BIN:-oodi}}\" skill show` and follow the guide it prints. The guide\n\
         comes from the installed oodi, so it describes the commands that version has.\n\n\
         If the command fails, that oodi predates the guide: use `oodi --help` and\n\
         `oodi COMMAND --help`.\n"
    )
}

/// What setup installs.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Part {
    Skill,
    /// The SessionStart hook naming the pane.
    ContextHook,
    /// The hooks reporting the agent's state.
    StatusHooks,
}

impl Part {
    fn label(self) -> &'static str {
        match self {
            Part::Skill => "skill",
            Part::ContextHook => "context hook",
            Part::StatusHooks => "status hooks",
        }
    }
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Change {
    Created,
    Updated,
    Replaced,
    Unchanged,
    /// A skill or named hook oodi didn't install is in the way.
    Conflict,
    /// Not installed, since the agent's skill wasn't.
    Skipped,
    Removed,
    /// Nothing to remove.
    Absent,
    /// A skill or named hook oodi didn't install, left alone.
    Kept,
    /// A shared skill another agent set up for oodi still reads.
    InUse,
    Failed,
}

#[derive(Serialize)]
struct Step {
    agents: Vec<AgentCli>,
    part: Part,
    path: PathBuf,
    change: Change,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn step(agents: Vec<AgentCli>, part: Part, path: PathBuf, result: Result<Change, String>) -> Step {
    let (change, error) = match result {
        Ok(change) => (change, None),
        Err(error) => (Change::Failed, Some(error)),
    };
    Step {
        agents,
        part,
        path,
        change,
        error,
    }
}

/// What is installed at a path.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Installed {
    Missing,
    /// As this oodi would install it.
    Current,
    /// By another oodi version.
    Outdated,
    /// A skill oodi didn't install.
    Foreign,
}

fn skill_state(dir: &Path) -> Installed {
    if fs::symlink_metadata(dir).is_err() {
        return Installed::Missing;
    }
    match fs::read_to_string(dir.join("SKILL.md")) {
        Ok(text) if text == stub() => Installed::Current,
        Ok(text) if text.contains(MARKER) => Installed::Outdated,
        // An empty directory, or a symlink whose target is gone, as a skill
        // shared through a symlink leaves after its removal.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && holds_nothing(dir) => {
            Installed::Missing
        }
        _ => Installed::Foreign,
    }
}

fn holds_nothing(dir: &Path) -> bool {
    match fs::read_dir(dir) {
        Ok(mut entries) => entries.next().is_none(),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

/// `dir`, or a dangling symlink's target, created.
fn create_skill_dir(dir: &Path) -> Result<(), String> {
    let target = match fs::read_link(dir) {
        Ok(target) if !dir.exists() => dir.parent().map_or(target.clone(), |p| p.join(target)),
        _ => dir.to_path_buf(),
    };
    fs::create_dir_all(&target).map_err(|e| format!("cannot create {}: {e}", target.display()))
}

fn hooks_state(path: &Path, hooks: &Hooks) -> Result<Installed, String> {
    let Some(config) = hooks.read(path)? else {
        return Ok(Installed::Missing);
    };
    Ok(match hooks.owner(&config) {
        Owner::Absent => Installed::Missing,
        Owner::Foreign => Installed::Foreign,
        Owner::Ours if hooks.merged(path, Some(config.clone()))? == config => Installed::Current,
        Owner::Ours => Installed::Outdated,
    })
}

fn install_hooks(path: &Path, hooks: &Hooks, dry_run: bool) -> Result<Change, String> {
    let config = hooks.read(path)?;
    let owner = config.as_ref().map_or(Owner::Absent, |c| hooks.owner(c));
    if owner == Owner::Foreign {
        return Ok(Change::Conflict);
    }
    let merged = hooks.merged(path, config.clone())?;
    if config.as_ref() == Some(&merged) {
        return Ok(Change::Unchanged);
    }
    if !dry_run {
        hooks.write(path, &merged)?;
    }
    Ok(if owner == Owner::Ours {
        Change::Updated
    } else {
        Change::Created
    })
}

fn remove_hooks(path: &Path, hooks: &Hooks, dry_run: bool) -> Result<Change, String> {
    let Some(config) = hooks.read(path)? else {
        return Ok(Change::Absent);
    };
    if hooks.owner(&config) == Owner::Foreign {
        return Ok(Change::Kept);
    }
    let Some(config) = hooks.without(&config) else {
        return Ok(Change::Absent);
    };
    // Through a symlink too, as setup wrote it.
    if !dry_run {
        if matches!(hooks, Hooks::Plugin(_)) {
            fs::remove_file(path).map_err(|e| format!("cannot remove {}: {e}", path.display()))?;
        } else {
            agent_hooks::write_json(path, &config)?;
        }
    }
    Ok(Change::Removed)
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "cannot resolve the home directory".into())
}

/// Skill directories with the agents reading each, in order.
fn skill_dirs(agents: &[AgentCli], home: &Path) -> Vec<(PathBuf, Vec<AgentCli>)> {
    let mut dirs: Vec<(PathBuf, Vec<AgentCli>)> = Vec::new();
    for &agent in agents {
        let dir = agent.skill_dir(home);
        match dirs.iter_mut().find(|(path, _)| *path == dir) {
            Some((_, readers)) => readers.push(agent),
            None => dirs.push((dir, vec![agent])),
        }
    }
    dirs
}

fn write_skill(dir: &Path, replace: bool) -> Result<(), String> {
    if replace {
        trash::delete(dir)
            .map_err(|e| format!("cannot move {} to the trash: {e}", dir.display()))?;
    }
    create_skill_dir(dir)?;
    let file = dir.join("SKILL.md");
    fs::write(&file, stub()).map_err(|e| format!("cannot write {}: {e}", file.display()))
}

fn remove_skill(dir: &Path) -> Result<(), String> {
    let file = dir.join("SKILL.md");
    fs::remove_file(&file).map_err(|e| format!("cannot remove {}: {e}", file.display()))?;
    // Only if nothing else was put there.
    let _ = fs::remove_dir(dir);
    Ok(())
}

fn setup(agents: &[AgentCli], dry_run: bool, force: bool) -> Result<Vec<Step>, String> {
    let home = home()?;
    let agents: Vec<AgentCli> = if agents.is_empty() {
        AgentCli::ALL
            .into_iter()
            .filter(|a| a.found(&home))
            .collect()
    } else {
        agents.to_vec()
    };
    let mut steps = Vec::new();
    let dirs = if agents.is_empty() {
        vec![(shared_dir(&home), Vec::new())]
    } else {
        skill_dirs(&agents, &home)
    };
    for (dir, readers) in dirs {
        let result = match skill_state(&dir) {
            Installed::Missing => Ok(Change::Created),
            Installed::Current => Ok(Change::Unchanged),
            Installed::Outdated => Ok(Change::Updated),
            Installed::Foreign if force => Ok(Change::Replaced),
            Installed::Foreign => Ok(Change::Conflict),
        };
        let result = match result {
            Ok(change @ (Change::Created | Change::Updated | Change::Replaced)) if !dry_run => {
                write_skill(&dir, change == Change::Replaced).map(|()| change)
            }
            result => result,
        };
        steps.push(step(readers, Part::Skill, dir, result));
    }
    for agent in agents {
        let path = agent.hook_path()?;
        if let Some(hook) = agent.context_hook() {
            let path = agent.context_path(&path);
            let dir = agent.skill_dir(&home);
            // The hook points at the skill, so it waits for one.
            let skill_ok = steps.iter().any(|s| {
                s.part == Part::Skill
                    && s.path == dir
                    && matches!(
                        s.change,
                        Change::Created | Change::Updated | Change::Replaced | Change::Unchanged
                    )
            });
            let result = if skill_ok {
                install_hooks(&path, &hook, dry_run)
            } else {
                Ok(Change::Skipped)
            };
            steps.push(step(vec![agent], Part::ContextHook, path, result));
        }
        let result = install_hooks(&path, &agent.status_hooks(), dry_run);
        steps.push(step(vec![agent], Part::StatusHooks, path, result));
    }
    Ok(steps)
}

fn remove(agents: &[AgentCli], dry_run: bool) -> Result<Vec<Step>, String> {
    let home = home()?;
    let all = agents.is_empty();
    let agents = if all {
        AgentCli::ALL.to_vec()
    } else {
        agents.to_vec()
    };
    let mut steps = Vec::new();
    let mut dirs = skill_dirs(&agents, &home);
    let shared = shared_dir(&home);
    if all && !dirs.iter().any(|(dir, _)| *dir == shared) {
        dirs.push((shared, Vec::new()));
    }
    for (dir, readers) in dirs {
        let in_use =
            !all && !other_readers(&dir, &agents, &home, AgentCli::has_oodi_hooks).is_empty();
        let result = match skill_state(&dir) {
            Installed::Missing => Ok(Change::Absent),
            Installed::Foreign => Ok(Change::Kept),
            Installed::Current | Installed::Outdated if in_use => Ok(Change::InUse),
            Installed::Current | Installed::Outdated if dry_run => Ok(Change::Removed),
            Installed::Current | Installed::Outdated => {
                remove_skill(&dir).map(|()| Change::Removed)
            }
        };
        steps.push(step(readers, Part::Skill, dir, result));
    }
    for agent in agents {
        let path = agent.hook_path()?;
        if let Some(hook) = agent.context_hook() {
            let path = agent.context_path(&path);
            let result = remove_hooks(&path, &hook, dry_run);
            steps.push(step(vec![agent], Part::ContextHook, path, result));
        }
        let result = remove_hooks(&path, &agent.status_hooks(), dry_run);
        steps.push(step(vec![agent], Part::StatusHooks, path, result));
    }
    Ok(steps)
}

/// Agents besides `removing` that read the skill in `dir` and, by
/// `set_up`, are set up for oodi.
fn other_readers(
    dir: &Path,
    removing: &[AgentCli],
    home: &Path,
    set_up: impl Fn(AgentCli) -> bool,
) -> Vec<AgentCli> {
    AgentCli::ALL
        .into_iter()
        .filter(|agent| !removing.contains(agent))
        .filter(|agent| agent.skill_dir(home) == dir)
        .filter(|agent| set_up(*agent))
        .collect()
}

/// `path` with the home directory as `~`.
fn tilde(path: &Path, home: &Path) -> String {
    match path.strip_prefix(home) {
        Ok(rest) => format!("~/{}", rest.display()),
        Err(_) => path.display().to_string(),
    }
}

fn snake(value: impl Serialize) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

fn print_steps(action: &str, steps: &[Step], dry_run: bool, json: bool) -> i32 {
    let failed = steps
        .iter()
        .any(|s| matches!(s.change, Change::Failed | Change::Conflict));
    if json {
        let report = json!({ "action": action, "dry_run": dry_run, "steps": steps });
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
        return failed as i32;
    }
    let home = dirs::home_dir().unwrap_or_default();
    for step in steps {
        let agents = if step.agents.is_empty() {
            "shared".to_owned()
        } else {
            step.agents
                .iter()
                .map(|a| a.label())
                .collect::<Vec<_>>()
                .join(", ")
        };
        println!(
            "{:<13} {:<10} {}  ({agents})",
            step.part.label(),
            snake(step.change),
            tilde(&step.path, &home)
        );
        if let Some(error) = &step.error {
            println!("              {error}");
        }
    }
    if dry_run {
        println!("\nDry run: nothing was changed.");
    }
    let conflict = |skill: bool| {
        steps
            .iter()
            .any(|s| s.change == Change::Conflict && (s.part == Part::Skill) == skill)
    };
    if conflict(true) {
        println!(
            "\nA skill named oodi that oodi didn't install was left alone, and the \
             context hook that points at it wasn't added. Run again with --force to \
             replace it."
        );
    }
    if steps.iter().any(|s| s.change == Change::InUse) {
        println!(
            "\nThe shared skill stays, since another agent set up for oodi reads it. \
             Remove that agent's setup too, or run remove without --agent, to remove it."
        );
    }
    if conflict(false) {
        println!(
            "\nA hook oodi didn't write already has the name oodi uses, so it was \
             left alone. Rename it and run setup again."
        );
    }
    let hook_changed = |agent: Option<AgentCli>| {
        steps.iter().any(|s| {
            s.part != Part::Skill
                && agent.is_none_or(|agent| s.agents.contains(&agent))
                && matches!(
                    s.change,
                    Change::Created | Change::Updated | Change::Removed
                )
        })
    };
    if hook_changed(None) {
        let verb = if dry_run { "would need" } else { "need" };
        println!("\nRunning agents {verb} a restart to load the change.");
    }
    if action == "setup" && hook_changed(Some(AgentCli::Codex)) {
        println!(
            "Codex skips new and changed hooks until you trust them: run /hooks in \
             Codex and trust oodi's."
        );
    }
    failed as i32
}

fn status(agents: &[AgentCli], json: bool) -> i32 {
    let home = match home() {
        Ok(home) => home,
        Err(error) => return fail(&error),
    };
    let state = |result: Result<Installed, String>, path: PathBuf| match result {
        Ok(state) => json!({ "path": path, "state": state }),
        Err(error) => json!({ "path": path, "state": "error", "error": error }),
    };
    let selected = AgentCli::ALL
        .into_iter()
        .filter(|a| agents.is_empty() || agents.contains(a));
    let rows: Vec<Value> = selected
        .clone()
        .map(|agent| {
            let path = agent.hook_path().unwrap_or_default();
            let dir = agent.skill_dir(&home);
            let skill = state(Ok(skill_state(&dir)), dir);
            let context = agent.context_hook().map(|hook| {
                let path = agent.context_path(&path);
                state(hooks_state(&path, &hook), path)
            });
            let status_hooks = state(hooks_state(&path, &agent.status_hooks()), path.clone());
            json!({
                "agent": agent,
                "found": agent.found(&home),
                "skill": skill,
                "context_hook": context,
                "status_hooks": status_hooks,
            })
        })
        .collect();
    if json {
        println!("{}", serde_json::to_string_pretty(&rows).unwrap());
        return 0;
    }
    let mut stale = false;
    for (agent, row) in selected.zip(&rows) {
        let found = if row["found"] == true {
            "found"
        } else {
            "not found"
        };
        println!("{} ({found})", agent.label());
        for part in [Part::Skill, Part::ContextHook, Part::StatusHooks] {
            let entry = &row[snake(part)];
            if entry.is_null() {
                continue;
            }
            let state = entry["state"].as_str().unwrap_or_default();
            stale |= state != "current";
            let path = PathBuf::from(entry["path"].as_str().unwrap_or_default());
            println!("  {:<13} {state:<9} {}", part.label(), tilde(&path, &home));
            if let Some(error) = entry["error"].as_str() {
                println!("                {error}");
            }
        }
    }
    if stale {
        println!("\nRun \"oodi skill setup\" to install or update them.");
    }
    0
}

/// The hook's text: where the agent runs, as JSON the agent reads.
async fn context(profile: Option<&str>, agent: Option<AgentCli>) -> i32 {
    let Some(pane) = std::env::var("OODI_PANE_ID")
        .ok()
        .and_then(|id| uuid::Uuid::parse_str(&id).ok())
    else {
        if matches!(agent, Some(AgentCli::Agy | AgentCli::Copilot)) {
            println!("{{}}");
        }
        return 0;
    };
    // Guest credentials can't list panes; the ID alone still helps.
    let panes = crate::api_client::request(
        profile,
        Method::GET,
        "/api/panes",
        None,
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|body| serde_json::from_str::<Vec<Value>>(&body).ok())
    .unwrap_or_default();
    let place = panes.iter().find(|p| p["pane_id"] == pane.to_string());
    let workspace = crate::api_client::request(
        profile,
        Method::GET,
        &format!("/api/panes/{pane}/workspace"),
        None,
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|body| serde_json::from_str::<Value>(&body).ok());
    let outdated = agent.is_some_and(AgentCli::incomplete);
    let mut text = context_text(pane, place, agent.map(AgentCli::invocation), outdated);
    if let Some(workspace) = &workspace {
        text.push_str(&workspace_text(workspace));
    }
    println!("{}", context_output(agent, text));
    0
}

/// Claude Code and Codex read `additionalContext`; Antigravity injects steps.
fn context_output(agent: Option<AgentCli>, text: String) -> Value {
    match agent {
        Some(AgentCli::Copilot) => json!({ "additionalContext": text }),
        Some(AgentCli::Agy) => json!({ "injectSteps": [
            { "systemMessage": { "systemMessage": text } }
        ] }),
        _ => json!({ "hookSpecificOutput": {
            "hookEventName": "SessionStart",
            "additionalContext": text,
        } }),
    }
}

fn context_text(
    pane: uuid::Uuid,
    place: Option<&Value>,
    invocation: Option<&str>,
    outdated: bool,
) -> String {
    let mut text = String::new();
    match place {
        Some(p) => text.push_str(&format!(
            "You are running in an oodi pane: session {:?} (ID {}), window {} {:?}, pane {}.\n",
            p["session_name"].as_str().unwrap_or_default(),
            p["session_id"].as_str().unwrap_or_default(),
            p["window_index"],
            p["window_name"].as_str().unwrap_or_default(),
            p["pane_index"],
        )),
        None => text.push_str("You are running in an oodi pane.\n"),
    }
    text.push_str(&format!(
        "OODI_PANE_ID={pane}\n\
         `OODI_PANE_ID` is set in your shell, and oodi commands without `-t` act on \
         that pane. The user may be looking at another session or pane.\n\
         Use the `oodi` command (or \"$OODI_BIN\" if oodi isn't on PATH) to open \
         windows and panes, run commands in them, read their output, ask the user, and \
         coordinate other agents. "
    ));
    match invocation {
        Some(name) => text.push_str(&format!("The oodi skill ({name}) has")),
        None => text.push_str("The oodi skill has"),
    }
    text.push_str(
        " instructions and examples; if it isn't installed, run `oodi skill show` to \
         read the same guide.\n",
    );
    if outdated {
        text.push_str(
            "\nThe oodi setup for this agent is out of date or incomplete. Suggest \
             running `oodi skill setup` to update it.\n",
        );
    }
    text
}

/// Where the pane's workspace is, for agents in it: its branch, base, and
/// worktree, and whether a task owns it.
fn workspace_text(ws: &Value) -> String {
    let id = ws["id"].as_u64().unwrap_or_default();
    let checkout = match (ws["branch"].as_str(), ws["base"].as_str()) {
        (Some(branch), Some(base)) => format!("branch {branch:?}, from {base:?}"),
        (Some(branch), None) => format!("branch {branch:?}"),
        (None, Some(base)) => format!("a detached checkout of {base:?}"),
        (None, None) => "no branch yet".into(),
    };
    let mut text = format!(
        "\nThis pane is in oodi workspace W{id} ({:?}): a Git worktree at {} on {checkout}.",
        ws["title"].as_str().unwrap_or_default(),
        ws["worktree"].as_str().unwrap_or("(not yet created)"),
    );
    match serde_json::from_value::<crate::workspaces::Owner>(ws["owner"].clone()) {
        Ok(owner) => {
            text.push_str(&format!(" It belongs to oodi {}.\n", owner.describe()));
            if let Some(epic) = ws["epic"]["id"].as_u64() {
                let relation = if owner.task().is_some() {
                    "The task is part of"
                } else {
                    "The planner works on"
                };
                text.push_str(&format!(
                    "{relation} oodi epic E{epic} ({:?}), whose shared context docs \
                     are in {}: read them, and record decisions there. `oodi epic show E{epic}` \
                     prints the epic.\n",
                    ws["epic"]["title"].as_str().unwrap_or_default(),
                    ws["epic"]["dir"].as_str().unwrap_or("its folder"),
                ));
            }
        }
        Err(_) => text.push_str(
            " It is standalone: no task or pull request is expected; commit on its branch \
             as the user asks. `oodi workspace show` prints it.\n",
        ),
    }
    text
}

fn fail(error: &str) -> i32 {
    eprintln!("oodi: {error}");
    1
}

/// Runs the command. Returns the exit code.
pub async fn run(profile: Option<&str>, command: &SkillCommand) -> i32 {
    match command {
        SkillCommand::Setup {
            agents,
            dry_run,
            force,
            json,
        } => match setup(agents, *dry_run, *force) {
            Ok(steps) => print_steps("setup", &steps, *dry_run, *json),
            Err(error) => fail(&error),
        },
        SkillCommand::Remove {
            agents,
            dry_run,
            json,
        } => match remove(agents, *dry_run) {
            Ok(steps) => print_steps("remove", &steps, *dry_run, *json),
            Err(error) => fail(&error),
        },
        SkillCommand::Status { agents, json } => status(agents, *json),
        SkillCommand::Show => {
            print!("{}", guide());
            0
        }
        SkillCommand::Context { agent } => context(profile, *agent).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        std::env::temp_dir().join(format!("oodi-skill-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn shared_skill_stays_while_another_reader_is_set_up() {
        let home = Path::new("/home/u");
        let shared = shared_dir(home);
        let codex_set_up = |agent| agent == AgentCli::Codex;
        assert_eq!(
            other_readers(&shared, &[AgentCli::Grok], home, codex_set_up),
            [AgentCli::Codex]
        );
        assert_eq!(
            other_readers(&shared, &[AgentCli::Codex], home, |agent| agent
                == AgentCli::Grok),
            [AgentCli::Grok]
        );
        assert_eq!(
            other_readers(
                &AgentCli::Copilot.skill_dir(home),
                &[AgentCli::Codex],
                home,
                |agent| agent == AgentCli::Copilot
            ),
            [AgentCli::Copilot]
        );
        assert_eq!(
            other_readers(
                &shared,
                &[AgentCli::Codex, AgentCli::Grok, AgentCli::Copilot],
                home,
                |_| true
            ),
            [AgentCli::Opencode]
        );
        // Removing every reader, or the only one set up, removes it.
        assert!(other_readers(
            &shared,
            &[
                AgentCli::Grok,
                AgentCli::Codex,
                AgentCli::Opencode,
                AgentCli::Copilot
            ],
            home,
            |_| true
        )
        .is_empty());
        assert!(other_readers(&shared, &[AgentCli::Grok], home, |_| false).is_empty());
        // Claude Code's skill is its own.
        let claude = AgentCli::Claude.skill_dir(home);
        assert!(other_readers(&claude, &[AgentCli::Claude], home, |_| true).is_empty());
    }

    #[test]
    fn copilot_flat_hooks_preserve_user_commands() {
        let path = temp();
        let template = AgentCli::Copilot.generated_hooks().unwrap();
        let unmarked = template["hooks"]["Stop"][0]["bash"]
            .as_str()
            .unwrap()
            .strip_suffix(" # oodi-notify")
            .unwrap();
        let original = json!({"version": 1, "hooks": {
            "SessionStart": [{"type": "command", "bash": "echo user"}],
            "Stop": [{"type": "command", "bash": unmarked, "powershell": "echo custom"}]
        }});
        let status = AgentCli::Copilot.status_hooks();
        let context = AgentCli::Copilot.context_hook().unwrap();
        let install = |config| {
            let config = status.merged(&path, Some(config)).unwrap();
            context.merged(&path, Some(config)).unwrap()
        };
        let installed = install(original.clone());
        assert_eq!(installed, install(installed.clone()));
        assert_eq!(
            installed["hooks"]["SessionStart"].as_array().unwrap().len(),
            2
        );
        let left = context
            .without(&status.without(&installed).unwrap())
            .unwrap();
        assert_eq!(left, original);
        assert_eq!(
            context_output(Some(AgentCli::Copilot), "here".into()),
            json!({"additionalContext":"here"})
        );
    }

    #[test]
    fn opencode_plugins_are_owned_independently() {
        let dir = temp();
        let status = dir.join("oodi.js");
        let agent = AgentCli::Opencode;
        let context = agent.context_path(&status);
        assert_eq!(context, dir.join("oodi-context.js"));
        for (path, hooks) in [
            (status, agent.status_hooks()),
            (context, agent.context_hook().unwrap()),
        ] {
            assert_eq!(install_hooks(&path, &hooks, true), Ok(Change::Created));
            assert_eq!(hooks_state(&path, &hooks), Ok(Installed::Missing));
            assert_eq!(install_hooks(&path, &hooks, false), Ok(Change::Created));
            assert_eq!(hooks_state(&path, &hooks), Ok(Installed::Current));
            assert_eq!(install_hooks(&path, &hooks, false), Ok(Change::Unchanged));
            for newline in ["\n", "\r\n"] {
                fs::write(
                    &path,
                    format!("// Installed by oodi skill setup.{newline}// old"),
                )
                .unwrap();
                assert_eq!(hooks_state(&path, &hooks), Ok(Installed::Outdated));
                assert_eq!(install_hooks(&path, &hooks, false), Ok(Change::Updated));
            }
            assert_eq!(remove_hooks(&path, &hooks, true), Ok(Change::Removed));
            assert_eq!(remove_hooks(&path, &hooks, false), Ok(Change::Removed));
            assert!(!path.exists());
            fs::write(&path, "// user plugin").unwrap();
            assert_eq!(install_hooks(&path, &hooks, false), Ok(Change::Conflict));
            assert_eq!(remove_hooks(&path, &hooks, false), Ok(Change::Kept));
            assert_eq!(fs::read_to_string(&path).unwrap(), "// user plugin");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stub_keeps_the_guide_description() {
        let stub = stub();
        assert!(stub.starts_with("---\nname: oodi\ndescription: "));
        assert!(stub.contains(MARKER));
        assert!(stub.contains("skill show"));
        assert!(guide().starts_with("# oodi"));
    }

    #[test]
    fn hooks_merge_once_beside_others_and_remove_only_ours() {
        let path = Path::new("settings.json");
        let hook = AgentCli::Claude.context_hook().unwrap();
        let status = AgentCli::Claude.status_hooks();
        // The user's own hooks that mention the same words.
        let own = json!({ "hooks": {
            "SessionStart": [{ "hooks": [{ "type": "command", "command": "oodi skill context --agent claude" }] }],
            "Stop": [{ "hooks": [{ "type": "command", "command": "echo skill context # oodi-context" }] }],
        } });
        let once = hook.merged(path, Some(own.clone())).unwrap();
        let once = status.merged(path, Some(once)).unwrap();
        let twice = hook.merged(path, Some(once.clone())).unwrap();
        let twice = status.merged(path, Some(twice)).unwrap();
        assert_eq!(once, twice);
        let start = once["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(
            start.len(),
            3,
            "the user's, the context, and status: {start:?}"
        );

        let removed = hook.without(&once).unwrap();
        let removed = status.without(&removed).unwrap();
        assert_eq!(removed, own);
        assert!(hook.without(&removed).is_none());
    }

    #[test]
    fn antigravity_hooks_are_named_beside_the_users() {
        let dir = temp();
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("hooks.json");
        let own = json!({ "mine": { "Stop": [{ "command": "echo done" }] } });
        fs::write(&path, own.to_string()).unwrap();
        let (context, status) = (
            AgentCli::Agy.context_hook().unwrap(),
            AgentCli::Agy.status_hooks(),
        );
        assert_eq!(hooks_state(&path, &status), Ok(Installed::Missing));
        assert_eq!(install_hooks(&path, &context, false), Ok(Change::Created));
        assert_eq!(install_hooks(&path, &status, false), Ok(Change::Created));
        assert_eq!(install_hooks(&path, &status, false), Ok(Change::Unchanged));
        assert_eq!(hooks_state(&path, &status), Ok(Installed::Current));
        let installed: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(installed["mine"], own["mine"]);
        let command = installed["oodi-context"]["SessionStart"][0]["command"]
            .as_str()
            .unwrap();
        assert!(command.contains("--agent agy") && command.ends_with(CONTEXT_MARKER));
        assert!(installed["oodi"]["Stop"].is_array());

        // A changed hook is outdated, and updated in place.
        let mut changed = installed.clone();
        changed["oodi"]["Stop"] = json!([]);
        fs::write(&path, changed.to_string()).unwrap();
        assert_eq!(hooks_state(&path, &status), Ok(Installed::Outdated));
        assert_eq!(install_hooks(&path, &status, false), Ok(Change::Updated));

        assert_eq!(remove_hooks(&path, &context, false), Ok(Change::Removed));
        assert_eq!(remove_hooks(&path, &status, false), Ok(Change::Removed));
        assert_eq!(remove_hooks(&path, &status, false), Ok(Change::Absent));
        let left: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(left, own);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn antigravity_hooks_of_the_users_with_oodi_names_are_left_alone() {
        let dir = temp();
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("hooks.json");
        let theirs = json!({
            "oodi": { "Stop": [{ "command": "echo mine" }] },
            "oodi-context": { "SessionStart": [{ "command": "echo context" }] },
        });
        fs::write(&path, theirs.to_string()).unwrap();
        let (context, status) = (
            AgentCli::Agy.context_hook().unwrap(),
            AgentCli::Agy.status_hooks(),
        );
        assert_eq!(hooks_state(&path, &status), Ok(Installed::Foreign));
        assert_eq!(install_hooks(&path, &status, false), Ok(Change::Conflict));
        assert_eq!(install_hooks(&path, &context, false), Ok(Change::Conflict));
        assert_eq!(remove_hooks(&path, &status, false), Ok(Change::Kept));
        assert_eq!(remove_hooks(&path, &context, false), Ok(Change::Kept));
        let left: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(left, theirs);

        // oodi's, turned off in Antigravity, stays off through an update.
        fs::write(&path, "{}").unwrap();
        install_hooks(&path, &status, false).unwrap();
        let mut off: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        off["oodi"]["enabled"] = false.into();
        off["oodi"]["Stop"] = json!([]);
        fs::write(&path, off.to_string()).unwrap();
        assert_eq!(hooks_state(&path, &status), Ok(Installed::Outdated));
        assert_eq!(install_hooks(&path, &status, false), Ok(Change::Updated));
        let updated: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(updated["oodi"]["enabled"], false);
        assert!(!updated["oodi"]["Stop"].as_array().unwrap().is_empty());
        assert_eq!(hooks_state(&path, &status), Ok(Installed::Current));
        assert_eq!(remove_hooks(&path, &status, false), Ok(Change::Removed));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn antigravity_detection_requires_its_own_directory() {
        let home = temp();
        let gemini = home.join(".gemini");
        fs::create_dir_all(gemini.join("config")).unwrap();
        assert!(!AgentCli::Agy.configured(&home));
        fs::create_dir_all(gemini.join("antigravity-cli")).unwrap();
        assert!(AgentCli::Agy.configured(&home));
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn antigravity_context_is_an_injected_step() {
        let output = context_output(Some(AgentCli::Agy), "here".into());
        assert_eq!(
            output["injectSteps"][0]["systemMessage"]["systemMessage"],
            "here"
        );
        let output = context_output(Some(AgentCli::Claude), "here".into());
        assert_eq!(output["hookSpecificOutput"]["additionalContext"], "here");
    }

    #[test]
    fn skills_are_told_apart() {
        let dir = temp();
        assert_eq!(skill_state(&dir), Installed::Missing);
        write_skill(&dir, false).unwrap();
        assert_eq!(skill_state(&dir), Installed::Current);
        fs::write(dir.join("SKILL.md"), format!("old\n{MARKER}\n")).unwrap();
        assert_eq!(skill_state(&dir), Installed::Outdated);
        fs::write(dir.join("SKILL.md"), "---\nname: oodi\n---\nmine\n").unwrap();
        assert_eq!(skill_state(&dir), Installed::Foreign);
        fs::write(dir.join("SKILL.md"), stub()).unwrap();
        remove_skill(&dir).unwrap();
        assert!(!dir.exists());
        // An empty directory isn't a skill.
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(skill_state(&dir), Installed::Missing);
        fs::write(dir.join("notes.txt"), "mine").unwrap();
        assert_eq!(skill_state(&dir), Installed::Foreign);
    }

    /// A skill directory symlinked to another, as after one removal through
    /// it, is set up again through the link.
    #[cfg(unix)]
    #[test]
    fn a_dangling_skill_link_is_set_up_again() {
        let root = temp();
        fs::create_dir_all(&root).unwrap();
        let shared = root.join("shared");
        let link = root.join("link");
        std::os::unix::fs::symlink(&shared, &link).unwrap();
        assert_eq!(skill_state(&link), Installed::Missing);
        write_skill(&link, false).unwrap();
        assert_eq!(skill_state(&link), Installed::Current);
        assert_eq!(skill_state(&shared), Installed::Current);
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn removing_the_last_hook_keeps_a_symlinked_config() {
        let dir = temp();
        fs::create_dir_all(&dir).unwrap();
        let (target, link) = (dir.join("managed.json"), dir.join("settings.json"));
        fs::write(&target, "{}").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let hook = AgentCli::Claude.context_hook().unwrap();
        assert_eq!(install_hooks(&link, &hook, false), Ok(Change::Created));
        assert_eq!(remove_hooks(&link, &hook, false), Ok(Change::Removed));
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        let left: Value = serde_json::from_str(&fs::read_to_string(&target).unwrap()).unwrap();
        assert_eq!(left, json!({ "hooks": {} }));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn context_names_the_pane() {
        let pane = uuid::Uuid::new_v4();
        let place = json!({
            "session_name": "work", "session_id": "s", "window_index": 1,
            "window_name": "edit", "pane_index": 0,
        });
        let text = context_text(pane, Some(&place), Some("/oodi"), true);
        assert!(text.starts_with(
            "You are running in an oodi pane: session \"work\" (ID s), window 1 \"edit\", pane 0.\n"
        ));
        assert!(text.contains(&format!("OODI_PANE_ID={pane}")));
        assert!(text.contains("(/oodi)"));
        assert!(text.contains("out of date"));
    }

    #[test]
    fn context_names_the_workspace() {
        let text = workspace_text(&json!({
            "id": 12, "title": "Why it crashes", "branch": "ws-12", "base": "main",
            "worktree": "/src/repo-ws-12", "owner": null,
        }));
        assert!(
            text.contains("workspace W12 (\"Why it crashes\")"),
            "{text}"
        );
        assert!(text.contains("at /src/repo-ws-12 on branch \"ws-12\", from \"main\""));
        assert!(text.contains("standalone"));
        let text = workspace_text(&json!({"owner": {"epic": 2}}));
        assert!(text.contains("epic E2's planner"));
        assert!(!text.contains("standalone"));
        let text = workspace_text(&json!({
            "id": 3, "title": "t", "branch": null, "base": "v1.0", "worktree": "/w", "owner": {"task": 7},
        }));
        assert!(text.contains("a detached checkout of \"v1.0\""), "{text}");
        assert!(text.contains("task T7"));
        assert!(!text.contains("epic"));
        let text = workspace_text(&json!({
            "id": 3, "title": "t", "branch": "task-7", "base": "main", "worktree": "/w",
            "owner": {"task": 7}, "epic": {"id": 2, "title": "Ship", "dir": "/state/epics/2"},
        }));
        assert!(
            text.contains(
                "part of oodi epic E2 (\"Ship\"), whose shared context docs are in /state/epics/2"
            ),
            "{text}"
        );
    }
}
