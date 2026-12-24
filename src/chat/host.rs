//! `oodi agent-host`: runs an agent headless in a pane, as a chat. It owns
//! the chat's events (numbering them), prints them to the pane, takes answers
//! from stdin, and keeps the server's copy current over a socket it reopens
//! after drops and upgrades.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::Write as _;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

use super::drivers::{self, Driver, Options, Out, Permissions};
use super::event::{
    now_millis, AgentCli, Answer, ChatEvent, HostCommand, HostMessage, HostSettings, SeqEvent,
    ServerToHost,
};
use super::render::Printer;
use super::stderr;
use super::transcript::{Transcript, BUDGET};

/// One line from an agent; longer ones are dropped.
const MAX_LINE: usize = 64 * 1024 * 1024;
/// Events per frame to the server.
const BATCH_BYTES: usize = 4 * 1024 * 1024;
const WELCOME_TIMEOUT: Duration = Duration::from_secs(5);
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
/// How long background work that ended between turns waits for the turn the
/// agent may start once it does, so the chat goes from waiting to working
/// without showing done in between.
const RESUME_GRACE: Duration = Duration::from_secs(2);
/// How long a silent agent keeps the commands waiting.
const READY_TIMEOUT: Duration = Duration::from_secs(30);
/// An agent that exits this soon, without a turn, couldn't start.
const EARLY_EXIT: Duration = Duration::from_secs(30);
/// How long an exiting host waits for the server to have its last events.
const FINISH_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(clap::Args, Clone, Debug, Default)]
pub struct Args {
    /// Without it, the server says how to start (a chat it started here).
    #[arg(long, value_enum)]
    pub agent: Option<AgentCli>,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(long)]
    pub effort: Option<String>,
    /// The agent's session to resume.
    #[arg(long)]
    pub resume: Option<String>,
    /// The chat this continues.
    #[arg(long)]
    pub chat: Option<uuid::Uuid>,
    /// Overrides `[chat] permissions`.
    #[arg(long, value_enum)]
    pub permissions: Option<Permissions>,
    /// A directory outside the current one the agent may also work in.
    /// Repeatable.
    #[arg(long = "add-dir", value_name = "DIR")]
    pub add_dirs: Vec<String>,
    /// The first prompt.
    #[arg(last = true)]
    pub prompt: Vec<String>,
}

/// From the link to the host.
pub(super) enum LinkIn {
    Welcome {
        last_seq: u64,
        interrupted: bool,
        settings: Option<HostSettings>,
        replay: oneshot::Sender<Vec<SeqEvent>>,
    },
    Command {
        command: HostCommand,
        automated: bool,
    },
    TaskStep(Option<usize>),
    /// The server says the pane is gone.
    Gone,
}

/// From the host to the link.
pub(super) enum LinkOut {
    Events(Vec<SeqEvent>),
    /// Whether a prompt waits for the starting agent.
    Waiting(bool),
    /// Sends `Bye`, then says when it was sent.
    Bye(bool, oneshot::Sender<()>),
    /// Closes without `Bye` once the server took every event, then says so.
    Finish(oneshot::Sender<()>),
}

pub async fn run(profile: Option<&str>, args: Args) -> i32 {
    match Host::start(profile, args).await {
        Ok(code) => code,
        Err(error) => {
            eprintln!("oodi: {error}");
            1
        }
    }
}

struct Host {
    agent: AgentCli,
    driver: Box<dyn Driver>,
    transcript: Transcript,
    printer: Printer,
    link: Option<mpsc::UnboundedSender<LinkOut>>,
    hello: Option<watch::Sender<HostMessage>>,
    writes: mpsc::UnboundedSender<String>,
    /// Answers typed for the oldest question, by question id.
    typed: BTreeMap<String, String>,
    session: Option<String>,
    /// Numbering began without the server's `last_seq`, which its first
    /// welcome gives.
    alone: bool,
    /// An emptied `Background`, held until a turn starts or the deadline.
    held: Option<(ChatEvent, tokio::time::Instant)>,
    /// The agent answered, so it takes commands.
    ready: bool,
    /// The driver's first events, kept until then: a failed start has no
    /// session to resume.
    opening: Vec<ChatEvent>,
    /// Commands kept until then, whose prompts a failed start hands back.
    waiting: Vec<(HostCommand, bool)>,
    /// A turn ran on this host.
    turned: bool,
    stderr: stderr::Tail,
    /// The model and effort asked for, for a retry.
    asked: (Option<String>, Option<String>),
}

enum Exit {
    Stop,
    Tui,
    Agent(String),
    Hangup,
}

