import { Autocomplete as Base } from '@base-ui/react/autocomplete';
import { Search } from 'lucide-react';
import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { cn } from './cn';
import { Dialog } from './Dialog';
import { isComposing } from './keys';
import { ListRow, type ListRowProps } from './ListRow';

export type PaletteRow = Pick<ListRowProps, 'media' | 'title' | 'description' | 'meta'>;

export interface PaletteProps<T extends { id: string }> {
  /** Names the dialog. */
  label: string;
  /** Names the field, and the list. */
  fieldLabel?: string;
  listLabel?: string;
  placeholder?: string;
  query: string;
  onQuery: (query: string) => void;
  /** What `query` finds, best first. The parent filters. */
  items: readonly T[];
  /** Keep it the same between renders, as each row waits for a change. Its texts have no tooltips, which would take Escape. */
  row: (item: T) => PaletteRow;
  /** Over the results. */
  heading?: string;
  /** Without results. Name the query. */
  empty: ReactNode;
  /** Other results, which start at the first again, or at `start`. */
  list?: string;
  /** The id to start at. */
  start?: string | null;
  onPick: (item: T) => void;
  onClose: () => void;
  /** Runs before the palette's own keys, with the highlighted result. `preventDefault` keeps those out. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>, highlighted: T | null) => void;
  /** After the text. */
  end?: ReactNode;
  /** `KeyHint`s. Presses here leave the focus in the field. */
  footer?: ReactNode;
  wide?: boolean;
  ref?: RefObject<HTMLDialogElement | null>;
}

/** The highlighted result, and where it was, for when it goes. */
interface Highlight {
  list: string | null;
  id: string | null;
  index: number;
}

function highlightIn(items: readonly { id: string }[], list: string, start: string | null, last: Highlight): Highlight {
  const find = (id: string | null) => (id === null ? -1 : items.findIndex((item) => item.id === id));
  const index =
    last.list !== list
      ? Math.max(0, find(start))
      : find(last.id) >= 0
        ? find(last.id)
        : Math.min(last.index, items.length - 1);
  // Rows that come back start at the first.
  return items.length ? { list, id: items[index].id, index } : { list, id: null, index: 0 };
}

const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * A search over the page: the field keeps the focus, and one result is always highlighted. Its height is
 * fixed, so the field stays still while the results change. Mount it to open it.
 *
 * Base UI provides the roles and the options. It can't be told what to highlight, so that is kept
 * here, by id: a result keeps it when others come and go.
 */
