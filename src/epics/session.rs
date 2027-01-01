//! One inventory for automatic cleanup and explicit consent.

use serde::{Deserialize, Serialize};

use super::{compact::CompactionPhase, EpicId};
use crate::session::{manager::SessionManager, SessionOwner};
use crate::workspaces::control::RunningProgram;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, schemars::JsonSchema)]
#[cfg_attr(test, derive(ts_rs::TS, utoipa::ToSchema))]
pub struct EpicSessionCheck {
    pub session_id: String,
    pub programs: Vec<RunningProgram>,
    pub unsaved: Vec<String>,
}

impl EpicSessionCheck {
    /// Each displayed job covers one matching job, even if its PID changed.
    pub(super) fn covers(mut self, current: &Self) -> bool {
        self.session_id == current.session_id
            && current.unsaved.iter().all(|doc| self.unsaved.contains(doc))
            && current.programs.iter().all(|program| {
                let Some(index) = self.programs.iter().position(|shown| shown.is(program)) else {
                    return false;
                };
                self.programs.swap_remove(index);
                true
            })
    }
}

pub(crate) fn inspect(mgr: &SessionManager, id: EpicId) -> Result<EpicSessionCheck, String> {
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
        .filter(|p| !p.pty.runs_command())
        .filter_map(|p| p.pty.shell_pid())
        .collect();
    let children = crate::process::shell_children(&shells).ok_or("Couldn't check shell jobs")?;
    let mut programs = Vec::new();
    for window in &session.windows {
        for pane in &window.panes {
            let pty = &pane.pty;
            let mut add = |pane_id, program: String, safe: Option<String>| {
                programs.push(RunningProgram {
                    window: window.name.clone(),
                    pane_id,
                    safe: safe.unwrap_or_else(|| program.clone()),
                    program,
                })
            };
            for popup in mgr.popups.iter().filter(|p| p.pane_id == pane.id) {
                let label = |name: Option<String>| {
                    name.map_or_else(|| "Popup".into(), |name| format!("Popup · {name}"))
                };
                add(
                    popup.id,
                    label(popup.pty.program_label()),
                    Some(label(popup.pty.safe_program_label())),
                );
            }
            let compacting = epic.compaction.as_ref().is_some_and(|c| {
                c.pane == Some(pane.id)
                    && (matches!(c.phase, CompactionPhase::Starting | CompactionPhase::Running)
                        // A follow-up can start before the runner leaves Review.
                        || mgr.chats.live_turn(pane.id))
            });
            if compacting {
                add(pane.id, "Compaction agent".into(), None);
            } else if let Some(chat) = &pane.chat {
                add(pane.id, format!("{} chat", chat.agent.program()), None);
            }
            let foreground = pty.foreground_pgrp().map(|pid| pid as u32);
            // A saved chat can outlive its host. Only a live one accounts for the foreground.
            if pane.chat.is_none() || !mgr.chats.live(pane.id) {
                // A finished pane handed off on upgrade retains only keep_open.
                if pty.keep_open() && pty.exited() {
                    add(pane.id, "Retained output".into(), None);
                } else if let Some(program) = pty.program_label() {
                    add(
                        pane.id,
                        program,
                        Some(pty.safe_program_label().unwrap_or_else(|| "Program".into())),
                    );
                } else if pty.runs_command() || (pty.child_alive() && foreground.is_none()) {
                    add(pane.id, "Program".into(), None);
                }
            }
            for &(parent, pid) in &children {
                if Some(parent) == pty.shell_pid() && Some(pid) != foreground {
                    let name =
                        crate::process::name(pid as i32).unwrap_or_else(|| "Shell job".into());
                    add(pane.id, name, None);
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