impl Host {
    async fn start(profile: Option<&str>, args: Args) -> Result<i32, String> {
        let pane = std::env::var("OODI_PANE_ID")
            .ok()
            .and_then(|pane| uuid::Uuid::parse_str(&pane).ok());
        let args = match (args.agent, pane) {
            (Some(_), _) => args,
            (None, Some(pane)) => launch(profile, pane).await?,
            (None, None) => return Err("--agent is needed outside oodi".into()),
        };
        let agent = args.agent.unwrap_or_default();
        agent.require_chat_support()?;
        let chat_id = args.chat.unwrap_or_else(uuid::Uuid::new_v4);
        let (link_in_tx, mut link_in) = mpsc::unbounded_channel();
        let (link_out, link_out_rx) = mpsc::unbounded_channel();
        let (hello, hello_rx) = watch::channel(HostMessage::Hello {
            chat_id,
            agent,
            session_id: args.resume.clone(),
            last_seq: 0,
            waiting: !args.prompt.is_empty(),
        });
        let linked = match (pane, crate::send_notification::server(profile)) {
            (Some(pane), Ok((url, token))) => {
                tokio::spawn(link(url, token, pane, hello_rx, link_in_tx, link_out_rx));
                true
            }
            _ => false,
        };
        if !linked {
            eprintln!("oodi: not in an oodi pane, so the chat shows only here");
        }
        // The server's settings and where its copy ends, before any event.
        let mut settings = None;
        let mut server_seq = 0;
        let mut previous_interrupted = false;
        let mut alone = false;
        if linked {
            match tokio::time::timeout(WELCOME_TIMEOUT, link_in.recv()).await {
                Ok(Some(LinkIn::Welcome {
                    last_seq,
                    settings: given,
                    replay,
                    interrupted,
                })) => {
                    server_seq = last_seq;
                    settings = given;
                    previous_interrupted = interrupted;
                    let _ = replay.send(Vec::new());
                }
                Ok(Some(LinkIn::Gone)) => return Err("this pane is gone".into()),
                _ => {
                    alone = true;
                    eprintln!("oodi: the server didn't answer; continuing");
                }
            }
        }
        let settings = settings.unwrap_or_default();
        let signals = Signals::new();
        let cwd = std::env::current_dir()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_else(|_| ".".into());
        let permissions = args.permissions.unwrap_or(settings.permissions);
        let driver = drivers::driver(
            agent,
            Options {
                model: args.model.clone(),
                effort: args.effort.clone(),
                resume: args.resume.clone(),
                cwd,
                permissions,
                extra_args: settings.extra_args,
                prompt_suggestions: settings.prompt_suggestions,
                add_dirs: args.add_dirs.clone(),
                // The server says once linked.
                task_step: None,
            },
        );
        let argv: Vec<OsString> = driver.args().into_iter().map(OsString::from).collect();
        let (writes, writes_rx) = mpsc::unbounded_channel();
        let mut transcript = Transcript::new(BUDGET);
        // A new host of an existing chat goes on from the server's events.
        transcript.skip_to(server_seq);
        let mut host = Host {
            agent,
            driver,
            transcript,
            printer: Printer::default(),
            link: linked.then_some(link_out),
            hello: linked.then_some(hello),
            writes,
            typed: BTreeMap::new(),
            session: args.resume.clone(),
            alone,
            held: None,
            ready: false,
            opening: Vec::new(),
            waiting: Vec::new(),
            turned: false,
            stderr: stderr::Tail::from_env(),
            asked: (args.model.clone(), args.effort.clone()),
        };
        if previous_interrupted {
            let mut out = Out::default();
            out.event(ChatEvent::TurnEnded {
                reason: super::event::TurnEnd::Interrupted,
                usage: None,
                message: None,
                resets_at: None,
            });
            host.apply(out);
            host.turned = false;
        }
        if !args.prompt.is_empty() {
            host.command(HostCommand::prompt(args.prompt.join(" ")), true);
        }
        let Spawned {
            mut child,
            stdin,
            stdout,
            stderr,
        } = match spawn(agent, &argv, permissions, &args.add_dirs).await {
            Ok(spawned) => spawned,
            Err(message) => return Ok(host.start_failed(message, &mut link_in).await),
        };
        #[cfg(windows)]
        let tree = crate::health::ProcessTree::new(&child);
        let group = child.id();
        let started = std::time::Instant::now();
        tokio::spawn(write_lines(stdin, writes_rx));
        let mut out = Out::default();
        host.driver.start(&mut out);
        host.opening = std::mem::take(&mut out.events);
        host.apply(out);
        let exit = host
            .serve(stdout, stderr, &mut link_in, &mut child, signals)
            .await;
        stop_agent(&mut child, group).await;
        #[cfg(windows)]
        drop(tree);
        match exit {
            Exit::Stop => {
                host.bye(false).await;
                Ok(0)
            }
            Exit::Hangup => Ok(0),
            Exit::Agent(status) => {
                let mut message = format!("{} exited ({status}).", host.agent.program());
                if let Some(end) = host.stderr.text().filter(|_| !host.turned) {
                    message = format!("{message}\n{end}");
                }
                let early = !host.turned && started.elapsed() < EARLY_EXIT;
                if !host.ready || (early && !host.driver.running()) {
                    return Ok(host.start_failed(message, &mut link_in).await);
                }
                host.work_ended();
                let mut out = Out::default();
                if host.driver.running() {
                    out.event(ChatEvent::TurnEnded {
                        reason: super::event::TurnEnd::Error,
                        usage: None,
                        message: Some(message.clone()),
                        resets_at: None,
                    });
                } else {
                    out.event(ChatEvent::Error { message });
                }
                host.apply(out);
                // No `Bye`, so the chat can resume.
                host.finish(&mut link_in).await;
                Ok(1)
            }
            Exit::Tui => {
                let session = host.driver.session_id().or(host.session.clone());
                host.bye(true).await;
                let Some(session) = session else {
                    return Err("the agent has no session to continue".into());
                };
                let args: Vec<OsString> = drivers::tui_resume_args(host.agent, &session)
                    .into_iter()
                    .map(OsString::from)
                    .collect();
                let agent = host.agent;
                drop(host);
                print!("\r\n");
                let _ = std::io::stdout().flush();
                Ok(crate::agent_launch::exec(agent, &args))
            }
        }
    }

    async fn serve(
        &mut self,
        stdout: tokio::process::ChildStdout,
        stderr: tokio::process::ChildStderr,
        link_in: &mut mpsc::UnboundedReceiver<LinkIn>,
        child: &mut tokio::process::Child,
        mut interrupts: Signals,
    ) -> Exit {
        let mut stdout = BufReader::new(stdout);
        let mut stderr = BufReader::new(stderr).lines();
        let mut stdin = BufReader::new(tokio::io::stdin()).lines();
        let mut stdin_open = true;
        let mut stderr_open = true;
        let mut line = LineBuf::default();
        let mut last_interrupt: Option<std::time::Instant> = None;
        let silent = tokio::time::sleep(READY_TIMEOUT);
        tokio::pin!(silent);
        loop {
            tokio::select! {
                read = read_line(&mut stdout, &mut line, MAX_LINE) => match read {
                    Ok(true) => {
                        let Ok(message) = serde_json::from_slice(&line.line) else {
                            continue;
                        };
                        self.open();
                        let mut out = Out::default();
                        self.driver.receive(message, &mut out);
                        self.apply(out);
                        self.release_waiting();
                    }
                    Ok(false) => {}
                    Err(_) => {
                        // It exits right after closing its output, and may
                        // have said why.
                        let status = match tokio::time::timeout(Duration::from_secs(1), child.wait()).await {
                            Ok(Ok(status)) => status.to_string(),
                            Ok(Err(e)) => e.to_string(),
                            Err(_) => "protocol stream closed".into(),
                        };
                        let rest = async {
                            while let Ok(Some(text)) = stderr.next_line().await {
                                self.stderr_line(&text);
                            }
                        };
                        if stderr_open {
                            let _ = tokio::time::timeout(Duration::from_millis(500), rest).await;
                        }
                        return Exit::Agent(status);
                    }
                },
                text = stderr.next_line(), if stderr_open => match text {
                    Ok(Some(text)) => self.stderr_line(&text),
                    _ => stderr_open = false,
                },
                _ = &mut silent, if !self.ready => {
                    self.open();
                    self.release_waiting();
                }
                _ = held_until(&self.held) => self.release_held(),
                _ = deadline(self.driver.deadline()) => {
                    let mut out = Out::default();
                    self.driver.wake(&mut out);
                    self.apply(out);
                }
                message = link_in.recv(), if self.link.is_some() => match message {
                    Some(LinkIn::Welcome { last_seq, replay, .. }) => {
                        // The first welcome, late: the server took this host
                        // for one reconnecting, keeping an old agent's work.
                        let late = self.alone;
                        let mut events = self.replay(last_seq);
                        events.extend(self.restate_background(late));
                        let _ = replay.send(events);
                    }
                    Some(LinkIn::Command { command: HostCommand::Stop, .. }) => return Exit::Stop,
                    Some(LinkIn::Command { command: HostCommand::ContinueInTui, .. }) => {
                        if self.session.as_deref().is_some_and(super::sockets::valid_session) {
                            return Exit::Tui;
                        }
                        let mut out = Out::default();
                        out.event(ChatEvent::Error { message: "The agent has no session to continue.".into() });
                        self.apply(out);
                    }
                    Some(LinkIn::Command { command, automated }) => self.command(command, automated),
                    Some(LinkIn::TaskStep(step)) => self.driver.set_task_step(step),
                    Some(LinkIn::Gone) => return Exit::Hangup,
                    None => {
                        self.link = None;
                        self.driver.set_task_step(None);
                    }
                },
                typed = stdin.next_line(), if stdin_open => match typed {
                    Ok(Some(typed)) => self.typed(typed.trim()),
                    _ => stdin_open = false,
                },
                signal = interrupts.next() => match signal {
                    Signal::Interrupt => {
                        if self.driver.running() {
                            self.command(HostCommand::Interrupt, false);
                        } else if last_interrupt.is_some_and(|at| at.elapsed() < Duration::from_secs(2)) {
                            return Exit::Stop;
                        } else {
                            last_interrupt = Some(std::time::Instant::now());
                            self.print("\r\n\x1b[2mPress Ctrl-C again to end the chat.\x1b[0m\r\n");
                        }
                    }
                    Signal::Hangup => return Exit::Hangup,
                },
            }
        }
    }

