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
  onPointerDown,
}: {
  label: string;
  onPointerDown: React.PointerEventHandler<HTMLDivElement>;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      onPointerDown={onPointerDown}
      className={cn(
        DIVIDER_TOUCH_TARGET,
        'w-1 flex-none cursor-col-resize border-r border-border-strong hover:bg-accent-bg active:bg-accent-bg',
      )}
    />
  );
}
