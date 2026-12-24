//! Chats: agents run headless by `oodi agent-host` in a pane, shown in the
//! browser as a chat. The host is the authority for its chat's events; the
//! server keeps a copy for browsers and automation.

pub mod agents;
pub mod api;
pub mod cli;
pub mod drivers;
pub mod event;
pub mod host;
pub mod limit;
pub(crate) mod opencode;
pub mod render;
mod report_command;
pub mod resume;
pub mod sockets;
mod stderr;
pub mod store;
pub mod transcript;