    fn stderr_line(&mut self, text: &str) {
        self.stderr.push(text);
        let text: String = text.chars().filter(|c| !c.is_control()).collect();
        self.print(&format!("\x1b[2m{text}\x1b[0m\r\n"));
    }

    /// The agent runs: what its driver said first goes out.
    fn open(&mut self) {
        if !std::mem::replace(&mut self.ready, true) {
            let events = std::mem::take(&mut self.opening);
            self.apply(Out {
                events,
                ..Out::default()
            });
        }
    }

    fn release_waiting(&mut self) {
        for (command, automated) in std::mem::take(&mut self.waiting) {
            self.command(command, automated);
        }
        self.tell_waiting(false);
    }

    /// Tells the server whether a prompt waits, so the chat shows as working
    /// meanwhile and nothing takes it for done.
    fn tell_waiting(&mut self, now: bool) {
        let Some(hello) = &self.hello else { return };
        let changed = hello.send_if_modified(|hello| match hello {
            HostMessage::Hello { waiting, .. } => std::mem::replace(waiting, now) != now,
            _ => false,
        });
        if let Some(link) = self.link.as_ref().filter(|_| changed) {
            let _ = link.send(LinkOut::Waiting(now));
        }
    }

    /// Says why the agent didn't start, with the messages it never got, and
    /// waits until the server knows. Returns the exit code.
    async fn start_failed(
        &mut self,
        mut message: String,
        link_in: &mut mpsc::UnboundedReceiver<LinkIn>,
    ) -> i32 {
        // Sent since the host connected.
        while let Ok(sent) = link_in.try_recv() {
            match sent {
                LinkIn::Welcome {
                    last_seq, replay, ..
                } => {
                    let _ = replay.send(self.replay(last_seq));
                }
                LinkIn::Command {
                    command: HostCommand::Stop,
                    ..
                } => {
                    self.bye(false).await;
                    return 0;
                }
                LinkIn::Command { command, automated } => self.waiting.push((command, automated)),
                LinkIn::TaskStep(_) | LinkIn::Gone => {}
            }
        }
        let (unsent, images) = unsent(std::mem::take(&mut self.waiting));
        if images {
            message.push_str("\nImages sent with the message weren't kept.");
        }
        let (model, effort) = std::mem::take(&mut self.asked);
        let mut out = Out::default();
        out.event(ChatEvent::StartFailed {
            message,
            unsent,
            model,
            effort,
        });
        self.apply(out);
        self.finish(link_in).await;
        1
    }

    /// Waits until the server has every event, reconnecting if need be.
    async fn finish(&mut self, link_in: &mut mpsc::UnboundedReceiver<LinkIn>) {
        let (done, mut sent) = oneshot::channel();
        if !self
            .link
            .as_ref()
            .is_some_and(|link| link.send(LinkOut::Finish(done)).is_ok())
        {
            return;
        }
        let sending = async {
            loop {
                tokio::select! {
                    _ = &mut sent => return,
                    message = link_in.recv() => match message {
                        Some(LinkIn::Welcome { last_seq, replay, .. }) => {
                            let _ = replay.send(self.replay(last_seq));
                        }
                        Some(_) => {}
                        None => return,
                    }
                }
            }
        };
        let _ = tokio::time::timeout(FINISH_TIMEOUT, sending).await;
    }

    fn command(&mut self, command: HostCommand, automated: bool) {
        if !self.ready {
            // A paused chat stays paused until its resume runs.
            let prompt = matches!(&command, HostCommand::Prompt { text, .. }
                if !automated || text != super::store::RESUME_PROMPT);
            self.waiting.push((command, automated));
            if prompt {
                self.tell_waiting(true);
            }
            return;
        }
        let mut out = Out::default();
        if let Err(message) = self.driver.host_command(command, automated, &mut out) {
            out.event(ChatEvent::Error { message });
        }
        self.apply(out);
    }

    /// A line typed in the pane: an answer to the oldest request, else a prompt.
    fn typed(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let pending = self.transcript.state().pending.first().cloned();
        let Some(pending) = pending else {
            self.typed.clear();
            self.command(HostCommand::prompt(text), false);
            return;
        };
        let number = text.parse::<usize>().ok().filter(|n| *n > 0);
        match pending.event {
            ChatEvent::Permission {
                request_id,
                options,
                ..
            } => {
                let Some(option) = number.and_then(|n| options.get(n - 1)) else {
                    self.print(&format!(
                        "\x1b[33mType a number from 1 to {}.\x1b[0m\r\n",
                        options.len()
                    ));
                    return;
                };
                self.command(
                    HostCommand::Answer {
                        request_id,
                        answer: Answer {
                            option_id: Some(option.id.clone()),
                            ..Answer::default()
                        },
                    },
                    false,
                );
            }
            ChatEvent::Question {
                request_id,
                questions,
            } => {
                let Some(question) = questions.iter().find(|q| !self.typed.contains_key(&q.id))
                else {
                    return;
                };
                let answer = number
                    .and_then(|n| question.options.get(n - 1))
                    .map_or_else(|| text.to_string(), |option| option.label.clone());
                self.typed.insert(question.id.clone(), answer);
                if self.typed.len() < questions.len() {
                    return;
                }
                let answers = std::mem::take(&mut self.typed);
                self.command(
                    HostCommand::Answer {
                        request_id,
                        answer: Answer {
                            answers,
                            ..Answer::default()
                        },
                    },
                    false,
                );
            }
            _ => {}
        }
    }

    /// Numbers `out`'s events, keeps, prints, and sends them, and writes its lines.
    fn apply(&mut self, out: Out) {
        for line in out.writes {
            let _ = self.writes.send(line.to_string());
        }
        let events = self.hold(out.events);
        if events.is_empty() {
            return;
        }
        let sent = self.record(events);
        self.send(sent);
    }

