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

use super::drivers::{self, Driver, Options, Out, Permissions, StartError, Startup};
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
/// How long an agent may take to open its session, which can start its MCP
/// servers first.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(120);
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
    /// The link dropped, and connects again.
    Dropped,
    /// The last event the server holds, answering `Finish`.
    Accepted(u64),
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
    /// Asks the server for `Accepted`, again after each reconnect.
    Finish,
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
    /// The agent's session is open, so it takes prompts.
    ready: bool,
    startup_deadline: tokio::time::Instant,
    /// The driver's events until then: a failed start has no session to
    /// resume.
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
    /// The agent runs, but opened no session.
    Unstarted(StartError),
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
        let mut stderr = stderr::Tail::from_env();
        let linked = match (pane, crate::send_notification::server(profile)) {
            (Some(pane), Ok((url, token))) => {
                stderr.hide(&token);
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
                task_step: Default::default(),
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
            startup_deadline: tokio::time::Instant::now() + STARTUP_TIMEOUT,
            opening: Vec::new(),
            waiting: Vec::new(),
            turned: false,
            stderr,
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
        let spawned = match spawn(agent, &argv, permissions, &args.add_dirs).await {
            Ok(spawned) => spawned,
            Err(message) => return Ok(host.start_failed(message.into(), &mut link_in).await),
        };
        let stdin = tokio::io::stdin();
        host.run(spawned, writes_rx, stdin, link_in, signals).await
    }

    /// Runs the agent to its end. Returns the exit code.
    async fn run(
        mut self,
        spawned: Spawned,
        writes: mpsc::UnboundedReceiver<String>,
        typed: impl tokio::io::AsyncRead + Unpin,
        mut link_in: mpsc::UnboundedReceiver<LinkIn>,
        signals: Signals,
    ) -> Result<i32, String> {
        let Spawned {
            mut child,
            stdin,
            stdout,
            stderr,
        } = spawned;
        #[cfg(windows)]
        let tree = crate::health::ProcessTree::new(&child);
        let group = child.id();
        let started = std::time::Instant::now();
        tokio::spawn(write_lines(stdin, writes));
        let mut out = Out::default();
        self.driver.start(&mut out);
        self.take(out);
        let exit = self
            .serve(stdout, stderr, typed, &mut link_in, &mut child, signals)
            .await;
        stop_agent(&mut child, group).await;
        #[cfg(windows)]
        drop(tree);
        match exit {
            Exit::Stop => {
                self.bye(false).await;
                Ok(0)
            }
            Exit::Hangup => Ok(0),
            Exit::Unstarted(mut error) => {
                error.message = self.stderr.end_of(&error.message).unwrap_or_default();
                Ok(self.start_failed(error, &mut link_in).await)
            }
            Exit::Agent(status) => {
                let mut message = format!("{} exited ({status}).", self.agent.program());
                if let Some(end) = self.stderr.text().filter(|_| !self.turned) {
                    message = format!("{message}\n{end}");
                }
                let early = !self.turned && started.elapsed() < EARLY_EXIT;
                if !self.ready || (early && !self.driver.running()) {
                    return Ok(self.start_failed(message.into(), &mut link_in).await);
                }
                self.work_ended();
                let mut out = Out::default();
                if self.driver.running() {
                    out.event(ChatEvent::TurnEnded {
                        reason: super::event::TurnEnd::Error,
                        usage: None,
                        message: Some(message.clone()),
                        resets_at: None,
                    });
                } else {
                    out.event(ChatEvent::Error {
                        message: message.clone(),
                    });
                }
                self.apply(out);
                // No `Bye`, so the chat can resume.
                match self.finish(&mut link_in).await {
                    Finished::Stopped => {
                        self.bye(false).await;
                        Ok(0)
                    }
                    // Sent before the server knew.
                    Finished::Accepted if Unsent::of(&self.waiting, &self.asked).text.is_some() => {
                        Ok(self.start_failed(message.into(), &mut link_in).await)
                    }
                    Finished::Accepted | Finished::Unconfirmed => Ok(1),
                }
            }
            Exit::Tui => {
                let session = self.driver.session_id().or(self.session.clone());
                self.bye(true).await;
                let Some(session) = session else {
                    return Err("the agent has no session to continue".into());
                };
                let args: Vec<OsString> = drivers::tui_resume_args(self.agent, &session)
                    .into_iter()
                    .map(OsString::from)
                    .collect();
                let agent = self.agent;
                drop(self);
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
        typed: impl tokio::io::AsyncRead + Unpin,
        link_in: &mut mpsc::UnboundedReceiver<LinkIn>,
        child: &mut tokio::process::Child,
        mut interrupts: Signals,
    ) -> Exit {
        let mut stdout = BufReader::new(stdout);
        let mut stderr = BufReader::new(stderr).lines();
        let mut stdin = BufReader::new(typed).lines();
        let mut stdin_open = true;
        let mut stderr_open = true;
        let mut line = LineBuf::default();
        let mut last_interrupt: Option<std::time::Instant> = None;
        loop {
            tokio::select! {
                read = read_line(&mut stdout, &mut line, MAX_LINE) => match read {
                    Ok(true) => {
                        let Ok(message) = serde_json::from_slice(&line.line) else {
                            continue;
                        };
                        let mut out = Out::default();
                        self.driver.receive(message, &mut out);
                        self.take(out);
                        if let Err(error) = self.settle_startup() {
                            return Exit::Unstarted(error);
                        }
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
                // Its questions wait for the user.
                _ = tokio::time::sleep_until(self.startup_deadline),
                    if !self.ready && self.transcript.state().pending.is_empty() =>
                {
                    let message = format!(
                        "{} didn't open its session in time. Try again, or run `{}` in a terminal to see why.",
                        self.agent.label(),
                        self.agent.program(),
                    );
                    return Exit::Unstarted(message.into());
                }
                _ = held_until(&self.held) => self.release_held(),
                _ = deadline(self.driver.deadline()) => {
                    let mut out = Out::default();
                    self.driver.wake(&mut out);
                    self.take(out);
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
                    Some(LinkIn::TaskStep(step)) => {
                        let mut out = Out::default();
                        self.driver.set_task_step(step, &mut out);
                        self.take(out);
                    }
                    Some(LinkIn::Dropped) => self.driver.drop_task_step(),
                    Some(LinkIn::Accepted(_)) => {}
                    Some(LinkIn::Gone) => return Exit::Hangup,
                    None => {
                        self.link = None;
                        self.driver.drop_task_step();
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
        if let Some(text) = self.stderr.push(text) {
            self.print(&format!("\x1b[2m{text}\x1b[0m\r\n"));
        }
    }

    /// Applies what the driver wants. Until the session is open, only its
    /// requests are shown, as it may wait for their answers.
    fn take(&mut self, mut out: Out) {
        if !self.ready {
            let (shown, kept) = out.events.into_iter().partition(|event| {
                matches!(
                    event,
                    ChatEvent::Permission { .. }
                        | ChatEvent::Question { .. }
                        | ChatEvent::RequestDone { .. }
                )
            });
            out.events = shown;
            self.opening.extend::<Vec<_>>(kept);
            // Answered or withdrawn: the agent goes on.
            if !out.events.is_empty() {
                self.startup_deadline = tokio::time::Instant::now() + STARTUP_TIMEOUT;
            }
        }
        self.apply(out);
    }

    /// Once the agent's session is open, sends what waited for it.
    fn settle_startup(&mut self) -> Result<(), StartError> {
        if self.ready {
            return Ok(());
        }
        match self.driver.startup() {
            Startup::Starting => Ok(()),
            Startup::Failed(error) => Err(error),
            Startup::Ready => {
                self.ready = true;
                let events = std::mem::take(&mut self.opening);
                self.apply(Out {
                    events,
                    ..Out::default()
                });
                for (command, automated) in std::mem::take(&mut self.waiting) {
                    self.command(command, automated);
                }
                self.tell_waiting(false);
                Ok(())
            }
        }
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
        error: StartError,
        link_in: &mut mpsc::UnboundedReceiver<LinkIn>,
    ) -> i32 {
        let mut message = error.message;
        if error.model {
            message.push_str("\nTrying again uses the agent's default model.");
        }
        loop {
            // Sent since the host connected.
            while let Ok(sent) = link_in.try_recv() {
                if self.late(sent) {
                    self.bye(false).await;
                    return 0;
                }
            }
            let unsent = Unsent::of(&self.waiting, &self.asked);
            let picked = unsent.model != self.asked.0;
            let mut message = message.clone();
            if unsent.images {
                message.push_str("\nImages sent with the message weren't kept.");
            }
            let mut out = Out::default();
            out.event(ChatEvent::StartFailed {
                message,
                unsent: unsent.text,
                // Unless another was picked since.
                model: unsent.model.filter(|_| !error.model || picked),
                effort: unsent.effort,
            });
            self.apply(out);
            let told = self.waiting.len();
            match self.finish(link_in).await {
                Finished::Stopped => {
                    self.bye(false).await;
                    return 0;
                }
                // The server took these before it knew.
                Finished::Accepted if self.waiting.len() > told => {}
                Finished::Accepted | Finished::Unconfirmed => return 1,
            }
        }
    }

    /// Takes a message for an agent that won't run. Returns whether it ends
    /// the chat.
    fn late(&mut self, message: LinkIn) -> bool {
        match message {
            LinkIn::Welcome {
                last_seq, replay, ..
            } => {
                let _ = replay.send(self.replay(last_seq));
            }
            LinkIn::Command {
                command: HostCommand::Stop,
                ..
            } => return true,
            LinkIn::Command { command, automated } => self.waiting.push((command, automated)),
            LinkIn::Accepted(_) | LinkIn::TaskStep(_) | LinkIn::Dropped | LinkIn::Gone => {}
        }
        false
    }

    /// Waits until the server has every event, reconnecting if need be.
    /// Commands it sent before it knew are left in `waiting`.
    async fn finish(&mut self, link_in: &mut mpsc::UnboundedReceiver<LinkIn>) -> Finished {
        if !self
            .link
            .as_ref()
            .is_some_and(|link| link.send(LinkOut::Finish).is_ok())
        {
            return Finished::Unconfirmed;
        }
        let confirmed = async {
            while let Some(message) = link_in.recv().await {
                match message {
                    LinkIn::Accepted(seq) if seq >= self.transcript.last_seq() => {
                        return Finished::Accepted;
                    }
                    LinkIn::Gone => break,
                    message => {
                        if self.late(message) {
                            return Finished::Stopped;
                        }
                    }
                }
            }
            Finished::Unconfirmed
        };
        tokio::time::timeout(FINISH_TIMEOUT, confirmed)
            .await
            .unwrap_or(Finished::Unconfirmed)
    }

    fn command(&mut self, command: HostCommand, automated: bool) {
        if !self.ready {
            match &command {
                HostCommand::Answer { .. } => {
                    let mut out = Out::default();
                    if let Err(message) = self.driver.host_command(command, automated, &mut out) {
                        out.event(ChatEvent::Error { message });
                    }
                    self.take(out);
                    return;
                }
                HostCommand::Halt => {
                    self.waiting
                        .retain(|(command, _)| !matches!(command, HostCommand::Prompt { .. }));
                    self.tell_waiting(false);
                    return;
                }
                // A paused chat stays paused until its resume runs.
                HostCommand::Prompt { text, .. }
                    if !automated || text != super::store::RESUME_PROMPT =>
                {
                    self.tell_waiting(true);
                }
                _ => {}
            }
            self.waiting.push((command, automated));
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

/// How waiting for the server ended.
#[derive(Debug, PartialEq)]
enum Finished {
    Accepted,
    Unconfirmed,
    /// The user ended the chat.
    Stopped,
}

/// What the commands an agent never took leave for its next start.
#[derive(Debug, Default, PartialEq)]
struct Unsent {
    text: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    /// Images were sent too, which aren't kept.
    images: bool,
}

impl Unsent {
    /// `asked` is the model and effort the agent was started with.
    fn of(commands: &[(HostCommand, bool)], asked: &(Option<String>, Option<String>)) -> Self {
        let (model, effort) = asked.clone();
        let mut unsent = Self {
            model,
            effort,
            ..Self::default()
        };
        let mut texts = Vec::new();
        for (command, automated) in commands {
            match command {
                // The chat stays paused, so it's sent again.
                HostCommand::Prompt { text, .. }
                    if *automated && text == super::store::RESUME_PROMPT => {}
                HostCommand::Prompt { text, images, .. } => {
                    unsent.images |= !images.is_empty();
                    if !text.trim().is_empty() {
                        texts.push(text.as_str());
                    }
                }
                HostCommand::Halt => {
                    texts.clear();
                    unsent.images = false;
                }
                HostCommand::SetModel { model } => unsent.model = Some(model.clone()),
                HostCommand::SetEffort { effort } => unsent.effort = Some(effort.clone()),
                _ => {}
            }
        }
        unsent.text = (!texts.is_empty()).then(|| texts.join("\n\n"));
        unsent
    }
}

/// An agent just started, with its pipes.
struct Spawned {
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    stdout: tokio::process::ChildStdout,
    stderr: tokio::process::ChildStderr,
}

/// The whole path of `program` in `path`, whose directories can be relative
/// to the pane's. The version check runs in another.
fn find(program: &std::ffi::OsStr, path: &std::ffi::OsStr) -> Option<std::path::PathBuf> {
    std::path::absolute(crate::agent_limits::find_in(program, path)?).ok()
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
        .and_then(|path| find(&program, &path))
        // Windows gives the whole path.
        .or_else(|| Some(program.into()).filter(|p: &std::path::PathBuf| p.is_absolute()));
    check_version(agent, path.as_deref()).await?;
    let path = path.unwrap_or_default();
    let label = agent.label();
    let fail = |error: String| format!("oodi couldn't start {label}: {error}");
    let mut command = crate::agent_launch::piped(agent, path.into(), argv).map_err(fail)?;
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
        let end = stderr::Tail::from_env()
            .end_of(&String::from_utf8_lossy(&output.stderr))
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

    /// Leaves the test runner's own alone.
    #[cfg(all(test, unix))]
    fn unused() -> Self {
        use tokio::signal::unix::{signal, SignalKind};
        let unused = || signal(SignalKind::user_defined2()).unwrap();
        Self {
            interrupt: unused(),
            hangup: unused(),
            terminate: unused(),
        }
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
    // Asked again after each replay, until the server answers.
    let mut finish = false;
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
                                    if finish && send_finish(&mut socket).await.is_err() {
                                        break;
                                    }
                                    continue;
                                }
                                ServerToHost::Command { command, automated } => LinkIn::Command { command, automated },
                                ServerToHost::TaskStep { step } => LinkIn::TaskStep(step),
                                ServerToHost::Accepted { last_seq } => LinkIn::Accepted(last_seq),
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
                            Some(LinkOut::Finish) => {
                                finish = true;
                                if ready && send_finish(&mut socket).await.is_err() {
                                    break;
                                }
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
                if ready && to_host.send(LinkIn::Dropped).is_err() {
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
                    Some(LinkOut::Finish) => finish = true,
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

async fn send_finish<S>(socket: &mut S) -> Result<(), ()>
where
    S: futures_util::Sink<Message> + Unpin,
{
    let text = serde_json::to_string(&HostMessage::Finish).map_err(|_| ())?;
    socket.send(Message::text(text)).await.map_err(|_| ())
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
            startup_deadline: tokio::time::Instant::now() + STARTUP_TIMEOUT,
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
                Some("echo 'no node: --password demo-value' >&2; exit 4"),
                vec!["exit status: 4", "--password [hidden]"],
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
                    LinkIn::TaskStep(_) | LinkIn::Dropped => {}
                    message => break message,
                }
            };
            assert!(!host.late(command));
            let failed = host.start_failed(error.clone().into(), &mut link_in);
            assert_eq!(failed.await, 1);
            // The host exits, closing its link.
            drop(host);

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

    /// A chat's host for `agent`, linked to `url`, whose server has its
    /// events up to the returned one.
    async fn linked(
        url: &str,
        pane: uuid::Uuid,
        chat_id: uuid::Uuid,
        agent: AgentCli,
    ) -> (
        Host,
        mpsc::UnboundedReceiver<String>,
        mpsc::UnboundedReceiver<LinkIn>,
        u64,
    ) {
        let (hello, hello_rx) = watch::channel(HostMessage::Hello {
            chat_id,
            agent,
            session_id: None,
            last_seq: 0,
            waiting: false,
        });
        let (in_tx, mut link_in) = mpsc::unbounded_channel();
        let (link_out, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(link(url.into(), "t".into(), pane, hello_rx, in_tx, out_rx));
        let Some(LinkIn::Welcome {
            last_seq, replay, ..
        }) = link_in.recv().await
        else {
            panic!("no welcome")
        };
        replay.send(Vec::new()).unwrap();
        let mut host = host_for(agent);
        let (writes, writes_rx) = mpsc::unbounded_channel();
        host.writes = writes;
        host.ready = false;
        host.alone = false;
        host.transcript.skip_to(last_seq);
        host.link = Some(link_out);
        host.hello = Some(hello);
        (host, writes_rx, link_in, last_seq)
    }

    /// Runs `script` as the host's agent, to its end.
    #[cfg(unix)]
    async fn run_script(
        host: Host,
        writes: mpsc::UnboundedReceiver<String>,
        link_in: mpsc::UnboundedReceiver<LinkIn>,
        script: &str,
    ) -> i32 {
        let mut child = tokio::process::Command::new("/bin/sh")
            .args(["-c", script])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .process_group(0)
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let spawned = Spawned {
            stdin: child.stdin.take().unwrap(),
            stdout: child.stdout.take().unwrap(),
            stderr: child.stderr.take().unwrap(),
            child,
        };
        let run = host.run(
            spawned,
            writes,
            tokio::io::empty(),
            link_in,
            Signals::unused(),
        );
        tokio::time::timeout(Duration::from_secs(20), run)
            .await
            .expect("the host ends")
            .unwrap()
    }

    /// Codex's answers to `initialize`, and to all of its startup.
    #[cfg(unix)]
    const INITIALIZED: &str = r#"read l; echo '{"id":1,"result":{}}';"#;
    #[cfg(unix)]
    const STARTED: &str = r#"read l; echo '{"id":1,"result":{}}'
echo '{"id":3,"result":{"config":{}}}'; echo '{"id":2,"result":{"thread":{"id":"t1"}}}';"#;

    #[cfg(unix)]
    #[tokio::test]
    async fn an_agent_that_opens_no_session_keeps_the_message() {
        use crate::chat::sockets::link_tests::server;
        let (state, url, pane) = server().await;
        let chat_id = uuid::Uuid::new_v4();
        let refused = format!(
            r#"{INITIALIZED} echo '{{"id":2,"error":{{"message":"no rollout: --token demo-value"}}}}'; sleep 30"#
        );
        let exits = format!("{INITIALIZED} echo 'bad --api-key demo-value' >&2; exit 3");
        let cases = [
            (exits, vec!["exit status: 3", "bad --api-key [hidden]"]),
            (
                refused,
                vec!["couldn't start the thread", "--token [hidden]"],
            ),
            (format!("{INITIALIZED} sleep 30"), vec!["in time"]),
        ];
        for (index, (script, expected)) in cases.into_iter().enumerate() {
            let (mut host, writes, link_in, _) = linked(&url, pane, chat_id, AgentCli::Codex).await;
            if index == 2 {
                host.startup_deadline = tokio::time::Instant::now() + Duration::from_millis(500);
            }
            host.command(HostCommand::prompt("first"), true);
            assert_eq!(run_script(host, writes, link_in, &script).await, 1);
            let mgr = state.read().await;
            let chat = mgr.chats.state(pane).unwrap();
            let failure = chat.start_failure.unwrap();
            for part in expected {
                assert!(
                    failure.message.contains(part),
                    "{part}: {}",
                    failure.message
                );
            }
            assert!(!failure.message.contains("demo-value"));
            assert_eq!(failure.unsent.as_deref(), Some("first"));
            assert_eq!((chat.prompts, chat.running), (0, false));
            assert_eq!(mgr.chats.info(pane).unwrap().session_id, None);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_paused_chat_resumes_once_after_a_start_that_failed() {
        use crate::chat::event::TurnEnd;
        use crate::chat::sockets::link_tests::{server, until};
        let (state, url, pane) = server().await;
        let chat_id = uuid::Uuid::new_v4();
        let resume = || HostCommand::prompt(crate::chat::store::RESUME_PROMPT);
        let (mut host, _writes, mut link_in, _) =
            linked(&url, pane, chat_id, AgentCli::Codex).await;
        let mut out = Out::default();
        out.event(ChatEvent::TurnStarted);
        out.event(ChatEvent::TurnEnded {
            reason: TurnEnd::UsageLimit,
            usage: None,
            message: None,
            resets_at: Some(1),
        });
        host.apply(out);
        assert_eq!(host.finish(&mut link_in).await, Finished::Accepted);
        drop((host, link_in));
        until(&state, |mgr| !mgr.chats.live(pane)).await;
        assert!(state.read().await.chats.paused(pane));

        let (mut host, writes, link_in, _) = linked(&url, pane, chat_id, AgentCli::Codex).await;
        host.command(resume(), true);
        run_script(host, writes, link_in, &format!("{INITIALIZED} exit 3")).await;
        {
            let mgr = state.read().await;
            assert!(mgr.chats.paused(pane), "the failed start ended the pause");
            let chat = mgr.chats.state(pane).unwrap();
            assert_eq!(chat.start_failure.unwrap().unsent, None);
            assert_eq!(chat.prompts, 0);
        }
        until(&state, |mgr| !mgr.chats.live(pane)).await;

        let dir = tempfile_dir();
        let log = dir.join("log");
        let (mut host, writes, link_in, _) = linked(&url, pane, chat_id, AgentCli::Codex).await;
        host.command(resume(), true);
        // Ends once it has the turn.
        let script = format!(
            r#"{STARTED} while read l; do echo "$l" >> '{}'; case "$l" in *turn/start*) sleep 1; exit 0;; esac; done"#,
            log.display()
        );
        run_script(host, writes, link_in, &script).await;
        let sent = std::fs::read_to_string(&log).unwrap();
        assert_eq!(sent.matches("turn/start").count(), 1, "{sent}");
        let mgr = state.read().await;
        assert!(!mgr.chats.paused(pane));
        let chat = mgr.chats.state(pane).unwrap();
        assert_eq!((chat.prompts, chat.start_failure), (1, None));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    fn tempfile_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("oodi-host-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    type MockSocket = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

    /// Accepts a host's next connection, whose server holds `last_seq`.
    async fn welcome(listener: &tokio::net::TcpListener, last_seq: u64) -> MockSocket {
        let (stream, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
        assert!(matches!(
            from_host(&mut socket).await,
            HostMessage::Hello { .. }
        ));
        let welcome = ServerToHost::Welcome {
            last_seq,
            interrupted: false,
            settings: None,
        };
        to_host(&mut socket, welcome).await;
        socket
    }

    async fn from_host(socket: &mut MockSocket) -> HostMessage {
        loop {
            match socket.next().await.unwrap().unwrap() {
                Message::Text(text) => match serde_json::from_str(&text).unwrap() {
                    HostMessage::Waiting { .. } => {}
                    message => return message,
                },
                other => panic!("{other:?}"),
            }
        }
    }

    async fn to_host(socket: &mut MockSocket, message: ServerToHost) {
        let text = serde_json::to_string(&message).unwrap();
        socket.send(Message::text(text)).await.unwrap();
    }

    /// The failure the host sends next, with its sequence, before `Finish`.
    async fn failure(socket: &mut MockSocket) -> (u64, Option<String>) {
        let HostMessage::Events { events } = from_host(socket).await else {
            panic!("no events")
        };
        let [SeqEvent {
            seq,
            event: ChatEvent::StartFailed { unsent, .. },
            ..
        }] = &events[..]
        else {
            panic!("{events:?}")
        };
        assert!(matches!(from_host(socket).await, HostMessage::Finish));
        (*seq, unsent.clone())
    }

    #[tokio::test]
    async fn a_failure_is_sent_until_the_server_accepts_it() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = async {
            // Lost before the server took it: once reset, once closed.
            let mut socket = welcome(&listener, 0).await;
            assert_eq!(failure(&mut socket).await, (1, Some("first".into())));
            socket.get_ref().set_zero_linger().unwrap();
            drop(socket);
            let mut socket = welcome(&listener, 0).await;
            assert_eq!(failure(&mut socket).await, (1, Some("first".into())));
            socket.close(None).await.unwrap();
            drop(socket);
            let mut socket = welcome(&listener, 0).await;
            assert_eq!(failure(&mut socket).await, (1, Some("first".into())));
            // Accepting less than it all isn't enough. A prompt the server
            // took just before is kept, after the first.
            to_host(&mut socket, ServerToHost::Accepted { last_seq: 0 }).await;
            let late = ServerToHost::Command {
                command: HostCommand::prompt("second"),
                automated: false,
            };
            to_host(&mut socket, late).await;
            to_host(&mut socket, ServerToHost::Accepted { last_seq: 1 }).await;
            let both = Some("first\n\nsecond".into());
            assert_eq!(failure(&mut socket).await, (2, both));
            to_host(&mut socket, ServerToHost::Accepted { last_seq: 2 }).await;
            // The host has all it needs, and goes.
            while let Some(Ok(message)) = socket.next().await {
                assert!(!message.is_text(), "{message:?}");
            }
        };
        let host = async {
            let ids = (uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
            let (mut host, _writes, mut link_in, _) =
                linked(&url, ids.0, ids.1, AgentCli::Claude).await;
            host.command(HostCommand::prompt("first"), true);
            let failed = host.start_failed("No".to_string().into(), &mut link_in);
            assert_eq!(failed.await, 1);
        };
        let both = async { tokio::join!(server, host) };
        tokio::time::timeout(Duration::from_secs(20), both)
            .await
            .unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_relative_path_is_checked_and_run_as_one_program() {
        // As in the pane's directory, unlike where the check runs.
        let path = find("claude".as_ref(), "frontend/test-bin:/bin".as_ref()).unwrap();
        assert!(path.is_absolute() && path.ends_with("frontend/test-bin/claude"));
        check_version(AgentCli::Claude, Some(&path)).await.unwrap();
    }

    #[test]
    fn prompts_wait_for_the_agent_to_answer() {
        let mut host = host();
        host.ready = false;
        let mut out = Out::default();
        host.driver.start(&mut out);
        host.take(out);
        host.command(HostCommand::prompt("hello"), true);
        host.settle_startup().unwrap();
        assert_eq!(host.transcript.last_seq(), 0);
        let mut out = Out::default();
        let answered = serde_json::json!({"type": "control_response", "response": {
            "subtype": "success", "request_id": "oodi-init", "response": {}}});
        host.driver.receive(answered, &mut out);
        host.take(out);
        host.settle_startup().unwrap();
        let state = host.transcript.state();
        assert!(state.running && state.prompts == 1);
        assert!(state.info.session_id.is_some());
        // Once.
        host.settle_startup().unwrap();
        assert_eq!(host.transcript.state().prompts, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn the_startup_limit_starts_over_after_a_question() {
        let mut host = host();
        host.ready = false;
        let ask = |host: &mut Host, event| {
            let mut out = Out::default();
            out.event(event);
            host.take(out);
        };
        let question = ChatEvent::Question {
            request_id: "q".into(),
            questions: Vec::new(),
        };
        ask(&mut host, question);
        tokio::time::advance(STARTUP_TIMEOUT * 2).await;
        // Withdrawn by the agent.
        let done = ChatEvent::RequestDone {
            request_id: "q".into(),
            outcome: None,
        };
        ask(&mut host, done);
        assert!(host.transcript.state().pending.is_empty());
        let left = host.startup_deadline - tokio::time::Instant::now();
        assert_eq!(left, STARTUP_TIMEOUT);
    }

    #[test]
    fn unsent_prompts_leave_out_what_is_sent_again_anyway() {
        let prompt = |text: &str, automated| (HostCommand::prompt(text), automated);
        let resume = crate::chat::store::RESUME_PROMPT;
        let of = |commands: &[_]| Unsent::of(commands, &(Some("opus".into()), None));
        assert_eq!(of(&[prompt(resume, true)]).text, None);
        assert_eq!(
            of(&[prompt("a", true), (HostCommand::Halt, true)]).text,
            None
        );
        let image = HostCommand::Prompt {
            text: "b".into(),
            images: vec![crate::chat::event::ChatImage {
                mime: "image/png".into(),
                data: "AA==".into(),
            }],
            delivery: Default::default(),
        };
        let effort = HostCommand::SetEffort {
            effort: "low".into(),
        };
        assert_eq!(
            of(&[prompt("a", true), (image, false), (effort, false)]),
            Unsent {
                text: Some("a\n\nb".into()),
                model: Some("opus".into()),
                effort: Some("low".into()),
                images: true,
            }
        );
    }
}
