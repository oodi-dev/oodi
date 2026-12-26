import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * How a task, epic, or agent state shows: gray shapes, amber only for what
 * needs the user, red for errors.
 */
export type StateShape = 'attention' | 'working' | 'ready' | 'done' | 'pending' | 'error';

/** Also what a notification or check says, which has no shape of its own. */
export type DotShape = StateShape | 'info' | 'success';

const DISC = <circle cx="4" cy="4" r="4" fill="currentColor" />;
const RING = <circle cx="4" cy="4" r="3.25" fill="none" stroke="currentColor" strokeWidth="1.5" />;

const DOTS: Record<DotShape, [color: string, shape: ReactNode]> = {
  attention: ['text-warning', <path d="M3 0h2v5H3zM3 6h2v2H3z" fill="currentColor" />],
  error: ['text-error', <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="2" />],
  info: ['text-accent', DISC],
  success: ['text-success', DISC],
  working: ['text-secondary', DISC],
  // Its left half filled.
  ready: [
    'text-secondary',
    <>
      {RING}
      <path d="M4 1a3 3 0 0 0 0 6z" fill="currentColor" />
    </>,
  ],
  done: ['text-secondary', RING],
  // Six dashes.
  pending: [
    'text-secondary',
    <circle
      cx="4"
      cy="4"
      r="3.25"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      pathLength="6"
      strokeDasharray="0.62 0.38"
    />,
  ],
};

interface StateDotProps {
  shape: DotShape;
  /** The state. Without it, the text beside the dot has to say it. */
  label?: string;
  className?: string;
}

/** The dot of a state, or of a notification's level. It keeps its shape in any color, also in forced ones. */
export function StateDot({ shape, label, className }: StateDotProps) {
  const [color, children] = DOTS[shape];
  return (
    <svg
      viewBox="0 0 8 8"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-state-shape={shape}
      className={cn('inline-block size-2 shrink-0 forced-colors:text-inherit', color, className)}
    >
      {children}
    </svg>
  );
}