    /// Holds background work emptied between turns until the next turn
    /// starts, after which it goes, or `RESUME_GRACE` passes.
    fn hold(&mut self, events: Vec<ChatEvent>) -> Vec<ChatEvent> {
        let state = self.transcript.state();
        let mut running = state.running;
        let mut background = !state.background.is_empty();
        let mut kept = Vec::with_capacity(events.len() + 1);
        for event in events {
            match &event {
                ChatEvent::TurnStarted => running = true,
                ChatEvent::TurnEnded { .. } => running = false,
                ChatEvent::Background { tasks } if tasks.is_empty() && background && !running => {
                    let deadline = tokio::time::Instant::now() + RESUME_GRACE;
                    self.held = Some((event, deadline));
                    continue;
                }
                ChatEvent::Background { tasks } => {
                    background = !tasks.is_empty();
                    self.held = None;
                }
                _ => {}
            }
            let started = matches!(event, ChatEvent::TurnStarted);
            kept.push(event);
            if started {
                kept.extend(self.held.take().map(|(held, _)| held));
            }
        }
        kept
    }

    /// No turn started in time: the work ended.
    fn release_held(&mut self) {
        if let Some((event, _)) = self.held.take() {
            let sent = self.record(vec![event]);
            self.send(sent);
        }
    }

    /// The agent is gone, and its background work with it.
    fn work_ended(&mut self) {
        self.held = None;
        if !self.transcript.state().background.is_empty() {
            let sent = self.record(vec![ChatEvent::Background { tasks: Vec::new() }]);
            self.send(sent);
        }
    }

    /// The background work again, for a server that may have lost it (its
    /// copy is from a file after an upgrade), or, `always`, have another's.
    fn restate_background(&mut self, always: bool) -> Vec<SeqEvent> {
        let tasks = &self.transcript.state().background;
        if (tasks.is_empty() && !always) || self.held.is_some() {
            return Vec::new();
        }
        let tasks = tasks.clone();
        self.record(vec![ChatEvent::Background { tasks }])
    }

    fn send(&self, sent: Vec<SeqEvent>) {
        if let Some(link) = &self.link {
            let _ = link.send(LinkOut::Events(sent));
        }
    }

    /// Numbers, keeps, and prints events, returning them to send.
    fn record(&mut self, events: Vec<ChatEvent>) -> Vec<SeqEvent> {
        let mut sent = Vec::with_capacity(events.len());
        for event in events {
            let event = self.transcript.prepare(event);
            self.turned |= matches!(event, ChatEvent::TurnEnded { .. });
            if let ChatEvent::RequestDone { request_id, .. } = &event {
                if self
                    .transcript
                    .state()
                    .pending
                    .first()
                    .and_then(super::transcript::request_id_of)
                    == Some(request_id)
                {
                    self.typed.clear();
                }
            }
            let text = self.printer.render(&event);
            if !text.is_empty() {
                self.print(&text);
            }
            let event = SeqEvent {
                seq: self.transcript.last_seq() + 1,
                at: now_millis(),
                event,
            };
            self.transcript.push(event.clone());
            sent.push(event);
        }
        let session = self.driver.session_id();
        // A new session exists once its agent runs.
        if self.ready && session != self.session {
            self.session = session.clone();
            if let Some(hello) = &self.hello {
                hello.send_modify(|hello| {
                    if let HostMessage::Hello { session_id, .. } = hello {
                        *session_id = session;
                    }
                });
            }
        }
        if let Some(hello) = &self.hello {
            let last = self.transcript.last_seq();
            hello.send_modify(|hello| {
                if let HostMessage::Hello { last_seq, .. } = hello {
                    *last_seq = last;
                }
            });
        }
        sent
    }

    /// Sends what the server lacks after a (re)connect.
    fn replay(&mut self, server_seq: u64) -> Vec<SeqEvent> {
        if std::mem::take(&mut self.alone) && server_seq > 0 {
            // Ours go after the server's copy of a resumed chat.
            let ours: Vec<_> = self.transcript.since(0).cloned().collect();
            self.transcript = Transcript::new(BUDGET);
            self.transcript.skip_to(server_seq);
            for mut event in ours {
                event.seq += server_seq;
                self.transcript.push(event);
            }
            return self.transcript.since(server_seq).cloned().collect();
        }
        if server_seq > self.transcript.last_seq() {
            // The server's copy runs ahead (this host started without it).
            self.transcript.skip_to(server_seq);
            return Vec::new();
        }
        self.transcript.since(server_seq).cloned().collect()
    }

    async fn bye(&mut self, tui: bool) {
        if let Some(link) = self.link.take() {
            let (done, sent) = oneshot::channel();
            if link.send(LinkOut::Bye(tui, done)).is_ok() {
                let _ = tokio::time::timeout(Duration::from_secs(2), sent).await;
            }
        }
    }

    fn print(&self, text: &str) {
        if cfg!(test) {
            return;
        }
        let mut stdout = std::io::stdout().lock();
        let _ = stdout.write_all(text.as_bytes());
        let _ = stdout.flush();
    }
}

/// The prompts among commands an agent never took, and whether any had images.
fn unsent(commands: Vec<(HostCommand, bool)>) -> (Option<String>, bool) {
    let mut texts = Vec::new();
    let mut lost = false;
    for (command, automated) in commands {
        match command {
            // The chat stays paused, so it's sent again.
            HostCommand::Prompt { text, .. }
                if automated && text == super::store::RESUME_PROMPT => {}
            HostCommand::Prompt { text, images, .. } => {
                lost |= !images.is_empty();
                if !text.trim().is_empty() {
                    texts.push(text);
                }
            }
            HostCommand::Halt => texts.clear(),
            _ => {}
        }
    }
    ((!texts.is_empty()).then(|| texts.join("\n\n")), lost)
}

/// An agent just started, with its pipes.
struct Spawned {
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    stdout: tokio::process::ChildStdout,
    stderr: tokio::process::ChildStderr,
}

/// Checks the agent's CLI and starts it, or says why that failed.
async fn spawn(
    agent: AgentCli,
    argv: &[OsString],
    permissions: Permissions,
    add_dirs: &[String],
) -> Result<Spawned, String> {
    let program = crate::agent_launch::program(agent, &|name| std::env::var_os(name));
    let path = std::env::var_os("PATH")
        .and_then(|path| crate::agent_limits::find_in(&program, &path))
        // Windows gives the whole path.
        .or_else(|| Some(program.into()).filter(|p: &std::path::PathBuf| p.is_absolute()));
    check_version(agent, path.as_deref()).await?;
    let label = agent.label();
    let fail = |error: String| format!("oodi couldn't start {label}: {error}");
    let mut command = crate::agent_launch::piped(agent, argv).map_err(fail)?;
    if matches!(agent, AgentCli::Opencode | AgentCli::Copilot) {
        command.env("OODI_CHAT_HOST", "1");
    }
    if agent == AgentCli::Opencode
        && matches!(permissions, Permissions::Ask | Permissions::AcceptEdits)
    {
        super::opencode::configure(&mut command, permissions, add_dirs)
            .await
            .map_err(fail)?;
    }
    let mut child = command.spawn().map_err(|e| fail(e.to_string()))?;
    match (child.stdin.take(), child.stdout.take(), child.stderr.take()) {
        (Some(stdin), Some(stdout), Some(stderr)) => Ok(Spawned {
            child,
            stdin,
            stdout,
            stderr,
        }),
        _ => Err(fail("it has no pipes".into())),
    }
}

