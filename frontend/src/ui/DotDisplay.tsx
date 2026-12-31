import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Link as RouterLink } from 'react-router-dom';
import { cn } from './cn';
import { DotDisplayController, windowPart, type DotColor, type DotPart } from './dotController';
import type { DotIcon, DotMark } from './dotFont';
import { PITCH } from './dots';
import { DISPLAY_ROWS, labelWidth, PREFIX_TEXT } from './dotText';
import { ring, type WindowLabel, type WindowRoom } from './dotWindows';
import { keyText } from './keys';
import { moveFocus } from './roving';
import type { DotShape } from './StateDot';
import { Tooltip } from './Tooltip';
import { useMediaQuery } from './useMediaQuery';

interface Display {
  controller: DotDisplayController;
  /** Its width in dots. */
  cols: number;
  /** An icon button's width in dots. */
  iconWidth: number;
}

const Context = createContext<Display | null>(null);

/** The display around, and its width in dots. */
export function useDotDisplay(): Display {
  const display = useContext(Context);
  if (!display) throw new Error('Not in a DotDisplay');
  return display;
}

/** In px. */
const px = (dots: number) => dots * PITCH;
const HEIGHT = px(DISPLAY_ROWS);
/** On touch screens, in px. */
const TOUCH_HEIGHT = 44;

/**
 * A dot-matrix display across its container, 39px high, and 44px with its dots centered on
 * touch screens. What it shows are the `Dot*` components inside: real text and controls, each as wide
 * as its dots, which a canvas draws under them. Changes turn over dot by dot.
 */
export function DotDisplay({ children, className, ...props }: ComponentProps<'div'>) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [controller] = useState(() => new DotDisplayController());
  const [{ cols, left, ratio }, setSize] = useState({ cols: 0, left: 0, ratio: 1 });
  // Widths of text in the regular font follow the font.
  const [style, setStyle] = useState(0);
  const touch = useMediaQuery('(pointer: coarse)');

  useLayoutEffect(
    () => controller.attach(host.current!, canvas.current!, () => setStyle((style) => style + 1)),
    [controller],
  );
  useLayoutEffect(() => {
    const measure = () => {
      const width = host.current!.clientWidth;
      // Keep the last size while hidden.
      if (!width) return;
      const cols = Math.floor(width / PITCH);
      const next = { cols, left: Math.floor((width - px(cols)) / 2), ratio: window.devicePixelRatio };
      setSize((size) => (size.cols === cols && size.left === next.left && size.ratio === next.ratio ? size : next));
    };
    measure();
    // In the same frame, so the controls and their dots move together.
    const observer = new ResizeObserver(() => flushSync(measure));
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    // Zooming can keep the size. The query stops matching at the next change.
    const resolution = matchMedia(`(resolution: ${ratio}dppx)`);
    const changed = () => setSize((size) => ({ ...size, ratio: window.devicePixelRatio }));
    resolution.addEventListener('change', changed);
    return () => resolution.removeEventListener('change', changed);
  }, [ratio]);
  useLayoutEffect(() => {
    if (cols) controller.resize(cols, ratio);
  }, [controller, cols, ratio]);

  const display = useMemo(
    () => ({ controller, cols, iconWidth: touch ? Math.ceil(TOUCH_HEIGHT / PITCH) : DISPLAY_ROWS, style }),
    [controller, cols, touch, style],
  );
  return (
    <div
      {...props}
      ref={host}
      className={cn('relative w-full min-w-0 overflow-clip', className)}
      data-dot-display
      style={{ height: touch ? TOUCH_HEIGHT : HEIGHT }}
    >
      <canvas
        ref={canvas}
        aria-hidden
        className="pointer-events-none absolute inset-y-0 my-auto forced-color-adjust-none"
        style={{ left, width: px(cols), height: HEIGHT }}
      />
      <div className="absolute inset-y-0" style={{ left, width: px(cols) }}>
        <Context value={display}>{cols > 0 && children}</Context>
      </div>
    </div>
  );
}

/** Draws a part where the element with these props is, and gives it its size. */
function usePart(part: Omit<DotPart, 'width'> & { width?: number }) {
  const { controller, iconWidth } = useDotDisplay();
  const id = useId();
  const width = part.width ?? (part.label ? labelWidth(part.label) : iconWidth);
  useLayoutEffect(() => controller.setPart(id, { ...part, width }));
  useLayoutEffect(() => () => controller.setPart(id, null), [controller, id]);
  return { 'data-dot-part': id, style: { width: px(width) } };
}

const control = 'focus-ring-inset relative block h-full shrink-0 cursor-pointer select-none';

