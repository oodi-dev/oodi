import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { dotPath, dotStroke, PITCH, type Dots } from './dots';

const HALF = 0.35;
export const UNLIT = 0.13;

/** Group dots by brightness so even a long plot needs only three paths. */
export function dotPaths(dots: Dots, live = true) {
  const levels = [
    ['unlit', UNLIT],
    ['half', live ? HALF : UNLIT],
    ['lit', live ? 1 : HALF],
  ] as const;
  return levels.map(([level, opacity]) => (
    <path key={level} data-level={level} d={dotPath(dots[level])} strokeOpacity={opacity} />
  ));
}

/** Fit whole columns to the track. Even the narrowest epic has room for four groups and three gaps. */
export function ProgressPlot({ rows, children }: { rows: number; children: (cols: number) => ReactNode }) {
  const ref = useRef<SVGSVGElement>(null);
  const [cols, setCols] = useState(7);
  useLayoutEffect(() => {
    const svg = ref.current!;
    const measure = () => setCols(Math.max(7, Math.min(512, Math.round(svg.clientWidth / PITCH))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  return (
    <svg
      ref={ref}
      aria-hidden
      width="100%"
      height={rows * PITCH}
      viewBox={`0 0 ${cols * PITCH} ${rows * PITCH}`}
      preserveAspectRatio="none"
      className="block min-w-0"
      {...dotStroke}
    >
      {children(cols)}
    </svg>
  );
}
