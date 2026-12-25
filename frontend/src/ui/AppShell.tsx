import { useRef, type ReactNode } from 'react';

/**
 * The app's window: the navigation beside the page, in what the safe area and the
 * on-screen keyboard leave. What is at the page's bottom pads the safe area itself.
 */
export function AppShell({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  const main = useRef<HTMLElement>(null);
  return (
    <div
      data-app-shell
      className="isolate flex h-[min(var(--btm-viewport-height,100dvh),100dvh)] pt-(--safe-top) pr-(--safe-right) pl-(--safe-left) font-sans type-body text-primary"
    >
      <button
        type="button"
        data-testid="skip-to-content"
        className="focus-ring sr-only top-2 left-2 z-50 rounded-md bg-popover type-label text-primary shadow-lg focus:not-sr-only focus:fixed focus:px-3 focus:py-2"
        onClick={() => main.current?.focus()}
      >
        Skip to content
      </button>
      {nav}
      {/* It never scrolls: what pokes out of a bar would show a scrollbar. */}
      <main ref={main} tabIndex={-1} className="flex min-w-0 flex-1 flex-col overflow-clip outline-none">
        {children}
      </main>
    </div>
  );
}
