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
}

impl AgentCli {
    pub const ALL: [Self; 4] = [Self::Claude, Self::Codex, Self::Agy, Self::Grok];

    pub const fn program(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
            Self::Grok => "grok",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Agy => "Antigravity CLI",
            Self::Grok => "Grok Build",
        }
    }

    pub fn supports_telemetry(self) -> bool {
        match self {
            Self::Claude | Self::Codex | Self::Grok => true,
            Self::Agy => false,
        }
    }

    pub fn index(self) -> usize {
        self as usize
    }
}

#[test]
fn agent_names_and_order_agree() {
    use clap::ValueEnum;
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
