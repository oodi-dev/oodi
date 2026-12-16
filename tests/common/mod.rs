//! A real server with its own state and config, for tests of both.
#![allow(dead_code)]

use std::io::{ErrorKind, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

const TOKEN: &str = "test-token-for-a-real-server";

pub struct Fixture {
    pub dir: PathBuf,
    pub port: u16,
    /// Added to the environment, or replacing it.
    pub env: Vec<(String, String)>,
    server: Option<Child>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop();
        PORTS.lock().unwrap().retain(|port| *port != self.port);
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Ports of the fixtures running now.
static PORTS: Mutex<Vec<u16>> = Mutex::new(Vec::new());

/// A port no other fixture has, below those systems give out, which another
/// program could get before the server has this one.
fn reserve_port() -> u16 {
    for _ in 0..100 {
        let port = 20_000 + (uuid::Uuid::new_v4().as_u128() % 12_000) as u16;
        let mut ports = PORTS.lock().unwrap();
        if ports.contains(&port) {
            continue;
        }
        match std::net::TcpListener::bind(("127.0.0.1", port)) {
            Ok(_) => {
                ports.push(port);
                return port;
            }
            Err(error) if error.kind() == ErrorKind::AddrInUse => {}
            Err(error) => {
                drop(ports);
                panic!("can't bind port {port}: {error}");
            }
        }
    }
    panic!("no free port in 100 tries");
}

impl Fixture {
    pub fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("oodi-real-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("state/oodi/chats")).unwrap();
        std::fs::create_dir_all(dir.join("config/oodi")).unwrap();
        Self {
            dir,
            port: reserve_port(),
            env: Vec::new(),
            server: None,
        }
    }

    pub fn state(&self) -> PathBuf {
        self.dir.join("state/oodi")
    }

    pub fn command(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_oodi"));
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", &self.dir)
            .env("XDG_STATE_HOME", self.dir.join("state"))
            .env("XDG_CONFIG_HOME", self.dir.join("config"))
            .env("OODI_AUTH_TOKEN", TOKEN)
            .env("OODI_NO_UPDATE_CHECK", "1")
            .envs(self.env.iter().cloned())
            .current_dir(&self.dir)
            .stdin(Stdio::null());
        command
    }

    pub fn serve(&self) -> Command {
        let mut command = self.command();
        command.args(["--no-browser", "--shell", "/bin/sh", "--port"]);
        command.arg(self.port.to_string());
        command
    }

    pub async fn start(&mut self) {
        self.start_as(self.serve()).await;
    }

    /// Starts the server with `command`, from `serve`.
    pub async fn start_as(&mut self, mut command: Command) {
        let log = std::fs::File::create(self.dir.join("log")).unwrap();
        let child = command
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap();
        self.server = Some(child);
        until("the server to start", async || {
            self.request("GET", "/api/info", None).await.is_some()
        })
        .await;
    }

    pub fn stop(&mut self) {
        if let Some(mut server) = self.server.take() {
            unsafe { libc::kill(server.id() as libc::pid_t, libc::SIGTERM) };
            server.wait().unwrap();
        }
    }

    /// The server's reply, if it gives one.
    pub async fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Option<reqwest::Response> {
        let url = format!("http://127.0.0.1:{}{path}", self.port);
        let mut request = reqwest::Client::new()
            .request(method.parse().unwrap(), url)
            .bearer_auth(TOKEN);
        if let Some(body) = body {
            request = request
                .header("content-type", "application/json")
                .body(body.to_string());
        }
        request.send().await.ok()
    }

    pub async fn request(&self, method: &str, path: &str, body: Option<Value>) -> Option<Value> {
        let response = self.send(method, path, body).await?;
        let status = response.status();
        let body = response.text().await.ok()?;
        if !status.is_success() {
            eprintln!("{method} {path}: {status} {body}");
            return None;
        }
        Some(serde_json::from_str(&body).unwrap_or(Value::Null))
    }
}

pub async fn until(what: &str, done: impl AsyncFn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while !done().await {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// `command`'s output, killed if it runs on.
pub fn output(mut command: Command) -> Output {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("{command:?} kept running");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    child.stdout.unwrap().read_to_end(&mut stdout).unwrap();
    child.stderr.unwrap().read_to_end(&mut stderr).unwrap();
    Output {
        status,
        stdout,
        stderr,
    }
}
