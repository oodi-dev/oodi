import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { isTouchPrimary } from '../lib/touch';
import { cn } from './cn';
import { isComposing } from './keys';
import { addLayer, hasEscape, POPUP } from './layers';
import { ListRow } from './ListRow';
import { safeEdges } from './popup';
import { StateDot } from './StateDot';
import { Text } from './Text';
import { surface } from './surface';

/** What a suggestion puts in the text, after its source's character, and what the list shows. */
export interface Suggestion {
  /** Once in a list. */
  id: string;
  label: string;
}

/** Suggestions for the word that starts with `character`, up to the caret. */
export type SuggestionSource = {
  character: string;
  /** Names the list. */
  label: string;
} & (
  | { find: (query: string) => readonly Suggestion[] }
  /** Asked once the typing pauses, and never without a query. */
  | { search: (query: string) => Promise<readonly Suggestion[]> }
);

const SEARCH_DELAY_MS = 150;
const NONE: readonly Suggestion[] = [];

/** The word with the caret, if it is one of `sources`'. */
interface Query {
  character: string;
  /** Where the character is. */
  start: number;
  text: string;
  /** The query as Escape closed its list, which stays closed as the query grows. */
  closed?: string;
}

function queryAt(area: HTMLTextAreaElement, sources: readonly SuggestionSource[], last: Query | null): Query | null {
  const { value, selectionStart: caret, selectionEnd } = area;
  if (caret !== selectionEnd) return null;
  // Not by `/\S*$/`, which takes seconds after a long word.
  let start = caret;
  while (start > 0 && !/\s/.test(value[start - 1])) start--;
  const character = value.slice(start, caret)[0];
  if (!sources.some((source) => source.character === character)) return null;
  const query: Query = { character, start, text: value.slice(start + 1, caret) };
  const same = last?.character === character && last.start === query.start && last.closed !== undefined;
  if (same && query.text.startsWith(last.closed!)) query.closed = last.closed;
  return query;
}

/**
 * Types `text` over the selection of `area`, in the browser's undo history. That needs the focus. Without `focus`, it
 * stays where it is.
 */
export function insertText(area: HTMLTextAreaElement, text: string, { focus = true } = {}) {
  if (focus || document.activeElement === area) {
    area.focus();
    if (document.execCommand('insertText', false, text)) return;
  }
  area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end');
  area.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}

/** Types what was dictated at the caret of `area`, apart from the text around it. */
export function insertDictated(area: HTMLTextAreaElement, text: string, focus: boolean) {
  const before = area.value.slice(0, area.selectionStart);
  const after = area.value.slice(area.selectionEnd);
  insertText(area, `${/\S$/.test(before) ? ' ' : ''}${text.trim()}${/^\s/.test(after) ? '' : ' '}`, { focus });
}

export interface ComposerProps {
  /** The text box, for its focus and selection. */
  ref?: Ref<HTMLTextAreaElement>;
  /** Names the text box. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** One line, cut off where it is longer. */
  placeholder: string;
  /** Visible in a narrow chat. The text box still announces the full prompt. */
  shortPlaceholder?: string;
  /** The placeholder is a guess at the text, for `data-chat-ghost`. */
  ghost?: boolean;
  /** Keep the array the same between renders. */
  suggestions: readonly SuggestionSource[];
  /** Earlier texts, which Up recalls at the start of the text, and Down at its end. */
  history?: readonly string[];
  /** Takes no text, but keeps the focus, for keys such as Ctrl+C. */
  disabled?: boolean;
  /** Enter, without Shift or another modifier. */
  onSubmit: () => void;
  /** Pasted or dropped on the text. */
  onFiles?: (files: File[]) => void;
  /** Runs before the text box's own keys, but after those of open suggestions. `preventDefault` keeps the own ones out. */
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Above the text, such as images. */
  attachments?: ReactNode;
  /** Below the text, such as what dictation hears. */
  note?: ReactNode;
  /** The buttons, with the one that sends last. Null for the text alone. */
  actions: ReactNode;
}

/**
 * The message box of a chat: a plain text box that grows with its text, up to ten lines, and suggests what a word such as
 * `/re` or `@src` stands for.
 */
