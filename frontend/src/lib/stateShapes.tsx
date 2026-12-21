import type { StatusDotProps } from '@astryxdesign/core/StatusDot';

/**
 * How a task, epic, or agent state shows: gray shapes, amber only for what
 * needs the user, red for errors.
 */
export type StateShape = 'attention' | 'working' | 'ready' | 'done' | 'pending' | 'error';

// Drawn in the dot's ink (the surface color) over its gray plate, so they cut the plate into a shape.
const RING = <circle cx="4" cy="4" r="2.5" />;
const ICONS: Partial<Record<StateShape, React.ReactNode>> = {
  ready: (
    <svg viewBox="0 0 8 8" width="8" height="8" fill="currentColor">
      <path d="M4 1.5a2.5 2.5 0 0 1 0 5z" />
    </svg>
  ),
  done: (
    <svg viewBox="0 0 8 8" width="8" height="8" fill="currentColor">
      {RING}
    </svg>
  ),
  // Six gaps in the ring.
  pending: (
    <svg viewBox="0 0 8 8" width="8" height="8" fill="currentColor">
      {RING}
      <circle
        cx="4"
        cy="4"
        r="3.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray="1.25 2.206"
        transform="rotate(-15 4 4)"
      />
    </svg>
  ),
};

const VARIANTS: Record<StateShape, StatusDotProps['variant']> = {
  attention: 'warning',
  working: 'neutral',
  ready: 'neutral',
  done: 'neutral',
  pending: 'neutral',
  error: 'error',
};

/** `StatusDot` props for a state: spread them, with its `label`. */
export function shapeDot(shape: StateShape) {
  return { variant: VARIANTS[shape], icon: ICONS[shape], 'data-state-shape': shape } as const;
}
