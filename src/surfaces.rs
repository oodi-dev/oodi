//! The built-in browser, Neovim, and VS Code act on the server's machine as
//! its one user, so some clients don't get them: relayed tabs (oodi connect)
//! get no browser or VS Code, and in team mode nobody gets any of the three.

use axum::{
    extract::Request,
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::Value;

use crate::config::Editor;

/// The surfaces a client can't use.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Off {
    pub browser: bool,
    pub neovim: bool,
    pub vscode: bool,
}

impl Off {
    const ALL: Off = Off {
        browser: true,
        neovim: true,
        vscode: true,
    };
    pub const RELAYED: Off = Off {
        browser: true,
        neovim: false,
        vscode: true,
    };

    /// What the whole server turns off: everything in team mode.
    pub fn server() -> Off {
        if crate::team::url().is_some() {
            Off::ALL
        } else {
            Off::default()
        }
    }

    /// What a client turns off, given whether it came through the relay.
    pub fn client(relayed: bool) -> Off {
        let server = Off::server();
        if relayed {
            Off {
                neovim: server.neovim,
                ..Off::RELAYED
            }
        } else {
            server
        }
    }

    pub fn any(self) -> bool {
        self.browser || self.neovim || self.vscode
    }

    /// Whether `editor` is one of those turned off.
    pub fn editor(self, editor: Editor) -> bool {
        match editor {
            Editor::Neovim => self.neovim,
            Editor::Vscode => self.vscode,
            Editor::Native | Editor::Pane => false,
        }
    }

    /// The editor to use for `editor`: the native one in place of one that's off.
    pub fn fallback(self, editor: Editor) -> Editor {
        if self.editor(editor) {
            Editor::Native
        } else {
            editor
        }
    }

    /// Whether a request to `path` reaches a surface that's off.
    pub fn refuses(self, path: &str) -> bool {
        (self.browser && path == "/ws/browser")
            || (self.neovim && (path == "/ws/nvim" || path.starts_with("/api/nvim/")))
            || (self.vscode
                && (path == "/api/vscode"
                    || path.starts_with("/api/vscode/")
                    || path == "/vscode"
                    || path.starts_with("/vscode/")))
    }
}

/// Why a surface is refused in team mode.
pub const TEAM_MODE: &str = "Not available in team mode";

/// serde writes an internally tagged enum's tag first.
const CONFIG_PREFIX: &str = r#"{"type":"config","#;

/// Rewrites a pre-serialized control event for a client: a relayed one is
/// marked `relayed`, and surfaces `off` are taken out. Other events pass
/// through untouched, so only config events are parsed.
pub fn client_event(json: String, relayed: bool, off: Off) -> String {
    if !(relayed || off.any()) || !json.starts_with(CONFIG_PREFIX) {
        return json;
    }
    let Ok(mut message) = serde_json::from_str::<Value>(&json) else {
        return json;
    };
    let Some(config) = message.get_mut("config").and_then(Value::as_object_mut) else {
        return json;
    };
    if relayed {
        config.insert("relayed".into(), true.into());
    }
    if off.browser {
        config.insert("browser".into(), false.into());
    }
    let named = |value: &Value| {
        serde_json::from_value::<Editor>(value.clone()).is_ok_and(|editor| off.editor(editor))
    };
    if let Some(editors) = config.get_mut("editors").and_then(Value::as_array_mut) {
        editors.retain(|editor| !named(editor));
    }
    if config.get("editor").is_some_and(named) {
        config.insert("editor".into(), "native".into());
    }
    message.to_string()
}

/// Refuses the routes of surfaces the server turned off (team mode).
pub async fn refuse_off(request: Request, next: Next) -> Response {
    if Off::server().refuses(request.uri().path()) {
        return (StatusCode::FORBIDDEN, TEAM_MODE).into_response();
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{ColorMode, FileConfig};
    use crate::ws::control::ServerMessage;

    fn config_event(editor: Editor, editors: Vec<Editor>) -> String {
        let mut config = crate::config::resolve_binds(&FileConfig::default(), ColorMode::Dark);
        config.editor = editor;
        config.editors = editors;
        config.browser = true;
        serde_json::to_string(&ServerMessage::Config {
            config: Box::new(config),
        })
        .unwrap()
    }

    fn rewritten(json: String, relayed: bool, off: Off) -> Value {
        serde_json::from_str::<Value>(&client_event(json, relayed, off)).unwrap()["config"].clone()
    }

    #[test]
    fn relayed_config_drops_the_heavy_surfaces() {
        let all = vec![Editor::Native, Editor::Neovim, Editor::Vscode];
        let json = config_event(Editor::Vscode, all.clone());
        assert!(json.starts_with(CONFIG_PREFIX));
        let config = rewritten(json, true, Off::RELAYED);
        assert_eq!(config["relayed"], true);
        assert_eq!(config["browser"], false);
        assert_eq!(config["editors"], serde_json::json!(["native", "neovim"]));
        assert_eq!(config["editor"], "native");

        let state = r#"{"type":"state","sessions":[]}"#.to_string();
        assert_eq!(client_event(state.clone(), true, Off::RELAYED), state);
    }

    #[test]
    fn team_config_drops_all_three() {
        let all = vec![Editor::Native, Editor::Neovim, Editor::Vscode];
        let config = rewritten(config_event(Editor::Neovim, all.clone()), false, Off::ALL);
        assert_eq!(config["relayed"], false);
        assert_eq!(config["browser"], false);
        assert_eq!(config["editors"], serde_json::json!(["native"]));
        assert_eq!(config["editor"], "native");

        let config = rewritten(config_event(Editor::Pane, all.clone()), true, Off::ALL);
        assert_eq!(config["relayed"], true);
        assert_eq!(config["editor"], "pane");

        let json = config_event(Editor::Neovim, all);
        assert_eq!(client_event(json.clone(), false, Off::default()), json);
    }

    /// `refuses` sees the raw path, so an encoded one must not route to a surface.
    #[tokio::test]
    async fn encoded_paths_reach_no_surface() {
        use axum::{body::Body, routing::get, Router};
        use tower::ServiceExt;
        let app = Router::new()
            .route("/ws/nvim", get(|| async { "surface" }))
            .route("/vscode/{*path}", get(|| async { "surface" }));
        for path in [
            "/ws/%6Evim",
            "/ws/nvim/",
            "/vscode%2Fx",
            "/%76scode/x",
            "//ws/nvim",
        ] {
            assert!(!Off::ALL.refuses(path), "{path}");
            let request = axum::http::Request::get(path).body(Body::empty()).unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        }
    }

    #[test]
    fn routes_off() {
        for path in [
            "/ws/browser",
            "/ws/nvim",
            "/api/nvim/file",
            "/api/vscode",
            "/api/vscode/license",
            "/vscode",
            "/vscode/",
            "/vscode/static/x.js",
        ] {
            assert!(Off::ALL.refuses(path), "{path}");
        }
        for path in ["/api/sessions", "/vscodex", "/ws/nvimx", "/ws/editor"] {
            assert!(!Off::ALL.refuses(path), "{path}");
        }
        assert!(!Off::RELAYED.refuses("/ws/nvim"));
        assert!(Off::RELAYED.refuses("/vscode/x"));
        assert!(!Off::default().refuses("/ws/browser"));
    }
}
