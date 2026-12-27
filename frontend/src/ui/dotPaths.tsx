import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { dotPath, dotStroke, PITCH, type Dot, type Dots } from './dots';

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

/** Still marks on small Orbit's five-column grid. */
export function mark(...lit: Dot[]) {
  return dotPaths({ lit, half: [], unlit: [] });
}

export const CHECK = mark([0, 2.5], [1, 3.5], [2, 2.5], [3, 1.5], [4, 0.5]);
export const CROSS = mark([0, 0], [4, 0], [1, 1], [3, 1], [2, 2], [1, 3], [3, 3], [0, 4], [4, 4]);

/** Fit whole columns to the track. Even the narrowest epic has room for four groups and three gaps. */
export function ProgressPlot({
  rows,
  segments = 1,
  children,
}: {
  rows: number;
  segments?: number;
  children: (cols: number) => ReactNode;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [measured, setCols] = useState(7);
  // Equal segments with one column between them, even in a narrow pane.
  const cols = Math.max(2, Math.round((measured + 1) / segments)) * segments - 1;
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