/** A row of parts at an end of the display, `inset` dots from it. */
export function DotRow({
  side,
  inset = 1,
  className,
  ...props
}: ComponentProps<'div'> & { side: 'start' | 'end'; inset?: number }) {
  return (
    <div
      {...props}
      className={cn('absolute inset-y-0 flex', side === 'start' ? 'left-0' : 'right-0', className)}
      style={side === 'start' ? { paddingLeft: px(inset) } : { paddingRight: px(inset) }}
    />
  );
}

/** Text that isn't a control. */
export function DotText({
  children,
  color = 'text',
  ...props
}: Omit<ComponentProps<'span'>, 'children' | 'color'> & { children: string; color?: DotColor }) {
  const part = usePart({ label: { text: children }, color });
  return (
    <span {...props} {...part} className="block h-full shrink-0">
      <span className="sr-only">{children}</span>
    </span>
  );
}

/** The page's name. */
export function DotTitle({ children, ...props }: Omit<ComponentProps<'h2'>, 'children'> & { children: string }) {
  const part = usePart({ label: { text: children }, color: 'bright' });
  return (
    <h2 {...props} {...part} className="h-full shrink-0">
      <span className="sr-only">{children}</span>
    </h2>
  );
}

/** Room for the armed prefix, which shows only while it is `active`. `text` can be its key instead. */
export function DotKey({
  keys,
  text = PREFIX_TEXT,
  active,
  left,
}: {
  keys: string;
  text?: string;
  active: boolean;
  left?: number;
}) {
  const { controller } = useDotDisplay();
  const id = useId();
  const label = { text };
  const width = labelWidth(label);
  useLayoutEffect(() => controller.setPart(id, active ? { label, width, color: 'accent' } : null));
  useLayoutEffect(() => () => controller.setPart(id, null), [controller, id]);
  return (
    <span
      data-dot-part={id}
      className={cn('block h-full shrink-0', left !== undefined && 'absolute top-0')}
      style={{ width: px(width), left: left === undefined ? undefined : px(left) }}
    >
      {active && (
        <kbd role="img" aria-label={`Prefix, ${keyText(keys)}`} className="sr-only">
          {text}
        </kbd>
      )}
    </span>
  );
}

export interface DotButtonProps extends Omit<ComponentProps<'button'>, 'children' | 'title' | 'className'> {
  /** Its accessible name. */
  label: string;
  /** What it shows: an icon, or text that can be cut. */
  icon?: DotIcon;
  text?: string;
  /** After the text, whatever is cut. */
  marks?: readonly DotMark[];
  bright?: boolean;
  tooltip?: string | false;
}

export function DotButton({
  label,
  icon,
  text = label,
  marks,
  bright,
  tooltip = icon && label,
  ...props
}: DotButtonProps) {
  const part = usePart({
    ...(icon ? { icon } : { label: { text, marks } }),
    color: bright ? 'bright' : 'text',
    control: true,
  });
  return (
    <Tooltip content={tooltip} isLabel={tooltip === label}>
      <button type="button" {...props} {...part} aria-label={label} className={control}>
        {!icon && <span className="sr-only">{label}</span>}
      </button>
    </Tooltip>
  );
}

export interface DotLinkProps extends Omit<ComponentProps<typeof RouterLink>, 'children' | 'title' | 'className'> {
  /** Its short text, first in its accessible name. */
  children: string;
  /** The rest of the name, and its tooltip. */
  title: string;
}

export function DotLink({ children, title, ...props }: DotLinkProps) {
  const part = usePart({ label: { text: children }, control: true });
  return (
    <Tooltip content={title} isLabel>
      <RouterLink {...props} {...part} aria-label={`${children} ${title}`} className={control}>
        <span className="sr-only">{children}</span>
      </RouterLink>
    </Tooltip>
  );
}

export interface DotChoiceProps<T extends string> extends Omit<
  ComponentProps<'div'>,
  'onChange' | 'children' | 'className'
> {
  label: string;
  options: readonly { value: T; label: string; icon: DotIcon }[];
  value: T;
  onChange: (value: T) => void;
}

/** One of a few icons, the chosen one on a solid block. */
export function DotChoice<T extends string>({ label, options, value, onChange, ...props }: DotChoiceProps<T>) {
  return (
    <div
      {...props}
      role="radiogroup"
      aria-label={label}
      className="flex h-full shrink-0"
      style={{ gap: px(1) }}
      onKeyDown={(event) => {
        // Arrows also choose, as with native radio buttons.
        const next = moveFocus(event, 'radio')?.dataset.value as T | undefined;
        if (next !== undefined && next !== value) onChange(next);
      }}
    >
      {options.map((option) => (
        <Radio key={option.value} {...option} checked={option.value === value} onClick={() => onChange(option.value)} />
      ))}
    </div>
  );
}

