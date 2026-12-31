import { cva, type VariantProps } from 'class-variance-authority';
import type { CSSProperties } from 'react';
import { cn } from './cn';
import { dotStroke, PITCH, type Dots } from './dots';
import { dotPaths } from './dotPaths';

export const spinnerFrame = cva('inline-block shrink-0 align-middle', {
  variants: {
    size: { sm: 'size-3.5', md: 'size-5', lg: 'size-9' },
    color: { accent: 'text-accent', inherit: '' },
  },
  defaultVariants: { size: 'md', color: 'accent' },
});

interface SpinnerProps extends VariantProps<typeof spinnerFrame> {
  /** What is loading. Without it, the text beside the spinner has to say so. */
  label?: string;
  className?: string;
}

/** Frames in a loop, and the one shown first and at rest, with about half its dots lit. */
const FRAMES = 16;
const STILL_FRAME = 10;

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Light spreads from the center of a square and thins out in an even dither. */
export function bloom(cols: number, frame: number): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  const mid = (cols - 1) / 2;
  for (let y = 0; y < cols; y++) {
    for (let x = 0; x < cols; x++) {
      const threshold = (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
      const phase = frame / FRAMES - Math.hypot(x - mid, y - mid) / (cols * 1.1);
      const density = 0.5 - 0.54 * Math.cos(2 * Math.PI * phase);
      const level = density >= threshold ? 'lit' : density >= threshold - 0.07 ? 'half' : 'unlit';
      dots[level].push([x, y]);
    }
  }
  return dots;
}

/** Lay out the frames of animate-dots side by side, with one frame in view. */
function strip(cols: number) {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  for (let i = 0; i < FRAMES; i++) {
    const frame = bloom(cols, (STILL_FRAME + i) % FRAMES);
    for (const level of ['lit', 'half', 'unlit'] as const)
      for (const [x, y] of frame[level]) dots[level].push([i * cols + x, y]);
  }
  const side = cols * PITCH;
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${side} ${side}`}
      {...dotStroke}
      className="block overflow-hidden"
      // Inline, so no icon size of a button or token around it scales the dots.
      style={{ width: side, height: side }}
    >
      <g className="animate-dots" style={{ '--dot-frames': FRAMES } as CSSProperties}>
        {dotPaths(dots)}
      </g>
    </svg>
  );
}

/** A larger spinner has more dots, never larger ones. */
const STRIPS = { sm: strip(4), md: strip(6), lg: strip(12) };

function watchViewport(node: HTMLSpanElement) {
  const observer = new IntersectionObserver((entries) => {
    node.dataset.inView = String(entries[entries.length - 1].isIntersecting);
  });
  observer.observe(node);
  return () => observer.disconnect();
}

/** For loading, fetching, and submitting only. Ongoing work is a still StateDot. */
export function Spinner({ label, size, color, className }: SpinnerProps) {
  return (
    <span
      ref={watchViewport}
      role={label ? 'progressbar' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-spinner
      className={cn(spinnerFrame({ size, color }), 'inline-grid place-content-center', className)}
    >
      {STRIPS[size ?? 'md']}
    </span>
  );
}