/// Resolves at the held event's deadline; never without one.
async fn held_until(held: &Option<(ChatEvent, tokio::time::Instant)>) {
    match held {
        Some((_, deadline)) => tokio::time::sleep_until(*deadline).await,
        None => std::future::pending().await,
    }
}

/// Resolves at the driver's deadline; never without one.
async fn deadline(at: Option<std::time::Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at.into()).await,
        None => std::future::pending().await,
    }
}

/// What the server started this host for.
async fn launch(profile: Option<&str>, pane: uuid::Uuid) -> Result<Args, String> {
    let (url, token) = crate::send_notification::server(profile)?;
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?
        .get(format!("{url}/api/panes/{pane}/chat-launch"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("cannot reach oodi: {e}"))?;
    if !response.status().is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("no chat to start: {body}"));
    }
    let body = response.text().await.map_err(|e| e.to_string())?;
    let launch: super::store::Launch = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    Ok(Args {
        agent: Some(launch.agent),
        model: launch.model,
        effort: launch.effort,
        resume: launch.resume,
        chat: launch.chat,
        permissions: None,
        add_dirs: launch.add_dirs,
        prompt: launch.prompt.into_iter().collect(),
    })
}

async fn write_lines(
    mut stdin: tokio::process::ChildStdin,
    mut lines: mpsc::UnboundedReceiver<String>,
) {
    while let Some(mut line) = lines.recv().await {
        line.push('\n');
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
            break;
        }
    }
}

/// A line read in pieces, kept across reads that `select!` cancels.
#[derive(Default)]
struct LineBuf {
    line: Vec<u8>,
    too_long: bool,
    done: bool,
}

/// Reads one line into `buf.line` without its newline: `Ok(true)` for a line,
/// `Ok(false)` for one longer than `max` (dropped), an error at EOF. Cancel
/// safe: what was read stays in `buf`.
async fn read_line(
    reader: &mut (impl AsyncBufRead + Unpin),
    buf: &mut LineBuf,
    max: usize,
) -> std::io::Result<bool> {
    if buf.done {
        buf.line.clear();
        buf.too_long = false;
        buf.done = false;
    }
    loop {
        let buffer = reader.fill_buf().await?;
        if buffer.is_empty() {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        let (taken, done) = match buffer.iter().position(|b| *b == b'\n') {
            Some(at) => (at + 1, true),
            None => (buffer.len(), false),
        };
        let content = &buffer[..if done { taken - 1 } else { taken }];
        if !buf.too_long && buf.line.len() + content.len() <= max {
            buf.line.extend_from_slice(content);
        } else {
            buf.too_long = true;
            buf.line.clear();
        }
        reader.consume(taken);
        if done {
            buf.done = true;
            return Ok(!buf.too_long);
        }
    }
}

/// Refuses agents older than the protocol oodi was checked against, or that
/// don't say. `path` is the program the pane's `PATH` finds.
async fn check_version(agent: AgentCli, path: Option<&std::path::Path>) -> Result<(), String> {
    let (label, program) = (agent.label(), agent.program());
    let Some(path) = path else {
        return Err(format!(
            "{label} wasn't found: there is no {program} on this pane's PATH. Install it or fix \
the PATH, then try again."
        ));
    };
    let shown = path.display();
    let hint = format!("Check that `{program} --version` works in the pane, then try again.");
    let output = crate::agent_limits::run_to_end(
        path,
        None,
        // The host runs in its pane, with its owner's environment.
        &crate::team::RunAs::server(),
        &["--version"],
        VERSION_TIMEOUT,
    )
    .await
    .map_err(|error| format!("oodi couldn't check {label}'s version. {error}. {hint}"))?;
    if !output.status.success() {
        let end = stderr::end_of(&String::from_utf8_lossy(&output.stderr))
            .map(|end| format!("\n{end}"))
            .unwrap_or_default();
        return Err(format!(
            "oodi couldn't check {label}'s version: {shown} --version failed ({}). {hint}{end}",
            output.status
        ));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let Some(version) = crate::system_info::version(&text) else {
        return Err(format!(
            "oodi couldn't tell {label}'s version from {shown} --version. {hint}"
        ));
    };
    let Some(min) = drivers::needs_newer(agent, version) else {
        return Ok(());
    };
    // Only commands known to work in versions this old.
    let update = match agent {
        AgentCli::Claude => "Update it, for example with `claude update`, and try again.",
        _ => "Update it and try again.",
    };
    Err(format!(
        "{label} {version} is too old for chats, which need {min} or newer. oodi ran {shown}. \
{update} If you already did, an older copy may come first on this pane's PATH."
    ))
}

/// Ends the agent's process group: politely, then not.
async fn stop_agent(child: &mut tokio::process::Child, _group: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = _group {
        // SAFETY: signals the group the child leads.
        unsafe { libc::killpg(pid as libc::pid_t, libc::SIGTERM) };
        if tokio::time::timeout(Duration::from_secs(2), child.wait())
            .await
            .is_ok()
        {
            unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) };
            return;
        }
        unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) };
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
}

enum Signal {
    Interrupt,
    #[cfg_attr(not(unix), expect(dead_code))]
    Hangup,
}

struct Signals {
    #[cfg(unix)]
    interrupt: tokio::signal::unix::Signal,
    #[cfg(unix)]
    hangup: tokio::signal::unix::Signal,
    #[cfg(unix)]
    terminate: tokio::signal::unix::Signal,
}

impl Signals {
    fn new() -> Self {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{signal, SignalKind};
            Self {
                interrupt: signal(SignalKind::interrupt()).expect("SIGINT handler"),
                hangup: signal(SignalKind::hangup()).expect("SIGHUP handler"),
                terminate: signal(SignalKind::terminate()).expect("SIGTERM handler"),
            }
        }
        #[cfg(not(unix))]
        Self {}
    }

    async fn next(&mut self) -> Signal {
        #[cfg(unix)]
        tokio::select! {
            _ = self.interrupt.recv() => Signal::Interrupt,
            _ = self.hangup.recv() => Signal::Hangup,
            _ = self.terminate.recv() => Signal::Hangup,
        }
        #[cfg(not(unix))]
        match tokio::signal::ctrl_c().await {
            Ok(()) => Signal::Interrupt,
            Err(_) => std::future::pending().await,
        }
    }
}

