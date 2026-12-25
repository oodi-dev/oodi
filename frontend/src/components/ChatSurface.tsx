import {
  useImperativeHandle,
  useId,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLevel } from '../hooks/useLevel';
import { BaseButton, Button, IconButton } from '../ui/Button';
import { Collapsible } from '../ui/Collapsible';
import { Dialog, DialogBody } from '../ui/Dialog';
import { LoadingText } from '../ui/LoadingText';
import { Menu, MenuItem, MenuRadioGroup, MenuRadioItem } from '../ui/Menu';
import { RequestCard, requestDetails, type WriteIn } from '../ui/RequestCard';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';
import { Token } from '../ui/Token';
import { Tooltip } from '../ui/Tooltip';
import { useMediaQuery } from '../ui/useMediaQuery';
import { PaneNumber } from './PaneTitleBar';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  Sigma,
  Maximize2,
  SlidersHorizontal,
  SquareTerminal,
} from 'lucide-react';
import type { AgentCli, AgentModels, Answer, PaneChat } from '../generated/protocol';
import { chatConnection, type ChatConnection, type ChatConnectionState } from '../lib/chat/connection';
import { ChatComposer } from './ChatComposer';
import { ChatContext } from './ChatContext';
import { ChatRows, requestTitle } from './ChatRows';
import { ChatScroller, CommitGuard, type ChatScrollRef } from './ChatScroller';
import { contextDetail, shortCount } from '../lib/chat/context';
import { loadedRenderTex, loadRenderTex } from '../lib/katexLoad';
import { backgroundSummary, type ChatView, type RequestRow } from '../lib/chat/model';
import { usePaneMotion } from '../lib/paneMotion';
import { isTouchPrimary, PHONE_QUERY } from '../lib/touch';
import { windowAttended } from '../lib/windowAttention';
import { ZOOMED_Z, surfaceStyle } from '../state/layout';
import { cliLabel } from '../lib/agents';
import { resumeTime, taskAgentPane } from '../lib/tasks';
import { recentWindowsCover, useStore } from '../state/store';
import { STARTUP_THEME } from '../state/startupTheme';
import { isComposing } from '../ui/keys';
import type { ClientConfig, LayoutRect } from '../state/types';
import type { ClientMessage } from '../protocol/messages';
import { AGENTS } from './AgentIcon';

const TOUCH_BUTTON = 'pointer-coarse:min-h-11 pointer-coarse:min-w-11';

const models = new Map<AgentCli, Promise<AgentModels>>();
function agentModels(agent: AgentCli): Promise<AgentModels> {
  let list = models.get(agent);
  if (!list) {
    list = fetch(`/api/agent-models/${agent}`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<AgentModels>) : Promise.reject(new Error(r.statusText))))
      .catch((error) => {
        models.delete(agent);
        return { models: [], default: null, error: String(error) };
      });
    models.set(agent, list);
  }
  return list;
}

function useChat(paneId: string): ChatConnectionState {
  const connection = chatConnection(paneId);
  const [state, setState] = useState(connection.state);
  const [, render] = useState(0);
  useEffect(() => {
    connection.onError = (message) => useStore.getState().showToast(message, 'error');
    // Views change in place: re-render on every emit.
    return connection.subscribe((next) => {
      setState(next);
      render((n) => n + 1);
    });
  }, [connection]);
  return state;
}

// A focused sentence keeps its destination, even if another client answers.
function usePhoneAnswers(chatId: string, current: RequestRow | undefined, connection: ChatConnection) {
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  // Undefined follows the card. Null keeps an unfinished message.
  const [editing, setEditing] = useState<string | null>();
  const read = useRef<() => Answer | null>(null);
  const pending = connection.state.view?.pending;
  const key = current?.kind === 'question' ? chatId + ':' + current.key : null;
  const question = current && !connection.isAnswering(current) ? key : null;
  const target = editing === undefined ? question : editing;
  useEffect(() => {
    setDrafts((prior) => {
      if (!prior.size) return prior;
      const keep = new Set(pending?.map((row) => chatId + ':' + row.key));
      if (editing) keep.add(editing);
      const next = new Map([...prior].filter(([key]) => keep.has(key)));
      return next.size === prior.size ? prior : next;
    });
  }, [pending, editing, chatId]);

  const writeIn = key ? { text: drafts.get(key) ?? '', read } : undefined;
  const send = (row: RequestRow, fields: Answer) => {
    if (!connection.answer(row, fields)) {
      useStore.getState().showToast('Could not send the answer. Check the request and try again.', 'error');
      return false;
    }
    setEditing(undefined);
    return true;
  };
  const answer = target
    ? {
        text: drafts.get(target) ?? '',
        change: (text: string) => setDrafts((prior) => new Map(prior).set(target, text)),
        submit: () => {
          if (!current || target !== question) {
            useStore
              .getState()
              .showToast('That question is no longer open. Copy or clear your answer to continue.', 'info');
            return false;
          }
          const fields = read.current?.();
          if (!fields) {
            useStore.getState().showToast('Leave one question blank on the card for this answer', 'info');
            return false;
          }
          return send(current, fields);
        },
      }
    : null;
  return { writeIn, answer, send, editing: (active: boolean) => setEditing(active ? target : undefined) };
}