export function Composer({
  ref,
  label,
  value,
  onChange,
  placeholder,
  shortPlaceholder,
  ghost = false,
  suggestions,
  history = [],
  disabled = false,
  onSubmit,
  onFiles,
  onKeyDown,
  attachments,
  note,
  actions,
}: ComposerProps) {
  const area = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => area.current!);
  const frame = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const listId = useId();
  // A kept draft goes on at its end.
  useLayoutEffect(() => {
    const { value, scrollHeight } = area.current!;
    if (!value) return;
    area.current!.setSelectionRange(value.length, value.length);
    area.current!.scrollTop = scrollHeight;
  }, []);

  // A button can go away as it is pressed, such as Stop. On touchscreens the keyboard would open.
  const focusedButton = useRef<Element>(null);
  useLayoutEffect(() => {
    if (!focusedButton.current || focusedButton.current.isConnected) return;
    focusedButton.current = null;
    if (document.activeElement === document.body && !isTouchPrimary()) area.current!.focus({ preventScroll: true });
  });

  const [focused, setFocused] = useState(false);
  const [query, setQuery] = useState<Query | null>(null);
  // The text can change from outside, as when it is sent.
  const typed = query && value.startsWith(query.character + query.text, query.start);
  const source =
    typed && focused && !disabled && query.closed === undefined
      ? suggestions.find(({ character }) => character === query.character)
      : undefined;
  const { items, status } = useSuggestions(source, query?.text ?? '');
  const open = items.length > 0 || !!status;

  const [picked, setPicked] = useState<{ query: Query | null; id: string } | null>(null);
  const current = picked && picked.query === query ? items.findIndex(({ id }) => id === picked.id) : 0;
  const index = Math.max(0, current);
  const optionId = (index: number) => `${listId}-${index}`;
  const choose = ({ id }: Suggestion) => {
    const { start, text } = query!;
    area.current!.setSelectionRange(start, start + 1 + text.length);
    insertText(area.current!, `${query!.character}${id} `);
    setQuery(null);
  };
  const close = () => setQuery((query) => query && { ...query, closed: query.text });

  /** Where Up and Down are in `history`, and the text they started from. Any other change of the text ends it. */
  const recalled = useRef<{ index: number; draft: string }>(null);
  const recalling = useRef(false);
  const edited = useRef(value);
  useLayoutEffect(() => {
    // Sent or cleared.
    if (value !== edited.current) recalled.current = null;
    edited.current = value;
  }, [value]);
  /** Shows an earlier text all selected, so that Up and Down go on from it. Returns whether there is one. */
  const recall = (by: -1 | 1): boolean => {
    const { selectionStart, selectionEnd } = area.current!;
    const all = selectionStart === 0 && selectionEnd === value.length;
    if (!all && (selectionStart !== selectionEnd || selectionStart !== (by < 0 ? 0 : value.length))) return false;
    const at = recalled.current ?? { index: history.length, draft: value };
    const index = Math.max(0, at.index + by);
    if (index > history.length || (index === history.length && at.index === index)) return false;
    recalled.current = index < history.length ? { index, draft: at.draft } : null;
    area.current!.select();
    const text = history[index] ?? at.draft;
    if (text !== value) {
      recalling.current = true;
      if (text) insertText(area.current!, text);
      else document.execCommand('delete');
      recalling.current = false;
      area.current!.select();
    }
    return true;
  };

  /** Whether the open list takes the key. */
  const handleListKey = (event: KeyboardEvent): boolean => {
    const { key } = event;
    if (key === 'Escape') {
      // Else a tooltip over the list closes first.
      if (!hasEscape(event.nativeEvent, popup.current)) return false;
      close();
      return true;
    }
    // Without anything to pick, they do what they do in the text.
    if (!items.length || !isPlain(event)) return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const next = (index + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      setPicked({ query, id: items[next].id });
    } else if (key === 'Enter' || key === 'Tab') choose(items[index]);
    else return false;
    return true;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposing(event.nativeEvent)) return;
    if (open && handleListKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onKeyDown?.(event);
    if (event.defaultPrevented || !isPlain(event)) return;
    const { key } = event;
    if (key === 'Enter') {
      event.preventDefault();
      if (!disabled) onSubmit();
    } else if (!disabled && (key === 'ArrowUp' || key === 'ArrowDown')) {
      if (recall(key === 'ArrowUp' ? -1 : 1)) event.preventDefault();
    }
  };

  const handlePaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files];
    if (!files.length || disabled) return;
    event.preventDefault();
    onFiles?.(files);
  };

  /** A press beside the text goes on at its end. */
  const focusEnd = (event: MouseEvent) => {
    if ((event.target as Element).closest('textarea, button, [data-composer-attachments]')) return;
    event.preventDefault();
    const { length } = area.current!.value;
    area.current!.focus();
    area.current!.setSelectionRange(length, length);
  };

  return (
    <div
      ref={frame}
      data-composer
      onMouseDown={focusEnd}
      onFocusCapture={({ target }) => {
        focusedButton.current = target.closest('button');
      }}
      onBlurCapture={() => {
        focusedButton.current = null;
      }}
      className={cn(
        'relative flex min-w-0 flex-col rounded-lg border border-border-strong bg-popover text-primary',
        'cursor-text focus-ring-field',
        actions === null && 'flex-1 short-composer:flex-row',
      )}
    >
      {attachments && (
        <div
          data-composer-attachments
          className={cn(
            'min-w-0 cursor-default rounded-t-lg border-b border-border bg-muted px-3 py-2',
            actions === null &&
              'short-composer:flex short-composer:w-14 short-composer:shrink-0 short-composer:items-center short-composer:rounded-tr-none short-composer:rounded-bl-lg short-composer:border-e short-composer:border-b-0',
          )}
        >
          {attachments}
        </div>
      )}
      <div
        data-composer-body
        className={
          actions === null
            ? 'min-w-0 px-1 short-composer:flex-1'
            : 'flex min-w-0 flex-col gap-2 p-3 pointer-coarse:gap-1 pointer-coarse:p-2'
        }
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div
            data-chat-input
            data-chat-ghost={ghost ? '' : undefined}
            className={cn(
              'relative grid min-w-0 type-body *:px-1 *:py-(--composer-pad) [--composer-pad:0px]',
              'pointer-coarse:[--composer-pad:--spacing(2.5)]',
              disabled && 'opacity-50',
            )}
          >
            {!value && (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 top-0 truncate text-secondary select-none"
              >
                {shortPlaceholder ? (
                  <>
                    <span className="@max-[20rem]:hidden">{placeholder}</span>
                    <span className="hidden @max-[20rem]:inline">{shortPlaceholder}</span>
                  </>
                ) : (
                  placeholder
                )}
              </div>
            )}
            {/* The same text, which gives the box its height. Unlike `field-sizing`, every browser can do this. */}
            <div
              aria-hidden
              data-composer-size
              data-text={value}
              className={cn(
                'invisible max-h-[calc(10lh+2*var(--composer-pad))] min-w-0 overflow-hidden',
                "after:wrap-break-word after:whitespace-pre-wrap after:content-[attr(data-text)_'_']",
              )}
            />
            <textarea
              ref={area}
              rows={1}
              role="combobox"
              aria-label={label}
              aria-placeholder={placeholder}
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded={open}
              aria-controls={items.length ? listId : undefined}
              aria-activedescendant={items.length ? optionId(index) : undefined}
              // Not `disabled`, which would drop the focus.
              aria-disabled={disabled || undefined}
              readOnly={disabled}
              enterKeyHint="send"
              value={value}
              className="absolute inset-0 size-full resize-none overflow-y-auto border-0 bg-transparent wrap-break-word outline-none"
              onChange={({ currentTarget }) => {
                setQuery((last) => queryAt(currentTarget, suggestions, last));
                if (!recalling.current) recalled.current = null;
                edited.current = currentTarget.value;
                onChange(currentTarget.value);
              }}
              // The caret can leave the word, but doesn't open a list by moving into one.
              onSelect={({ currentTarget }) =>
                setQuery((last) => last && moved(last, queryAt(currentTarget, suggestions, last)))
              }
              onFocus={() => setFocused(true)}
              // Another window can have the focus.
              onBlur={({ currentTarget }) => document.activeElement !== currentTarget && setFocused(false)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('Files')) event.preventDefault();
              }}
              onDrop={(event) => {
                const files = [...event.dataTransfer.files];
                // The browser would open them instead of the page.
                if (!files.length) return;
                event.preventDefault();
                if (!disabled) onFiles?.(files);
              }}
            />
          </div>
          {note}
        </div>
        {/* As high as a button, as WebKit can lay it out between one going and the next coming, and move the page. */}
        {actions !== null && (
          <div
            data-composer-actions
            className="flex min-h-control-md min-w-0 flex-wrap items-center justify-end gap-1 pointer-coarse:min-h-11"
          >
            {actions}
          </div>
        )}
      </div>
      <div role="status" className="sr-only">
        {open && (status ?? `${items.length} ${items.length === 1 ? 'suggestion' : 'suggestions'}`)}
      </div>
      {open && (
        <SuggestionPopup ref={popup} anchor={frame} onClose={close} highlighted={optionId(index)} items={items}>
          {status ? (
            <div aria-hidden className="p-2 text-center type-supporting text-secondary">
              {status}
            </div>
          ) : (
            <ul id={listId} role="listbox" aria-label={source!.label}>
              {items.map((item, i) => (
                <ListRow
                  key={item.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === index}
                  title={item.label}
                  selected={i === index}
                  cursor={i === index}
                  onClick={() => choose(item)}
                  onMouseMove={({ movementX, movementY }) => {
                    // Not for results that move under a resting pointer.
                    if ((movementX || movementY) && i !== index) setPicked({ query, id: item.id });
                  }}
                />
              ))}
            </ul>
          )}
        </SuggestionPopup>
      )}
    </div>
  );
}

