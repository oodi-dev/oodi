import type { ComponentProps } from 'react';
import { cn } from './cn';

/** A sheet of paper, also in dark themes. The caller supplies the sandbox and the source. */
export function DocumentFrame({ className, ...props }: ComponentProps<'iframe'>) {
  return <iframe className={cn('w-full flex-1 border-0 bg-white', className)} {...props} />;
}

/** Rendered text. Badges in a paragraph stay together, as on GitHub. */
export function Prose({
  wrapCode,
  dense,
  className,
  ...props
}: ComponentProps<'div'> & {
  wrapCode?: boolean;
  /** Smaller, for a popup beside code. */
  dense?: boolean;
}) {
  return (
    <div
      className={cn(
        'prose dark:prose-invert max-w-none type-body [&_p_img]:inline [&_p_img]:my-0',
        dense && 'prose-sm type-supporting',
        wrapCode && '[&_pre]:whitespace-pre-wrap [&_pre_code]:whitespace-pre-wrap [&_pre]:wrap-anywhere',
        className,
      )}
      {...props}
    />
  );
}
