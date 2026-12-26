import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './cn';
import { DEFAULT_TYPE_SCALE, terminalTypeScale } from './tokens';

const panel = cva('', {
  variants: {
    edge: { top: 'border-t border-border', bottom: 'border-b border-border', start: 'border-s border-border' },
    plain: { true: 'btm-sans' },
    mono: { true: 'btm-mono h-full min-h-0 overflow-hidden outline-none' },
  },
});

/** A terminal-sized viewer, a section of it, or controls back at the UI scale. */
export function ViewerPanel({
  edge,
  plain,
  fontSize,
  className,
  ...props
}: ComponentProps<'div'> & Omit<VariantProps<typeof panel>, 'mono'> & { fontSize?: number }) {
  return (
    <div
      className={cn(panel({ edge, plain, mono: fontSize != null }), className)}
      style={fontSize != null ? terminalTypeScale(fontSize) : plain ? DEFAULT_TYPE_SCALE : undefined}
      {...props}
    />
  );
}

const row = cva('cursor-pointer leading-tight pointer-coarse:min-h-11', {
  variants: {
    selection: {
      current: [
        'bg-accent-bg text-on-accent',
        // Paint above the history graph without covering its lanes.
        'forced-colors:relative forced-colors:bg-transparent',
        'forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[CanvasText]',
      ],
      inactive: 'veil-hover',
      none: 'hover:veil-hover active:veil-pressed',
    },
    muted: { true: 'text-secondary' },
  },
});
/** Dense rows whose keyboard cursor is controlled by the viewer, including search results. */
export function ViewerRow({
  selection = 'none',
  muted,
  className,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof row>) {
  return (
    <div
      aria-current={selection === 'current' || undefined}
      className={cn(row({ selection, muted: muted && selection !== 'current' }), className)}
      {...props}
    />
  );
}

/** Header for a list with columns, such as the process tree. */
export function ColumnHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'sticky top-0 z-10 border-b border-border bg-surface text-secondary pointer-coarse:min-h-11',
        className,
      )}
      {...props}
    />
  );
}

export function SortButton({ className, ...props }: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        'focus-ring-inset flex cursor-pointer items-center gap-1 text-left hover:text-primary aria-pressed:text-primary',
        className,
      )}
      {...props}
    />
  );
}

export function FoldButton({
  collapsed,
  label,
  onToggle,
}: {
  collapsed: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${collapsed ? 'Unfold' : 'Fold'} ${label}`}
      aria-expanded={!collapsed}
      className="relative touch-target inline-block w-4 shrink-0 cursor-pointer text-left pointer-coarse:w-6"
      onMouseDown={(e) => e.preventDefault()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {collapsed ? '▸' : '▾'}
    </button>
  );
}

/** A graph laid over rows needs a solid fill behind the lines even on a selected row. */
export function GraphSurface({ className, ...props }: ComponentProps<'svg'>) {
  return (
    <svg
      aria-hidden
      className={cn(
        'bg-surface forced-colors:bg-[Canvas] forced-colors:[&_[stroke]]:stroke-[CanvasText]',
        'forced-colors:[&_circle[stroke]:not([fill=none])]:fill-[Canvas]',
        className,
      )}
      {...props}
    />
  );
}
