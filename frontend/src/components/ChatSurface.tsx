import {
  memo,
  PureComponent,
  useImperativeHandle,
  useId,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
  ChatDictationButton,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
  ChatSendButton,
  ChatSystemMessage,
  ChatToolCalls,
  type ChatComposerInputHandle,
  type ChatComposerTrigger,
  type ChatComposerTriggerItem,
  type ChatToolCallItem,
  useChatDictation,
  useChatLayoutContext,
} from '@astryxdesign/core/Chat';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Link } from '@astryxdesign/core/Link';
import { AgentMarkdown, MARKDOWN_COMPONENTS } from './AgentMarkdown';
import type { MarkdownComponents } from '@astryxdesign/core/Markdown';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Thumbnail } from '@astryxdesign/core/Thumbnail';
import { Token } from '@astryxdesign/core/Token';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { shapeDot, type StateShape } from '../lib/stateShapes';
import { PaneNumber } from './PaneTitleBar';
import { getAnimations } from '../state/configDefaults';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Check,
  CheckCircle2,
  Circle,
  CircleDot,
  Ellipsis,
  Sigma,
  Maximize2,
  SlidersHorizontal,
  Zap,
  SquareTerminal,
} from 'lucide-react';
import type { AgentCli, AgentModels, Answer, ChatImage, Delivery, PaneChat } from '../generated/protocol';
import { dialogSize } from '../lib/dialogSize';
import { IS_MAC } from '../lib/nvimKeys';
import { chatConnection, type ChatConnectionState } from '../lib/chat/connection';
import { ChatContext } from './ChatContext';
import { ChatScrollButton, LowestHeight, PaneScroll, newChatFollow, type ChatFollow } from './ChatScrollButton';
import { LoadingText } from './LoadingText';
import { shortCount } from '../lib/chat/context';
import { loadedRenderTex, loadRenderTex, type RenderTex } from '../lib/katexLoad';
import {
  backgroundSummary,
  editDiff,
  editStats,
  MAX_ROWS,
  toolTarget,
  type ChatView,
  type RequestRow,
  type Row,
} from '../lib/chat/model';
import { searchPaths } from '../lib/nativeEditor/quickOpen';
import { usePaneMotion } from '../lib/paneMotion';
import { isTouchPrimary, PHONE_QUERY, TOUCH_QUERY } from '../lib/touch';
import { windowAttended } from '../lib/windowAttention';
import { ZOOMED_Z, paneRectStyle } from '../state/layout';
import { cliLabel } from '../lib/agents';
import { resumeTime, taskAgentPane } from '../lib/tasks';
import { recentWindowsCover, useStore } from '../state/store';
import { STARTUP_THEME } from '../state/startupTheme';
import { activeLineColor } from '../lib/astryx-theme';
import type { ClientConfig, LayoutRect } from '../state/types';
import type { ClientMessage } from '../protocol/messages';
import { AGENTS } from './AgentIcon';

