import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronLeft } from 'lucide-react';
import type { ComponentProps, ReactNode, Ref } from 'react';
import { Button } from './Button';
import { cn } from './cn';
import { useKeyboardOpen } from './keyboard';
import { StateDot, type DotShape } from './StateDot';
import { Heading, Text } from './Text';

export interface ScreenProps extends Omit<ComponentProps<'div'>, 'content'> {
  /** Always in view at the top: a `Place`. Without one it frames nothing, such as on wider screens. */
  place: ReactNode;
  /** Always in the thumb's reach: a `ScreenBar` or `KeyRow`. */
  bar?: ReactNode;
  /** Over the content's top, taking no room: a reconnect. */
  status?: ReactNode;
  contentRef?: Ref<HTMLDivElement>;
  /** Scrolls inside its own boxes. */
  children: ReactNode;
}

/** One place on a phone. On its side, the place and the bar go beside the content. */
export function Screen({ place, bar, status, contentRef, className, children, ...props }: ScreenProps) {
  const framed = place != null;
  return (
    <div
      className={cn(
        'h-full min-h-0',
        framed
          ? // A grid both ways: WebKit loses the content's scroll position as `display` changes.
            'grid grid-cols-1 grid-rows-[fit-content(50%)_minmax(0,1fr)_auto] sideways:grid-cols-[--spacing(80)_minmax(0,1fr)] sideways:grid-rows-[minmax(0,1fr)_auto]'
          : 'flex flex-col',
        className,
      )}
      {...props}
    >
      {framed && (
        <header
          data-place
          className="row-start-1 overflow-y-auto border-b border-border bg-body px-4 py-2.5 sideways:border-e sideways:border-b-0"
        >
          {place}
        </header>
      )}
      <div
        ref={contentRef}
        className={cn(
          'relative min-h-0 min-w-0 flex-1',
          framed &&
            'row-start-2 sideways:col-start-2 sideways:row-span-2 sideways:row-start-1 sideways:mb-(--safe-bottom)',
        )}
      >
        {children}
        {status != null && (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-40 flex justify-center *:rounded-full *:bg-popover *:px-3 *:py-1 *:shadow-md">
            {status}
          </div>
        )}
      </div>
      {framed && bar != null && (
        <div
          data-screen-bar
          className="row-start-3 border-t border-border bg-surface pb-(--safe-bottom) sideways:row-start-2 sideways:border-e"
        >
          {bar}
        </div>
      )}
    </div>
  );
}

export interface PlaceState {
  shape: DotShape;
  label: string;
  /** Such as how long. Goes while the keyboard is open. */
  detail?: string;
}

export interface PlaceProps {
  /** Such as `T462`. */
  id?: string;
  /** What it belongs to: `in E44 Design system`, or `Epic` before its number. */
  context?: string;
  title: string;
  /** Include the place name when the visible title only describes its state. */
  headingLabel?: string;
  state?: PlaceState;
  /** Below the title, such as the window's name. */
  children?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}

/** Where this is, and in what state. Nothing in it is cut off. Beside a keyboard, only number, title, and state stay. */
export function Place({ id, context, title, headingLabel, state, children, headingRef }: PlaceProps) {
  const keyboard = useKeyboardOpen();
  const above = !keyboard && !!(id || context);
  const shown = state && (
    <span className="flex shrink-0 items-center gap-1.5" data-place-state={state.shape}>
      <StateDot shape={state.shape} pulse={state.shape === 'attention'} />
      <Text variant="supporting" weight="medium" color="primary">
        {state.label}
      </Text>
      {state.detail && !keyboard && <Text variant="supporting">{state.detail}</Text>}
    </span>
  );
  return (
    <div className="flex flex-col gap-0.5">
      {above && (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <Text variant="supporting" as="div" className="min-w-0 wrap-anywhere">
            {id && <Text variant="inherit" mono weight="semibold" color="primary" children={id} />}
            {id && context && ' '}
            {context}
          </Text>
          {shown}
        </div>
      )}
      <div className="flex items-start justify-between gap-3">
        <Heading
          ref={headingRef}
          aria-label={headingLabel}
          level={1}
          size={keyboard ? 6 : 4}
          tabIndex={-1}
          className="min-w-0 wrap-anywhere outline-none"
          data-place-title
        >
          {keyboard && id && `${id} `}
          {title}
        </Heading>
        {!above && shown}
      </div>
      {children}
    </div>
  );
}

/** Back, and at most one action. */
export function ScreenBar({ children }: { children: ReactNode }) {
  return <div className="flex items-center justify-between gap-2 px-3 py-2">{children}</div>;
}

export interface BackButtonProps extends Pick<ComponentProps<'button'>, 'onClick'> {
  /** What it goes back to, such as `Overview` or `E44`. */
  to: string;
}

export function BackButton({ to, onClick }: BackButtonProps) {
  return (
    <Button
      size="lg"
      variant="ghost"
      className="-ms-2 min-h-11 min-w-11 shrink"
      icon={<ChevronLeft />}
      aria-label={`Back to ${to}`}
      onClick={onClick}
    >
      {to}
    </Button>
  );
}

/** Closes the keyboard, as an iPhone's has no key for it. */
export function DoneButton({ className }: { className?: string }) {
  return (
    <Button
      variant="ghost"
      className={cn('min-h-11 min-w-11', className)}
      onClick={() => (document.activeElement as HTMLElement | null)?.blur()}
    >
      Done
    </Button>
  );
}

const ARROWS = [
  ['ArrowLeft', 'Left', ArrowLeft],
  ['ArrowUp', 'Up', ArrowUp],
  ['ArrowDown', 'Down', ArrowDown],
  ['ArrowRight', 'Right', ArrowRight],
] as const;

const CHORDS = [
  ['c', 'stop'],
  ['d', 'end'],
  ['r', 'find'],
] as const;

export interface KeyRowProps {
  /** Ctrl is held for the next key, from here or the keyboard. */
  ctrl: boolean;
  onCtrlChange: (ctrl: boolean) => void;
  /** A key as `KeyboardEvent` names it. A letter comes only with `ctrl`. */
  onKey: (key: string) => void;
}

/** The keys that a phone's keyboard lacks. A press keeps the keyboard open. */
export function KeyRow({ ctrl, onCtrlChange, onKey }: KeyRowProps) {
  const key = (name: string, label: string, content: ReactNode) => (
    <Button
      key={name}
      variant="ghost"
      className="min-h-11 min-w-0 flex-1 px-0"
      aria-label={label}
      onClick={() => onKey(name)}
    >
      {content}
    </Button>
  );
  return (
    <div role="toolbar" aria-label="Terminal keys" className="flex" onMouseDown={(event) => event.preventDefault()}>
      {!ctrl && key('Escape', 'Esc', 'Esc')}
      {!ctrl && key('Tab', 'Tab', 'Tab')}
      <Button
        variant="ghost"
        className="min-h-11 min-w-0 flex-1 px-0"
        aria-pressed={ctrl}
        onClick={() => onCtrlChange(!ctrl)}
      >
        Ctrl
      </Button>
      {ctrl
        ? CHORDS.map(([letter, does]) =>
            key(letter, `Ctrl+${letter.toUpperCase()}, ${does}`, `${letter.toUpperCase()} ${does}`),
          )
        : ARROWS.map(([name, label, Icon]) => key(name, label, <Icon />))}
    </div>
  );
}
