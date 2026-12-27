import type { ReactNode } from 'react';
import { cn } from './cn';
import { CHECK, CROSS, mark } from './dotPaths';
import { dotStroke, PITCH } from './dots';

/**
 * How a task, epic, or agent state shows: gray shapes, amber only for what
 * needs the user, red for errors.
 */
export type StateShape = 'attention' | 'working' | 'ready' | 'done' | 'pending' | 'error';

export type MessageShape = 'info' | 'success' | 'attention' | 'error';
export type DotShape = StateShape | MessageShape;

const MESSAGES = {
  info: <circle cx="7.5" cy="7.5" r="4" fill="currentColor" stroke="none" />,
  success: CHECK,
  // A dotted stem resembles a menu.
  attention: (
    <>
      <path d="M7.5 1.5v6" />
      {mark([2, 4])}
    </>
  ),
  error: CROSS,
};

const DISC = <circle cx="4" cy="4" r="4" fill="currentColor" />;
const RING = <circle cx="4" cy="4" r="3.25" fill="none" stroke="currentColor" strokeWidth="1.5" />;

const DOTS: Record<DotShape, [color: string, shape: ReactNode]> = {
  attention: ['text-warning', <path d="M3 0h2v5H3zM3 6h2v2H3z" fill="currentColor" />],
  error: ['text-error', <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="2" />],
  info: ['text-accent', DISC],
  success: [
    'text-success',
    <path d="M0.75 4l2.25 2.25 4.25-4.5" fill="none" stroke="currentColor" strokeWidth="1.75" />,
  ],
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

/** Use md for a message title, sm alongside a compact label. */
type StateDotProps = ({ shape: DotShape; size?: 'sm' } | { shape: MessageShape; size: 'md' }) & {
  /** The state. Without it, the text beside the dot has to say it. */
  label?: string;
  className?: string;
};

/** The dot of a state, or of a notification's level. It keeps its shape in any color, also in forced ones. */
export function StateDot({ shape, size, label, className }: StateDotProps) {
  const [color, children] = DOTS[shape];
  const message = size === 'md';
  return (
    <svg
      viewBox={message ? `0 0 ${5 * PITCH} ${5 * PITCH}` : '0 0 8 8'}
      {...(message && dotStroke)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-state-shape={shape}
      className={cn(
        'inline-block shrink-0 forced-colors:text-inherit',
        message ? 'size-3.5' : 'size-2',
        color,
        className,
      )}
    >
      {message ? MESSAGES[shape] : children}
    </svg>
  );
}