const MAX_IMAGES = 4;
const MAX_PROMPT_BYTES = 256 * 1024;
/** Base64 grows by a third; the server takes 10 MiB. */
const MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** Sends a message now, stopping the running turn. */
const SEND_NOW_KEY = IS_MAC ? 'Cmd+Enter' : 'Ctrl+Enter';
const draftKey = (chat: string) => `oodi-chat-draft:${chat}`;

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
  minimap,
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
  /** The window's pane map, docked beside the composer rather than over it. */
  minimap?: ReactNode;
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
  const inputRef = useRef<ChatComposerInputHandle>(null);
  const mobileInput = useRef<HTMLTextAreaElement>(null);
  const phone = useMediaQuery(PHONE_QUERY);
  const math = useStore((s) => s.chatMath.has(paneId));
  useMathLoad(paneId, math);

  const active = visible && focused && !modalOpen;
  const panel = useRef<RevealRequest>(null);
  useLayoutEffect(() => {
    if (!loaded || !onReady) return;
    onReady(() => {
      const first = view?.pending[0];
      if (first) panel.current?.(first.key, 'task');
      else (phone ? mobileInput.current : inputRef.current)?.focus();
    });
  }, [loaded, onReady, view, phone]);
  useEffect(() => {
    if (!active) return;
    const id = window.setTimeout(() => {
      // A click in another pane can activate it and reveal a request in the same turn.
      if (rootRef.current?.querySelector('[data-chat-requests] :focus, [data-chat-marker]:focus')) return;
      (phone ? mobileInput.current : inputRef.current)?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [active, view?.live, phone]);

  // Removing a focused request can drop focus to the body without a React blur.
  const focusedRequest = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const card = focusedRequest.current;
    if (!card || card.isConnected) return;
    focusedRequest.current = null;
    if (!active || !canSend || isTouchPrimary() || !windowAttended()) return;
    if (document.activeElement === document.body) inputRef.current?.focus();
  }, [view?.pending, active, canSend]);

  const openPath = (path: string, line: number | null) => {
    const absolute = path.startsWith('/') || !root ? path : `${root.replace(/\/$/, '')}/${path}`;
    send({ type: 'editor_view', pane_id: paneId, op: { kind: 'open', path: absolute, line } });
    useStore.getState().toggleChat(paneId, false);
    onOpenFile?.();
  };

  const { effort, efforts } = useEfforts(view);
  const pickEffort = (value: string) => connection.send({ type: 'set_effort', effort: value });
  const agent = view?.agent ?? chat.agent;
  const meta = AGENTS.get(agent);
  const [settings, setSettings] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const follow = useRef<ChatFollow>(null!);
  follow.current ??= newChatFollow();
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
      // Esc in the message input stops a turn, unless it closes a menu there.
      // From the connection's state, so it holds whatever was rendered.
      onKeyDownCapture={(event) => {
        const target = event.target as HTMLElement;
        if (
          event.key !== 'Escape' ||
          !connection.state.view?.live ||
          !connection.state.view.running ||
          (!target.isContentEditable && target !== mobileInput.current) ||
          target.getAttribute('aria-expanded') === 'true'
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        connection.send({ type: 'interrupt' });
      }}
      style={{
        position: 'absolute',
        ...paneRectStyle(rect),
        borderTop: `2px solid ${zoomed ? theme.magenta : (inactive === undefined ? focused : !inactive) ? activeLineColor(theme) : 'var(--btm-inactive-tint, transparent)'}`,
        zIndex: zoomed ? ZOOMED_Z + 1 : 31,
        overflow: 'hidden',
        visibility: visible ? undefined : 'hidden',
        background: theme.background,
        color: theme.foreground,
        // The dock's fade (index.css).
        ['--btm-chat-background' as string]: theme.background,
      }}
    >
      {/* Held at its final size while the box moves; the container the header's @max-* classes measure. */}
      <div ref={contentRef} className="[container-type:size] absolute inset-0 flex flex-col">
        {titleBar}
        <HStack gap={1} vAlign="center" wrap="wrap" className="shrink-0 px-2 py-1 @max-[17rem]:px-1" data-chat-header>
          <HStack gap={1} vAlign="center" wrap="wrap" data-chat-info className="min-w-0 flex-1">
            {meta && (
              <Icon icon={meta.logo} size="sm" label={cliLabel(agent)} className="shrink-0 @max-[17rem]:hidden" />
            )}
            <div data-chat-settings-toggle>
              <IconButton
                label="Chat settings"
                tooltip={`${cliLabel(agent)} model, effort and mode`}
                size="sm"
                variant="ghost"
                aria-expanded={settings}
                icon={<SlidersHorizontal />}
                onClick={() => setSettings(!settings)}
              />
            </div>
            <HStack
              gap={1}
              vAlign="center"
              wrap="wrap"
              data-chat-settings={settings}
              className="min-w-0 [&>*]:max-w-full"
            >
              <Text weight="semibold" maxLines={1} className="@max-sm:hidden">
                {cliLabel(agent)}
              </Text>
              {view && (
                <ModelMenu
                  view={view}
                  canSend={canSend}
                  onPick={(model) => connection.send({ type: 'set_model', model })}
                />
              )}
              {(efforts.length > 0 || effort) && (
                <DropdownMenu
                  button={{
                    label: effortLabel(effort),
                    size: 'sm',
                    variant: 'ghost',
                    isDisabled: !canSend || !efforts.length,
                  }}
                  items={effortItems(effort, efforts, pickEffort)}
                />
              )}
              {view && view.info.modes.length > 0 && (
                <DropdownMenu
                  button={{ label: modeLabel(view), size: 'sm', variant: 'ghost', isDisabled: !canSend }}
                  items={view.info.modes.map((mode) => ({
                    label: mode.name,
                    onClick: () => connection.send({ type: 'set_mode', mode: mode.id }),
                  }))}
                />
              )}
            </HStack>
            <div className="min-w-0 max-w-full @max-[17rem]:flex-[1_1_3rem] [&>*]:max-w-full">
              <StateToken view={view} connected={connected} />
            </div>
            {/* Apart from each other, as each has its own " · ". */}
            {view && (view.context || view.totals.input + view.totals.output > 0) && (
              <HStack gap={3} vAlign="center" wrap="wrap" data-chat-totals className="ml-auto mr-1 gap-y-1">
                {view.context && <ChatContext context={view.context} />}
                {view.totals.input + view.totals.output > 0 && (
                  <Text size="sm" color="secondary" hasTabularNumbers maxLines={1} data-chat-usage>
                    {shortCount(view.totals.input + view.totals.output)} tokens
                    {view.totals.cost > 0 && ` · $${view.totals.cost.toFixed(2)}`}
                  </Text>
                )}
              </HStack>
            )}
          </HStack>
          <HStack gap={1} vAlign="center" hAlign="end" className="ml-auto shrink-0 self-start @max-[17rem]:gap-0!">
            <ToggleButton
              label="Render LaTeX"
              tooltip="Render LaTeX"
              size="sm"
              icon={<Sigma />}
              isIconOnly
              isPressed={math}
              onPressedChange={(on) => useStore.getState().setChatMath(paneId, on)}
            />
            <IconButton
              label="Show the terminal"
              tooltip="Show the terminal"
              size="sm"
              variant="ghost"
              icon={<SquareTerminal />}
              onClick={() => useStore.getState().toggleChat(paneId, false)}
            />
            <DropdownMenu
              hasChevron={false}
              alignment="end"
              renderTrigger={(props) => (
                <IconButton
                  label="Chat actions"
                  tooltip="Chat actions"
                  size="sm"
                  variant="ghost"
                  icon={<Ellipsis />}
                  {...props}
                />
              )}
              items={[
                {
                  label: taskAgent ? 'Continue in the TUI (after its task)' : 'Continue in the TUI',
                  isDisabled: !canSend || !view?.sessionId || taskAgent,
                  onClick: () => connection.send({ type: 'continue_in_tui' }),
                },
                {
                  label: 'End the chat',
                  isDisabled: !canSend,
                  onClick: () => connection.send({ type: 'stop' }),
                },
                {
                  label: 'End the chat and close the pane',
                  isDisabled: !connected,
                  onClick: () => connection.send({ type: 'close' }),
                },
              ]}
            />
            {!titleBar && paneIndex !== undefined && <PaneNumber index={paneIndex} isActive={!inactive} />}
          </HStack>
        </HStack>
        {view?.plan && <PlanCard entries={view.plan} scrollRef={scrollRef} follow={follow} />}
        {loaded && view?.pause && (
          <HStack gap={1} vAlign="center" wrap="wrap" className="shrink-0 px-2 pb-1" data-chat-pause>
            <Text size="sm" weight="semibold" className="min-w-0">
              Usage limit reached · resumes at {resumeTime(view.pause.resumes_at)}
              {view.pause.resets_at === null && ' · Reset time unknown. Retrying every 30 minutes.'}
            </Text>
            <Button
              label="Resume now"
              size="sm"
              isDisabled={!connected}
              onClick={() => connection.send({ type: 'resume_now', seq: pauseSeq })}
            />
            <Button
              label="Don't resume"
              size="sm"
              variant="ghost"
              isDisabled={!connected}
              onClick={() => connection.send({ type: 'dont_resume', seq: pauseSeq })}
            />
          </HStack>
        )}
        {loaded && view && !view.live && (
          <HStack
            gap={1}
            vAlign={view.startFailure ? 'start' : 'center'}
            className="shrink-0 px-2 pb-1"
            data-chat-ended
          >
            {view.startFailure ? (
              <StartFailureNotice failure={view.startFailure} />
            ) : (
              <Text size="sm" className="min-w-0">
                The agent isn't running
              </Text>
            )}
            <Button
              label={view.sessionId && !view.startFailure ? 'Resume' : 'Try again'}
              tooltip={
                view.startFailure?.unsent
                  ? 'Start the agent and send your message'
                  : view.sessionId
                    ? 'Continue the agent’s session'
                    : 'Start the agent again'
              }
              size="sm"
              className="shrink-0"
              isDisabled={!connected}
              onClick={() => connection.send({ type: 'resume' })}
            />
          </HStack>
        )}
        {/* None of these change per token. */}
        <HeaderResize
          scrollRef={scrollRef}
          follow={follow}
          titled={!!titleBar}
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
        <PaneScroll visible={paneVisible} follow={follow} />
        <Transcript
          panel={panel}
          paneId={paneId}
          visible={visible}
          view={view}
          scrollRef={scrollRef}
          follow={follow}
          loaded={loaded}
          canSend={canSend}
          math={math}
          openPath={openPath}
          composer={
            // The same tree with or without the map, so the composer keeps its state and focus.
            <HStack gap={2} vAlign="end" data-chat-composer-row>
              <div className="min-w-0 flex-1">
                <Composer
                  key={chat.id}
                  chatId={chat.id}
                  view={view}
                  connected={connected}
                  visible={active}
                  phone={phone}
                  mobileInput={mobileInput}
                  root={root}
                  inputRef={inputRef}
                  suggestion={config?.chat_prompt_suggestions === false ? null : (view?.suggestion ?? null)}
                  onSend={(text, images, delivery) => connection.send({ type: 'prompt', text, images, delivery })}
                  onStop={() => connection.send({ type: 'interrupt' })}
                  taskAgent={taskAgent}
                  onClose={(onError) => connection.closePane(onError)}
                />
              </div>
              {minimap}
            </HStack>
          }
        />
      </div>
    </div>
  );
}

