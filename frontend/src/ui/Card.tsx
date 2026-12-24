import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps, MouseEvent } from 'react';
import { cn } from './cn';

const card = cva('min-w-0 rounded-lg border border-border type-body text-primary', {
  variants: {
    /** `none` groups content in a page. The others are for one over other content, such as a terminal. */
    elevation: { none: 'bg-surface', md: 'bg-popover shadow-md', lg: 'bg-popover shadow-lg' },
  },
  defaultVariants: { elevation: 'none' },
});

type Choice =
  | {
      /** Makes the card a button, beside the controls in it. */
      onClick: () => void;
      /** Its accessible name. */
      label: string;
      selected?: boolean;
    }
  | { onClick?: never; label?: never; selected?: never };

export type CardProps = Omit<ComponentProps<'div'>, 'onClick'> & VariantProps<typeof card> & Choice;

/** Presses on these are theirs. */
const CONTROLS = 'button, a, input, select, textarea, summary, [contenteditable], [role="button"]';

/**
 * A bordered panel. It has no padding: add `p-3`, or `px-3` around a divided `List`. Don't clip one with
 * `onClick`, as its focus ring is outside: clip its content instead.
 */
export function Card({ elevation, onClick, label, selected = false, className, children, ...props }: CardProps) {
  const look = card({ elevation });
  if (!onClick)
    return (
      <div className={cn(look, className)} {...props}>
        {children}
      </div>
    );
  const press = (event: MouseEvent<HTMLDivElement>) => {
    const control = (event.target as Element).closest(CONTROLS);
    if (!control || control === event.currentTarget.lastElementChild) onClick();
  };
  return (
    <div
      className={cn(look, 'relative isolate cursor-pointer hover:veil-hover active:veil-pressed', className)}
      {...props}
      onClick={press}
    >
      {children}
      {/* For the keyboard and screen readers. It lies over the content for its outline, but lets presses through. */}
      <button
        type="button"
        aria-label={label}
        aria-current={selected || undefined}
        className={cn(
          'focus-ring pointer-events-none absolute -inset-px z-10 rounded-lg',
          selected && 'border-2 border-accent-bg',
        )}
      />
    </div>
  );
}
