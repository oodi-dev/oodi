use super::*;
use crate::chat::event::{AgentCli, ChatEvent, SeqEvent};
use crate::chat::store::PaneChat;
use crate::tasks::tests::manager;
use crate::AppState;
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::io::Read;
use tokio_tungstenite::{connect_async, tungstenite::Message as Frame};
use uuid::Uuid;

type Client =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn server(relay: bool) -> (AppState, String, Uuid) {
    let mut mgr = manager();
    let id = mgr.create_session(None).await;
    let pane = mgr.snapshot_by_id(id).unwrap().windows[0].panes[0].id;
    let state = Arc::new(tokio::sync::RwLock::new(mgr));
    let mut app = crate::server::create_app(state.clone());
    if relay {
        app = app.layer(axum::Extension(crate::connect::Tunneled));
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/ws", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (state, url, pane)
}

async fn next(client: &mut Client) -> Frame {
    tokio::time::timeout(std::time::Duration::from_secs(5), client.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
}

fn decode(frame: Frame, compressed: bool) -> Value {
    assert_eq!(frame.is_binary(), compressed);
    let bytes = frame.into_data();
    if compressed {
        serde_json::from_reader(flate2::read::ZlibDecoder::new(&bytes[..])).unwrap()
    } else {
        serde_json::from_slice(&bytes).unwrap()
    }
}

async fn ping(client: &mut Client) {
    client
        .send(Frame::text(r#"{"type":"ping"}"#))
        .await
        .unwrap();
}

#[tokio::test]
async fn concurrent_control_tabs_start_with_their_own_color_mode() {
    let (state, url, _) = server(false).await;
    // Queue both writers before either tab can register.
    let guard = state.read().await;
    let (light, dark) = tokio::join!(
        connect_async(format!("{url}/control?deflate=remote&color_mode=light")),
        connect_async(format!("{url}/control?deflate=remote&color_mode=dark")),
    );
    drop(guard);
    for (socket, mode) in [(light, "light"), (dark, "dark")] {
        let (mut client, _) = socket.unwrap();
        assert_eq!(decode(next(&mut client).await, false)["type"], "client");
        let config = decode(next(&mut client).await, true);
        assert_eq!(config["config"]["color_mode"], mode);
    }
}

/// Skips to the next config.
async fn shown_mode(client: &mut Client) -> Value {
    loop {
        let frame = next(client).await;
        let compressed = frame.is_binary();
        let message = decode(frame, compressed);
        if message["type"] == "config" {
            return message["config"]["color_mode"].clone();
        }
    }
}

async fn command(client: &mut Client, json: &str) {
    client.send(Frame::text(json.to_owned())).await.unwrap();
    loop {
        let frame = next(client).await;
        let compressed = frame.is_binary();
        let message = decode(frame, compressed);
        assert_ne!(message["type"], "config", "{json}");
        if message["type"] == "command_result" {
            assert!(message["error"].is_null(), "{message}");
            return;
        }
    }
}

#[tokio::test]
async fn background_control_clients_keep_the_focused_color_mode() {
    let (_state, url, _) = server(false).await;
    let connect = |mode: &str| connect_async(format!("{url}/control?color_mode={mode}"));
    let light = r#"{"type":"system_color_mode","mode":"light"}"#;
    let (mut focused, _) = connect("dark").await.unwrap();
    assert_eq!(shown_mode(&mut focused).await, "dark");
    command(&mut focused, r#"{"type":"focus_client"}"#).await;

    let (mut background, _) = connect("light").await.unwrap();
    assert_eq!(shown_mode(&mut background).await, "dark");
    command(&mut background, light).await;
    // Broadcasts go before the reply, so none reached the focused client.
    command(&mut focused, r#"{"type":"ping"}"#).await;

    focused.send(Frame::text(light)).await.unwrap();
    assert_eq!(shown_mode(&mut focused).await, "light");
    assert_eq!(shown_mode(&mut background).await, "light");

    command(&mut background, r#"{"type":"focus_client"}"#).await;
    background
        .send(Frame::text(r#"{"type":"system_color_mode","mode":"dark"}"#))
        .await
        .unwrap();
    assert_eq!(shown_mode(&mut background).await, "dark");
    assert_eq!(shown_mode(&mut focused).await, "dark");
}

#[tokio::test]
async fn control_initial_broadcasts_and_reconnect() {
    for relay in [false, true] {
        let (state, url, _) = server(relay).await;
        for hint in ["relay", "remote", "remote"] {
            let compressed = relay || hint == "remote";
            let (mut client, _) = connect_async(format!("{url}/control?deflate={hint}"))
                .await
                .unwrap();
            assert_eq!(decode(next(&mut client).await, false)["type"], "client");
            let config = decode(next(&mut client).await, compressed);
            assert_eq!(config["type"], "config");
            assert_eq!(
                config["config"]["relayed"].as_bool().unwrap_or(false),
                relay
            );
            loop {
                let frame = next(&mut client).await;
                let binary = frame.is_binary();
                assert!(!binary || compressed);
                if decode(frame, binary)["type"] == "members" {
                    break;
                }
            }
            let big = "test".repeat(100_000);
            for text in [&big[..], "small", &big] {
                state
                    .read()
                    .await
                    .events()
                    .send(serde_json::to_string(text).unwrap())
                    .unwrap();
            }
            ping(&mut client).await;
            for text in [&big[..], "small", &big] {
                assert_eq!(
                    decode(next(&mut client).await, compressed && text != "small"),
                    text
                );
            }
            assert_eq!(
                decode(next(&mut client).await, false)["type"],
                "command_result"
            );
        }
    }
}

fn message(seq: u64, text: String) -> SeqEvent {
    SeqEvent {
        seq,
        at: 0,
        event: ChatEvent::AssistantMessage {
            id: seq.to_string(),
            text,
        },
    }
}

fn chat() -> PaneChat {
    PaneChat {
        id: Uuid::new_v4(),
        agent: AgentCli::Codex,
        session_id: None,
        limit: None,
    }
}

#[tokio::test]
async fn chat_snapshot_live_and_resume() {
    for relay in [false, true] {
        check_chat(relay).await;
    }
}

async fn check_chat(relay: bool) {
    let (state, url, pane) = server(relay).await;
    let info = chat();
    let id = info.id;
    let big = "reply ⚡".repeat(50_000);
    let conn = {
        let mut mgr = state.write().await;
        mgr.find_pane_mut(pane).unwrap().chat = Some(info.clone());
        let (_, conn, _) =
            mgr.chats
                .attach(pane, info, true, tokio::sync::mpsc::unbounded_channel().0);
        mgr.chats
            .host_events(pane, conn, vec![message(1, big.clone())]);
        conn
    };
    for hint in ["relay", "remote"] {
        let compressed = relay || hint == "remote";
        let (mut client, _) = connect_async(format!("{url}/chat/{pane}?deflate={hint}"))
            .await
            .unwrap();
        let snapshot = decode(next(&mut client).await, compressed);
        assert_eq!(snapshot["chat"]["events"][0]["text"], big);
        let seq = snapshot["chat"]["last_seq"].as_u64().unwrap();
        for (i, text) in ["tiny", &big, "end"].into_iter().enumerate() {
            state.read().await.chats.host_events(
                pane,
                conn,
                vec![message(seq + i as u64 + 1, text.into())],
            );
        }
        for text in ["tiny", &big, "end"] {
            let event = decode(next(&mut client).await, compressed && text == big);
            assert_eq!(event["events"][0]["text"], text);
        }
        ping(&mut client).await;
        assert_eq!(decode(next(&mut client).await, false)["type"], "pong");
        let (mut resumed, _) = connect_async(format!(
            "{url}/chat/{pane}?deflate={hint}&chat={id}&since={seq}"
        ))
        .await
        .unwrap();
        let partial = decode(next(&mut resumed).await, compressed);
        assert_eq!(partial["chat"]["partial"], true);
        assert_eq!(partial["chat"]["events"].as_array().unwrap().len(), 3);

        // Overrun the 256-entry channel without yielding to the writer.
        {
            let mgr = state.read().await;
            for i in 4..=260 {
                mgr.chats
                    .host_events(pane, conn, vec![message(seq + i, i.to_string())]);
            }
        }
        let recovery = decode(next(&mut resumed).await, compressed);
        assert_eq!(recovery["chat"]["partial"], false);
        assert_eq!(recovery["chat"]["last_seq"], seq + 260);
        ping(&mut resumed).await;
        assert_eq!(decode(next(&mut resumed).await, false)["type"], "pong");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn pane_replay_and_live_echo() {
    for relay in [false, true] {
        check_pane(relay).await;
    }
}

#[cfg(unix)]
async fn check_pane(relay: bool) {
    let (_state, url, pane) = server(relay).await;
    let url = format!("{url}/pane/{pane}?deflate=");
    let hint = if relay { "relay" } else { "remote" };
    let (mut shell, _) = connect_async(format!("{url}{hint}")).await.unwrap();
    assert_eq!(next(&mut shell).await, Frame::text(PANE_HEADER));
    shell
        .send(Frame::binary(b"printf '%65536sDONE%d\\n' x 42\r".to_vec()))
        .await
        .unwrap();
    let output = |data: Bytes, tagged: bool| {
        if !tagged {
            return data.to_vec();
        }
        if data[0] == 0 {
            return data[1..].to_vec();
        }
        assert_eq!(data[0], 1);
        let mut decoded = Vec::new();
        flate2::read::ZlibDecoder::new(&data[1..])
            .read_to_end(&mut decoded)
            .unwrap();
        decoded
    };
    let mut live = vec![];
    while !live.windows(6).any(|w| w == b"DONE42") {
        if let Frame::Binary(data) = next(&mut shell).await {
            live.extend(output(data, true));
        }
    }
    for hint in ["remote", "relay", "remote"] {
        let tagged = relay || hint == "remote";
        let (mut client, _) = connect_async(format!("{url}{hint}&mirror=1"))
            .await
            .unwrap();
        if tagged {
            assert_eq!(next(&mut client).await, Frame::text(PANE_HEADER));
        }
        assert_eq!(
            decode(next(&mut client).await, false)["type"],
            "current_size"
        );
        let mut replay = vec![];
        let mut compressed = false;
        loop {
            match next(&mut client).await {
                Frame::Binary(data) => {
                    compressed |= tagged && data[0] == 1;
                    replay.extend(output(data, tagged));
                }
                text => match decode(text, false)["type"].as_str() {
                    Some("ready") => break,
                    Some("size") => (),
                    _ => panic!("unexpected pane frame"),
                },
            }
        }
        assert_eq!(compressed, tagged);
        assert!(replay.len() >= 65536 && replay.windows(6).any(|w| w == b"DONE42"));
        ping(&mut client).await;
        loop {
            if let text @ Frame::Text(_) = next(&mut client).await {
                assert_eq!(decode(text, false)["type"], "pong");
                break;
            }
        }
    }
}

fn redraws() -> Vec<Bytes> {
    (0..300)
        .map(|i| {
            let spinner = ["⠋", "⠙", "⠹", "⠸"][i % 4];
            let row = format!("\r\x1b[2K\x1b[36m{spinner}\x1b[0m Reviewing changes in the working tree ({i:03})\r\n");
            Bytes::from(format!("\x1b[6A{}", row.repeat(6)))
        })
        .collect()
}

#[tokio::test]
async fn relayed_redraws_compress_independently() {
    let encoding = Encoding::new(Some("relay"), true);
    for redraw in redraws() {
        assert!(redraw.len() < 1024);
        let Message::Binary(frame) = encoding.pane(redraw.clone()).await else {
            panic!("expected pane data");
        };
        assert_eq!(frame[0], 1);
        assert!(frame.len() < redraw.len() / 2);
        let mut decoded = Vec::new();
        flate2::read::ZlibDecoder::new(&frame[1..])
            .read_to_end(&mut decoded)
            .unwrap();
        assert_eq!(decoded, redraw);
    }
}

#[tokio::test]
async fn raw_echo_and_shared_compression() {
    let encoding = Encoding::new(Some("remote"), false);
    assert_eq!(
        encoding.pane(Bytes::from_static(b"x")).await,
        Message::Binary(Bytes::from_static(b"\0x"))
    );
    assert!(Encoding::new(None, true).pane_header().is_none());
    let data = Bytes::from(vec![42; 1024 * 1024]);
    let (a, b) = tokio::join!(compressed(&data, false), compressed(&data, false));
    assert_eq!(a.unwrap().as_ptr(), b.unwrap().as_ptr());
}

/// CPU cost of encoding already serialized messages, without cache hits or I/O.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
#[ignore = "run alone in release mode"]
async fn compression_cost() {
    use crate::chat::store::ChatServerMessage;
    use crate::pty::replay::{Output, Replay};
    use crate::ws::{control, pane_io};

    fn cpu_ms() -> f64 {
        let mut ts = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: ts is writable for the duration of the call.
        assert_eq!(
            unsafe { libc::clock_gettime(libc::CLOCK_PROCESS_CPUTIME_ID, &mut ts) },
            0
        );
        ts.tv_sec as f64 * 1000.0 + ts.tv_nsec as f64 / 1e6
    }

    fn measure(label: &str, frames: &[Bytes], pane: bool) {
        let plain: usize = frames.iter().map(Bytes::len).sum();
        let threshold = if pane { MIN_PANE_BYTES } else { MIN_JSON_BYTES };
        let start = cpu_ms();
        let mut wire = 0;
        for _ in 0..10 {
            wire = if pane { PANE_HEADER.len() } else { 0 };
            for data in frames {
                wire += if data.len() < threshold {
                    data.len() + usize::from(pane)
                } else {
                    encode(data, pane).map_or(data.len() + usize::from(pane), |out| out.len())
                };
            }
        }
        println!(
            "{label}: {plain} -> {wire} bytes, {:.2} ms CPU",
            (cpu_ms() - start) / 10.0
        );
    }

    let mut replay = Replay::new(120, 40, 8 << 20);
    for i in 0..25_000 {
        let line = format!(
            "\x1b[32m{idx:08}\x1b[0m Compiling module {i} in src/component_{n}/lib.rs ({time} ms)\r\n",
            idx = i * 17,
            n = i % 257,
            time = (i * 7919) % 997,
        );
        replay.push(Output::Data(line.into()));
    }
    let frames: Vec<_> = pane_io::coalesce(replay.viewer_snapshot())
        .into_iter()
        .filter_map(|e| match e {
            Output::Data(bytes) => Some(bytes),
            _ => None,
        })
        .collect();
    measure("replay", &frames, true);

    let redraws = redraws();
    measure("redraws", &redraws, true);
    // Former relay protocol: one raw stream, sync-flushed with a u32 per frame.
    let mut stream = flate2::Compress::new(Compression::new(6), false);
    let mut wire = r#"{"type":"compression","format":"deflate-raw"}"#.len();
    for data in &redraws {
        let mut out = Vec::with_capacity(2048);
        stream
            .compress_vec(data, &mut out, flate2::FlushCompress::Sync)
            .unwrap();
        assert!(out.len() < out.capacity());
        wire += 4 + out.len();
    }
    println!("redraws with former relay stream: {wire} bytes");

    let mut mgr = manager();
    let session = mgr.create_session(None).await;
    let pane = mgr.snapshot_by_id(session).unwrap().windows[0].panes[0].id;
    let prose = concat!(
        include_str!("../../../skills/oodi/SKILL.md"),
        include_str!("../../chat/event.rs"),
    );
    let events = (1..=18).map(|seq| message(seq, prose.to_owned())).collect();
    mgr.chats.insert_loaded(pane, chat(), events);
    let snapshot = ChatServerMessage::Snapshot {
        chat: mgr.chats.snapshot(pane, None).map(Box::new),
    };
    measure(
        "chat",
        &[serde_json::to_vec(&snapshot).unwrap().into()],
        false,
    );

    for i in 0..225 {
        let mut spec = crate::tasks::tests::spec();
        spec.title = format!("Task {i}");
        spec.body = prose.to_owned();
        crate::tasks::create(&mgr, spec).unwrap();
    }
    let mut initial = control::initial_messages(&mgr).1;
    initial.push(serde_json::to_string(&control::ServerMessage::Client { id: 1 }).unwrap());
    measure(
        "control",
        &initial.into_iter().map(Bytes::from).collect::<Vec<_>>(),
        false,
    );
}