/** Why the agent couldn't start. It scrolls by itself, so the composer stays in short panes. */
function StartFailureNotice({ failure }: { failure: NonNullable<ChatView['startFailure']> }) {
  return (
    <VStack
      gap={1}
      role="alert"
      tabIndex={0}
      aria-label="Why the agent couldn’t start"
      className="min-w-0 flex-1 max-h-[min(30cqh,max(3.5rem,100cqh-256px))] overflow-y-auto"
      data-chat-start-failure
    >
      <Text size="sm" weight="semibold" className="text-error">
        The agent couldn’t start
      </Text>
      <Text size="sm" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {failure.message}
      </Text>
      {failure.unsent && (
        <Text size="sm" color="secondary" maxLines={2} className="[overflow-wrap:anywhere]" data-chat-unsent>
          Not sent yet: {failure.unsent.slice(0, 400)}
        </Text>
      )}
    </VStack>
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
    <DropdownMenu
      button={{
        label: current?.label ?? view.info.model ?? 'Default model',
        size: 'sm',
        variant: 'ghost',
        isDisabled: !canSend,
      }}
      onOpenChange={(open) => {
        if (open && !view.info.models) void agentModels(view.agent).then(setList);
      }}
      items={
        !choices
          ? [{ label: 'Loading…', isDisabled: true }]
          : choices.length === 0
            ? [{ label: list?.error ? 'Models unavailable' : 'No models', isDisabled: true }]
            : choices.map((model) => ({
                label: model.label,
                description: model.description ?? undefined,
                onClick: () => onPick(model.id),
              }))
      }
    />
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

function effortItems(effort: string | null, efforts: string[], onPick: (effort: string) => void) {
  return efforts.map((value) => ({
    label: value,
    endContent: value === effort ? <Icon icon={Check} size="sm" /> : undefined,
    onClick: () => onPick(value),
  }));
}

/** A state token's shape: the label names the state, so the dot is hidden. */
function shaped(shape: StateShape, label: string, pulse = false) {
  return <StatusDot {...shapeDot(shape)} label={label} aria-hidden isPulsing={pulse} />;
}

function StateToken({ view, connected }: { view: ChatView | null; connected: boolean }) {
  const animate = useStore((s) => getAnimations(s.config));
  if (!connected) return <Token size="sm" color="gray" label="Reconnecting…" />;
  if (!view) return null;
  if (!view.live && view.startFailure) return <Token size="sm" color="red" label="Couldn’t start" />;
  if (!view.live) return <Token size="sm" color="gray" label="Ended" />;
  if (view.pending.length)
    return <Token size="sm" color="yellow" label="Needs you" endContent={shaped('attention', 'Needs you', animate)} />;
  if (view.running) return <Token size="sm" color="gray" label="Working" endContent={shaped('working', 'Working')} />;
  const background = backgroundSummary(view.background);
  if (background) {
    const tasks = view.background.map((task) => task.description).filter(Boolean);
    const label = `Waiting on ${background}`;
    const token = (
      <Token size="sm" color="gray" label={label} endContent={shaped('pending', label)} data-chat-waiting />
    );
    return tasks.length ? <Tooltip content={tasks.join(' · ')}>{token}</Tooltip> : token;
  }
  const last = view.lastTurn?.reason;
  if (view.pause) return <Token size="sm" color="yellow" label="Paused" />;
  if (last === 'usage_limit') return <Token size="sm" color="yellow" label="Usage limit" />;
  if (last === 'error' || last === 'limit') return <Token size="sm" color="red" label="Failed" />;
  return <Token size="sm" color="gray" label="Ready" endContent={shaped('done', 'Ready')} />;
}

/** Long words (paths, URLs) break rather than widen the row past the chat. */
const WRAP = '[overflow-wrap:anywhere]';

function PlanCard({
  entries,
  scrollRef,
  follow,
}: {
  entries: { content: string; status: string }[];
  scrollRef: RefObject<HTMLDivElement | null>;
  follow: RefObject<ChatFollow>;
}) {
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
      <HeaderResize scrollRef={scrollRef} follow={follow} isOpen={isOpen} />
      <Collapsible
        className="shrink-0 px-3"
        data-chat-plan
        ref={plan}
        isOpen={isOpen}
        onOpenChange={setOpen}
        trigger={
          <Text size="sm" weight="semibold">
            Plan · {done}/{entries.length}
          </Text>
        }
      >
        <VStack gap={0.5} className="max-h-[min(10rem,20cqh)] overflow-y-auto pb-1">
          {entries.map((entry, i) => (
            <HStack key={i} gap={1} vAlign="center">
              <Icon
                icon={entry.status === 'completed' ? CheckCircle2 : entry.status === 'in_progress' ? CircleDot : Circle}
                size="xsm"
                color={
                  entry.status === 'completed' ? 'success' : entry.status === 'in_progress' ? 'accent' : 'secondary'
                }
              />
              <Text
                size="sm"
                color={entry.status === 'completed' ? 'secondary' : 'primary'}
                className={`min-w-0 ${WRAP}`}
              >
                {entry.content}
              </Text>
            </HStack>
          ))}
        </VStack>
      </Collapsible>
    </>
  );
}

/** Rows, with runs of tool calls as one group. */
type Block = { key: string; rows: Row[] };
function blocks(rows: Row[]): Block[] {
  const out: Block[] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    if (row.kind === 'tool' && last?.rows[0].kind === 'tool') last.rows.push(row);
    else out.push({ key: row.key, rows: [row] });
  }
  return out;
}

type EarlierEntriesProps = {
  hidden: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  follow: React.RefObject<ChatFollow>;
};

type ScrollSnapshot = { top: number; atBottom: boolean };

/** The transcript, if it's laid out and ChatLayout follows its newest message. */
function followingScroller({ current: el }: React.RefObject<HTMLDivElement | null>) {
  return el?.clientHeight && el.hasAttribute('data-astryx-scroll-anchoring') ? el : null;
}

/** Its position before a commit, once an earlier resize that clamped it is recorded. */
function positionBefore(el: HTMLElement, { current: follow }: React.RefObject<ChatFollow>) {
  // The event is still queued. ChatScrollButton takes the reader to the bottom.
  if (follow.clamped()) el.dispatchEvent(new Event('scroll'));
  const top = el.scrollTop;
  // Still above the last position seen, a reader's scroll is queued: the spring only moves down.
  const reader = top < follow.seenTop;
  if (reader) follow.readerScrolled();
  return { top, reader };
}

// Eviction needs geometry on both sides of React's DOM mutations.
class EarlierEntries extends PureComponent<EarlierEntriesProps, unknown, ScrollSnapshot | null> {
  getSnapshotBeforeUpdate() {
    const el = followingScroller(this.props.scrollRef);
    if (!el) return null;
    const { top } = positionBefore(el, this.props.follow);
    return { top, atBottom: el.scrollHeight - el.clientHeight - top < 1 };
  }

  componentDidUpdate(prev: EarlierEntriesProps, _state: unknown, before: ScrollSnapshot | null) {
    if (!before || this.props.hidden <= prev.hidden) return;
    const el = followingScroller(this.props.scrollRef);
    if (!el) return;
    const bottom = el.scrollHeight - el.clientHeight;
    if (bottom - el.scrollTop >= 1) {
      // WebKit can clamp between removing the old row and inserting the new one.
      if (el.scrollTop >= before.top) return;
      // Restore an in-flight spring or pending reader scroll within the final range.
      el.scrollTop = before.atBottom ? bottom : Math.min(before.top, bottom);
      if (bottom - el.scrollTop >= 1) return;
    }
    // Both listeners need the clamped position before more streamed text arrives.
    el.dispatchEvent(new Event('scroll'));
  }

  render() {
    const { hidden } = this.props;
    return hidden > 0 ? (
      <ChatSystemMessage variant="divider">
        {hidden} earlier {hidden === 1 ? 'entry' : 'entries'} not shown (at most {MAX_ROWS})
      </ChatSystemMessage>
    ) : null;
  }
}

type HeaderResizeProps = {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  follow: React.RefObject<ChatFollow>;
  /** The rest is what sets the height above the transcript, compared by reference. */
  [input: string]: unknown;
};

// "Waiting" can take a line that "Working" leaves. The taller transcript's
// bottom is then higher up, and the browser clamps scrollTop to it.
class HeaderResize extends PureComponent<HeaderResizeProps, unknown, { top: number; reader: boolean } | null> {
  getSnapshotBeforeUpdate() {
    const { scrollRef, follow } = this.props;
    const el = followingScroller(scrollRef);
    return el && positionBefore(el, follow);
  }

