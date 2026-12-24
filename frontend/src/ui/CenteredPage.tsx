import type { ComponentProps } from 'react';
import { cn } from './cn';

/** A whole page with one thing in its middle, without the app's frame, such as signing in. */
export function CenteredPage({ className, children, ...props }: ComponentProps<'main'>) {
  return (
    <main
      className={cn('relative flex h-full overflow-y-auto bg-body p-6 font-sans type-body text-primary', className)}
      {...props}
    >
      {/* `m-auto`, so that a page higher than the window scrolls from its top. */}
      <div className="m-auto w-full max-w-sm">{children}</div>
    </main>
  );
}
