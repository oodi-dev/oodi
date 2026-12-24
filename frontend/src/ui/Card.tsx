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

export interface CardProps extends ComponentProps<'div'>, VariantProps<typeof card> {}

/** A bordered panel. It has no padding: add `p-3`, or `px-3` around a divided `List`. */
export function Card({ elevation, className, ...props }: CardProps) {
  return <div className={cn(card({ elevation }), className)} {...props} />;
}
