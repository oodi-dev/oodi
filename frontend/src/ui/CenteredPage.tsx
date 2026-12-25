import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';
import { Screen } from './Screen';

/** A whole page with one thing in its middle, without the app's frame, such as signing in. */
export function CenteredPage({
  place,
  className,
  children,
  ...props
}: ComponentProps<'main'> & {
  /** On phones, a `Place`, with the content below it. */
  place?: ReactNode;
}) {
  return (
    <main
      className={cn(
        'relative h-full bg-body font-sans type-body text-primary',
        place ? 'pt-(--safe-top) pr-(--safe-right) pl-(--safe-left)' : 'flex overflow-y-auto p-6',
        className,
      )}
      {...props}
    >
      {place ? (
        <Screen place={place}>
          <div className="h-full overflow-y-auto p-4">{children}</div>
        </Screen>
      ) : (
        // `m-auto`, so that a page higher than the window scrolls from its top.
        <div className="m-auto w-full max-w-sm">{children}</div>
      )}
    </main>
  );
}
