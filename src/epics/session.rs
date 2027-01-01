//! One inventory for automatic cleanup and explicit consent.

use serde::{Deserialize, Serialize};

use super::{compact::CompactionPhase, EpicId};
use crate::session::{manager::SessionManager, SessionOwner};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct EpicSessionCheck {
    pub session_id: String,
    pub programs: Vec<EpicProgram>,
    pub unsaved: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct EpicProgram {
    pub window: String,
    pub pane_id: String,
    pub pid: Option<u32>,
    pub label: String,
}

pub(super) fn inspect(mgr: &SessionManager, id: EpicId) -> Result<EpicSessionCheck, String> {
    let owner = SessionOwner::Epic { id };
    let session = mgr
        .sessions
        .iter()
        .find(|s| s.owner == Some(owner))
        .ok_or_else(|| format!("E{id} has no session"))?;
    let epic = mgr.epics.get(id).ok_or_else(|| format!("No epic E{id}"))?;
    let dir = mgr.epics.dir(id).ok_or("No folder for the epic")?;
    let unsaved = crate::native_editor::unsaved_in(&dir)?;
    let shells: Vec<_> = session
        .windows
        .iter()
        .flat_map(|w| &w.panes)
        .filter(|p| p.chat.is_none())
        .filter_map(|p| p.pty.shell_pid())
        .collect();
    let children = crate::process::shell_children(&shells).ok_or("Couldn't check shell jobs")?;
    let mut programs = Vec::new();
    for window in &session.windows {
        for pane in &window.panes {
            let pty = &pane.pty;
            let mut add = |source: uuid::Uuid, pid, label| {
                programs.push(EpicProgram {
                    window: window.name.clone(),
                    pane_id: source.to_string(),
                    pid,
                    label,
                })
            };
            for popup in mgr.popups.iter().filter(|p| p.pane_id == pane.id) {
                let label = popup
                    .pty
                    .safe_program_label()
                    .map_or_else(|| "Popup".into(), |name| format!("Popup · {name}"));
                add(popup.id, popup.pty.shell_pid(), label);
            }
            let compacting = epic.compaction.as_ref().is_some_and(|c| {
                c.pane == Some(pane.id)
                    && matches!(
                        c.phase,
                        CompactionPhase::Starting | CompactionPhase::Running
                    )
            });
            if compacting {
                add(pane.id, pty.shell_pid(), "Compaction agent".into());
            } else if let Some(chat) = &pane.chat {
                add(
                    pane.id,
                    pty.shell_pid(),
                    format!("{} chat", chat.agent.program()),
                );
            }
            if pane.chat.is_some() {
                continue;
            }
            let foreground = pty.foreground_pgrp().map(|pid| pid as u32);
            // A finished pane handed off on upgrade retains only keep_open.
            if pty.keep_open() && pty.exited() {
                add(pane.id, None, "Retained output".into());
            } else if let Some(program) = pty.safe_program_label() {
                add(pane.id, foreground, program);
            } else if pty.runs_command() || (pty.child_alive() && foreground.is_none()) {
                add(pane.id, pty.shell_pid(), "Program".into());
            }
            for &(parent, pid) in &children {
                if Some(parent) == pty.shell_pid() && Some(pid) != foreground {
                    let name = crate::process::name(pid as i32)
                        .unwrap_or_else(|| format!("Process {pid}"));
                    add(pane.id, Some(pid), name);
                }
            }
        }
    }
    Ok(EpicSessionCheck {
        session_id: session.id.to_string(),
        programs,
        unsaved,
    })
}