/// The socket to the server: (re)connects with backoff, says hello, passes
/// commands in and events out. Events sent while it is down are dropped;
/// the host resends from where the server's copy ends.
pub(super) async fn link(
    url: String,
    token: String,
    pane: uuid::Uuid,
    hello: watch::Receiver<HostMessage>,
    to_host: mpsc::UnboundedSender<LinkIn>,
    mut from_host: mpsc::UnboundedReceiver<LinkOut>,
) {
    let ws_url = format!(
        "{}/ws/panes/{pane}/agent-host",
        url.replacen("http", "ws", 1)
    );
    let mut backoff = Duration::from_millis(250);
    // Asked to finish while down: after the next welcome's replay.
    let mut finish: Option<oneshot::Sender<()>> = None;
    loop {
        let mut request = match ws_url.as_str().into_client_request() {
            Ok(request) => request,
            Err(_) => return,
        };
        let Ok(authorization) = format!("Bearer {token}").parse() else {
            return;
        };
        request.headers_mut().insert("authorization", authorization);
        request.headers_mut().insert(
            "x-oodi-pane",
            pane.to_string().parse().expect("uuid header"),
        );
        let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
            .max_message_size(Some(super::sockets::MAX_CLIENT_MESSAGE))
            .max_frame_size(Some(super::sockets::MAX_CLIENT_MESSAGE));
        let socket = match tokio::time::timeout(
            Duration::from_secs(10),
            tokio_tungstenite::connect_async_with_config(request, Some(config), false),
        )
        .await
        {
            Ok(Ok((socket, _))) => Some(socket),
            Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response)))
                if matches!(response.status().as_u16(), 403 | 404) =>
            {
                let _ = to_host.send(LinkIn::Gone);
                return;
            }
            _ => None,
        };
        if let Some(mut socket) = socket {
            let greeting = serde_json::to_string(&*hello.borrow()).unwrap_or_default();
            if socket.send(Message::text(greeting)).await.is_ok() {
                backoff = Duration::from_millis(250);
                let mut ready = false;
                // Told before the welcome: sent after its replay.
                let mut waiting = None;
                let welcome_deadline = tokio::time::sleep(WELCOME_TIMEOUT);
                tokio::pin!(welcome_deadline);
                loop {
                    tokio::select! {
                        _ = &mut welcome_deadline, if !ready => break,
                        message = socket.next() => {
                            let text = match message {
                                Some(Ok(Message::Text(text))) => text,
                                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                                Some(Ok(_)) => continue,
                            };
                            let Ok(message) = serde_json::from_str::<ServerToHost>(&text) else {
                                continue;
                            };
                            let message = match message {
                                ServerToHost::Welcome { last_seq, settings, interrupted } => {
                                    let (replay, events) = oneshot::channel();
                                    if to_host.send(LinkIn::Welcome { last_seq, settings, replay, interrupted }).is_err() {
                                        return;
                                    }
                                    let Ok(Ok(events)) = tokio::time::timeout(WELCOME_TIMEOUT, events).await else {
                                        break;
                                    };
                                    if send_events(&mut socket, events).await.is_err() {
                                        break;
                                    }
                                    ready = true;
                                    if let Some(waiting) = waiting.take() {
                                        if send_waiting(&mut socket, waiting).await.is_err() {
                                            break;
                                        }
                                    }
                                    if let Some(done) = finish.take() {
                                        drain(socket).await;
                                        let _ = done.send(());
                                        return;
                                    }
                                    continue;
                                }
                                ServerToHost::Command { command, automated } => LinkIn::Command { command, automated },
                                ServerToHost::TaskStep { step } => LinkIn::TaskStep(step),
                            };
                            if to_host.send(message).is_err() {
                                return;
                            }
                        }
                        out = from_host.recv() => match out {
                            Some(LinkOut::Events(events)) => {
                                if ready && send_events(&mut socket, events).await.is_err() {
                                    break;
                                }
                            }
                            Some(LinkOut::Waiting(now)) => {
                                if !ready {
                                    waiting = Some(now);
                                } else if send_waiting(&mut socket, now).await.is_err() {
                                    break;
                                }
                            }
                            Some(LinkOut::Finish(done)) => {
                                if ready {
                                    drain(socket).await;
                                    let _ = done.send(());
                                    return;
                                }
                                finish = Some(done);
                            }
                            Some(LinkOut::Bye(tui, done)) => {
                                let bye = serde_json::to_string(&HostMessage::Bye { tui }).unwrap_or_default();
                                let _ = socket.send(Message::text(bye)).await;
                                let _ = socket.close(None).await;
                                let _ = done.send(());
                                return;
                            }
                            None => {
                                let _ = socket.close(None).await;
                                return;
                            }
                        },
                    }
                }
                // The step may end while the link is down: reports ask until
                // the server names it again. The first message is a welcome.
                if ready && to_host.send(LinkIn::TaskStep(None)).is_err() {
                    return;
                }
            }
        }
        // Drop what the host sent while down; it resends after the welcome.
        let deadline = tokio::time::sleep(backoff);
        tokio::pin!(deadline);
        loop {
            tokio::select! {
                _ = &mut deadline => break,
                out = from_host.recv() => match out {
                    Some(LinkOut::Events(_) | LinkOut::Waiting(_)) => {}
                    Some(LinkOut::Finish(done)) => finish = Some(done),
                    Some(LinkOut::Bye(_, done)) => {
                        let _ = done.send(());
                        return;
                    }
                    None => return,
                },
            }
        }
        backoff = (backoff * 2).min(Duration::from_secs(5));
    }
}

/// Closes the socket and waits for the server to close it too, which it does
/// once it has taken what came before.
async fn drain<S>(mut socket: tokio_tungstenite::WebSocketStream<S>)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    if socket.close(None).await.is_ok() {
        while let Some(Ok(_)) = socket.next().await {}
    }
}

async fn send_waiting<S>(socket: &mut S, waiting: bool) -> Result<(), ()>
where
    S: futures_util::Sink<Message> + Unpin,
{
    let text = serde_json::to_string(&HostMessage::Waiting { waiting }).map_err(|_| ())?;
    socket.send(Message::text(text)).await.map_err(|_| ())
}