export function Palette<T extends { id: string }>({
  label,
  fieldLabel = label,
  listLabel = label,
  placeholder,
  query,
  onQuery,
  items,
  row,
  heading,
  empty,
  list = query,
  start = null,
  onPick,
  onClose,
  onKeyDown,
  end,
  footer,
  wide = false,
  ref,
}: PaletteProps<T>) {
  const own = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const idOf = (item: T) => `${baseId}-${encodeURIComponent(item.id)}`;

  const [last, setLast] = useState<Highlight>({ list: null, id: null, index: 0 });
  // While rendering, so the highlight never points at the results of another query.
  const highlight = highlightIn(items, list, start, last);
  if (highlight.list !== last.list || highlight.id !== last.id || highlight.index !== last.index) setLast(highlight);
  const highlighted = highlight.id === null ? null : items[highlight.index];

  /** The pointer chose the result, so it is in view. */
  const pointed = useRef(false);
  const latest = useRef({ items, highlight, onPick, onKeyDown });
  useLayoutEffect(() => {
    latest.current = { items, highlight, onPick, onKeyDown };
  });
  const [actions] = useState(() => {
    const move = (index: number) => {
      const { items, highlight } = latest.current;
      if (items[index]) setLast({ ...highlight, id: items[index].id, index });
    };
    return {
      move,
      pick: (item: T) => latest.current.onPick(item),
      hover: (item: T) => {
        pointed.current = true;
        move(latest.current.items.indexOf(item));
      },
    };
  });

  const showHighlight = () => {
    const list = results.current;
    const option = list?.querySelector('[data-highlighted]');
    if (!option) return;
    // With what is above the first.
    if (latest.current.highlight.index === 0) list!.scrollTo({ top: 0 });
    // From its start where it is taller than the list, as above a phone's keyboard.
    option.scrollIntoView({ block: option.clientHeight > list!.clientHeight ? 'start' : 'nearest' });
  };
  useLayoutEffect(() => {
    if (!pointed.current) showHighlight();
    pointed.current = false;
  }, [highlight.list, highlight.id, highlight.index]);
  // The on-screen keyboard and a taller footer take room from the results.
  const hasResults = items.length > 0;
  useLayoutEffect(() => {
    if (!hasResults || !results.current) return;
    const observer = new ResizeObserver(showHighlight);
    observer.observe(results.current);
    return () => observer.disconnect();
  }, [hasResults]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(event.nativeEvent)) return;
    // Keys can come faster than React shows the last one. Each acts on the results of what was typed before it.
    flushSync(() => {});
    // That one closed the palette.
    if (!field.current) return;
    const { items, highlight, onKeyDown } = latest.current;
    const { index } = highlight;
    onKeyDown?.(event, highlight.id === null ? null : items[index]);
    if (event.defaultPrevented) return;
    const { key, ctrlKey } = event;
    const count = items.length;
    const go = (index: number) => {
      event.preventDefault();
      pointed.current = false;
      actions.move(index);
    };
    if (key === 'ArrowDown') go(Math.min(index + 1, count - 1));
    else if (key === 'ArrowUp') go(Math.max(index - 1, 0));
    else if (key === 'PageUp') go(0);
    else if (key === 'PageDown') go(count - 1);
    else if (ctrlKey && key === 'n' && count) go((index + 1) % count);
    else if (ctrlKey && key === 'p' && count) go((index - 1 + count) % count);
    else if (key === 'Enter') {
      event.preventDefault();
      if (count) actions.pick(items[index]);
    }
    // There is nothing else to go to, and the focus would leave the page.
    else if (key === 'Tab' && !ctrlKey && !event.metaKey && !event.altKey) event.preventDefault();
  };

  const options = items.map((item) => (
    <Option
      key={item.id}
      id={idOf(item)}
      item={item}
      row={row}
      highlighted={item === highlighted}
      onPick={actions.pick}
      onHover={actions.hover}
    />
  ));
  return (
    // Around the dialog, as it renders a hidden input beside its children.
    <Base.Root inline open mode="none" highlightItemOnHover={false} value={query}>
      <Dialog
        ref={ref ?? own}
        open
        flush
        aria-label={label}
        onClose={onClose}
        initialFocus={field}
        className={cn(
          'h-120 max-h-[calc(var(--btm-viewport-height,100dvh)-var(--safe-top)-var(--safe-bottom)-(--spacing(8)))]',
          wide && 'w-180 max-w-[calc(100vw-var(--safe-left)-var(--safe-right)-(--spacing(8)))]',
        )}
      >
        <div
          className="flex shrink-0 items-center gap-2 border-b border-border px-3 text-secondary field-focus:inset-focus-outline"
          onMouseDown={(event) => event.target !== field.current && event.preventDefault()}
        >
          <Search aria-hidden className="size-4 shrink-0" />
          <Base.Input
            ref={field}
            aria-label={fieldLabel}
            placeholder={placeholder}
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            // The list isn't there without results.
            aria-expanded={hasResults}
            // The parent filters, which Base UI doesn't know.
            aria-autocomplete="list"
            aria-activedescendant={highlighted ? idOf(highlighted) : undefined}
            // Not `onValueChange`, which also hears of a press on an option.
            onInput={(event) => onQuery(event.currentTarget.value)}
            // Base UI would show its own text until a conversion ends, also after `query` changed.
            onCompositionStart={(event) => event.preventBaseUIHandler()}
            onKeyDown={(event) => {
              event.preventBaseUIHandler();
              handleKeyDown(event);
            }}
            className="min-h-11 min-w-0 flex-1 bg-transparent type-body text-primary outline-none placeholder:text-secondary"
          />
          {end}
        </div>
        {hasResults && (
          <Base.List
            ref={results}
            aria-label={listLabel}
            // A result always has room, before the footer.
            className="relative min-h-16 flex-1 overflow-y-auto overscroll-contain p-1 outline-none"
            onMouseDown={keepFocus}
          >
            {heading ? (
              <Base.Group aria-label={heading}>
                <div aria-hidden className="px-2 py-1 type-supporting text-secondary select-none">
                  {heading}
                </div>
                {options}
              </Base.Group>
            ) : (
              options
            )}
          </Base.List>
        )}
        {/* Says how many there are, or shows that there are none. */}
        <Base.Status
          className={
            hasResults
              ? 'sr-only'
              : 'min-h-16 flex-1 overflow-y-auto px-4 py-6 text-center type-supporting wrap-anywhere text-secondary'
          }
          onMouseDown={keepFocus}
        >
          {hasResults ? query.trim() && `${items.length} ${items.length === 1 ? 'result' : 'results'}` : empty}
        </Base.Status>
        {footer != null && (
          <footer
            className="relative flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain border-t border-border px-3 py-2 *:shrink-0 pointer-coarse:py-0.5"
            onMouseDown={keepFocus}
          >
            {footer}
          </footer>
        )}
      </Dialog>
    </Base.Root>
  );
}

interface OptionProps<T> {
  id: string;
  item: T;
  row: (item: T) => PaletteRow;
  highlighted: boolean;
  onPick: (item: T) => void;
  onHover: (item: T) => void;
}

const Option = memo(function Option<T extends { id: string }>({
  id,
  item,
  row,
  highlighted,
  onPick,
  onHover,
}: OptionProps<T>) {
  return (
    <Base.Item
      value={item}
      aria-selected={highlighted}
      data-highlighted={highlighted || undefined}
      data-value={item.id}
      onClick={() => onPick(item)}
      onMouseMove={(event) => {
        // Results that move under a resting pointer don't take the highlight.
        if ((event.movementX || event.movementY) && !highlighted) onHover(item);
      }}
      render={
        <ListRow
          {...row(item)}
          id={id}
          selected={highlighted}
          className={
            highlighted
              ? 'forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]'
              : undefined
          }
        />
      }
    />
  );
}) as <T extends { id: string }>(props: OptionProps<T>) => ReactNode;
