import { cva, type VariantProps } from 'class-variance-authority';
import { Circle, X } from 'lucide-react';
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cn } from './cn';
import { moveFocus } from './roving';

interface State {
  id: string;
  value: string | null;
  onChange: (value: string) => void;
  /** The id of the one tab that Tab reaches. */
  stop: string | null;
  setStop: (id: string | null) => void;
}

/** A value may have spaces, such as a path, which would split a reference to the id. */
const idOf = (tabs: State, part: 'tab' | 'panel', value: string) => `${tabs.id}-${part}-${encodeURIComponent(value)}`;

const Context = createContext<State | null>(null);
function useTabs(): State {
  const state = useContext(Context);
  if (!state) throw new Error('Not in Tabs');
  return state;
}

export interface TabsProps<T extends string> extends Omit<ComponentProps<'div'>, 'onChange'> {
  value: T | null;
  /** The parent sets `value`, so it can also refuse. */
  onChange: (value: T) => void;
}

/** Around a `TabList` and its `TabPanel`s, which may be anywhere inside. */
export function Tabs<T extends string>({ value, onChange, ...props }: TabsProps<T>) {
  const id = useId();
  const [stop, setStop] = useState<string | null>(null);
  return (
    <Context value={{ id, value, onChange: onChange as State['onChange'], stop, setStop }}>
      <div {...props} />
    </Context>
  );
}

export interface TabListProps extends ComponentProps<'div'> {
  /** What the tabs switch, for screen readers. */
  label: string;
  /** A line below, over the whole width. */
  divided?: boolean;
}

/** `Tab`s in a row that scrolls if they don't fit. Arrows move the focus, and Enter or Space opens. */
export function TabList({ label, divided = false, className, onKeyDown, onFocus, onBlur, ...props }: TabListProps) {
  const { value, setStop } = useTabs();
  const list = useRef<HTMLDivElement>(null);
  /** The focused tab, so Tab leaves the row from there. Else the open one, or the first that can open. */
  const place = () => {
    const tabs = [...list.current!.querySelectorAll<HTMLElement>('[role="tab"]')];
    const enabled = tabs.filter((tab) => !tab.matches(':disabled, [aria-disabled="true"]'));
    const stop =
      tabs.find((tab) => tab === document.activeElement) ??
      enabled.find((tab) => tab.ariaSelected === 'true') ??
      enabled[0];
    setStop(stop?.id ?? null);
  };
  // After each render, as tabs come, go, and become disabled.
  useLayoutEffect(place);
  useLayoutEffect(() => {
    // Not `scrollIntoView`, which also scrolls what is around the list.
    const strip = list.current!;
    const tab = strip.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tab) return;
    const [outer, inner] = [strip.getBoundingClientRect(), tab.getBoundingClientRect()];
    if (inner.left < outer.left) strip.scrollLeft += inner.left - outer.left;
    else if (inner.right > outer.right) strip.scrollLeft += inner.right - outer.right;
  }, [value]);
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      className={cn(
        'flex min-w-0 shrink-0 gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]',
        divided && 'border-b border-border',
        className,
      )}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        moveFocus(event, 'tab');
      }}
      onFocus={(event) => {
        onFocus?.(event);
        place();
      }}
      onBlur={(event) => {
        onBlur?.(event);
        place();
      }}
      {...props}
    />
  );
}

const tab = cva(
  'focus-ring-inset relative inline-flex shrink-0 items-center gap-1.5 rounded-md type-label whitespace-nowrap ' +
    'text-secondary select-none not-aria-disabled:cursor-pointer not-aria-disabled:hover:text-primary ' +
    'aria-selected:text-primary aria-disabled:opacity-50 ' +
    'after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 aria-selected:after:bg-accent-bg ' +
    // A system color, as forced colors drop the fill.
    'forced-colors:aria-selected:after:bg-[Highlight] ' +
    "pointer-coarse:min-h-11 [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: { size: { sm: 'min-h-control-sm px-2', md: 'min-h-control-lg px-3' } },
    defaultVariants: { size: 'md' },
  },
);

export interface TabProps extends Omit<ComponentProps<'button'>, 'value'>, VariantProps<typeof tab> {
  value: string;
  icon?: ReactNode;
  /** After the label: a state, or a count. No controls. */
  end?: ReactNode;
  /** Ignores presses and can't be closed. Arrows skip it. */
  disabled?: boolean;
  /** Adds a ×. The middle button and Delete do the same. False if the tab stays, such as to ask first. */
  onClose?: () => boolean;
  /** Its content has unsaved changes: a dot, until the pointer comes for the ×. */
  unsaved?: boolean;
}