function Radio({
  value,
  label,
  icon,
  checked,
  onClick,
}: {
  value: string;
  label: string;
  icon: DotIcon;
  checked: boolean;
  onClick: () => void;
}) {
  const part = usePart({ icon, selected: checked, control: true });
  return (
    <Tooltip content={label} isLabel>
      <button
        type="button"
        {...part}
        role="radio"
        data-value={value}
        aria-label={label}
        aria-checked={checked}
        tabIndex={checked ? 0 : -1}
        className={control}
        onClick={onClick}
      />
    </Tooltip>
  );
}

export interface DotWindow {
  id: string;
  /** Shown after its number. */
  name: string;
  zoomed?: boolean;
  /** The shape of its state, and what it says. */
  state?: { shape: DotShape; label: string };
}

export interface DotWindowsProps {
  /** The group's name. */
  label: string;
  /** The list they are of. A selection rolls only within a list. */
  list: string;
  /** Numbered from 0 in this order. */
  windows: readonly DotWindow[];
  value: string | null;
  /** Called for the current one too. */
  onChange: (id: string) => void;
  /** The columns between the parts at the ends. */
  left: number;
  right: number;
}

export const windowLabel = ({ name, zoomed, state }: DotWindow, index: number): WindowLabel => ({
  text: `${index} · ${name}`,
  number: String(index).length,
  marks: [...(zoomed ? (['zoom'] as const) : []), ...(state ? [state.shape] : [])],
});

/**
 * A circular list with the current one on a block in the middle of the display, up to two others
 * on each side, and the rest out of view. They are one tab stop: arrows move the focus through
 * all of them, which shows one out of view, and Enter or Space opens.
 */
export function DotWindows({ label, list, windows, value, onChange, left, right }: DotWindowsProps) {
  const { controller, cols } = useDotDisplay();
  const [focused, setFocused] = useState<string | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const labels = windows.map(windowLabel);
  const at = windows.findIndex(({ id }) => id === value);
  const selected = Math.max(0, at);
  const focus = windows.findIndex(({ id }) => id === focused);
  const room: WindowRoom = { left, right, middle: cols >> 1 };
  const shown = new Map(
    ring(labels, selected, room, focus < 0 ? null : focus).map((item) => [windows[item.index].id, item]),
  );
  useLayoutEffect(() =>
    controller.setRing(
      windows.length
        ? { list, ids: windows.map(({ id }) => id), labels, selected, room, focus: focus < 0 ? null : focus }
        : null,
    ),
  );
  useLayoutEffect(() => () => controller.setRing(null), [controller]);
  const stop = focus < 0 ? selected : focus;
  return (
    <div
      ref={group}
      role="group"
      aria-label={label}
      onKeyDown={(event) => moveFocus(event, 'strip')}
      onFocus={(event) => setFocused((event.target as HTMLElement).dataset.tabValue ?? null)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
      }}
    >
      {windows.map(({ id, name, state }, index) => {
        const item = shown.get(id);
        return (
          <Tooltip key={id} content={item && item.label.text !== labels[index].text ? name : undefined} isLabel>
            <button
              type="button"
              data-dot-part={item && windowPart(id)}
              data-tab-value={id}
              aria-current={index === at || undefined}
              tabIndex={index === stop ? 0 : -1}
              className={cn('absolute', item ? 'focus-ring-inset inset-y-0 cursor-pointer select-none' : 'sr-only')}
              // The current one is a dot wider on each side, so the focus ring clears the block.
              style={item && { left: px(item.x - +!item.slot), width: px(item.width + 2 * +!item.slot) }}
              onClick={() => onChange(id)}
            >
              <span className="sr-only">
                {labels[index].text}
                {windows[index].zoomed && ' ⛶'}
                {state && (
                  <span
                    role="img"
                    aria-label={state.label}
                    data-state-shape={state.shape}
                    className="inline-block size-px"
                  />
                )}
              </span>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Where another part of the app puts controls into a display. */
export interface DotSlotHandle {
  element: HTMLElement;
  display: Display;
}

export function DotSlot({
  onSlot,
  ...props
}: ComponentProps<'div'> & { onSlot: (slot: DotSlotHandle | null) => void }) {
  const display = useDotDisplay();
  const ref = useCallback(
    (element: HTMLDivElement | null) => onSlot(element && { element, display }),
    [onSlot, display],
  );
  return <div {...props} ref={ref} className="flex h-full" style={{ gap: px(1) }} />;
}

/** `Dot*` components in the display of the slot. */
export function DotPortal({ slot, children }: { slot: DotSlotHandle; children: ReactNode }) {
  return createPortal(<Context value={slot.display}>{children}</Context>, slot.element);
}
