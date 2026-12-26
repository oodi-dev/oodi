import { DIVIDER_TOUCH_TARGET } from '@/hooks/useSidebarResize';
import { cn } from './cn';

/** A hairline between parts of a page, such as a list and its detail. In a flex row it is as high as the row. */
export function Divider({ vertical = false, className }: { vertical?: boolean; className?: string }) {
  return (
    <div aria-hidden className={cn('shrink-0 bg-border', vertical ? 'w-px self-stretch' : 'h-px w-full', className)} />
  );
}

/** A draggable divider between panels. The screen owns the measurements. */
export function ResizeHandle({
  label,
  horizontal = false,
  onPointerDown,
}: {
  label: string;
  horizontal?: boolean;
  onPointerDown: React.PointerEventHandler<HTMLDivElement>;
}) {
  return (
    <div
      role="separator"
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-label={label}
      onPointerDown={onPointerDown}
      className={cn(
        DIVIDER_TOUCH_TARGET,
        'flex-none border-border-strong hover:bg-accent-bg active:bg-accent-bg',
        horizontal ? 'h-1 cursor-row-resize border-b' : 'w-1 cursor-col-resize border-r',
      )}
    />
  );
}
