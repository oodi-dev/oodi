import { useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { cn } from './cn';

const AXES = {
  x: 'overflow-x-auto overflow-y-hidden',
  y: 'overflow-x-hidden overflow-y-auto',
  both: 'overflow-auto',
};

export interface ScrollAreaProps extends Omit<ComponentProps<'div'>, 'role' | 'tabIndex'> {
  /** What scrolls, such as `File list`. */
  label: string;
  axis?: keyof typeof AXES;
}

/**
 * Content that scrolls, also by keyboard: it is a tab stop while there is more than fits. Its box comes
 * from `className` (`min-h-0 flex-1`, `max-h-80`), and the content's padding from the content.
 */
export function ScrollArea({ label, axis = 'y', className, ref, children, ...props }: ScrollAreaProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useImperativeHandle(ref, () => viewport.current!, []);
  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () =>
      setScrolls(
        (axis !== 'y' && element.scrollWidth > element.clientWidth) ||
          (axis !== 'x' && element.scrollHeight > element.clientHeight),
      );
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(element.firstElementChild!);
    return () => observer.disconnect();
  }, [axis]);
  return (
    <div
      {...props}
      ref={viewport}
      role="group"
      aria-label={label}
      // Not undefined, which would drop the focus when the content gets shorter.
      tabIndex={scrolls ? 0 : -1}
      // `relative`, else hidden text (`sr-only`) in it makes the page scroll.
      className={cn('relative focus-visible:keyboard-cursor', AXES[axis], className)}
    >
      {/* Grows with what is wider than the area, which the observer then sees. */}
      <div className={cn('flex min-h-full flex-col', axis !== 'y' && 'w-fit min-w-full')}>{children}</div>
    </div>
  );
}