type RevealRequest = (key: string, from: 'marker' | 'task') => void;

/** An agent shown as a chat over its pane. */
export function ChatSurface({
  paneIndex,
  titleBar,
  paneId,
  chat,
  root,
  rect,
  paneVisible = true,
  visible,
  focused,
  inactive,
  zoomed,
  config,
  send,
  onActivate,
  onReady,
  onOpenFile,
}: {
  paneIndex?: number;
  titleBar?: ReactNode;
  paneId: string;
  chat: PaneChat;
  /** Where `@` mentions search: the pane's worktree or directory. */
  root: string | null;
  rect: LayoutRect;
  /** The pane stays laid out under terminal cover. */
  paneVisible?: boolean;
  visible: boolean;
  focused: boolean;
  /** Whether another pane is active; unset outside a window, where `focused` sets the line. */
  inactive?: boolean;
  zoomed: boolean;
  config: ClientConfig | null;
  send: (msg: ClientMessage) => void;
  onActivate: () => void;
  /** Run a pending task focus action once the initial requests are mounted. */
  onReady?: (focus: () => void) => void;
  /** After a file link opened its file in the pane's editor, which the chat no longer covers. */
  onOpenFile?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  usePaneMotion(rootRef, rect, contentRef);
  const { view, connected, loaded } = useChat(paneId);
  const canSend = connected && !!view?.live;
  // The pause the banner shows: its buttons act on that one only.
  const pauseSeq = view?.pause?.seq ?? 0;
  const taskAgent = useStore((s) => taskAgentPane(s.tasks, paneId));
  const connection = chatConnection(paneId);
  const theme = config?.theme ?? STARTUP_THEME;
  const modalOpen = useStore(
    (s) => !!s.overlay || s.settingsOpen || s.fileBrowserOpen || s.goToOpen || recentWindowsCover(s),
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const phone = useMediaQuery(PHONE_QUERY);
  const math = useStore((s) => s.chatMath.has(paneId));
  useMathLoad(paneId, math);

  const active = visible && focused && !modalOpen;
  // A phone's window has its own way to the terminal, and its keyboard opens only for a tap.
  const phoneWindow = phone && inactive !== undefined;
  const takesFocus = active && !phoneWindow;
  const panel = useRef<RevealRequest>(null);
  const [selected, select] = useState<string | null>(null);
  const current = view?.pending.find((row) => row.key === selected) ?? view?.pending[0];
  const phoneAnswers = usePhoneAnswers(chat.id, phoneWindow ? current : undefined, connection);
  useLayoutEffect(() => {
    if (!loaded || !onReady) return;
    onReady(() => {
      const first = view?.pending[0];
      if (first) panel.current?.(first.key, 'task');
      else inputRef.current?.focus();
    });
  }, [loaded, onReady, view]);
  useEffect(() => {
    if (!takesFocus) return;
    const id = window.setTimeout(() => {
      // A click in another pane can activate it and reveal a request in the same turn.
      if (rootRef.current?.querySelector('[data-chat-requests] :focus, [data-chat-marker]:focus')) return;
      inputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [takesFocus, view?.live]);

  // Removing a focused request can drop focus to the body without a React blur.
  const focusedRequest = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const card = focusedRequest.current;
    if (!card || card.isConnected) return;
    focusedRequest.current = null;
    if (!active || !canSend || isTouchPrimary() || !windowAttended()) return;
    if (document.activeElement === document.body) inputRef.current?.focus();
  }, [view?.pending, active, canSend]);

  const openPath = useCallback(
    (path: string, line: number | null) => {
      const absolute = path.startsWith('/') || !root ? path : `${root.replace(/\/$/, '')}/${path}`;
      send({ type: 'editor_view', pane_id: paneId, op: { kind: 'open', path: absolute, line } });
      useStore.getState().toggleChat(paneId, false);
      onOpenFile?.();
    },
    [root, send, paneId, onOpenFile],
  );

  const { effort, efforts } = useEfforts(view);
  const agent = view?.agent ?? chat.agent;
  const meta = AGENTS.get(agent);
  const [settings, setSettings] = useState(false);
  const scroll: ChatScrollRef = useRef(null);
  return (
    <div
      ref={rootRef}
      data-chat-pane={paneId}
      data-pane-tinted={inactive || undefined}
      inert={!visible}
      aria-hidden={!visible}
      onFocusCapture={(event) => {
        focusedRequest.current = event.target.closest('[data-chat-request], [data-chat-requests] button');
      }}
      onBlurCapture={() => {
        focusedRequest.current = null;
      }}
      onMouseDown={() => {
        if (!focused) onActivate();
      }}
      // Esc in the message input stops a turn, unless it closes suggestions there.
      // From the connection's state, so it holds whatever was rendered.
      onKeyDownCapture={(event) => {
        if (
          event.key !== 'Escape' ||
          !connection.state.view?.live ||
          !connection.state.view.running ||
          event.target !== inputRef.current ||
          inputRef.current?.ariaExpanded === 'true' ||
          isComposing(event.nativeEvent)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        connection.send({ type: 'interrupt' });
      }}
      style={{
        ...surfaceStyle({ rect, visible, focused: inactive === undefined ? focused : !inactive, zoomed, theme }),
        zIndex: zoomed ? ZOOMED_Z + 1 : 31,
        color: theme.foreground,
        // The dock's fade (index.css).
        ['--btm-chat-background' as string]: theme.background,
      }}
    >
      {/* Held at its final size while the box moves; the container the header's @max-* classes measure. */}
      <div
        ref={contentRef}
        className={`[container-type:size] absolute inset-0 flex flex-col ${phoneWindow ? 'mb-(--safe-bottom) sideways:mb-0' : ''}`}
      >
        {titleBar}
        {phoneWindow ? (
          <div role="status" className="sr-only" data-chat-header>
            <StateToken view={view} connected={connected} />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1 shrink-0 px-2 py-1" data-chat-header data-loading-header>
            <div data-chat-info className="flex flex-wrap items-center gap-1 min-w-0 flex-1">
              {meta && <meta.logo role="img" aria-label={cliLabel(agent)} className="size-4 shrink-0" />}
              <div data-chat-settings-toggle>
                <IconButton
                  label="Chat settings"
                  tooltip={`${cliLabel(agent)} model, effort and mode`}
                  size="sm"
                  className={TOUCH_BUTTON}
                  aria-expanded={settings}
                  icon={<SlidersHorizontal />}
                  onClick={() => setSettings(!settings)}
                />
              </div>
              <div data-chat-settings={settings} className="flex-wrap items-center gap-1 min-w-0">
                <Text weight="semibold" lines={1} className="@max-sm:hidden">
                  {cliLabel(agent)}
                </Text>
                <ChatChoices view={view} connection={connection} canSend={canSend} effort={effort} efforts={efforts} />
              </div>
              <div data-chat-state className="flex min-w-0 max-w-full">
                <StateToken view={view} connected={connected} />
              </div>
              {view && (view.context || view.totals.input + view.totals.output > 0) && (
                <div data-chat-totals className="flex flex-wrap items-center gap-x-3 gap-y-1 ml-auto mr-1 min-w-0">
                  {view.context && <ChatContext context={view.context} />}
                  {view.totals.input + view.totals.output > 0 && (
                    <Text variant="supporting" tabular lines={1} data-chat-usage>
                      {shortCount(view.totals.input + view.totals.output)} tokens
                      {view.totals.cost > 0 && ` · $${view.totals.cost.toFixed(2)}`}
                    </Text>
                  )}
                </div>
              )}
            </div>
            <div data-chat-actions className="flex items-center gap-1 ml-auto shrink-0 self-start">
              <IconButton
                label="Render LaTeX"
                size="sm"
                className={TOUCH_BUTTON}
                icon={<Sigma />}
                aria-pressed={math}
                onClick={() => useStore.getState().setChatMath(paneId, !math)}
              />
              <IconButton
                label="Show the terminal"
                size="sm"
                className={TOUCH_BUTTON}
                icon={<SquareTerminal />}
                onClick={() => useStore.getState().toggleChat(paneId, false)}
              />
              <ChatActions connection={connection} view={view} connected={connected} taskAgent={taskAgent} />
              {!titleBar && paneIndex !== undefined && <PaneNumber index={paneIndex} isActive={!inactive} />}
            </div>
          </div>
        )}
        {view?.plan && <PlanCard entries={view.plan} scroll={scroll} />}
        {loaded && view?.pause && (
          <div className="flex flex-wrap items-center gap-1 shrink-0 px-2 pb-1" data-chat-pause>
            <Text variant="supporting" color="primary" weight="semibold" className="min-w-0">
              Usage limit reached · resumes at {resumeTime(view.pause.resumes_at)}
              {view.pause.resets_at === null && ' · Reset time unknown. Retrying every 30 minutes.'}
            </Text>
            <Button
              size="sm"
              className={TOUCH_BUTTON}
              disabled={!connected}
              onClick={() => connection.send({ type: 'resume_now', seq: pauseSeq })}
            >
              Resume now
            </Button>
            <Button
              size="sm"
              className={TOUCH_BUTTON}
              variant="ghost"
              disabled={!connected}
              onClick={() => connection.send({ type: 'dont_resume', seq: pauseSeq })}
            >
              Don't resume
            </Button>
          </div>
        )}
        {loaded && view && !view.live && (
          <div
            className={`flex gap-1 shrink-0 px-2 pb-1 ${view.startFailure ? 'items-start' : 'items-center'}`}
            data-chat-ended
          >
            {view.startFailure ? (
              <StartFailureNotice failure={view.startFailure} />
            ) : (
              <Text variant="supporting" color="primary" className="min-w-0">
                The agent isn't running
              </Text>
            )}
            <Button
              tooltip={
                view.startFailure?.unsent
                  ? 'Start the agent and send your message'
                  : view.sessionId
                    ? 'Continue the agent’s session'
                    : 'Start the agent again'
              }
              size="sm"
              className={TOUCH_BUTTON}
              disabled={!connected}
              onClick={() => connection.send({ type: 'resume' })}
            >
              {view.sessionId && !view.startFailure ? 'Resume' : 'Try again'}
            </Button>
          </div>
        )}
        {/* What sets the header's height. "Waiting" can take a line that "Working" leaves. */}
        <CommitGuard
          scroll={scroll}
          paneVisible={paneVisible}
          titled={!!titleBar}
          phoneWindow={phoneWindow}
          settings={settings}
          connected={connected}
          loaded={loaded}
          live={view?.live}
          running={view?.running}
          requests={!!view?.pending.length}
          background={view?.background}
          lastTurn={view?.lastTurn}
          pause={view?.pause}
          plan={view?.plan}
          info={view?.info}
          effort={effort}
          efforts={efforts.length > 0}
          context={view?.context}
          startFailure={view?.startFailure}
        />
        <Transcript
          panel={panel}
          phoneWindow={phoneWindow}
          selected={current?.key}
          select={select}
          writeIn={phoneAnswers.writeIn}
          sendAnswer={(row, fields) =>
            phoneWindow && row.kind === 'question'
              ? phoneAnswers.send(row, fields)
              : connection.send({ type: 'answer', request_id: row.requestId, ...fields })
          }
          visible={visible}
          view={view}
          scroll={scroll}
          loaded={loaded}
          canSend={canSend && !(phoneWindow && current && connection.isAnswering(current))}
          math={math}
          openPath={openPath}
          composer={
            <div data-chat-composer-row>
              <ChatComposer
                key={chat.id}
                chatId={chat.id}
                view={view}
                connected={connected}
                visible={active}
                phone={phone}
                phoneWindow={phoneWindow}
                answer={phoneWindow ? phoneAnswers.answer : null}
                onEditing={phoneWindow ? phoneAnswers.editing : undefined}
                root={root}
                inputRef={inputRef}
                suggestion={config?.chat_prompt_suggestions === false ? null : (view?.suggestion ?? null)}
                onSend={(text, images, delivery) => connection.send({ type: 'prompt', text, images, delivery })}
                onStop={() => connection.send({ type: 'interrupt' })}
                taskAgent={taskAgent}
                onClose={(onError) => connection.closePane(onError)}
              />
            </div>
          }
        />
      </div>
    </div>
  );
}

/** Why the agent couldn't start. It scrolls by itself, so the composer stays in short panes. */
function StartFailureNotice({ failure }: { failure: NonNullable<ChatView['startFailure']> }) {
  return (
    <div
      role="alert"
      tabIndex={0}
      aria-label="Why the agent couldn’t start"
      className="flex flex-col gap-1 min-w-0 flex-1 overflow-y-auto"
      data-chat-start-failure
    >
      <Text variant="supporting" weight="semibold" color="error">
        The agent couldn’t start
      </Text>
      <Text variant="supporting" color="primary" className="whitespace-pre-wrap wrap-anywhere">
        {failure.message}
      </Text>
      {failure.unsent && (
        <Text variant="supporting" lines={2} className="wrap-anywhere" data-chat-unsent>
          Not sent yet: {failure.unsent.slice(0, 400)}
        </Text>
      )}
    </div>
  );
}

interface ChoicesProps {
  connection: ChatConnection;
  view: ChatView | null;
  canSend: boolean;
  effort: string | null;
  efforts: string[];
}

function ChatChoices({ view, connection, canSend, effort, efforts }: ChoicesProps) {
  const pickEffort = (value: string) => connection.send({ type: 'set_effort', effort: value });
  return (
    <>
      {view && (
        <ModelMenu view={view} canSend={canSend} onPick={(model) => connection.send({ type: 'set_model', model })} />
      )}
      {(efforts.length > 0 || effort) && (
        <Menu label="Effort" trigger={setting(effortLabel(effort), !canSend || !efforts.length)}>
          <MenuRadioGroup value={effort} onChange={pickEffort}>
            {efforts.map((value) => (
              <MenuRadioItem key={value} value={value}>
                {value}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </Menu>
      )}
      {view && view.info.modes.length > 0 && (
        <Menu label="Mode" trigger={setting(modeLabel(view), !canSend)}>
          <MenuRadioGroup value={view.info.mode} onChange={(mode) => connection.send({ type: 'set_mode', mode })}>
            {view.info.modes.map((mode) => (
              <MenuRadioItem key={mode.id} value={mode.id}>
                {mode.name}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </Menu>
      )}
    </>
  );
}

function ChatActions({
  view,
  connection,
  connected,
  taskAgent,
}: {
  view: ChatView | null;
  connection: ChatConnection;
  connected: boolean;
  taskAgent: boolean;
}) {
  const canSend = connected && !!view?.live;
  return (
    <Menu
      label="Chat actions"
      align="end"
      trigger={<IconButton label="Chat actions" size="sm" className={TOUCH_BUTTON} icon={<Ellipsis />} />}
    >
      <MenuItem
        disabled={!canSend || !view?.sessionId || taskAgent}
        onClick={() => connection.send({ type: 'continue_in_tui' })}
      >
        {taskAgent ? 'Continue in the TUI (after its task)' : 'Continue in the TUI'}
      </MenuItem>
      <MenuItem disabled={!canSend} onClick={() => connection.send({ type: 'stop' })}>
        End the chat
      </MenuItem>
      <MenuItem disabled={!connected} onClick={() => connection.send({ type: 'close' })}>
        End the chat and close the pane
      </MenuItem>
    </Menu>
  );
}

/** The phone's place owns the trigger. Subscribe to the pane's existing socket only while open. */
export function PhoneChatSettings({ paneId }: { paneId: string }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useLevel('chat-settings', close, open);
  return (
    <>
      <IconButton
        className="min-h-11 min-w-11"
        label="Chat settings"
        icon={<SlidersHorizontal />}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />
      {open && <ChatSettingsDialog paneId={paneId} close={close} />}
    </>
  );
}

function ChatSettingsDialog({ paneId, close }: { paneId: string; close: () => void }) {
  const { view, connected } = useChat(paneId);
  const connection = chatConnection(paneId);
  const taskAgent = useStore((s) => taskAgentPane(s.tasks, paneId));
  const math = useStore((s) => s.chatMath.has(paneId));
  const efforts = useEfforts(view);
  const canSend = connected && !!view?.live;
  const tokens = view && view.totals.input + view.totals.output;
  return (
    <Dialog title="Chat settings" className="[&>header_button]:min-w-11" open size="S" onClose={close}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <StateToken view={view} connected={connected} />
          {view?.running && (
            <Button
              className={TOUCH_BUTTON}
              disabled={!canSend}
              onClick={() => {
                connection.send({ type: 'interrupt' });
                close();
              }}
            >
              Stop
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <ChatChoices view={view} connection={connection} canSend={canSend} {...efforts} />
        </div>
        {view?.context && <Text variant="supporting">{contextDetail(view.context)}</Text>}
        {!!tokens && view && (
          <Text variant="supporting">
            {shortCount(tokens)} tokens{view.totals.cost > 0 && ` · $${view.totals.cost.toFixed(2)}`}
          </Text>
        )}
        <div className="flex items-center justify-between gap-2">
          <Button
            className={TOUCH_BUTTON}
            variant="ghost"
            aria-pressed={math}
            icon={<Sigma />}
            onClick={() => useStore.getState().setChatMath(paneId, !math)}
          >
            Render LaTeX
          </Button>
          <ChatActions view={view} connection={connection} connected={connected} taskAgent={taskAgent} />
        </div>
      </div>
    </Dialog>
  );
}

function modeLabel(view: ChatView): string {
  const mode = view.info.modes.find((m) => m.id === view.info.mode);
  return mode?.name ?? view.info.mode ?? 'Mode';
}

function ModelMenu({ view, canSend, onPick }: { view: ChatView; canSend: boolean; onPick: (model: string) => void }) {
  const [list, setList] = useState<AgentModels | null>(null);
  const choices = view.info.models ?? list?.models;
  const current = view.info.models?.find((model) => model.id === view.info.model);
  return (
    <Menu
      label="Model"
      trigger={setting(current?.label ?? view.info.model ?? 'Default model', !canSend)}
      onOpenChange={(open) => {
        if (open && !view.info.models) void agentModels(view.agent).then(setList);
      }}
    >
      {!choices ? (
        <MenuItem disabled>
          <LoadingText>Loading…</LoadingText>
        </MenuItem>
      ) : choices.length === 0 ? (
        <MenuItem disabled>{list?.error ? 'Models unavailable' : 'No models'}</MenuItem>
      ) : (
        <MenuRadioGroup value={view.info.model ?? list?.default?.id ?? null} onChange={onPick}>
          {choices.map((model) => (
            <MenuRadioItem key={model.id} value={model.id} description={model.description}>
              {model.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      )}
    </Menu>
  );
}

function setting(label: string, disabled: boolean) {
  return (
    <BaseButton size="sm" variant="ghost" className={TOUCH_BUTTON} disabled={disabled}>
      <Text variant="inherit" lines={1}>
        {label}
      </Text>
      <ChevronDown aria-hidden />
    </BaseButton>
  );
}

/**
 * The chat's effort and the efforts its model takes: the agent's word, else
 * its model list's entry for the model (the default's only for no model).
 */
function useEfforts(view: ChatView | null): { effort: string | null; efforts: string[] } {
  const [list, setList] = useState<AgentModels | null>(null);
  const agent = view?.agent;
  const known = !!(view?.info.efforts || view?.info.models);
  useEffect(() => {
    if (!agent || known) return;
    let live = true;
    void agentModels(agent).then((models) => live && setList(models));
    return () => {
      live = false;
    };
  }, [agent, known]);
  if (!view) return { effort: null, efforts: [] };
  const model = view.info.model;
  const listed = model
    ? (list?.models.find((m) => m.id === model) ?? (list?.default?.id === model ? list.default : undefined))
    : list?.default;
  return { effort: view.info.effort, efforts: view.info.efforts ?? (known ? [] : (listed?.efforts ?? [])) };
}

const effortLabel = (effort: string | null) => (effort ? `${effort} effort` : 'Default effort');

function StateToken({ view, connected }: { view: ChatView | null; connected: boolean }) {
  if (!connected) return <LoadingText truncate>Reconnecting…</LoadingText>;
  if (!view) return null;
  if (!view.live && view.startFailure) return <Token color="red">Couldn’t start</Token>;
  if (!view.live) return <Token>Ended</Token>;
  if (view.pending.length)
    return (
      <Token color="yellow" meta={<StateDot shape="attention" pulse />}>
        Needs you
      </Token>
    );
  if (view.running) return <Token meta={<StateDot shape="working" />}>Working</Token>;
  const background = backgroundSummary(view.background);
  if (background) {
    const tasks = view.background.map((task) => task.description).filter(Boolean);
    return (
      <Tooltip content={tasks.join(' · ') || undefined}>
        <Token meta={<StateDot shape="pending" />} data-chat-waiting>{`Waiting on ${background}`}</Token>
      </Tooltip>
    );
  }
  const last = view.lastTurn?.reason;
  if (view.pause) return <Token color="yellow">Paused</Token>;
  if (last === 'usage_limit') return <Token color="yellow">Usage limit</Token>;
  if (last === 'error' || last === 'limit') return <Token color="red">Failed</Token>;
  return <Token meta={<StateDot shape="done" />}>Ready</Token>;
}

function PlanCard({ entries, scroll }: { entries: { content: string; status: string }[]; scroll: ChatScrollRef }) {
  const plan = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState<boolean>();
  useLayoutEffect(() => {
    const card = plan.current;
    if (!card?.parentElement || open !== undefined) return;
    const measure = () => setCompact(getComputedStyle(card).getPropertyValue('--compact-chat') === '1');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card.parentElement);
    return () => observer.disconnect();
  }, [open]);
  const done = entries.filter((e) => e.status === 'completed').length;
  const isOpen = open ?? !compact;
  return (
    <>
      <CommitGuard scroll={scroll} isOpen={isOpen} />
      <Collapsible
        className="shrink-0 px-3"
        data-chat-plan
        ref={plan}
        open={isOpen}
        onOpenChange={setOpen}
        label={`Plan · ${done}/${entries.length}`}
      >
        <div data-chat-steps className="flex flex-col gap-0.5 overflow-y-auto pb-1">
          {entries.map((entry, i) => (
            <div key={i} className="flex items-center gap-1">
              <StateDot
                shape={entry.status === 'completed' ? 'done' : entry.status === 'in_progress' ? 'working' : 'pending'}
                label={entry.status.replace('_', ' ')}
              />
              <Text
                variant="supporting"
                color={entry.status === 'completed' ? 'secondary' : 'primary'}
                className="min-w-0 wrap-anywhere"
              >
                {entry.content}
              </Text>
            </div>
          ))}
        </div>
      </Collapsible>
    </>
  );
}

interface RequestSelection {
  phoneWindow: boolean;
  selected?: string;
  select: (key: string) => void;
  writeIn?: WriteIn;
  sendAnswer: (row: RequestRow, fields: Answer) => boolean;
}

function Transcript({
  panel,
  phoneWindow,
  selected,
  select,
  writeIn,
  sendAnswer,
  visible,
  view,
  scroll,
  loaded,
  canSend,
  math,
  openPath,
  composer,
}: RequestSelection & {
  panel: RefObject<RevealRequest | null>;
  visible: boolean;
  view: ChatView | null;
  scroll: ChatScrollRef;
  loaded: boolean;
  canSend: boolean;
  math: boolean;
  openPath: (path: string, line: number | null) => void;
  composer: ReactNode;
}) {
  const reveal = useCallback((key: string) => panel.current?.(key, 'marker'), [panel]);
  const hasRequests = !!view?.pending.length;
  const hidden = view?.hidden ?? 0;
  return (
    <ChatScroller
      scroll={scroll}
      phoneWindow={phoneWindow}
      hasRequests={hasRequests}
      dock={
        // Keep controls clear of WebKit's overlay scrollbar.
        <div className={phoneWindow ? 'min-w-0 w-full pe-4' : 'min-w-0 w-full'} data-chat-dock>
          {hasRequests && (
            <RequestPanel
              ref={panel}
              phoneWindow={phoneWindow}
              selected={selected}
              select={select}
              writeIn={writeIn}
              sendAnswer={sendAnswer}
              visible={visible}
              pending={view.pending}
              live={canSend}
              canExplainDenial={view.agent === 'claude'}
            />
          )}
          {composer}
        </div>
      }
    >
      <CommitGuard scroll={scroll} hidden={hidden} />
      <ChatRows view={view} loaded={loaded} math={math} openPath={openPath} reveal={reveal} />
    </ChatScroller>
  );
}

/**
 * Loads KaTeX while the pane's math is on. A failed load turns it off, so the
 * toggle shows the source it leaves; turning it on again retries.
 */
function useMathLoad(paneId: string, on: boolean) {
  useEffect(() => {
    if (!on || loadedRenderTex()) return;
    let live = true;
    loadRenderTex().catch(() => {
      if (!live) return;
      const store = useStore.getState();
      store.setChatMath(paneId, false);
      store.showToast("Couldn't load the LaTeX renderer", 'error', {
        id: 'chat-math-load',
        body: 'Try again, or reload the page if it keeps failing.',
        action: { label: 'Reload', run: () => window.location.reload() },
      });
    });
    return () => {
      live = false;
    };
  }, [paneId, on]);
}

function RequestPanel({
  ref,
  phoneWindow,
  selected,
  select,
  writeIn,
  sendAnswer,
  visible,
  pending,
  live,
  canExplainDenial,
}: RequestSelection & {
  ref: Ref<RevealRequest>;
  visible: boolean;
  pending: RequestRow[];
  live: boolean;
  canExplainDenial: boolean;
}) {
  const preview = useId();
  const [collapsed, collapse] = useState(false);
  const [inspecting, inspect] = useState<string | null>(null);
  // A modal stays in the top layer even when its chat becomes inert.
  useLayoutEffect(() => {
    if (!visible) inspect(null);
  }, [visible]);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = root.current!.closest('[data-chat-scroller]')!.parentElement!;
    // A folding plan can briefly shrink the scroller during a resize.
    let short = false;
    const observer = new ResizeObserver(() => {
      const height = pane.clientHeight;
      if (!height) return;
      if (
        height < 180 &&
        !short &&
        !pane.querySelector('[data-chat-request]:focus-within, [data-answering] textarea:focus')
      )
        collapse(true);
      short = height < 180;
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  const index = Math.max(
    0,
    pending.findIndex((row) => row.key === selected),
  );
  const current = pending[index];
  const body = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<FocusOptions | null>(null);
  useImperativeHandle(
    ref,
    () => (key, from) => {
      select(key);
      collapse(false);
      // A marker preserves the reader's position. A task may need to scroll to its chat.
      setTarget({ preventScroll: from === 'marker' });
    },
    [select],
  );
  useLayoutEffect(() => {
    if (target) {
      body.current?.querySelector('[data-request-text]')?.scrollTo(0, 0);
      body.current?.focus(target);
      setTarget(null);
    }
  }, [target]);

  useLevel('chat-request', () => inspect(null), phoneWindow && visible && inspecting === current.key);
  const toggle = collapsed ? 'Expand request' : 'Collapse request';
  const kind = current.kind === 'question' ? 'Question' : 'Permission';
  return (
    <div
      ref={root}
      data-chat-requests
      data-expanded={!collapsed || undefined}
      className="flex flex-col mb-1 min-w-0 min-h-0"
    >
      <div className="flex flex-wrap items-center gap-1 shrink-0">
        <IconButton
          label={toggle}
          aria-expanded={!collapsed}
          className={TOUCH_BUTTON}
          size="sm"
          variant="ghost"
          icon={collapsed ? <ChevronUp /> : <ChevronDown />}
          onClick={() => collapse(!collapsed)}
        />
        <Text variant="supporting" color="primary" className="truncate flex-1">
          {collapsed ? (
            requestTitle(current)
          ) : (
            <>
              <span data-chat-kind>{kind}</span>
              <span data-chat-preview id={preview}>
                {requestTitle(current)}
              </span>
            </>
          )}
        </Text>
        <IconButton
          label="Inspect request"
          className={TOUCH_BUTTON}
          size="sm"
          variant="ghost"
          icon={<Maximize2 />}
          onClick={() => inspect(current.key)}
        />
        {inspecting === current.key && (
          <Dialog
            open
            className={phoneWindow ? '[&>header_button]:min-w-11' : undefined}
            title={kind}
            size="M"
            onClose={() => inspect(null)}
            flush
          >
            <DialogBody tabIndex={0} className="whitespace-pre-wrap wrap-anywhere">
              {requestDetails(current)}
            </DialogBody>
          </Dialog>
        )}
        {pending.length > 1 && (
          <div className="ml-auto flex items-center gap-1">
            <IconButton
              label="Previous request"
              className={TOUCH_BUTTON}
              size="sm"
              variant="ghost"
              icon={<ChevronLeft />}
              onClick={() => select(pending[(index + pending.length - 1) % pending.length].key)}
            />
            <Text variant="supporting" color="primary" className="whitespace-nowrap">
              {index + 1} of {pending.length}
            </Text>
            <IconButton
              label="Next request"
              className={TOUCH_BUTTON}
              size="sm"
              variant="ghost"
              icon={<ChevronRight />}
              onClick={() => select(pending[(index + 1) % pending.length].key)}
            />
          </div>
        )}
      </div>
      {/* Keep drafts and selections mounted until the request resolves. */}
      {pending.map((row) => (
        <div
          key={row.key}
          hidden={collapsed || row !== current}
          data-chat-row={row.kind}
          // A very narrow card needs the full width for the question above its choices.
          className={phoneWindow ? 'min-h-0 flex flex-col @max-3xs:-me-4' : 'min-h-0 flex flex-col'}
        >
          <div
            className="min-h-0 flex flex-col"
            ref={row === current ? body : null}
            data-chat-request={row.requestId}
            role="region"
            aria-describedby={!collapsed && row === current ? preview : undefined}
            aria-label={row.kind === 'question' ? 'Question' : 'Permission'}
            tabIndex={-1}
          >
            <RequestCard
              request={row}
              writeIn={row === current ? writeIn : undefined}
              disabled={!live}
              canExplainDenial={canExplainDenial}
              onAnswer={(fields) => sendAnswer(row, fields)}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
