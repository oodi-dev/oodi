import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './cn';

/** Where the app's own bar is: a line parts it from the page. */
const EDGES = { top: 'border-b', bottom: 'border-t' };

export interface BarProps extends ComponentProps<'div'> {
  edge: keyof typeof EDGES;
  /** Without a fill and line, around cards that have their own. */
  bare?: boolean;
}

/** The app's bar over or under the page, see-through as `toolbar-opacity` says. */
export function Bar({ edge, bare = false, className, ...props }: BarProps) {
  return (
    <div
      className={cn(
        'shrink-0',
        edge === 'bottom' && 'pb-(--safe-bottom)',
        !bare && ['btm-toolbar-glass border-border', EDGES[edge]],
        className,
      )}
      {...props}
    />
  );
}

const titleBar = cva(
  'btm-mono @container flex shrink-0 items-center gap-2 overflow-hidden border-b px-2 py-1 [&_:focus-visible]:-outline-offset-2',
  {
    variants: {
      /** The pane with the keyboard. */
      active: {
        true: 'on-selected border-b-border-strong border-l-2 border-l-accent bg-accent-muted',
        false: 'border-b-border bg-surface',
      },
    },
  },
);

/** Over a pane. Its content can hide by its width (`@max-3xs:hidden`). */
export function TitleBar({
  active = false,
  className,
  ...props
}: ComponentProps<'div'> & Omit<VariantProps<typeof titleBar>, 'className'>) {
  return <div className={cn(titleBar({ active }), className)} {...props} />;
}
