import { cva, type VariantProps } from 'class-variance-authority';
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cn } from './cn';
import { moveFocus } from './roving';

interface State {
  id: string;
  value: string | null;
  onChange: (value: string) => void;
}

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
  return (
    <Context value={{ id, value, onChange: onChange as State['onChange'] }}>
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
export function TabList({ label, divided = false, className, onKeyDown, ...props }: TabListProps) {
  const { value } = useTabs();
  const list = useRef<HTMLDivElement>(null);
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
      {...props}
    />
  );
}

const tab = cva(
  'focus-ring-inset relative inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md type-label whitespace-nowrap ' +
    'text-secondary select-none hover:text-primary aria-selected:text-primary ' +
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
}

/** Other props, such as `data-*` and `onAuxClick`, go to the button. */
export function Tab({ value, size, icon, end, className, onClick, children, ...props }: TabProps) {
  const tabs = useTabs();
  const selected = tabs.value === value;
  return (
    <button
      type="button"
      role="tab"
      id={`${tabs.id}-tab-${value}`}
      aria-selected={selected}
      // The others' panels may not be in the page.
      aria-controls={selected ? `${tabs.id}-panel-${value}` : undefined}
      tabIndex={selected || tabs.value === null ? 0 : -1}
      className={cn(tab({ size }), className)}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        onClick?.(event);
        if (!event.defaultPrevented && !selected) tabs.onChange(value);
      }}
      {...props}
    >
      {icon}
      {children}
      {end}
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
      id={`${tabs.id}-panel-${value}`}
      aria-labelledby={`${tabs.id}-tab-${value}`}
      className={cn(className, !shown && 'hidden')}
      {...props}
    />
  );
}
