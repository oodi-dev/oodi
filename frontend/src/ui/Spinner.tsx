import { cva, type VariantProps } from 'class-variance-authority';
import type { CSSProperties } from 'react';
import { cn } from './cn';
import { dotStroke, PITCH, type Dots } from './dots';
import { dotPaths } from './MeterRow';

const spinner = cva('inline-block shrink-0', {
  variants: {
    size: { sm: 'size-3.5', md: 'size-5', lg: 'size-9' },
    color: { accent: 'text-accent', inherit: '' },
  },
  defaultVariants: { size: 'md', color: 'accent' },
});

interface SpinnerProps extends VariantProps<typeof spinner> {
  /** What is loading. Without it, the text beside the spinner has to say so. */
  label?: string;
  className?: string;
}

type Pattern = (x: number, y: number, mid: number, phase: number) => keyof Dots | undefined;

/** Lay out the frames of animate-dots side by side, with one frame in view. */
function strip(cols: number, frames: number, pattern: Pattern) {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  const mid = (cols - 1) / 2;
  for (let frame = 0; frame < frames; frame++) {
    for (let y = 0; y < cols; y++) {
      for (let x = 0; x < cols; x++) {
        const level = pattern(x - mid, y - mid, mid, (frame + 0.5) / frames);
        if (level) dots[level].push([frame * cols + x, y]);
      }
    }
  }
  const side = cols * PITCH;
  return (
    <svg aria-hidden viewBox={`0 0 ${side} ${side}`} {...dotStroke} className="size-full overflow-hidden">
      <g className="animate-dots" style={{ '--dot-frames': frames } as CSSProperties}>
        {dotPaths(dots)}
      </g>
    </svg>
  );
}

function watchVisibility(node: HTMLSpanElement) {
  let visible = false;
  const update = () => node.toggleAttribute('data-visible', visible && !document.hidden);
  const observer = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting;
    update();
  });
  observer.observe(node);
  document.addEventListener('visibilitychange', update);
  return () => {
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
  };
}

/** The gallery can compare other patterns without shipping them in the app. */
export function createSpinner(pattern: Pattern) {
  // One step per dot around the ring.
  const small = strip(5, 12, pattern);
  const regular = strip(7, 16, pattern);
  return function Spinner({ label, size, color, className }: SpinnerProps) {
    return (
      <span
        ref={watchVisibility}
        role={label ? 'progressbar' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        data-spinner
        className={cn(spinner({ size, color }), className)}
      >
        {size === 'sm' ? small : regular}
      </span>
    );
  };
}

/** For loading, fetching, and submitting only. Ongoing work is a still StateDot. */
export const Spinner = createSpinner((x, y, mid, phase) => {
  const radius = Math.round(Math.hypot(x, y));
  if (radius > mid) return;
  if (radius < mid) return 'unlit';
  const behind = (phase - Math.atan2(y, x) / (2 * Math.PI) + 2) % 1;
  return behind < 0.25 ? 'lit' : behind < 0.5 ? 'half' : 'unlit';
});
