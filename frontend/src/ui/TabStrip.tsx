import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { isPhone } from '../lib/touch';
import { cn } from './cn';
import { moveFocus } from './roving';

interface State {
  value: string | null;
  onChange: (value: string) => void;
  soft: boolean;
  /** The one that Tab reaches. */
  stop: string | null;
}

const Context = createContext<State | null>(null);

/** Room that a fade and its arrow take at an end. */
const FADE = 32;

export interface TabStripProps extends Omit<ComponentProps<'div'>, 'onChange' | 'role' | 'style'> {
  label: string;
  value: string | null;
  /** Called for the current one too. */
  onChange: (value: string) => void;
  /** Marks the current tab with a neutral fill instead of a line. */
  soft?: boolean;
  /** In px. The strip scrolls if it needs more, or more than there is. */
  maxWidth?: number;
  /** `StripTab`s. */
  children: ReactNode;
}

/**
 * Places to go to, such as a session's windows, in one row of a bar. Unlike `Tabs`, they have
 * no panels. Arrows move the focus, and Enter or Space opens. `--btm-tab-line` colors the line.
 */
export function TabStrip({
  label,
  value,
  onChange,
  soft = false,
  maxWidth,
  className,
  children,
  ...props
}: TabStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  /** Where it was last scrolled to since `value` changed, and its sizes then. */
  const place = useRef<{ left: number; sizes: string } | null>(null);
  const sizes = () => `${strip.current!.clientWidth} ${strip.current!.scrollWidth}`;
  const [stop, setStop] = useState<string | null>(null);
  const [more, setMore] = useState({ start: false, end: false });

  const tabs = () => [...strip.current!.querySelectorAll<HTMLElement>('[data-tab-value]')];
  const measure = () => {
    const { scrollLeft, clientWidth, scrollWidth } = strip.current!;
    const start = scrollLeft > 1;
    const end = scrollLeft + clientWidth < scrollWidth - 1;
    setMore((more) => (more.start === start && more.end === end ? more : { start, end }));
  };
  /** Scrolls to the focused one, or the current one. Not `scrollIntoView`, which also scrolls what is around. */
  const reveal = (current = false) => {
    const all = tabs();
    const focused = current ? undefined : all.find((tab) => tab === document.activeElement);
    const tab = focused ?? all.find((tab) => tab.dataset.tabValue === value);
    if (tab) {
      const outer = strip.current!.getBoundingClientRect();
      const inner = tab.getBoundingClientRect();
      const before = inner.left - outer.left - FADE;
      const after = inner.right - outer.right + FADE;
      // One that doesn't fit shows its start.
      if (before < 0 || inner.width > outer.width - 2 * FADE) strip.current!.scrollLeft += before;
      else if (after > 0) strip.current!.scrollLeft += after;
    }
    measure();
  };
  const moveStop = (all = tabs()) => {
    const next =
      all.find((tab) => tab === document.activeElement) ?? all.find((tab) => tab.dataset.tabValue === value) ?? all[0];
    setStop(next?.dataset.tabValue ?? null);
  };
  const previous = useRef<{ value: string | null; index: number } | null>(null);
  useLayoutEffect(() => {
    const all = tabs();
    moveStop(all);
    // Sorting by last use can move the current tab without resizing the strip.
    const phone = isPhone();
    const index = phone ? all.findIndex((tab) => tab.dataset.tabValue === value) : -1;
    if (previous.current?.value === value && previous.current.index === index) return;
    previous.current = { value, index };
    place.current = null;
    // A phone may still have focus on a previous tap when another client switches.
    reveal(phone);
  });
  // A bar that measures it takes `maxWidth` away for that, and with it the place.
  useLayoutEffect(() => {
    if (place.current?.sizes !== sizes()) return reveal();
    strip.current!.scrollLeft = place.current.left;
    measure();
  }, [maxWidth]);
  const resized = useEffectEvent(() => reveal(isPhone()));
  useLayoutEffect(() => {
    const observer = new ResizeObserver(resized);
    observer.observe(strip.current!);
    observer.observe(strip.current!.firstElementChild!);
    return () => observer.disconnect();
  }, []);

  const arrow = (direction: -1 | 1) => (
    // For the pointer alone: arrow keys move through all, and a finger scrolls.
    <button
      type="button"
      aria-hidden
      tabIndex={-1}
      className={cn(
        'absolute inset-y-0 my-auto grid size-control-sm cursor-pointer place-items-center rounded-md bg-popover text-primary shadow-sm hover:veil-hover active:veil-pressed phone:hidden [&_svg]:size-4',
        direction < 0 ? 'left-0' : 'right-0',
      )}
      // The focus stays where it is.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const element = strip.current!;
        element.scrollBy({ left: direction * element.clientWidth * 0.8 });
      }}
    >
      {direction < 0 ? <ChevronLeft /> : <ChevronRight />}
    </button>
  );
  return (
    <Context value={{ value, onChange, soft, stop }}>
      <div
        {...props}
        role="group"
        aria-label={label}
        style={{ maxWidth }}
        className={cn('relative flex min-w-0', className)}
        onKeyDown={(event) => moveFocus(event, 'strip')}
        onFocus={() => {
          moveStop();
          reveal();
        }}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return;
          moveStop();
          reveal();
        }}
      >
        <div
          ref={strip}
          onScroll={() => {
            place.current = { left: strip.current!.scrollLeft, sizes: sizes() };
            measure();
          }}
          style={
            {
              '--fade-start': more.start ? `${FADE}px` : '0px',
              '--fade-end': more.end ? `${FADE}px` : '0px',
            } as CSSProperties
          }
          className={cn(
            'min-w-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] pointer-coarse:min-h-11',
            (more.start || more.end) &&
              '[mask-image:linear-gradient(to_right,transparent,black_var(--fade-start),black_calc(100%-var(--fade-end)),transparent)]',
          )}
        >
          <div className="flex min-h-[inherit] w-max items-center gap-0.5">{children}</div>
        </div>
        {more.start && arrow(-1)}
        {more.end && arrow(1)}
      </div>
    </Context>
  );
}