  componentDidUpdate(_prev: HeaderResizeProps, _state: unknown, before: { top: number; reader: boolean } | null) {
    const el = before && followingScroller(this.props.scrollRef);
    if (!el || el.scrollTop >= before.top) return;
    const bottom = el.scrollHeight - el.clientHeight;
    // WebKit can clamp before this commit's new rows are in.
    if (bottom - el.scrollTop >= 1) el.scrollTop = Math.min(before.top, bottom);
    // Both listeners need the clamped position before more text arrives. Above the bottom, the event would unlock them.
    if (!before.reader && el.scrollTop < before.top && bottom - el.scrollTop < 1) el.dispatchEvent(new Event('scroll'));
  }

  render() {
    return null;
  }
}

function Transcript({
  panel,
  paneId,
  visible,
  view,
  scrollRef,
  follow,
  loaded,
  canSend,
  math,
  openPath,
  composer,
}: {
  panel: RefObject<RevealRequest | null>;
  paneId: string;
  visible: boolean;
  view: ChatView | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  follow: RefObject<ChatFollow>;
  loaded: boolean;
  canSend: boolean;
  math: boolean;
  openPath: (path: string, line: number | null) => void;
  composer: ReactNode;
}) {
  const connection = chatConnection(paneId);
  const grouped = useMemo(() => (view ? blocks(view.rows) : []), [view, view?.version]);
  const reveal = useCallback((key: string) => panel.current?.(key, 'marker'), [panel]);
  // Stable, so rows that didn't change aren't rendered again.
  const answer = useCallback(
    (requestId: string, fields: Answer) => connection.send({ type: 'answer', request_id: requestId, ...fields }),
    [connection],
  );
  const hasRequests = view && view.pending.length > 0;
  return (
    <ChatLayout
      ref={scrollRef}
      data-chat-scroller
      data-chat-has-requests={hasRequests ? '' : undefined}
      density="compact"
      style={{ containerType: 'size' }}
      composer={
        <div className="min-w-0 w-full" data-chat-dock>
          {hasRequests && (
            <RequestPanel
              ref={panel}
              visible={visible}
              pending={view.pending}
              live={canSend}
              canExplainDenial={view.agent === 'claude'}
              answer={answer}
            />
          )}
          {composer}
        </div>
      }
      scrollButton={<ChatScrollButton scrollRef={scrollRef} follow={follow} />}
    >
      <ChatMessageList
        density="compact"
        isStreaming={!!view?.running}
        // Rows above the last context reset: the agent no longer sees them.
        className="[&_[data-chat-row]:has(~[data-chat-row=reset])]:opacity-60"
        emptyState={
          loaded ? (
            <Text color="secondary" className="p-4">
              Send a message to start.
            </Text>
          ) : (
            <LoadingText size="base" isStatus={false} className="p-4">
              Loading…
            </LoadingText>
          )
        }
      >
        <EarlierEntries hidden={view?.hidden ?? 0} scrollRef={scrollRef} follow={follow} />
        {grouped.map((block) =>
          block.rows[0].kind === 'tool' ? (
            <ToolGroup key={block.key} rows={block.rows} pending={view!.pending} openPath={openPath} />
          ) : (
            <RowView key={block.key} row={block.rows[0]} rev={block.rows[0].rev} math={math} reveal={reveal} />
          ),
        )}
      </ChatMessageList>
      <LowestHeight />
    </ChatLayout>
  );
}

