import type { ReactNode } from 'react';

const all = ['rest', 'hover', 'focus', 'pressed', 'disabled', 'loading', 'invalid'] as const;
export type State = (typeof all)[number];

/** One row per state. The example supplies the component's own props and accessible name. */
export function States({
  states = all,
  children,
}: {
  states?: readonly State[];
  children: (state: State) => ReactNode;
}) {
  return (
    <div className="divide-y divide-border">
      {states.map((state) => (
        <div key={state} className="flex flex-wrap items-center gap-4 py-4">
          <span className="w-20 type-label capitalize">{state}</span>
          <div data-preview={state} className="min-w-0 flex-auto">
            {children(state)}
          </div>
        </div>
      ))}
    </div>
  );
}
