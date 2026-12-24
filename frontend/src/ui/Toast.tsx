import { X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { IconButton } from './Button';
import { cn } from './cn';
import { StateDot, type DotShape } from './StateDot';

/** The least time in ms that it stays after a pause. */
const LEAST = 1000;

/** Calls `expire` after `duration` ms, which stops while `held`. A new `timer` starts it again. */
function useExpiry({ duration, timer }: Pick<ToastProps, 'duration' | 'timer'>, held: boolean, expire: () => void) {
  const latest = useEffectEvent(expire);
  const rest = useRef<{ timer: unknown; left: number } | null>(null);
  useEffect(() => {
    if (rest.current?.timer !== timer || duration === undefined) rest.current = null;
    if (duration === undefined || held) return;
    const clock = (rest.current ??= { timer, left: duration });
    const since = Date.now();
    const id = setTimeout(latest, clock.left);
    return () => {
      clearTimeout(id);
      clock.left = Math.max(LEAST, clock.left - (Date.now() - since));
    };
  }, [duration, timer, held]);
}

export interface ToastProps extends Omit<ComponentProps<'div'>, 'title'> {
  shape: DotShape;
  /** What the dot says. */
  level: string;
  title: ReactNode;
  children?: ReactNode;
  /** One ghost `Button`. */
  action?: ReactNode;
  /** Dismisses itself after so many ms. Time stops under the pointer, with the focus, and while another window has the user. */
  duration?: number;
  /** Starts the time again as it changes. */
  timer?: unknown;
  onDismiss: () => void;
}

/** A notification's card. Its text gets as high as `--toast-body`, then scrolls. */
export function Toast({
  shape,
  level,
  title,
  children,
  action,
  duration,
  timer,
  onDismiss,
  className,
  ...props
}: ToastProps) {
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  const [away, setAway] = useState(() => !document.hasFocus());
  useEffect(() => {
    const update = (event: Event) => setAway(event.type === 'blur');
    window.addEventListener('blur', update);
    window.addEventListener('focus', update);
    return () => {
      window.removeEventListener('blur', update);
      window.removeEventListener('focus', update);
    };
  }, []);
  useExpiry({ duration, timer }, pointer || focus || away, onDismiss);
  const error = shape === 'error';
  return (
    <div
      {...props}
      data-toast={shape}
      className={cn(
        'flex w-full items-start gap-3 rounded-lg border p-4 font-sans type-body wrap-anywhere shadow-lg ' +
          'transition-[opacity,translate] duration-medium ease-standard motion-safe:starting:-translate-y-2 starting:opacity-0',
        error ? 'on-tint border-error bg-error-muted text-on-error-muted' : 'border-border bg-popover text-primary',
        className,
      )}
      onPointerEnter={() => setPointer(true)}
      onPointerLeave={() => setPointer(false)}
      onFocus={() => setFocus(true)}
      onBlur={(event) => setFocus(event.currentTarget.contains(event.relatedTarget))}
    >
      <div
        data-btm-toast
        // Scrolls by keyboard.
        tabIndex={0}
        className="focus-ring flex max-h-(--toast-body) min-w-0 flex-1 flex-col gap-1 overflow-auto overscroll-contain rounded-sm *:shrink-0"
      >
        <div className="flex items-start gap-2">
          {/* In the middle of the first line. */}
          <span className="flex h-lh shrink-0 items-center">
            <StateDot shape={shape} label={level} />
          </span>
          <span className="min-w-0 font-semibold">{title}</span>
        </div>
        {children != null && <div>{children}</div>}
      </div>
      {/* As high as the first line, so they don't add to it. */}
      <div className="-my-1 flex shrink-0 items-center gap-2">
        {action}
        <IconButton size="sm" icon={<X />} label="Dismiss notification" tooltip={false} onClick={onDismiss} />
      </div>
    </div>
  );
}