const RowView = memo(function RowView({
  row,
  math,
  reveal,
}: {
  row: Row;
  rev: number;
  math: boolean;
  reveal: (key: string) => void;
}) {
  switch (row.kind) {
    case 'user':
      return (
        <ChatMessage sender="user" data-chat-row="user">
          <ChatMessageBubble
            metadata={
              row.queued || row.now || row.images ? (
                <Text size="sm" color="secondary">
                  {[
                    row.queued && 'Sent during a turn',
                    row.now && 'Sent now',
                    row.images && `${row.images} image${row.images > 1 ? 's' : ''}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              ) : undefined
            }
          >
            <Text className={`whitespace-pre-wrap ${WRAP}`}>{row.text}</Text>
          </ChatMessageBubble>
        </ChatMessage>
      );
    case 'assistant':
      return (
        <ChatMessage sender="assistant" data-chat-row="assistant">
          <ChatMessageBubble variant="ghost">
            <AgentMarkdown
              text={row.text}
              streaming={row.streaming}
              components={math ? MATH_COMPONENTS : MARKDOWN_COMPONENTS}
            />
          </ChatMessageBubble>
        </ChatMessage>
      );
    case 'thinking':
      return (
        <ChatMessage sender="assistant" data-chat-row="thinking">
          <Collapsible
            defaultIsOpen={false}
            chevronPosition="start"
            trigger={
              <Text size="sm" color="secondary">
                {row.streaming ? 'Thinking…' : 'Thought'}
              </Text>
            }
          >
            <Text size="sm" color="secondary" className="whitespace-pre-wrap">
              {row.text}
            </Text>
          </Collapsible>
        </ChatMessage>
      );
    case 'permission':
    case 'question': {
      const title = requestTitle(row);
      if (row.done)
        return (
          <ChatSystemMessage data-chat-row={`${row.kind}-done`} className={WRAP}>
            {title}
            {row.outcome ? ` · ${row.outcome}` : ''}
          </ChatSystemMessage>
        );
      return (
        <button
          type="button"
          data-chat-marker={row.kind}
          className="block max-w-full truncate text-left text-sm underline cursor-pointer"
          onClick={() => reveal(row.key)}
        >
          {row.kind === 'question' ? 'Question' : 'Permission'} · {title}
        </button>
      );
    }
    case 'turn':
      if (row.reason === 'done') return null;
      return (
        <ChatSystemMessage data-chat-row="turn" className={WRAP}>
          {row.reason === 'interrupted'
            ? 'Interrupted'
            : row.reason === 'superseded'
              ? 'Stopped for the next message'
              : row.reason === 'limit'
                ? `Stopped at a limit${row.message ? `: ${row.message}` : ''}`
                : row.reason === 'usage_limit'
                  ? `Stopped at a usage limit${row.message ? `: ${row.message}` : ''}`
                  : `The turn failed${row.message ? `: ${row.message}` : ''}`}
        </ChatSystemMessage>
      );
    case 'error':
      return (
        <ChatSystemMessage data-chat-row="error" className={WRAP}>
          {row.message}
        </ChatSystemMessage>
      );
    case 'reset':
      return (
        <ChatSystemMessage variant="divider" data-chat-row="reset">
          {row.reset === 'cleared'
            ? 'Context cleared'
            : row.trigger === 'auto'
              ? 'Context compacted automatically'
              : 'Context compacted'}
        </ChatSystemMessage>
      );
    default:
      return null;
  }
});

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

/** KaTeX once loaded; the source until then, or if KaTeX rejects it. */
function ChatMath({ value, display }: { value: string; display: 'inline' | 'block' }) {
  const block = display === 'block';
  const [render, setRender] = useState<RenderTex | null>(loadedRenderTex);
  useEffect(() => {
    if (render) return;
    let live = true;
    // A failure is reported by useMathLoad, which turns math off.
    loadRenderTex().then(
      (r) => live && setRender(() => r),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [render]);
  const html = useMemo(() => render?.(value, block) ?? null, [render, value, block]);
  if (html === null)
    return block ? (
      <Text type="inherit" display="block" className="whitespace-pre-wrap">{`$$\n${value}\n$$`}</Text>
    ) : (
      <Text type="inherit">{`$${value}$`}</Text>
    );
  // KaTeX's HTML, rendered with trust: false, needs raw elements.
  return block ? (
    <div className="overflow-x-auto overflow-y-hidden" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    // A formula too wide for the message scrolls within it. inline-flex keeps
    // the text baseline (a scrolling inline-block loses it); the padding,
    // offset by margins, leaves room for ink outside KaTeX's boxes, like an
    // italic f's overhang, which the scroll container would clip.
    <span
      className="-mx-1.5 -my-1 inline-flex max-w-full overflow-x-auto overflow-y-hidden px-1.5 py-1"
      data-chat-math-inline
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

const MATH_COMPONENTS: MarkdownComponents = { ...MARKDOWN_COMPONENTS, math: ChatMath };

function ToolGroup({
  rows,
  pending,
  openPath,
}: {
  rows: Row[];
  pending: RequestRow[];
  openPath: (path: string, line: number | null) => void;
}) {
  // Only the user can continue these.
  const waits = (row: Row | undefined) =>
    row?.kind === 'tool' &&
    (row.status === 'running' || row.status === 'pending') &&
    pending.some((request) => request.kind === 'permission' && request.toolCallId === row.id);
  const calls: ChatToolCallItem[] = rows.flatMap((row) => {
    if (row.kind !== 'tool') return [];
    const stats = editStats(row.edits);
    const target = row.edits.length || row.locations.length ? undefined : toolTarget(row);
    return [
      {
        key: row.id,
        name: row.title,
        target: target === row.title ? undefined : target,
        status: waits(row)
          ? 'pending'
          : row.status === 'completed'
            ? 'complete'
            : row.status === 'failed'
              ? 'error'
              : row.status,
        additions: stats.additions || undefined,
        deletions: stats.deletions || undefined,
        errorMessage: row.status === 'failed' ? (row.output ?? undefined) : undefined,
        stats: (waits(row) || row.locations.length > 0 || row.edits.length > 0) && (
          <HStack gap={1} className="inline-flex" data-chat-call-waits={waits(row) || undefined}>
            {[...new Set([...row.edits.map((e) => e.path), ...row.locations.map((l) => l.path)])]
              .slice(0, 3)
              .map((path) => {
                const line = row.locations.find((l) => l.path === path)?.line ?? null;
                return (
                  <Link
                    key={path}
                    href="#"
                    data-chat-path={path}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      openPath(path, line);
                    }}
                  >
                    {path.slice(path.lastIndexOf('/') + 1)}
                    {line ? `:${line}` : ''}
                  </Link>
                );
              })}
          </HStack>
        ),
        resultDetail: <ToolDetail row={row} />,
      },
    ];
  });
  return (
    <ChatMessage sender="assistant" data-chat-row="tools">
      {/* Each call's detail stays collapsed. */}
      <ChatToolCalls
        calls={calls}
        defaultIsExpanded
        data-chat-calls-wait={waits(rows[rows.length - 1]) ? 'last' : rows.some(waits) ? 'some' : undefined}
      />
    </ChatMessage>
  );
}

function ToolDetail({ row }: { row: Extract<Row, { kind: 'tool' }> }) {
  if (row.edits.length)
    return (
      <VStack gap={1}>
        {row.edits.map((edit, i) => (
          <CodeBlock
            key={i}
            title={edit.path}
            code={editDiff(edit)}
            isDiff
            size="sm"
            width="100%"
            maxHeight={320}
            hasLanguageLabel={false}
          />
        ))}
      </VStack>
    );
  const input = toolTarget(row);
  const output = row.output?.trim();
  if (!output && !input) return null;
  return (
    <VStack gap={1}>
      {input && <CodeBlock code={input} size="sm" width="100%" isWrapped hasCopyButton={false} />}
      {output && <CodeBlock code={output} size="sm" width="100%" maxHeight={320} />}
    </VStack>
  );
}

function requestTitle(row: RequestRow) {
  return row.kind === 'permission' ? row.title : row.questions.map((q) => q.question).join(' ');
}

function requestDetails(row: RequestRow) {
  if (row.kind === 'permission') return [row.title, row.detail].filter(Boolean).join('\n\n');
  return row.questions
    .map(({ header, question, options }) => {
      const choices = options.map(({ label, description }) => (description ? `${label} · ${description}` : label));
      return [header, question, ...choices].filter(Boolean).join('\n');
    })
    .join('\n\n');
}

function RequestPanel({
  ref,
  visible,
  pending,
  live,
  canExplainDenial,
  answer,
}: {
  ref: Ref<RevealRequest>;
  visible: boolean;
  pending: RequestRow[];
  live: boolean;
  canExplainDenial: boolean;
  answer: (requestId: string, answer: Answer) => void;
}) {
  const preview = useId();
  const [selected, select] = useState<string | null>(null);
  const [collapsed, collapse] = useState(false);
  const [inspecting, inspect] = useState<string | null>(null);
  // A modal stays in the top layer even when its chat becomes inert.
  useLayoutEffect(() => {
    if (!visible) inspect(null);
  }, [visible]);
  const layout = useChatLayoutContext();
  useLayoutEffect(() => {
    const scroller = layout?.scrollContainerRef.current;
    const pane = scroller?.parentElement;
    if (!pane) return;
    // A folding plan can briefly shrink the scroller during a resize.
    let short = false;
    const observer = new ResizeObserver(() => {
      const height = pane.clientHeight;
      if (!height) return;
      if (height < 180 && !short && !pane.querySelector('[data-chat-request]:focus-within')) collapse(true);
      short = height < 180;
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [layout]);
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
    [],
  );
  useLayoutEffect(() => {
    if (target) {
      body.current?.querySelector('[data-chat-request-text]')?.scrollTo(0, 0);
      body.current?.focus(target);
      setTarget(null);
    }
  }, [target]);

  const toggle = collapsed ? 'Expand request' : 'Collapse request';
  const kind = current.kind === 'question' ? 'Question' : 'Permission';
  return (
    <div data-chat-requests className="flex flex-col mb-1 min-w-0 min-h-0">
      <HStack gap={1} vAlign="center" className="shrink-0">
        <IconButton
          label={toggle}
          tooltip={toggle}
          size="sm"
          variant="ghost"
          icon={collapsed ? <ChevronUp /> : <ChevronDown />}
          onClick={() => collapse(!collapsed)}
        />
        <span className="truncate flex-1 text-sm">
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
        </span>
        <IconButton
          label="Inspect request"
          tooltip="Inspect request"
          size="sm"
          variant="ghost"
          icon={<Maximize2 />}
          onClick={() => inspect(current.key)}
        />
        {inspecting === current.key && (
          <Dialog isOpen onOpenChange={() => inspect(null)} {...dialogSize('M')}>
            <DialogHeader title={kind} onOpenChange={() => inspect(null)} />
            <div className={`overflow-y-auto whitespace-pre-wrap p-3 ${WRAP}`} tabIndex={0}>
              {requestDetails(current)}
            </div>
          </Dialog>
        )}
        {pending.length > 1 && (
          <>
            <IconButton
              label="Previous request"
              tooltip="Previous request"
              size="sm"
              variant="ghost"
              icon={<ChevronLeft />}
              onClick={() => select(pending[(index + pending.length - 1) % pending.length].key)}
            />
            <span className="text-sm whitespace-nowrap">
              {index + 1} of {pending.length}
            </span>
            <IconButton
              label="Next request"
              tooltip="Next request"
              size="sm"
              variant="ghost"
              icon={<ChevronRight />}
              onClick={() => select(pending[(index + 1) % pending.length].key)}
            />
          </>
        )}
      </HStack>
      {/* Keep drafts and selections mounted until the request resolves. */}
      {pending.map((row) => (
        <div
          key={row.key}
          hidden={collapsed || row !== current}
          data-chat-row={row.kind}
          className="min-h-0 flex flex-col"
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
            {row.kind === 'permission' ? (
              <PermissionCard row={row} live={live} canExplainDenial={canExplainDenial} answer={answer} />
            ) : (
              <QuestionCard row={row} live={live} answer={answer} />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

const REQUEST_CARD = `flex flex-col min-h-0 gap-1 max-w-full ${WRAP}`;

function PermissionCard({
  row,
  live,
  canExplainDenial,
  answer,
}: {
  row: Extract<Row, { kind: 'permission' }>;
  live: boolean;
  canExplainDenial: boolean;
  answer: (requestId: string, answer: Answer) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Card padding={2} variant="yellow" className={REQUEST_CARD}>
      <div
        data-chat-request-text
        className="flex flex-col gap-1 overflow-y-auto overscroll-contain whitespace-pre-wrap"
      >
        <Text weight="semibold" className="shrink-0">
          {row.title}
        </Text>
        {row.detail && (
          <Text size="sm" color="secondary" className="whitespace-pre-wrap">
            {row.detail}
          </Text>
        )}
      </div>
      <div data-chat-permission-actions className="flex flex-col gap-1 shrink-0">
        {canExplainDenial && row.options.some((option) => option.id === 'deny') && (
          <TextInput
            label="Reason for denying (optional)"
            isLabelHidden
            placeholder="Optional reason"
            size="sm"
            value={reason}
            onChange={setReason}
            isDisabled={!live}
          />
        )}
        <HStack gap={1} wrap="wrap" data-chat-choices>
          {row.options.map((option, i) => (
            <Button
              key={option.id}
              size="sm"
              label={option.label}
              variant={i === 0 ? 'primary' : 'secondary'}
              isDisabled={!live}
              onClick={() =>
                answer(row.requestId, {
                  option_id: option.id,
                  text: option.id === 'deny' ? reason.trim() || null : null,
                  answers: {},
                })
              }
            />
          ))}
        </HStack>
      </div>
    </Card>
  );
}

function QuestionCard({
  row,
  live,
  answer,
}: {
  row: Extract<Row, { kind: 'question' }>;
  live: boolean;
  answer: (requestId: string, answer: Answer) => void;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const single = row.questions.length === 1 ? row.questions[0] : null;
  const answered = (id: string) => !!custom[id]?.trim() || !!picked[id]?.length;
  const submit = (choice?: string) => {
    const answers = Object.fromEntries(
      row.questions.map(({ id, multi_select }) => [
        id,
        choice ?? (custom[id]?.trim() || (multi_select ? '' : (picked[id]?.[0] ?? ''))),
      ]),
    );
    const selections = Object.fromEntries(
      row.questions.filter((q) => q.multi_select).map(({ id }) => [id, picked[id] ?? []]),
    );
    answer(row.requestId, { option_id: null, text: null, answers, selections });
  };
  const actions = (
    <HStack gap={1} className="shrink-0">
      {(!single || single.multi_select || !!custom[single.id]) && (
        <Button
          size="sm"
          label="Answer"
          variant="primary"
          isDisabled={!live || row.questions.some((q) => !answered(q.id))}
          onClick={() => submit()}
        />
      )}
      <Button
        size="sm"
        label="Skip"
        variant="secondary"
        isDisabled={!live}
        onClick={() => answer(row.requestId, { option_id: null, text: null, answers: {} })}
      />
    </HStack>
  );
  return (
    <Card padding={2} variant="blue" className={REQUEST_CARD}>
      <div className={single ? 'contents' : 'flex flex-col gap-2 min-h-0 overflow-y-auto overscroll-contain'}>
        {row.questions.map((question) => (
          <div key={question.id} className={single ? 'contents' : 'flex flex-col gap-1 shrink-0'}>
            <div
              data-chat-request-text={single ? '' : undefined}
              className="flex flex-col overflow-y-auto overscroll-contain whitespace-pre-wrap"
            >
              {question.header && (
                <Text size="sm" color="secondary" data-chat-question-header>
                  {question.header}
                </Text>
              )}
              <Text weight="semibold">{question.question}</Text>
            </div>
            <HStack gap={1} wrap="wrap" data-chat-choices className="overflow-y-auto overscroll-contain">
              {question.options.map((option) => (
                <Button
                  key={option.label}
                  size="sm"
                  label={option.label}
                  tooltip={option.description ?? undefined}
                  variant={picked[question.id]?.includes(option.label) ? 'primary' : 'secondary'}
                  isDisabled={!live}
                  onClick={() => {
                    if (single && !question.multi_select) {
                      submit(option.label);
                    } else {
                      const prior = picked[question.id] ?? [];
                      const next =
                        question.multi_select && prior.includes(option.label)
                          ? prior.filter((value) => value !== option.label)
                          : [...(question.multi_select ? prior : []), option.label];
                      setPicked({ ...picked, [question.id]: next });
                      if (!question.multi_select) setCustom({ ...custom, [question.id]: '' });
                    }
                  }}
                />
              ))}
            </HStack>
            <HStack gap={1} wrap="wrap" className="shrink-0">
              <div className="min-w-0 flex-[1_1_5rem]">
                <TextInput
                  label={question.options.length ? 'Other answer' : 'Your answer'}
                  isLabelHidden
                  placeholder={question.options.length ? 'Other…' : 'Your answer…'}
                  size="sm"
                  isDisabled={!live}
                  value={custom[question.id] ?? ''}
                  onChange={(value) => {
                    setCustom({ ...custom, [question.id]: value });
                    if (!question.multi_select && value) setPicked({ ...picked, [question.id]: [] });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && single && answered(question.id)) {
                      event.preventDefault();
                      submit();
                    }
                  }}
                />
              </div>
              {single && actions}
            </HStack>
          </div>
        ))}
      </div>
      {!single && actions}
    </Card>
  );
}

interface Attached extends ChatImage {
  url: string;
  name: string;
}

function DraftImages({ images, onRemove }: { images: Attached[]; onRemove: (index: number) => void }) {
  const [index, setIndex] = useState(0);
  const current = Math.min(index, images.length - 1);
  return (
    <ChatComposerDrawer label="Images">
      <HStack
        data-chat-images
        gap={1}
        vAlign="center"
        className="w-full overflow-x-auto [contain:inline-size] [scrollbar-width:none]"
      >
        {images.map((image, i) => (
          <Thumbnail
            key={i}
            src={image.url}
            alt={image.name}
            data-current={images.length > 1 && i === current ? '' : undefined}
            onPointerEnter={() => setIndex(i)}
            onFocus={() => setIndex(i)}
            onRemove={() => onRemove(i)}
          />
        ))}
        <Text
          key={`name-${current}-${images[current].name}`}
          size="sm"
          className="min-w-0 flex-[1_0_25px] overflow-x-auto whitespace-nowrap [scrollbar-width:thin]"
        >
          {images[current].name}
        </Text>
      </HStack>
    </ChatComposerDrawer>
  );
}

function readImage(file: File): Promise<Attached> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ mime: file.type, data: url.slice(url.indexOf(',') + 1), url, name: file.name || 'Pasted image' });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** How long a first Ctrl+C or Ctrl+D waits for the second. */
const CLOSE_ARM_MS = 1500;
const HINT_MS = 4000;
/** The hint's fade before it's removed. */
const HINT_FADE_MS = 300;

/** The letter of a Ctrl chord, by its position when the layout has no Latin letter there. */
function ctrlLetter(event: React.KeyboardEvent): string {
  if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return '';
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase();
  return /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : '';
}

/** Whether text is selected on the page or in the phone's message box. */
function hasSelection(area: HTMLTextAreaElement | null): boolean {
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && selection.toString()) return true;
  return !!area && document.activeElement === area && area.selectionStart !== area.selectionEnd;
}

/**
 * Ctrl+C in the message input, as agent TUIs take it: stops a turn, else
 * clears the input, else, pressed twice, ends the chat and closes its pane.
 * Ctrl+D in an empty input closes too.
 */
function useCloseKeys({
  connected,
  running,
  hasContent,
  taskAgent,
  mobileInput,
  onStop,
  onClear,
  onClose,
}: {
  connected: boolean;
  /** Whether the agent is mid-turn; false once the chat ended. */
  running: boolean;
  hasContent: boolean;
  taskAgent: boolean;
  mobileInput: React.RefObject<HTMLTextAreaElement | null>;
  onStop: () => void;
  onClear: () => void;
  onClose: (onError: (message: string) => void) => boolean;
}) {
  const [hint, setHint] = useState<{ text: string; error: boolean } | null>(null);
  const [shown, setShown] = useState(false);
  // Refs, so keys before the next render see them.
  const armed = useRef<string | null>(null);
  const visible = useRef(false);
  /** A close was sent and hasn't failed. */
  const closing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const disarm = useCallback(() => {
    armed.current = null;
    closing.current = false;
    if (!visible.current) return;
    visible.current = false;
    window.clearTimeout(timer.current);
    setShown(false);
    timer.current = window.setTimeout(() => setHint(null), HINT_FADE_MS);
  }, []);
  const show = (text: string, { error = false, arm = null as string | null, ms = HINT_MS } = {}) => {
    armed.current = arm;
    visible.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(disarm, ms);
    setHint({ text, error });
    setShown(true);
  };
  useEffect(() => {
    if (running && armed.current) disarm();
  }, [running, disarm]);
  // A lost socket drops the close's reply.
  useEffect(() => {
    if (!connected && closing.current) disarm();
  }, [connected, disarm]);

  const onKeyDownCapture = (event: React.KeyboardEvent) => {
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
    const target = event.target as HTMLElement;
    const key = ctrlLetter(event);
    // The desktop input stays focusable, not editable, once the chat ends.
    const inInput =
      target === mobileInput.current ||
      (!!target.closest('[data-chat-input]') &&
        (target.isContentEditable || target.getAttribute('aria-disabled') === 'true'));
    if (
      (key !== 'c' && key !== 'd') ||
      !inInput ||
      target.getAttribute('aria-expanded') === 'true' ||
      hasSelection(mobileInput.current) ||
      (key === 'd' && (running || hasContent))
    ) {
      if (!closing.current) disarm();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    // A held key is one press.
    if (event.repeat || closing.current) return;
    if (key === 'c' && (running || hasContent)) {
      disarm();
      if (running) onStop();
      else onClear();
      return;
    }
    if (taskAgent) {
      show('This chat belongs to a task');
      return;
    }
    if (armed.current !== key) {
      show(`Press Ctrl+${key.toUpperCase()} again to close`, { arm: key, ms: CLOSE_ARM_MS });
      return;
    }
    const sent = onClose((message) => {
      closing.current = false;
      show(message, { error: true });
    });
    if (!sent) {
      show('The chat is reconnecting; try again', { error: true });
      return;
    }
    show('Closing…', { ms: 15_000 });
    closing.current = true;
  };

  return {
    onKeyDownCapture,
    disarm: () => !closing.current && disarm(),
    // Always there, so screen readers announce what appears in it.
    hint: (
      <Text
        size="sm"
        color={hint?.error ? 'inherit' : 'secondary'}
        role="status"
        className={`px-2 transition-opacity duration-(--duration-fast) ${hint ? 'pt-1' : ''} ${hint?.error ? 'text-error' : ''} ${shown ? 'opacity-100' : 'opacity-0'}`}
        data-chat-hint={hint ? '' : undefined}
        data-chat-status
      >
        {hint?.text ?? ''}
      </Text>
    ),
  };
}

function Composer({
  chatId,
  view,
  connected,
  visible,
  phone,
  mobileInput,
  root,
  inputRef,
  suggestion,
  onSend,
  onStop,
  taskAgent,
  onClose,
}: {
  chatId: string;
  view: ChatView | null;
  connected: boolean;
  visible: boolean;
  phone: boolean;
  mobileInput: React.RefObject<HTMLTextAreaElement | null>;
  root: string | null;
  inputRef: React.RefObject<ChatComposerInputHandle | null>;
  /** The agent's guess at the next prompt. */
  suggestion: string | null;
  onSend: (text: string, images: ChatImage[], delivery: Delivery) => boolean;
  onStop: () => void;
  /** Its task's chat, which Ctrl+C doesn't close. */
  taskAgent: boolean;
  /** Ends the chat and closes the pane; false if not connected. */
  onClose: (onError: (message: string) => void) => boolean;
}) {
  const [draft, setDraft] = useState(() => {
    try {
      return sessionStorage.getItem(draftKey(chatId)) ?? '';
    } catch {
      return '';
    }
  });
  const [images, setImages] = useState<Attached[]>([]);
  const updateDraft = (value: string) => {
    setDraft(value);
    try {
      if (value) sessionStorage.setItem(draftKey(chatId), value);
      else sessionStorage.removeItem(draftKey(chatId));
    } catch {
      // The draft stays in memory when storage is disabled or full.
    }
  };

  const live = connected && !!view?.live;
  const running = !!view?.running;
  const dictation = useChatDictation({ inputRef });
  useEffect(() => {
    if ((!visible || !live || phone) && dictation.isListening) dictation.abort();
  }, [visible, live, phone, dictation.isListening, dictation.abort]);
  const commands = view?.info.commands ?? [];
  const triggers = useMemo<ChatComposerTrigger[]>(
    () => [
      {
        character: '/',
        menuLabel: 'Commands',
        searchSource: {
          search: (query: string) =>
            commands
              .filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
              .slice(0, 50)
              .map((c) => ({ id: c.name, label: `/${c.name}`, auxiliaryData: c.description })),
          bootstrap: () => commands.slice(0, 50).map((c) => ({ id: c.name, label: `/${c.name}` })),
        },
        onSelect: (item) => `/${item.id} `,
      },
      ...(root
        ? [
            {
              character: '@',
              menuLabel: 'Files',
              searchSource: {
                search: async (query: string) =>
                  query
                    ? (await searchPaths(root, query).catch(() => [])).slice(0, 30).map((p) => ({
                        id: p.relative,
                        label: p.relative,
                      }))
                    : [],
                bootstrap: () => [],
              },
              onSelect: (item: { id: string }) => `@${item.id} `,
            } satisfies ChatComposerTrigger,
          ]
        : []),
    ],
    [commands, root],
  );

  const addFiles = async (files: File[]) => {
    const toast = useStore.getState().showToast;
    const accepted = files.filter((file) => IMAGE_TYPES.includes(file.type));
    if (accepted.length < files.length) toast('Only PNG, JPEG, GIF, and WebP images can be attached', 'info');
    const room = MAX_IMAGES - images.length;
    if (accepted.length > room) toast(`At most ${MAX_IMAGES} images per message`, 'info');
    const small = accepted.slice(0, Math.max(0, room)).filter((file) => {
      if (file.size <= MAX_IMAGE_BYTES) return true;
      toast(`${file.name || 'The image'} is over 7 MiB`, 'error');
      return false;
    });
    const read = await Promise.allSettled(small.map(readImage));
    if (read.some((result) => result.status === 'rejected')) toast('An image could not be read', 'error');
    const attached = read.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    setImages((prev) => [...prev, ...attached].slice(0, MAX_IMAGES));
  };

  // `now` stops a running turn to answer the message at once.
  const submit = (value: string, delivery: Delivery = 'steer') => {
    const text = value.trim();
    if (!live || (!text && !images.length)) return;
    if (new TextEncoder().encode(text).length > MAX_PROMPT_BYTES) {
      useStore.getState().showToast('The message exceeds 256 KiB', 'error');
      return;
    }
    if (
      !onSend(
        text,
        images.map(({ mime, data }) => ({ mime, data })),
        running ? delivery : 'steer',
      )
    ) {
      useStore.getState().showToast('The chat is reconnecting; try again', 'error');
      return;
    }
    updateDraft('');
    setImages([]);
    closeKeys.disarm();
  };

  const hasMessage = !!draft.trim() || images.length > 0;
  const touch = useMediaQuery(TOUCH_QUERY);
  // Ghost text in an empty composer, until a turn runs or a request waits.
  // Sending clears it until the echo (`ChatView.prompted`).
  const ghost = live && !running && !view?.pending.length && !draft && !images.length ? suggestion : null;
  const acceptGhost = () => {
    if (!ghost) return;
    if (phone) {
      updateDraft(ghost);
      const input = mobileInput.current;
      input?.focus();
      requestAnimationFrame(() => input?.setSelectionRange(ghost.length, ghost.length));
    } else if (inputRef.current) {
      inputRef.current.focus();
      inputRef.current.insertText(ghost);
    } else {
      updateDraft(ghost);
    }
  };
  // Tab, or Right at the end (an empty draft's caret is), takes it unsent.
  const onGhostKey = (event: React.KeyboardEvent) => {
    if (!ghost || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.key === 'Tab' && !event.shiftKey) && !(event.key === 'ArrowRight' && !touch)) return;
    event.preventDefault();
    acceptGhost();
  };
  // Ctrl+Enter (Cmd+Enter on macOS too) sends now while a turn runs;
  // otherwise it sends as Enter does. Taken in the capture phase, before an
  // open `/` or `@` menu would take the Enter as a pick.
  const onSendNowKey = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (
      !running ||
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.altKey ||
      !(event.ctrlKey || (IS_MAC && event.metaKey)) ||
      // An IME may still be using the key, as the composer inputs check.
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      (target !== mobileInput.current && !target.closest?.('[data-chat-input]'))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    submit(draft, 'now');
  };
  const closeKeys = useCloseKeys({
    connected,
    // A crashed host can leave a turn running in an ended chat.
    running: !!view?.live && running,
    hasContent: !!draft || images.length > 0,
    taskAgent,
    mobileInput,
    onStop,
    onClear: () => {
      updateDraft('');
      setImages([]);
    },
    onClose,
  });

  const placeholder = ghost
    ? ghost
    : !connected
      ? 'Reconnecting…'
      : !live
        ? view?.startFailure
          ? 'The agent couldn’t start'
          : 'The agent isn’t running'
        : running
          ? `${view?.agent === 'codex' || view?.agent === 'claude' ? 'Steer the turn' : 'Queue a message'}${touch ? '' : `, or ${SEND_NOW_KEY} to send now`}…`
          : `Message ${cliLabel(view?.agent ?? 'claude')}…`;
  const showStop = live && running && !hasMessage;
  return (
    <VStack
      onKeyDownCapture={(event) => {
        onSendNowKey(event);
        if (!event.isPropagationStopped()) closeKeys.onKeyDownCapture(event);
      }}
    >
      <ChatComposer
        density="balanced"
        elevation="none"
        value={draft}
        onChange={updateDraft}
        onSubmit={submit}
        onStop={onStop}
        isStopShown={showStop}
        isDisabled={!live}
        sendActions={
          live && (
            <>
              {ghost &&
                (touch ? (
                  <Button label="Use suggestion" size="sm" variant="ghost" onClick={acceptGhost} data-chat-suggestion />
                ) : (
                  <span title="Tab accepts the suggestion" data-chat-suggestion>
                    <Kbd keys="Tab" />
                  </span>
                ))}
              {running && hasMessage && (
                <Tooltip content={`Stop the turn and send this message (${SEND_NOW_KEY})`}>
                  <Button label="Send now" size="sm" variant="secondary" onClick={() => submit(draft, 'now')}>
                    <span data-chat-now>Send now</span>
                    <Zap size={14} aria-hidden />
                  </Button>
                </Tooltip>
              )}
              {!phone && <ChatDictationButton dictation={dictation} size="sm" />}
              {running && hasMessage && <ChatSendButton isStopShown onStop={onStop} />}
            </>
          )
        }
        sendButton={<ChatSendButton isDisabled={!live || !hasMessage} onSend={() => submit(draft)} />}
        drawer={
          images.length > 0 ? (
            <DraftImages images={images} onRemove={(i) => setImages((prev) => prev.filter((_, j) => j !== i))} />
          ) : undefined
        }
        input={
          phone ? (
            <MobileComposerInput
              inputRef={mobileInput}
              draft={draft}
              onChange={updateDraft}
              onSubmit={submit}
              onFiles={(files) => void addFiles(files)}
              triggers={triggers}
              disabled={!live}
              placeholder={placeholder}
              onKeyDown={onGhostKey}
            />
          ) : (
            <ChatComposerInput
              handleRef={inputRef}
              value={draft}
              onChange={updateDraft}
              onSubmit={submit}
              placeholder={placeholder}
              label="Message"
              maxRows={10}
              triggers={triggers}
              pasteAsToken={false}
              isDisabled={!live}
              onFiles={(files) => void addFiles(files)}
              onKeyDown={onGhostKey}
              data-chat-input
              data-chat-ghost={ghost ? '' : undefined}
            />
          )
        }
      />
      {closeKeys.hint}
    </VStack>
  );
}

function MobileComposerInput({
  inputRef,
  draft,
  onChange,
  onSubmit,
  onFiles,
  triggers,
  disabled,
  placeholder,
  onKeyDown,
}: {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onFiles: (files: File[]) => void;
  triggers: ChatComposerTrigger[];
  disabled: boolean;
  placeholder: string;
  onKeyDown: (event: React.KeyboardEvent) => void;
}) {
  const [caret, setCaret] = useState(draft.length);
  const [results, setResults] = useState<{ text: string; items: ChatComposerTriggerItem[] }>({ text: '', items: [] });
  const match = /(?:^|\s)([@/])([^\s]*)$/.exec(draft.slice(0, caret));
  const trigger = !disabled && match ? triggers.find((trigger) => trigger.character === match[1]) : undefined;
  const query = match?.[2] ?? '';
  const token = trigger ? trigger.character + query : '';

  useEffect(() => {
    if (!trigger) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      const items = await (query ? trigger.searchSource.search(query) : trigger.searchSource.bootstrap());
      if (current) setResults({ text: token, items: items.slice(0, 6) });
    }, 150);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [trigger, query, token]);

  return (
    <VStack
      gap={1}
      onKeyDown={(event) => {
        if (event.target === inputRef.current) onKeyDown(event);
        if (
          event.defaultPrevented ||
          event.target !== inputRef.current ||
          event.key !== 'Enter' ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        event.preventDefault();
        onSubmit(draft);
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event) => {
        if (disabled || !event.dataTransfer.files.length) return;
        event.preventDefault();
        onFiles([...event.dataTransfer.files]);
      }}
    >
      {trigger && results.text === token && results.items.length > 0 && (
        <HStack gap={1} wrap="wrap">
          {results.items.map((item) => (
            <Button
              key={item.id}
              size="sm"
              label={item.label}
              onClick={() => {
                const value = trigger.onSelect(item);
                if (typeof value !== 'string') return;
                const start = caret - token.length;
                onChange(draft.slice(0, start) + value + draft.slice(caret));
                setCaret(start + value.length);
                inputRef.current?.focus();
                requestAnimationFrame(() =>
                  inputRef.current?.setSelectionRange(start + value.length, start + value.length),
                );
              }}
            />
          ))}
        </HStack>
      )}
      <TextArea
        ref={inputRef}
        label="Message"
        isLabelHidden
        size="sm"
        width="100%"
        rows={2}
        value={draft}
        placeholder={placeholder}
        isDisabled={disabled}
        enterKeyHint="send"
        onChange={(value, event) => {
          setCaret(event.target.selectionStart);
          onChange(value);
        }}
        onPaste={(event) => {
          const files = [...event.clipboardData.files];
          if (!files.length) return;
          event.preventDefault();
          onFiles(files);
        }}
      />
    </VStack>
  );
}