/** A button can't hold a button, so it isn't one: Delete is the keyboard's way. */
function Close({
  name,
  unsaved,
  selected,
  onClose,
}: Record<'unsaved' | 'selected', boolean> & { name: string; onClose: () => void }) {
  // `inherit`, as what the tabs are in may be hidden itself. Touchscreens have no hover: the × of others always shows, or the dot.
  const hidden = 'invisible group-hover/tab:[visibility:inherit]';
  return (
    <span
      data-tab-close
      title={`Close ${name} (Delete)`}
      className="touch-target relative -me-1 grid size-4 place-items-center rounded-sm hover:veil-hover active:veil-pressed pointer-coarse:w-8"
      // The focus stays where it is.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        // Not a press on the tab.
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      {unsaved && (
        <Circle
          role="img"
          aria-label="Unsaved"
          fill="currentColor"
          className="col-start-1 row-start-1 size-2 group-hover/tab:invisible"
        />
      )}
      <X
        aria-hidden
        className={cn(
          'col-start-1 row-start-1 size-3',
          unsaved ? hidden : !selected && [hidden, 'pointer-coarse:[visibility:inherit]'],
        )}
      />
    </span>
  );
}

/** Other props, such as `data-*` and `onAuxClick`, go to the button. */
export function Tab({
  value,
  size,
  icon,
  end,
  disabled = false,
  onClose,
  unsaved = false,
  className,
  onClick,
  onMouseDown,
  onAuxClick,
  onKeyDown,
  children,
  ...props
}: TabProps) {
  const tabs = useTabs();
  const id = idOf(tabs, 'tab', value);
  const selected = tabs.value === value;
  const closing = onClose &&
    !disabled && {
      'aria-keyshortcuts': 'Delete',
      'aria-description': 'Delete closes it',
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        onKeyDown?.(event);
        if (event.key !== 'Delete' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        const { currentTarget } = event;
        const all = [
          ...currentTarget
            .closest('[role="tablist"]')!
            .querySelectorAll<HTMLElement>('[role="tab"]:not([aria-disabled])'),
        ];
        const at = all.indexOf(currentTarget);
        // The focus stays in the row once this one goes.
        if (onClose()) (all[at + 1] ?? all[at - 1])?.focus();
      },
      onMouseDown: (event: MouseEvent<HTMLButtonElement>) => {
        onMouseDown?.(event);
        // Else it scrolls.
        if (event.button === 1) event.preventDefault();
      },
      onAuxClick: (event: MouseEvent<HTMLButtonElement>) => {
        onAuxClick?.(event);
        if (event.button === 1) onClose();
      },
    };
  return (
    <button
      type="button"
      role="tab"
      id={id}
      aria-disabled={disabled || undefined}
      aria-selected={selected}
      // The others' panels may not be in the page.
      aria-controls={selected ? idOf(tabs, 'panel', value) : undefined}
      tabIndex={tabs.stop === id ? 0 : -1}
      className={cn(tab({ size }), closing && 'group/tab', className)}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (disabled) return;
        onClick?.(event);
        if (!event.defaultPrevented && !selected) tabs.onChange(value);
      }}
      {...(closing || { onKeyDown, onMouseDown, onAuxClick })}
      {...props}
    >
      {icon}
      {children}
      {end}
      {onClose && !disabled && (
        <Close
          name={typeof children === 'string' ? children : 'the tab'}
          {...{ unsaved, selected }}
          onClose={() => onClose()}
        />
      )}
    </button>
  );
}

export interface TabPanelProps extends ComponentProps<'div'> {
  value: string;
  /** Keeps it in the page while another shows, such as a form. */
  keepMounted?: boolean;
}

export function TabPanel({ value, keepMounted = false, className, ...props }: TabPanelProps) {
  const tabs = useTabs();
  const shown = tabs.value === value;
  if (!shown && !keepMounted) return null;
  return (
    <div
      role="tabpanel"
      id={idOf(tabs, 'panel', value)}
      aria-labelledby={idOf(tabs, 'tab', value)}
      className={cn(className, !shown && 'hidden')}
      {...props}
    />
  );
}
