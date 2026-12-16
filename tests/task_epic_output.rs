use std::process::{Output, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use axum::{http::StatusCode, response::IntoResponse, Router};
use tokio::net::TcpListener;
use tokio::process::Command;

async fn run(
    args: &[&str],
    reply: impl IntoResponse + Clone + Send + Sync + 'static,
    stdout: Stdio,
) -> Output {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(AtomicUsize::new(0));
    let count = requests.clone();
    let app = Router::new().fallback(move || {
        count.fetch_add(1, Ordering::Relaxed);
        std::future::ready(reply.clone())
    });
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let output = Command::new(env!("CARGO_BIN_EXE_oodi"))
        .env_clear()
        // Windows opens no sockets without it.
        .envs(std::env::var_os("SystemRoot").map(|root| ("SystemRoot", root)))
        .env("OODI_API_URL", url)
        .env("OODI_AUTH_TOKEN", "test")
        .env("OODI_PANE_ID", uuid::Uuid::new_v4().to_string())
        .env("TOKIO_WORKER_THREADS", "1")
        .args(args)
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
        .wait_with_output()
        .await
        .unwrap();
    server.abort();
    assert_eq!(requests.load(Ordering::Relaxed), 1, "{args:?}: {output:?}");
    output
}

fn closed_pipe() -> Stdio {
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    writer.into()
}

async fn check_reply(args: &[&str], reply: &'static str, stdout: &str, stderr: &str, status: i32) {
    let output = run(args, reply, Stdio::piped()).await;
    assert_eq!(output.status.code(), Some(status), "{args:?}: {output:?}");
    assert_eq!(output.stdout, stdout.as_bytes(), "{args:?}");
    assert_eq!(output.stderr, stderr.as_bytes(), "{args:?}");

    let output = run(args, reply, closed_pipe()).await;
    assert_eq!(output.status.code(), Some(141), "{args:?}: {output:?}");
    assert!(output.stderr.is_empty(), "{args:?}: {output:?}");
}

#[tokio::test]
async fn ids_and_messages_are_written_once() {
    let id = r#"{"id":7}"#;
    check_reply(
        &["task", "create", "--draft", "Title", "Body"],
        id,
        "7\n",
        "",
        0,
    )
    .await;
    check_reply(&["task", "duplicate", "1"], id, "7\n", "", 0).await;
    check_reply(&["epic", "create", "Title", "Body"], id, "E7\n", "", 0).await;
    check_reply(
        &["task", "report", "done", "Summary"],
        r#"{"message":"Recorded."}"#,
        "Recorded.\n",
        "",
        0,
    )
    .await;
    check_reply(
        &["epic", "compact", "E7"],
        r#"{"compaction":{"number":2}}"#,
        "Compacting on compact-2, in window \"E7 compact-2\" of the epic's session; \
         accept or discard it once its agent is done.\n",
        "",
        0,
    )
    .await;
}

#[tokio::test]
async fn wait_exits_two_only_after_printing_a_timeout() {
    let args = &["task", "wait", "7", "--timeout", "0"];
    for (reply, status) in [
        (r#"{"task":{"state":"finished"},"timed_out":false}"#, 0),
        (r#"{"task":{"state":"running"}, "timed_out":true}"#, 2),
    ] {
        check_reply(args, reply, &format!("{reply}\n"), "", status).await;
    }
}

#[tokio::test]
async fn docs_adds_a_newline_and_context_flushes_raw_text_before_diagnostics() {
    check_reply(
        &["epic", "docs", "E7"],
        r#"{"dir":"/test docs"}"#,
        "/test docs\n",
        "",
        0,
    )
    .await;
    check_reply(
        &["epic", "context", "E7"],
        r#"{"text":"abc","tokens":10,"commit":"abcd","warn_tokens":9}"#,
        "abc",
        "~10 tokens of included docs, as of commit abcd\n\
         warning: over [epics] context-warn-tokens (9): \
         list some docs by reference with `oodi epic reference`\n",
        0,
    )
    .await;
}

#[tokio::test]
async fn api_errors_take_precedence_over_closed_stdout() {
    let output = run(
        &["task", "wait", "7"],
        (StatusCode::NOT_FOUND, "missing task"),
        closed_pipe(),
    )
    .await;
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(output.stderr, b"oodi: missing task\n");
}

#[cfg(unix)]
#[tokio::test]
async fn other_stdout_errors_are_reported() {
    // An unconnected datagram socket has no destination for writes.
    let socket = std::os::unix::net::UnixDatagram::unbound().unwrap();
    let stdout = std::os::fd::OwnedFd::from(socket);
    let output = run(
        &["task", "wait", "7"],
        r#"{"timed_out":true}"#,
        stdout.into(),
    )
    .await;
    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert!(
        output.stderr.starts_with(b"oodi: writing output: "),
        "{output:?}"
    );
}
