//! Agent identities shared by skills, launchers, chats, and tasks.

use serde::{Deserialize, Serialize};

#[derive(
    Serialize,
    Deserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    Default,
    clap::ValueEnum,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub enum AgentCli {
    #[default]
    Claude,
    Codex,
    Agy,
    Grok,
    Opencode,
    Copilot,
}

impl AgentCli {
    pub const ALL: [Self; 6] = [
        Self::Claude,
        Self::Codex,
        Self::Agy,
        Self::Grok,
        Self::Opencode,
        Self::Copilot,
    ];

    pub const fn program(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
            Self::Grok => "grok",
            Self::Opencode => "opencode",
            Self::Copilot => "copilot",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Agy => "Antigravity CLI",
            Self::Grok => "Grok Build",
            Self::Opencode => "OpenCode",
            Self::Copilot => "GitHub Copilot CLI",
        }
    }

    pub fn supports_chat(self) -> bool {
        match self {
            Self::Claude
            | Self::Codex
            | Self::Agy
            | Self::Grok
            | Self::Opencode
            | Self::Copilot => true,
        }
    }

    pub fn require_chat_support(self) -> Result<(), String> {
        if self.supports_chat() {
            Ok(())
        } else {
            Err(format!("{} cannot run chats", self.label()))
        }
    }

    pub fn chat_agents() -> impl Iterator<Item = Self> {
        Self::ALL.into_iter().filter(|agent| agent.supports_chat())
    }

    pub fn supports_tasks(self) -> bool {
        match self {
            Self::Claude
            | Self::Codex
            | Self::Agy
            | Self::Grok
            | Self::Opencode
            | Self::Copilot => true,
        }
    }

    pub fn require_task_support(self) -> Result<(), String> {
        if self.supports_tasks() {
            Ok(())
        } else {
            Err(format!("{} cannot run tasks or workspaces", self.label()))
        }
    }

    pub fn supports_plan_limits(self) -> bool {
        match self {
            Self::Claude | Self::Codex | Self::Agy | Self::Grok | Self::Copilot => true,
            Self::Opencode => false,
        }
    }

    pub fn supports_telemetry(self) -> bool {
        match self {
            Self::Claude
            | Self::Codex
            | Self::Agy
            | Self::Grok
            | Self::Opencode
            | Self::Copilot => true,
        }
    }

    pub fn index(self) -> usize {
        self as usize
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::ValueEnum;

    #[test]
    fn agent_names_and_order_agree() {
        assert_eq!(AgentCli::ALL, AgentCli::value_variants());
        for (index, agent) in AgentCli::ALL.into_iter().enumerate() {
            assert_eq!(agent.index(), index);
            assert_eq!(
                agent.to_possible_value().unwrap().get_name(),
                agent.program()
            );
            assert_eq!(serde_json::to_value(agent).unwrap(), agent.program());
        }
    }

    #[test]
    fn task_agents_can_run_in_chat() {
        for agent in AgentCli::ALL {
            if agent.supports_tasks() {
                assert!(agent.supports_chat(), "{agent:?}");
            }
        }
    }
}
