import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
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

/**
 * A bordered panel. It has no padding: add `p-3`, or `px-3` around a divided `List`. Don't clip one with
 * `onClick`, as its focus ring is outside: clip its content instead. Nor put its controls in something with
 * a stacking context of its own (`z-*`, `opacity-*`, a transform), as they would end up below its button.
 */
export function Card({ elevation, onClick, label, selected = false, className, children, ...props }: CardProps) {
  const look = card({ elevation });
  if (!onClick)
    return (
      <div className={cn(look, className)} {...props}>
        {children}
      </div>
    );
  return (
    <div
      className={cn(look, 'lift-controls relative isolate hover:veil-hover active:veil-pressed', className)}
      {...props}
    >
      {children}
      {/* Over the content, so any press is on it, except on the controls that `lift-controls` puts above. */}
      <button
        type="button"
        aria-label={label}
        aria-current={selected || undefined}
        onClick={() => onClick()}
        className={cn(
          'focus-ring absolute -inset-px z-10 cursor-pointer rounded-lg',
          selected && 'border-2 border-accent-bg',
        )}
      />
    </div>
  );
}