/// Sends events in frames of at most `BATCH_BYTES` (one bigger event alone).
async fn send_events<S>(socket: &mut S, events: Vec<SeqEvent>) -> Result<(), ()>
where
    S: futures_util::Sink<Message> + Unpin,
{
    const START: &str = r#"{"type":"events","events":["#;
    let mut batch = String::from(START);
    for event in events {
        let text = serde_json::to_string(&event).map_err(|_| ())?;
        if batch.len() > START.len() && batch.len() + text.len() + 3 > BATCH_BYTES {
            batch.push_str("]}");
            let frame = std::mem::replace(&mut batch, String::from(START));
            socket.send(Message::text(frame)).await.map_err(|_| ())?;
        }
        if batch.len() > START.len() {
            batch.push(',');
        }
        batch.push_str(&text);
    }
    if batch.len() > START.len() {
        batch.push_str("]}");
        socket.send(Message::text(batch)).await.map_err(|_| ())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host() -> Host {
        host_for(AgentCli::Claude)
    }

    fn host_for(agent: AgentCli) -> Host {
        let (writes, _) = mpsc::unbounded_channel();
        Host {
            agent,
            driver: drivers::driver(agent, Options::default()),
            transcript: Transcript::new(BUDGET),
            printer: Printer::default(),
            link: None,
            hello: None,
            writes,
            typed: BTreeMap::new(),
            session: None,
            alone: true,
            held: None,
            ready: true,
            opening: Vec::new(),
            waiting: Vec::new(),
            turned: false,
            stderr: Default::default(),
            asked: (None, None),
        }
    }

    #[test]
    fn events_numbered_before_a_late_welcome_go_after_the_server_copy() {
        let mut host = host();
        for seq in 1..=2 {
            host.transcript.push(SeqEvent {
                seq,
                at: 0,
                event: ChatEvent::TurnStarted,
            });
        }
        let sent: Vec<_> = host.replay(5).iter().map(|event| event.seq).collect();
        assert_eq!(sent, [6, 7]);
        assert_eq!(host.transcript.last_seq(), 7);
        // Its agent's work, none, replaces what an old one's server copy had.
        let restated = host.restate_background(true);
        assert!(matches!(&restated[..],
            [SeqEvent { seq: 8, event: ChatEvent::Background { tasks }, .. }] if tasks.is_empty()));
        assert!(host.restate_background(false).is_empty());
        // Later welcomes resend as usual.
        let sent: Vec<_> = host.replay(6).iter().map(|event| event.seq).collect();
        assert_eq!(sent, [7, 8]);
    }

    /// The states a Codex chat shows through a recording, and the host.
    fn codex_states(fixture: &str) -> (Host, Vec<(crate::session::AgentState, Option<String>)>) {
        use crate::chat::store::Shown;
        let mut host = host_for(AgentCli::Codex);
        let mut out = Out::default();
        host.driver.start(&mut out);
        let mut seen = Vec::new();
        let mut prompted = false;
        for (incoming, line) in drivers::fixtures::load(fixture) {
            if incoming {
                let mut out = Out::default();
                host.driver.receive(line, &mut out);
                host.apply(out);
            } else if line["method"] == "turn/start" && !prompted {
                prompted = true;
                host.command(HostCommand::prompt("go"), false);
            }
            let shown = Shown::of(host.transcript.state());
            let entry = (shown.state, shown.background);
            if seen.last() != Some(&entry) {
                seen.push(entry);
            }
        }
        (host, seen)
    }

    #[test]
    fn prompts_leave_codex_questions_open() {
        let (mut host, _) = codex_states("codex-question.jsonl");
        assert_eq!(host.transcript.state().pending.len(), 1);
        host.command(HostCommand::prompt("Continue the task"), true);
        assert_eq!(host.transcript.state().pending.len(), 1);
        assert!(matches!(
            host.transcript.since(0).last().unwrap().event,
            ChatEvent::UserMessage {
                automated: true,
                ..
            }
        ));
        host.command(HostCommand::prompt("Blue"), false);
        assert_eq!(host.transcript.state().pending.len(), 1);
        host.typed("Blue");
        assert!(host.transcript.state().pending.is_empty());
    }

    #[test]
    fn codex_waits_on_background_work_and_a_turn_it_wakes_for() {
        use crate::chat::store::Shown;
        use crate::session::AgentState::{Done, Idle, Waiting, Working};
        let agent = Some("1 agent".to_string());
        let (host, seen) = codex_states("codex-background-wake.jsonl");
        assert_eq!(
            seen,
            [
                (Idle, None),
                (Working, None),
                (Working, agent.clone()),
                (Waiting, agent.clone()),
                (Working, None),
                (Done, None)
            ]
        );
        assert!(host.held.is_none());

        // Without a turn, the work's end shows once the grace is over.
        let (mut host, seen) = codex_states("codex-background-terminal.jsonl");
        let shell = Some("1 shell".to_string());
        assert_eq!(seen, [(Idle, None), (Working, None), (Waiting, shell)]);
        assert!(host.held.is_some());
        host.release_held();
        assert_eq!(Shown::of(host.transcript.state()).state, Done);
    }

    #[test]
    fn ended_background_work_waits_for_the_turn_it_starts() {
        use crate::chat::store::Shown;
        use crate::session::AgentState::{Done, Waiting, Working};
        let mut host = host();
        host.command(HostCommand::prompt("go"), false);
        let mut seen = Vec::new();
        let mut show = |host: &Host| {
            let shown = Shown::of(host.transcript.state());
            let entry = (shown.state, shown.background);
            if seen.last() != Some(&entry) {
                seen.push(entry);
            }
        };
        for (incoming, line) in drivers::fixtures::load("claude-background-bash.jsonl") {
            if incoming {
                let mut out = Out::default();
                host.driver.receive(line, &mut out);
                host.apply(out);
                show(&host);
            }
        }
        let shell = Some("1 shell".to_string());
        // Waiting, then working again, never done in between.
        assert_eq!(
            seen,
            [
                (Working, None),
                (Working, shell.clone()),
                (Waiting, shell.clone()),
                (Working, None),
                (Done, None)
            ]
        );
        assert!(host.held.is_none());

        // Without a turn, the work's end shows once the grace is over.
        let task = super::super::event::BackgroundTask {
            id: "b1".into(),
            kind: super::super::event::BackgroundKind::Shell,
            description: "make".into(),
        };
        for tasks in [vec![task.clone()], vec![]] {
            let mut out = Out::default();
            out.event(ChatEvent::Background { tasks });
            host.apply(out);
        }
        assert!(host.held.is_some());
        assert_eq!(Shown::of(host.transcript.state()).state, Waiting);
        // A reconnect doesn't restate work that ended.
        assert!(host.restate_background(false).is_empty());
        host.release_held();
        assert_eq!(Shown::of(host.transcript.state()).state, Done);
        assert!(host.transcript.state().background.is_empty());

        // An agent that exits takes its work along, held or not.
        for hold in [false, true] {
            let mut out = Out::default();
            out.event(ChatEvent::Background {
                tasks: vec![task.clone()],
            });
            if hold {
                out.event(ChatEvent::Background { tasks: vec![] });
            }
            host.apply(out);
            host.work_ended();
            assert!(host.held.is_none());
            assert!(host.transcript.state().background.is_empty());
        }
    }

    #[test]
    fn grok_waits_on_background_shells_until_its_wake_turn() {
        use crate::chat::store::Shown;
        use crate::session::AgentState::{Done, Waiting, Working};
        let mut host = host_for(AgentCli::Grok);
        let mut out = Out::default();
        host.driver.start(&mut out);
        let mut seen = Vec::new();
        for (incoming, line) in drivers::fixtures::load("grok-background-shell.jsonl") {
            if incoming {
                let mut out = Out::default();
                host.driver.receive(line, &mut out);
                host.apply(out);
            } else if line["method"] == "session/prompt" {
                host.command(HostCommand::prompt("go"), false);
            }
            let shown = Shown::of(host.transcript.state());
            let entry = (shown.state, shown.background);
            if seen.last() != Some(&entry) {
                seen.push(entry);
            }
        }
        let shell = Some("1 shell".to_string());
        assert_eq!(
            seen,
            [
                (crate::session::AgentState::Idle, None),
                (Working, None),
                (Working, shell.clone()),
                (Waiting, shell),
                (Working, None),
                (Done, None)
            ]
        );
        assert!(host.held.is_none());
    }

    #[tokio::test]
    async fn long_lines_are_dropped_and_reading_goes_on() {
        let input = format!("{}\nshort\n", "x".repeat(100));
        let mut reader = BufReader::with_capacity(16, input.as_bytes());
        let mut line = LineBuf::default();
        assert!(!read_line(&mut reader, &mut line, 50).await.unwrap());
        assert!(read_line(&mut reader, &mut line, 50).await.unwrap());
        assert_eq!(line.line, b"short");
        assert!(read_line(&mut reader, &mut line, 50).await.is_err());
    }

    #[tokio::test]
    async fn a_canceled_read_keeps_its_part() {
        let (mut tx, rx) = tokio::io::duplex(64);
        let mut reader = BufReader::new(rx);
        let mut line = LineBuf::default();
        tokio::io::AsyncWriteExt::write_all(&mut tx, b"{\"a\":")
            .await
            .unwrap();
        let read = read_line(&mut reader, &mut line, 50);
        assert!(tokio::time::timeout(Duration::from_millis(50), read)
            .await
            .is_err());
        tokio::io::AsyncWriteExt::write_all(&mut tx, b"1}\n")
            .await
            .unwrap();
        assert!(read_line(&mut reader, &mut line, 50).await.unwrap());
        assert_eq!(line.line, b"{\"a\":1}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn agents_too_old_missing_or_unreadable_say_so_in_the_chat() {
        use crate::chat::sockets::link_tests::{server, until};
        use crate::health::tests::test_script;
        let min = drivers::min_version(AgentCli::Claude)
            .map(|n| n.to_string())
            .join(".");
        let (state, url, pane) = server().await;
        let chat_id = uuid::Uuid::new_v4();
        let cases: [(Option<&str>, Vec<&str>); 4] = [
            (
                Some("echo '2.1.200 (Claude Code)'"),
                vec!["Claude Code 2.1.200", &min, "/tool", "claude update"],
            ),
            (None, vec!["claude", "PATH"]),
            (Some("echo hello"), vec!["couldn't tell", "/tool"]),
            (
                Some("echo 'no node: token=abc' >&2; exit 4"),
                vec!["exit status: 4", "no node: token=[hidden]"],
            ),
        ];
        let mut last = 0;
        for (script, expected) in cases {
            let made = script.map(|script| test_script(script, 0o755));
            let path = made.as_ref().map(|(_, path)| path.as_path());
            let error = check_version(AgentCli::Claude, path).await.unwrap_err();
            for part in expected {
                assert!(error.contains(part), "{part}: {error}");
            }

            let (hello, hello_rx) = watch::channel(HostMessage::Hello {
                chat_id,
                agent: AgentCli::Claude,
                session_id: None,
                last_seq: 0,
                waiting: false,
            });
            let (in_tx, mut link_in) = mpsc::unbounded_channel();
            let (link_out, out_rx) = mpsc::unbounded_channel();
            tokio::spawn(link(url.clone(), "t".into(), pane, hello_rx, in_tx, out_rx));
            let Some(LinkIn::Welcome {
                last_seq, replay, ..
            }) = link_in.recv().await
            else {
                panic!("no welcome")
            };
            // Numbered after the last start's.
            assert_eq!(last_seq, last);
            replay.send(Vec::new()).unwrap();
            let mut host = host();
            host.ready = false;
            host.alone = false;
            host.transcript.skip_to(last_seq);
            host.link = Some(link_out);
            host.hello = Some(hello);
            host.asked.0 = Some("opus".into());
            host.command(HostCommand::prompt("first"), true);
            // Sent by the user while it started.
            until(&state, |mgr| mgr.chats.live(pane)).await;
            let more = HostCommand::prompt("second");
            state.read().await.chats.send(pane, more, false).unwrap();
            // A slow start isn't taken for an agent that has stopped.
            until(&state, |mgr| {
                mgr.chats.shown(pane).unwrap().1.state == crate::session::AgentState::Working
            })
            .await;
            let command = loop {
                match link_in.recv().await.unwrap() {
                    LinkIn::TaskStep(_) => {}
                    message => break message,
                }
            };
            let (again, mut link_in_again) = mpsc::unbounded_channel();
            again.send(command).unwrap_or_else(|_| panic!());
            assert_eq!(
                host.start_failed(error.clone(), &mut link_in_again).await,
                1
            );

            // Known to the server once the host goes on to exit.
            let chat = state.read().await.chats.state(pane).unwrap();
            let failure = chat.start_failure.unwrap();
            assert_eq!(failure.message, error);
            assert_eq!(failure.unsent.as_deref(), Some("first\n\nsecond"));
            assert_eq!(failure.model.as_deref(), Some("opus"));
            assert_eq!(chat.prompts, 0);
            last += 1;
            assert_eq!(failure.seq, last);
            // No session exists to resume.
            let info = state.read().await.chats.info(pane).unwrap();
            assert_eq!(info.session_id, None);
            until(&state, |mgr| !mgr.chats.live(pane)).await;
            if let Some((dir, _)) = made {
                std::fs::remove_dir_all(dir).unwrap();
            }
        }
        // Nothing can be sent, and the error says why.
        let error =
            crate::automation::send_prompt(&state, pane, "go on", false, Duration::from_secs(1))
                .await
                .err()
                .unwrap();
        assert!(error.to_string().contains("couldn't start"), "{error}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_supported_version_starts() {
        let (dir, path) = crate::health::tests::test_script("echo '2.1.336 (Claude Code)'", 0o755);
        check_version(AgentCli::Claude, Some(&path)).await.unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn prompts_wait_for_the_agent_to_answer() {
        let mut host = host();
        host.ready = false;
        let mut out = Out::default();
        host.driver.start(&mut out);
        host.opening = std::mem::take(&mut out.events);
        host.command(HostCommand::prompt("hello"), true);
        assert_eq!(host.transcript.last_seq(), 0);
        host.open();
        host.release_waiting();
        let state = host.transcript.state();
        assert!(state.running && state.prompts == 1);
        assert!(state.info.session_id.is_some());
        // Once.
        host.release_waiting();
        assert_eq!(host.transcript.state().prompts, 1);
    }

    #[test]
    fn unsent_prompts_leave_out_what_is_sent_again_anyway() {
        let prompt = |text: &str, automated| (HostCommand::prompt(text), automated);
        let resume = crate::chat::store::RESUME_PROMPT;
        assert_eq!(unsent(vec![prompt(resume, true)]), (None, false));
        assert_eq!(
            unsent(vec![prompt("a", true), (HostCommand::Halt, true)]),
            (None, false)
        );
        let image = HostCommand::Prompt {
            text: "b".into(),
            images: vec![crate::chat::event::ChatImage {
                mime: "image/png".into(),
                data: "AA==".into(),
            }],
            delivery: Default::default(),
        };
        assert_eq!(
            unsent(vec![prompt("a", true), (image, false)]),
            (Some("a\n\nb".into()), true)
        );
    }
}
