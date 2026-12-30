import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowUp, Mic, Square, Zap } from 'lucide-react';
import type { ChatImage, Delivery } from '../generated/protocol';
import { useDictation } from '../hooks/useDictation';
import { cliLabel } from '../lib/agents';
import type { ChatView } from '../lib/chat/model';
import { searchPaths } from '../lib/nativeEditor/quickOpen';
import { IS_MAC } from '../lib/nvimKeys';
import { TOUCH_QUERY } from '../lib/touch';
import { useStore } from '../state/store';
import { Button, IconButton } from '../ui/Button';
import { Composer, ComposerStatus, insertDictated, insertText, type SuggestionSource } from '../ui/Composer';
import { Thumbnail } from '../ui/Thumbnail';
import { KeyCap } from '../ui/KeyCap';
import { useKeyboardOpen } from '../ui/keyboard';
import { isComposing } from '../ui/keys';
import { Text } from '../ui/Text';
import { Tooltip } from '../ui/Tooltip';
import { useMediaQuery } from '../ui/useMediaQuery';
import { GoToButton, PhoneBack } from './phone/PhoneBar';

const MAX_IMAGES = 4;
const MAX_PROMPT_BYTES = 256 * 1024;
/** Base64 grows by a third; the server takes 10 MiB. */
const MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** Sends a message now, stopping the running turn. */
const SEND_NOW_KEY = IS_MAC ? 'Cmd+Enter' : 'Ctrl+Enter';
const draftKey = (chat: string) => `oodi-chat-draft:${chat}`;

interface Attached extends ChatImage {
  url: string;
  name: string;
}