export interface StripTabProps {
  value: string;
  label: string;
  /** After the label: a `StateDot`. No controls. */
  end?: ReactNode;
}

export function StripTab({ value, label, end }: StripTabProps) {
  const strip = useContext(Context);
  if (!strip) throw new Error('Not in a TabStrip');
  const selected = strip.value === value;
  const filled = selected && strip.soft;
  return (
    <button
      type="button"
      data-tab-value={value}
      aria-current={selected || undefined}
      tabIndex={strip.stop === value ? 0 : -1}
      className={cn(
        'focus-ring-inset touch-target relative flex h-control-sm phone:min-h-11 phone:min-w-11 phone:font-mono shrink-0 cursor-pointer items-center gap-1 rounded-md px-3 type-body whitespace-nowrap select-none',
        filled ? 'group/tab' : 'hover:veil-hover active:veil-pressed',
        selected ? 'font-semibold text-primary' : 'text-secondary hover:text-primary',
      )}
      onClick={() => strip.onChange(value)}
    >
      <span
        data-tab-fill={filled || undefined}
        className={
          filled
            ? '-mx-2.25 flex h-5.5 items-center gap-1 rounded-md bg-neutral px-2.25 text-bright group-hover/tab:veil-hover group-active/tab:veil-pressed forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]'
            : 'contents'
        }
      >
        {/* As wide as when it is current, so the others don't move. */}
        <span
          data-label={label}
          className="flex flex-col before:invisible before:h-0 before:overflow-hidden before:font-semibold before:content-[attr(data-label)]"
        >
          {label}
        </span>
        {end}
      </span>
      {selected && !filled && (
        <span
          data-tab-line
          aria-hidden
          className="absolute inset-x-3 bottom-0 h-0.5 bg-[var(--btm-tab-line,var(--color-accent))] forced-colors:bg-[Highlight]"
        />
      )}
    </button>
  );
}