const isPlain = ({ shiftKey, altKey, ctrlKey, metaKey }: KeyboardEvent) => !shiftKey && !altKey && !ctrlKey && !metaKey;

/** Keeps the object while the query is the same, as React then skips the render. */
const moved = (last: Query, next: Query | null) =>
  next && next.start === last.start && next.text === last.text && next.character === last.character ? last : next;

/** What `source` has for `query`, or what to say instead. */
function useSuggestions(source: SuggestionSource | undefined, query: string) {
  const search = source && 'search' in source ? source.search : undefined;
  const [found, setFound] = useState<{ search: unknown; query: string; items: readonly Suggestion[] } | null>(null);
  useEffect(() => {
    if (!search || !query) return setFound(null);
    let current = true;
    const timer = window.setTimeout(async () => {
      const items = await search(query).catch(() => NONE);
      if (current) setFound({ search, query, items });
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [search, query]);
  const known = useMemo(() => (source && 'find' in source ? source.find(query) : NONE), [source, query]);
  if (!source || (search && !query)) return { items: NONE, status: null };
  const items = !search ? known : found?.search === search && found.query === query ? found.items : null;
  return { items: items ?? NONE, status: items?.length ? null : items ? 'No results' : 'Searching…' };
}

/** Over the page at the text box, which keeps the focus. Above it, unless there is more room below. */
function SuggestionPopup({
  ref: popup,
  anchor,
  highlighted,
  items,
  onClose,
  children,
}: {
  ref: RefObject<HTMLDivElement | null>;
  anchor: RefObject<HTMLElement | null>;
  /** The id of the option to keep in view. */
  highlighted: string;
  /** The options, which can change under the same id. */
  items: readonly Suggestion[];
  onClose: () => void;
  children: ReactNode;
}) {
  const latest = useRef(onClose);
  useLayoutEffect(() => {
    latest.current = onClose;
  });
  useLayoutEffect(() => {
    const element = popup.current!;
    const box = anchor.current!;
    element.showPopover();
    const place = () => {
      const { left, top, bottom, width } = box.getBoundingClientRect();
      const { offsetTop, height } = window.visualViewport ?? { offsetTop: 0, height: window.innerHeight };
      const edges = safeEdges();
      const above = top - GAP - offsetTop - edges.top;
      const below = offsetTop + height - edges.bottom - bottom - GAP;
      const up = above >= Math.min(MAX_HEIGHT, below);
      const available = document.documentElement.clientWidth - edges.left - edges.right;
      const own = Math.min(available, Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width)));
      Object.assign(element.style, {
        left: `${Math.max(edges.left, Math.min(left, edges.left + available - own))}px`,
        top: `${up ? top - GAP : bottom + GAP}px`,
        translate: up ? '0 -100%' : 'none',
        width: `${own}px`,
        maxHeight: `${Math.max(0, Math.min(MAX_HEIGHT, up ? above : below))}px`,
      });
    };
    // The box moves without a change of its size too, as when a split is resized.
    let last = '';
    let frame = 0;
    const follow = () => {
      const { left, top, width, height } = box.getBoundingClientRect();
      const { offsetTop, height: visible } = window.visualViewport ?? { offsetTop: 0, height: window.innerHeight };
      const now = [left, top, width, height, offsetTop, visible, window.innerWidth].join();
      if (now !== last) place();
      last = now;
      frame = requestAnimationFrame(follow);
    };
    follow();
    const remove = addLayer({
      element,
      isOpen: () => true,
      close: () => latest.current(),
      trigger: () => box.querySelector('textarea'),
    });
    return () => {
      remove();
      cancelAnimationFrame(frame);
    };
  }, [popup, anchor]);
  useLayoutEffect(() => {
    document.getElementById(highlighted)?.scrollIntoView({ block: 'nearest' });
  }, [highlighted, items]);
  return (
    <div
      ref={popup}
      popover="manual"
      {...{ [POPUP]: '' }}
      // A press here leaves the focus in the text.
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      className={cn(surface, 'fixed inset-auto m-0 cursor-default overflow-y-auto overscroll-contain border-0 p-1')}
    >
      {children}
    </div>
  );
}

const GAP = 4;
const MAX_HEIGHT = 240;
const MIN_WIDTH = 180;
const MAX_WIDTH = 384;

/** Keep the live region mounted between hints. Clear the message after the fade. */
export function ComposerStatus({ message, error, shown }: { message?: string; error?: boolean; shown: boolean }) {
  return (
    <Text
      as="div"
      variant="supporting"
      color={error ? 'error' : 'secondary'}
      role="status"
      className={cn('px-2 transition-opacity duration-fast', message && 'pt-1', !shown && 'opacity-0')}
      data-chat-hint={message ? '' : undefined}
      data-chat-status
    >
      {message && error && <StateDot shape="error" className="me-1.5 align-middle" />}
      {message}
    </Text>
  );
}