function DraftImages({
  images,
  answering,
  onRemove,
}: {
  images: Attached[];
  answering: boolean;
  onRemove: (index: number) => void;
}) {
  const [index, setIndex] = useState(0);
  const current = Math.min(index, images.length - 1);
  return (
    <div
      data-chat-images
      className="flex w-full items-center gap-1 overflow-x-auto [contain:inline-size] [scrollbar-width:none]"
    >
      {images.map((image, i) => (
        <Thumbnail
          key={i}
          src={image.url}
          name={image.name}
          className="min-w-7 shrink pointer-coarse:min-w-11"
          selected={images.length > 1 && i === current}
          onPointerEnter={() => setIndex(i)}
          onFocus={() => setIndex(i)}
          onRemove={() => onRemove(i)}
        />
      ))}
      <Text
        key={`name-${current}-${images[current].name}`}
        className="min-w-0 grow shrink-0 basis-6 overflow-x-auto whitespace-nowrap [scrollbar-width:thin]"
      >
        {answering && 'Next message · '}
        {images[current].name}
      </Text>
    </div>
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

/** Whether text is selected on the page, or in the message box, which the page's selection leaves out. */
function hasSelection(input: HTMLTextAreaElement): boolean {
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && selection.toString()) return true;
  return input.selectionStart !== input.selectionEnd;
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
  input,
  onStop,
  onClear,
  onClose,
}: {
  connected: boolean;
  /** Whether the agent is mid-turn; false once the chat ended. */
  running: boolean;
  hasContent: boolean;
  taskAgent: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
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
    const key = ctrlLetter(event);
    const target = input.current;
    // It takes them after the chat ended too.
    if (
      (key !== 'c' && key !== 'd') ||
      !target ||
      event.target !== target ||
      target.ariaExpanded === 'true' ||
      hasSelection(target) ||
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
    hint: <ComposerStatus message={hint?.text} error={hint?.error} shown={shown} />,
  };
}

const NO_COMMANDS: { name: string }[] = [];
const MAX_COMMANDS = 50;
const MAX_FILES = 30;

/** The message box under a chat, with its images, suggestions, and dictation. */
export function ChatComposer({
  chatId,
  view,
  connected,
  visible,
  phone,
  phoneWindow,
  answer,
  onEditing,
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
  phoneWindow: boolean;
  answer: { text: string; change: (text: string) => void; submit: () => boolean } | null;
  onEditing?: (active: boolean) => void;
  root: string | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The agent's guess at the next prompt. */
  suggestion: string | null;
  onSend: (text: string, images: ChatImage[], delivery: Delivery) => boolean;
  onStop: () => void;
  /** Its task's chat, which Ctrl+C doesn't close. */
  taskAgent: boolean;
  /** Ends the chat and closes the pane; false if not connected. */
  onClose: (onError: (message: string) => void) => boolean;
}) {
  const keyboard = useKeyboardOpen();
  const [message, setMessage] = useState(() => {
    try {
      return sessionStorage.getItem(draftKey(chatId)) ?? '';
    } catch {
      return '';
    }
  });
  const [images, setImages] = useState<Attached[]>([]);
  const [sent, setSent] = useState<string[]>([]);
  const draft = answer?.text ?? message;
  const updateDraft = (value: string) => {
    onEditing?.(!!value && inputRef.current === document.activeElement);
    if (answer) return answer.change(value);
    setMessage(value);
    try {
      if (value) sessionStorage.setItem(draftKey(chatId), value);
      else sessionStorage.removeItem(draftKey(chatId));
    } catch {
      // The draft stays in memory when storage is disabled or full.
    }
  };

  const live = connected && !!view?.live;
  const running = !!view?.running;
  const touch = useMediaQuery(TOUCH_QUERY);
  const dictationButton = useRef<HTMLButtonElement>(null);
  const dictation = useDictation({
    onText: (text) => {
      const area = inputRef.current;
      if (!area) return;
      const { activeElement } = document;
      // Elsewhere the user goes on with something else, such as an answer or Stop. On touchscreens the keyboard would open.
      const free = !activeElement || activeElement.contains(area) || activeElement === dictationButton.current;
      insertDictated(area, text, free && !touch);
    },
    onError: (message) => useStore.getState().showToast(message, 'error', { id: 'chat-dictation' }),
  });
  // A phone's keyboard has its own.
  const dictates = live && !phone && dictation.supported;
  useEffect(() => {
    if (!visible || !dictates) dictation.abort();
  }, [visible, dictates, dictation.abort]);
  const commands = view?.info.commands ?? NO_COMMANDS;
  const suggestions = useMemo<SuggestionSource[]>(() => {
    // An agent can list one twice, such as a skill and a command.
    const names = [...new Set(commands.map(({ name }) => name))];
    return [
      {
        character: '/',
        label: 'Commands',
        find: (query) =>
          names
            .filter((name) => name.toLowerCase().includes(query.toLowerCase()))
            .slice(0, MAX_COMMANDS)
            .map((name) => ({ id: name, label: `/${name}` })),
      },
      ...(root
        ? [
            {
              character: '@',
              label: 'Files',
              search: async (query: string) =>
                (await searchPaths(root, query))
                  .slice(0, MAX_FILES)
                  .map(({ relative }) => ({ id: relative, label: relative })),
            },
          ]
        : []),
    ];
  }, [commands, root]);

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
  const submit = (delivery: Delivery = 'steer') => {
    const text = draft.trim();
    if (!live || (!text && (answer || !images.length))) return;
    if (new TextEncoder().encode(text).length > MAX_PROMPT_BYTES) {
      useStore.getState().showToast('The message exceeds 256 KiB', 'error');
      return;
    }
    if (answer) {
      if (answer.submit()) closeKeys.disarm();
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
    if (text) setSent((prev) => [...prev, text]);
    updateDraft('');
    setImages([]);
    closeKeys.disarm();
  };

  const hasMessage = !!draft.trim() || (!answer && images.length > 0);
  // Ghost text in an empty composer, until a turn runs or a request waits.
  // Sending clears it until the echo (`ChatView.prompted`).
  const ghost =
    !phoneWindow && live && !running && !view?.pending.length && !draft && !images.length ? suggestion : null;
  const acceptGhost = () => {
    if (ghost && inputRef.current) insertText(inputRef.current, ghost);
  };
  // Tab, or Right at the end (an empty draft's caret is), takes it unsent.
  const onGhostKey = (event: React.KeyboardEvent) => {
    if (!ghost || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.key === 'Tab' && !event.shiftKey) && !(event.key === 'ArrowRight' && !touch)) return;
    event.preventDefault();
    acceptGhost();
  };
  // Ctrl+Enter (Cmd+Enter on macOS too) sends now while a turn runs, and else
  // as Enter does. Taken in the capture phase, before an open `/` or `@` list
  // would take the Enter as a pick.
  const onSendNowKey = (event: React.KeyboardEvent) => {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.altKey ||
      !(event.ctrlKey || (IS_MAC && event.metaKey)) ||
      event.target !== inputRef.current
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    submit('now');
  };
  const closeKeys = useCloseKeys({
    connected,
    // A crashed host can leave a turn running in an ended chat.
    running: !!view?.live && running,
    hasContent: !!draft || images.length > 0,
    taskAgent,
    input: inputRef,
    onStop,
    onClear: () => {
      updateDraft('');
      if (!answer) setImages([]);
    },
    onClose,
  });

  const stopped = view?.startFailure
    ? phoneWindow
      ? 'Start failed'
      : 'The agent couldn’t start'
    : phoneWindow
      ? 'Agent stopped'
      : 'The agent isn’t running';
  // Leave room for Back and Go to at 320px.
  const recipient = (agent: string) => (agent === 'copilot' ? 'Copilot' : cliLabel(agent).split(' ')[0]);
  const label = answer ? 'Answer' : 'Message';
  const shortPlaceholder = !connected ? 'Retrying…' : live ? label : view?.startFailure ? 'Failed' : 'Stopped';
  const placeholder = ghost
    ? ghost
    : !connected
      ? 'Reconnecting…'
      : !live
        ? stopped
        : phoneWindow
          ? `${label} ${recipient(view!.agent)}`
          : running
            ? `${view?.agent === 'codex' || view?.agent === 'claude' ? 'Steer the turn' : 'Queue a message'}${touch ? '' : `, or ${SEND_NOW_KEY} to send now`}…`
            : `Message ${cliLabel(view?.agent ?? 'claude')}…`;
  return (
    <div
      className="flex flex-col"
      onKeyDownCapture={(event) => {
        // The input method's.
        if (isComposing(event.nativeEvent)) return;
        onSendNowKey(event);
        if (!event.isPropagationStopped()) closeKeys.onKeyDownCapture(event);
      }}
    >
      <div
        className={phoneWindow ? 'flex items-end gap-2' : 'contents'}
        data-screen-bar={phoneWindow && visible ? '' : undefined}
        data-answering={!!answer || undefined}
        onFocusCapture={() => {
          if (document.activeElement === inputRef.current && draft) onEditing?.(true);
        }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) onEditing?.(false);
        }}
      >
        {phoneWindow && !keyboard && (
          <>
            <PhoneBack compact />
            <GoToButton quiet />
          </>
        )}
        <Composer
          ref={inputRef}
          label={label}
          value={draft}
          onChange={updateDraft}
          placeholder={placeholder}
          shortPlaceholder={phoneWindow && !keyboard ? shortPlaceholder : undefined}
          ghost={!!ghost}
          suggestions={suggestions}
          history={answer ? [] : sent}
          disabled={!live}
          onSubmit={submit}
          onFiles={(files) => {
            if (answer)
              useStore.getState().showToast('Images stay with your next message. Answers use text only.', 'info');
            void addFiles(files);
          }}
          onKeyDown={onGhostKey}
          attachments={
            images.length > 0 && (
              <DraftImages
                answering={!!answer}
                images={images}
                onRemove={(i) => setImages((prev) => prev.filter((_, j) => j !== i))}
              />
            )
          }
          note={
            dictation.listening && (
              // Its last lines.
              <Text
                as="div"
                variant="supporting"
                data-chat-interim
                className="flex max-h-[2lh] flex-col justify-end overflow-hidden px-1"
              >
                <span className="wrap-anywhere">{dictation.interim || 'Listening…'}</span>
              </Text>
            )
          }
          actions={
            phoneWindow ? null : (
              <>
                {ghost &&
                  (touch ? (
                    <Button size="sm" variant="ghost" className="shrink" onClick={acceptGhost} data-chat-suggestion>
                      Use suggestion
                    </Button>
                  ) : (
                    <Tooltip content="Tab accepts the suggestion">
                      <span className="inline-flex" data-chat-suggestion>
                        <KeyCap keys="tab" />
                      </span>
                    </Tooltip>
                  ))}
                {live && running && hasMessage && (
                  <Button
                    // Short panes hide the label (index.css).
                    aria-label="Send now"
                    tooltip={`Stop the turn and send this message (${SEND_NOW_KEY})`}
                    icon={<Zap />}
                    className={ACTION}
                    onClick={() => submit('now')}
                    data-chat-now
                  >
                    Send now
                  </Button>
                )}
                {dictates && (
                  <IconButton
                    ref={dictationButton}
                    icon={<Mic />}
                    label={dictation.listening ? 'Stop dictation' : 'Start dictation'}
                    variant={dictation.listening ? 'secondary' : 'ghost'}
                    className={ACTION}
                    onClick={dictation.toggle}
                  />
                )}
                {live && running && (
                  <IconButton icon={<Square />} label="Stop" variant="secondary" className={ACTION} onClick={onStop} />
                )}
                {(!live || !running || hasMessage) && (
                  <IconButton
                    icon={<ArrowUp />}
                    label="Send"
                    variant="primary"
                    className={ACTION}
                    disabled={!live || !hasMessage}
                    onClick={() => submit()}
                  />
                )}
              </>
            )
          }
        />
        {phoneWindow && keyboard && (
          <Button
            variant="primary"
            className="min-h-11 min-w-11"
            disabled={!live || !hasMessage}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => submit()}
          >
            Send
          </Button>
        )}
      </div>
      {closeKeys.hint}
    </div>
  );
}

/** They are close together, so a finger gets all of their size. */
const ACTION = 'pointer-coarse:min-h-11 pointer-coarse:min-w-11';
