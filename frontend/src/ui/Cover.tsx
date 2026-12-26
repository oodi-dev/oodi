import type { ComponentProps } from 'react';
import { cn } from './cn';

/** Over a pane whose content waits, failed, or needs an answer first. The content stays just visible. */
export function Cover({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('btm-sans absolute inset-0 bg-backdrop outline-none', className)} {...props} />;
}
